// Unit suites for own-car prediction, WP2 (docs/PLAN-v20-netcode-prediction.md): the render correction maths, the
// reconciliation bookkeeping (net/Prediction.ts), the remote proxies / phase helpers (net/predictionWorld.ts) and the
// protocol v9 helpers. Pure logic: no physics.
import { TUNING } from "../config/tuning";
import { nearCarLimit } from "../app/mobilePerf";
import {
  applyCorrection,
  clearCorrection,
  correctionAngle,
  correctionBetween,
  correctionSize,
  decayCorrection,
  replayShare,
  isClear,
  newCorrection,
} from "../net/correctionSmoothing";
import { TELEPORT_DISTANCE } from "../net/Interpolator";
import { NetClient } from "../net/NetClient";
import { Prediction, aheadJumpSnaps, defaultPredictionConfig, firstReachableKey, stateMismatch } from "../net/Prediction";
import { advanceInputClock, clockError, clockMode, clockRate, inputPosition } from "../net/inputClock";
import type { InputClockState } from "../net/inputClock";
import { netStatsPredictionText, netStatsRates } from "../net/netStatsLine";
import type { NetStatsSample } from "../net/netStatsLine";
import { clockAtTick, deadReckon, hazardsAtTick, incomingMissileAdvance, newProxyPose, phaseAtTick, remotePoseAt } from "../net/predictionWorld";
import {
  applyNearDelta,
  carStateFromNet,
  defaultNearConfig,
  jumped,
  nearDelta,
  nearContactRisk,
  nearFlagsDiffer,
  nearInput,
  NearHistory,
  NearTierClock,
  newNearDelta,
  NEAR_FLAG_BOOSTING,
  NEAR_FLAG_DRIFTING,
  POSE_VEL,
  selectNear,
  steerNear,
} from "../net/nearCars";
import type { NearCandidate } from "../net/nearCars";
import { CAR_FLAG_BOOSTING, CAR_FLAG_DRIFTING, CAR_FLAG_WRECKED } from "../net/protocol";
import { DRIFT_ENTERING, DRIFT_EXITING, DRIFT_HOLDING, DRIFT_IDLE } from "../vehicle/driftModel";
import {
  PROTOCOL_VERSION,
  decodeApplied,
  encodeApplied,
  isNetMe,
  roundDeep,
  toNetInput,
} from "../net/protocol";
import type { NetCar, NetSnapshot } from "../net/protocol";
import { NEUTRAL_INPUT } from "../types";
import type { InputState } from "../types";
import type { CarState } from "../vehicle/CarState";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** A plain CarState (a car standing still at `x`). */
function carState(x = 0, extra: Partial<CarState> = {}): CarState {
  return {
    pos: [x, 0.5, 0],
    rot: [0, 0, 0, 1],
    linVel: [0, 0, 10],
    angVel: [0, 0.1, 0],
    prevVel: [0, 0, 10],
    vehicle: {
      steer: 0.1,
      driftBlend: 0,
      driftPhase: 0,
      driftSide: 0,
      driftPhaseTime: 0,
      flickTimer: 0,
      switchTimer: 0,
      driftAirTime: 0,
      prevThrottle: 1,
      boostTimeLeft: 0,
      flippedTime: 0,
      drifting: false,
      prevLen: [0.3, 0.3, 0.3, 0.3],
    },
    hp: { health: 100, wrecked: false, wreckLeft: 0, skipImpact: 0, parts: [0, 0, 0, 0, 0, 0, 0] },
    loadout: { roof: null, front: null, rear: null },
    hitCount: 0,
    ...extra,
  };
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

function smoothingChecks(r: UnitRecorder): void {
  const S = TUNING.net.prediction.smoothing;
  const c = newCorrection();
  r.ok("a new correction is clear", isClear(c));
  // a 1 m offset halves every halfLifeS
  c.x = 1;
  decayCorrection(c, S.halfLifeS);
  r.near("one half-life halves a large offset", c.x, 0.5, 1e-9);
  decayCorrection(c, S.halfLifeS);
  r.near("two half-lives quarter it", c.x, 0.25, 1e-9);
  // frame splitting does not change the fade (wall time, not frames)
  const a = newCorrection();
  const b = newCorrection();
  a.x = b.x = 0.8;
  decayCorrection(a, 0.1);
  for (let i = 0; i < 10; i++) decayCorrection(b, 0.01);
  r.near("the fade follows wall time, not the frame count", a.x, b.x, 1e-9);
  // below fastBelowM it fades faster
  const big = newCorrection();
  const small = newCorrection();
  big.x = 0.2;
  small.x = 0.02;
  decayCorrection(big, 0.06);
  decayCorrection(small, 0.06);
  r.ok("under 5 cm it fades faster (half-life shorter)", small.x / 0.02 < big.x / 0.2);
  r.near("small offset: one fast half-life halves it", small.x, 0.01, 1e-9);
  // cleared once tiny
  const tiny = newCorrection();
  tiny.x = S.clearBelowM / 2;
  decayCorrection(tiny, 0.001);
  r.ok("a tiny offset is cleared", isClear(tiny));
  // a small offset reaches zero in finite time
  const fade = newCorrection();
  fade.y = 0.1;
  let t = 0;
  while (!isClear(fade) && t < 5) {
    decayCorrection(fade, 1 / 60);
    t += 1 / 60;
  }
  r.range("a 10 cm offset is gone within a second or two", t, 0.1, 2);
  // a replay's own share: a 0.5 m offset still fading is not counted again when a replay moves the car 6 cm. The near tier
  // replays at every snapshot, so the whole drawn-vs-physics distance counted one correction dozens of times (flaky netsim `nearCars`)
  const carry = newCorrection();
  carry.x = 0.5;
  const simOld = [10, 1, 20];
  const drawnAt = [simOld[0]! + carry.x, simOld[1]!, simOld[2]!];
  r.near("replay share: only what the replay moved", replayShare(carry, drawnAt, [10.06, 1, 20]), 0.06, 1e-9);
  r.near("replay share: the whole drawn distance still holds the offset", Math.hypot(drawnAt[0]! - 10.06, 0, 0), 0.44, 1e-9);
  r.near("replay share: no offset, the jump itself", replayShare(newCorrection(), [10, 1, 20], [10.3, 1, 20]), 0.3, 1e-9);
  r.near("replay share: same physics pose = no new correction", replayShare(carry, drawnAt, simOld), 0, 1e-9);

  // rotation: a 0.4 rad yaw offset halves its angle per half-life and stays a unit quaternion
  const rot = newCorrection();
  rot.qy = Math.sin(0.2);
  rot.qw = Math.cos(0.2);
  decayCorrection(rot, S.halfLifeS);
  r.near("rotation offset angle halves per half-life", correctionAngle(rot), 0.2, 1e-9);
  r.near("rotation offset stays unit length", Math.hypot(rot.qx, rot.qy, rot.qz, rot.qw), 1, 1e-12);
  const neg = newCorrection(); // the negated quaternion is the same rotation: the fade must still shrink it
  neg.qy = -Math.sin(0.2);
  neg.qw = -Math.cos(0.2);
  decayCorrection(neg, S.halfLifeS);
  r.near("a negated quaternion fades the short way", correctionAngle(neg), 0.2, 1e-9);

  // correctionBetween: the offset that turns sim into drawn; applying it gives drawn back
  const drawnPos = [10, 1, 5];
  const drawnRot = [0, Math.sin(0.15), 0, Math.cos(0.15)];
  const simPos = [9.9, 1, 5.2];
  const simRot = [0, Math.sin(0.1), 0, Math.cos(0.1)];
  const off = newCorrection();
  r.ok("a small jump is blended", correctionBetween(off, drawnPos, drawnRot, simPos, simRot));
  r.near("offset position = drawn - sim", off.x, 0.1, 1e-9);
  r.near("offset rotation angle = 0.1 rad", correctionAngle(off), 0.1, 1e-9);
  const p = [...simPos];
  const q = [...simRot];
  applyCorrection(off, p, q);
  r.near("sim + offset = drawn (x)", p[0]!, drawnPos[0]!, 1e-9);
  r.near("sim + offset = drawn (z)", p[2]!, drawnPos[2]!, 1e-9);
  r.near("sim + offset = drawn (rotation y)", q[1]!, drawnRot[1]!, 1e-9);
  r.near("sim + offset = drawn (rotation w)", q[3]!, drawnRot[3]!, 1e-9);
  r.ok("correctionSize covers both", correctionSize(off) >= 0.2 - 1e-9);

  // snap above TELEPORT_DISTANCE and above the rotation limit
  const far = newCorrection();
  far.x = 5;
  r.ok(
    "a jump beyond TELEPORT_DISTANCE is not blended (clears the offset)",
    !correctionBetween(far, [TELEPORT_DISTANCE + 1, 0, 0], [0, 0, 0, 1], [0, 0, 0], [0, 0, 0, 1]) && isClear(far),
  );
  r.ok(
    "just under TELEPORT_DISTANCE is blended",
    correctionBetween(far, [TELEPORT_DISTANCE - 0.5, 0, 0], [0, 0, 0, 1], [0, 0, 0], [0, 0, 0, 1]),
  );
  const spin = newCorrection();
  r.ok(
    "a half-turn is not blended",
    !correctionBetween(spin, [0, 0, 0], [0, 1, 0, 0], [0, 0, 0], [0, 0, 0, 1]) && isClear(spin),
  );

  // stacking: a new correction computed from the drawn pose (which already holds the fading offset) keeps the car where it is drawn
  const stacked = newCorrection();
  stacked.x = 0.3; // still fading
  decayCorrection(stacked, 0.05);
  const simA = [0, 0, 0];
  const rotA = [0, 0, 0, 1];
  const drawn = [...simA];
  const drawnQ = [...rotA];
  applyCorrection(stacked, drawn, drawnQ); // where it is drawn now
  const simB = [0.1, 0, 0]; // a replay moved the sim car 10 cm
  correctionBetween(stacked, drawn, drawnQ, simB, rotA);
  const after = [...simB];
  const afterQ = [...rotA];
  applyCorrection(stacked, after, afterQ);
  r.near("after a replay on top of a fading offset the car is still drawn where it was", after[0]!, drawn[0]!, 1e-9);
  clearCorrection(stacked);
  r.ok("clearCorrection resets", isClear(stacked));
}

function stateCompareChecks(r: UnitRecorder): void {
  const a = carState(0);
  r.eq("identical states agree", stateMismatch(a, clone(a)), null);
  const wire = roundDeep(a, 6);
  r.eq("a wire-rounded copy agrees", stateMismatch(a, wire), null);
  r.eq("2 mm of position agrees", stateMismatch(a, carState(0.002)), null);
  r.eq("2 cm of position differs (named)", stateMismatch(a, carState(0.02)), "pos.0");
  const v = carState(0);
  v.linVel = [0, 0, 10.2];
  r.eq("20 cm/s of velocity differs", stateMismatch(a, v), "linVel.2");
  v.linVel = [0, 0, 10.02];
  r.eq("2 cm/s of velocity agrees", stateMismatch(a, v), null);
  const d = carState(0);
  d.vehicle.driftPhase = 1;
  r.eq("a different drift phase differs (discrete)", stateMismatch(a, d), "vehicle.driftPhase");
  const w = carState(0);
  w.hp.wrecked = true;
  r.eq("wrecked differs", stateMismatch(a, w), "hp.wrecked");
  const l = carState(0);
  l.loadout = { roof: { id: "seeker", charges: 1, cooldown: 0, ttl: 0, heat: 0, hp: 0 } as never, front: null, rear: null };
  r.eq("a loadout change differs", stateMismatch(a, l), "loadout.roof");
  const g = carState(0, { gearbox: { gear: 2, rpm: 3000 } as never });
  const g2 = carState(0, { gearbox: { gear: 3, rpm: 3000 } as never });
  r.eq("the cosmetic gearbox is not compared", stateMismatch(g, g2), null);
  r.eq("an absent optional field equals a zero / false one", stateMismatch(carState(0, { hitCount: 0 }), { ...carState(0), oil: undefined }), null);
  const e = carState(0);
  e.vehicle.exitReleased = false;
  r.eq("absent equals false", stateMismatch(a, e), null);
  const o = carState(0, { oil: [1, 1, 0.5, 1] });
  r.eq("a present non-default field against absent differs", stateMismatch(a, o), "oil");
  r.eq("health within 0.01 agrees", stateMismatch(a, { ...carState(0), hp: { ...a.hp, health: 100.005 } }), null);
  r.eq("health 0.5 off differs", stateMismatch(a, { ...carState(0), hp: { ...a.hp, health: 99.5 } }), "hp.health");
  r.ok("default config mirrors TUNING", defaultPredictionConfig().epsPos === TUNING.net.prediction.epsPos);
}

/** Records `n` predicted ticks from `from` (state tick) with a state after each, x = tick * 0.1. */
function recorded(from: number, n: number, p: Prediction = new Prediction()): Prediction {
  p.anchor(from, carState(from * 0.1));
  for (let k = from; k < from + n; k++) {
    p.logInput(k, { ...NEUTRAL_INPUT, steer: k % 7 === 0 ? 0.5 : 0 });
    p.record(carState((k + 1) * 0.1));
  }
  return p;
}

function reconcileChecks(r: UnitRecorder): void {
  const stride = defaultPredictionConfig().stride;
  r.ok("stride is the snapshot interval", stride === 2);
  // a clean run: every server state matches
  let p = recorded(10, 30);
  r.eq("next key after 30 steps", p.nextKey, 40);
  const hit = p.decide(20, carState(2.0));
  r.eq("a server state equal to the predicted one: match", hit.kind, "match");
  r.eq("a match is counted", p.stats.matches, 1);
  r.eq("no replay was counted", p.stats.replays, 0);
  r.eq("the history before the matched tick is dropped", p.stateAt(14), undefined);
  r.ok("the matched state itself is kept", p.stateAt(20) !== undefined);
  // wire rounding and 1 mm noise still match
  p = recorded(10, 30);
  r.eq("1 mm off still matches", p.decide(24, carState(2.4 + 0.001)).kind, "match");
  // a mismatch replays from that tick up to the next key
  p = recorded(10, 30);
  const d = p.decide(24, carState(2.4 + 0.05));
  r.eq("a mismatch asks for a replay", d.kind, "replay");
  if (d.kind === "replay") {
    r.eq("replay from the server tick", d.from, 24);
    r.eq("replay up to the next key", d.to, 40);
    r.ok("a short replay does not snap", !d.hard);
    r.eq("the reason names the field", d.reason, "pos.0");
  }
  // rebase + re-record gives the new timeline
  p.rebase(24, carState(2.45));
  r.eq("after the rebase the next key is the replay start", p.nextKey, 24);
  r.eq("states before the replay start are gone", p.stateAt(20), undefined);
  for (let k = 24; k < 40; k++) p.record(carState((k + 1) * 0.1 + 0.05));
  r.eq("re-recorded up to the old end", p.nextKey, 40);
  r.eq("the next server state matches the replayed one", p.decide(30, carState(3.05)).kind, "match");
  // a long replay snaps
  p = recorded(10, 60);
  const long = p.decide(20, carState(2.0 + 0.1));
  r.ok("a replay of 50 ticks (> maxReplayTicks) is hard", long.kind === "replay" && long.hard && long.reason === "long");
  // a teleport (respawn, reset) snaps
  p = recorded(10, 30);
  const tp = p.decide(24, carState(2.4 + 30));
  r.ok("a state 30 m away is a hard replay (teleport)", tp.kind === "replay" && tp.hard && tp.reason === "teleport");
  // a wreck flips snaps
  p = recorded(10, 30);
  const wrecked = carState(2.4);
  wrecked.hp.wrecked = true;
  const wk = p.decide(24, wrecked);
  r.ok("a wreck the prediction did not have is a hard replay", wk.kind === "replay" && wk.hard && wk.reason === "wreck");
  // a state older than the history / not on a stored tick is stale
  p = recorded(10, 30);
  r.eq("a tick older than the history is stale", p.decide(4, carState(0.4)).kind, "stale");
  r.eq("an odd tick is not stored: stale", p.decide(25, carState(2.5)).kind, "stale");
  // the server ahead of the prediction replays zero ticks (adopt)
  p = recorded(10, 10);
  const ahead = p.decide(24, carState(2.4));
  r.ok("a server state past our newest tick adopts it (replay of 0)", ahead.kind === "replay" && ahead.to === ahead.from);
  // not anchored yet: start
  const fresh = new Prediction();
  const start = fresh.decide(8, carState(0.8));
  r.ok("before the first anchor the first server state starts the history (hard)", start.kind === "replay" && start.hard && start.reason === "start");
  // input log: a missing key repeats the newest older input (the server does the same); capped history
  const q = new Prediction();
  q.logInput(5, { ...NEUTRAL_INPUT, steer: 0.25 });
  q.logInput(9, { ...NEUTRAL_INPUT, steer: -0.5 });
  r.eq("a logged key returns its input", q.inputFor(9)?.steer, -0.5);
  r.eq("a skipped key repeats the previous one", q.inputFor(7)?.steer, 0.25);
  r.eq("a key past the newest repeats the newest", q.inputFor(12)?.steer, -0.5);
  const cap = new Prediction({ historyTicks: 20 });
  for (let k = 0; k < 100; k++) cap.logInput(k, NEUTRAL_INPUT);
  r.ok("the input log is trimmed to historyTicks", cap.inputFor(50) !== null && cap.nextKey === -1);
  // history is trimmed while recording
  const trimmed = new Prediction({ historyTicks: 20 });
  trimmed.anchor(0, carState(0));
  for (let k = 0; k < 100; k++) trimmed.record(carState((k + 1) * 0.1));
  r.eq("old states are trimmed", trimmed.stateAt(10), undefined);
  r.ok("recent states are kept", trimmed.stateAt(100) !== undefined);
  r.ok("wantsStateAfterStep follows the stride", trimmed.wantsStateAfterStep() === ((trimmed.nextKey + 1) % stride === 0));
  // counts per reason
  p = recorded(10, 30);
  p.decide(24, carState(2.4 + 0.05));
  p.decide(26, carState(2.6 + 0.05));
  r.eq("replays are counted by reason", p.stats.reasons, { "pos.0": 2 });
}

function snap(tick: number, cars: Partial<NetCar>[], clock?: NetSnapshot["clock"]): NetSnapshot {
  return {
    type: "snapshot",
    tick,
    ack: { lastInputTick: 0, late: 0 },
    clock: clock ?? { phase: "racing", countdown: 0, raceTime: tick / 60 },
    cars: cars.map(
      (c) =>
        ({
          p: [0, 0, 0],
          q: [0, 0, 0, 1],
          v: [0, 0, 0],
          w: [0, 0, 0],
          st: 0,
          f: 0,
          hp: 100,
          dm: [0, 0, 0, 0, 0, 0, 0],
          ld: [null, 0, null, 0, null, 0],
          ...c,
        }) as NetCar,
    ),
    racers: [],
    pickups: [],
    repairs: [],
    projectiles: [],
    hazards: [],
    holes: [],
    events: [],
  };
}

function worldChecks(r: UnitRecorder): void {
  const out = newProxyPose();
  deadReckon({ p: [0, 0, 0], q: [0, 0, 0, 1], v: [10, 0, 5], w: [0, 0, 0] }, 0.5, out);
  r.eq("dead reckoning moves along the velocity", out.p.map((x) => Math.round(x * 1000) / 1000), [5, 0, 2.5]);
  deadReckon({ p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 1, 0] }, 0.2, out);
  r.near("a yaw rate turns the car (qy ~ sin(w t / 2))", out.q[1], Math.sin(0.1), 2e-3);
  r.near("the rotation stays a unit quaternion", Math.hypot(out.q[0], out.q[1], out.q[2], out.q[3]), 1, 1e-12);
  deadReckon({ p: [1, 0, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0] }, -0.1, out);
  r.near("a negative age extrapolates backwards", out.p[0], 0, 1e-9);

  // an arc: the velocity turns with the body at the yaw rate (a car in a bend), at constant speed
  const arcCar = { p: [0, 1, 0], q: [0, 0, 0, 1], v: [0, 0.5, 10], w: [0, 1, 0] } as Pick<NetCar, "p" | "q" | "v" | "w">;
  deadReckon(arcCar, 1, out);
  r.near("an arc: the position follows the circle (x = v (1 - cos(wt)) / w)", out.p[0], 10 * (1 - Math.cos(1)), 1e-9);
  r.near("... z = v sin(wt) / w", out.p[2], 10 * Math.sin(1), 1e-9);
  r.near("... the speed is kept", Math.hypot(out.v[0], out.v[2]), 10, 1e-9);
  r.near("... the velocity turns with the body (v.x = v sin(wt), qy = sin(wt / 2))", Math.abs(out.v[0] - 10 * Math.sin(1)) + Math.abs(out.q[1] - Math.sin(0.5)), 0, 1e-9);
  r.near("the vertical velocity is followed for 0.25 s only", out.p[1], 1 + 0.5 * 0.25, 1e-9);
  r.eq("... and not handed on past it", out.v[1], 0);
  deadReckon({ ...arcCar, w: [0, 1e-9, 0] }, 1, out);
  r.near("a vanishing yaw rate is a straight line (no division by ~0)", out.p[2], 10, 1e-6);
  deadReckon({ ...arcCar, w: [0.3, -2.5, 0.2] }, 0.7, out);
  r.near("a large turn keeps a unit quaternion", Math.hypot(out.q[0], out.q[1], out.q[2], out.q[3]), 1, 1e-12);
  const snaps = [
    snap(10, [{}, { p: [0, 0, 0], v: [60, 0, 0] }]),
    snap(12, [{}, { p: [2, 0, 0], v: [60, 0, 0] }]),
    snap(14, [{}, { p: [4, 0, 0], v: [60, 0, 0] }]),
  ];
  r.ok("a tick between two snapshots interpolates", remotePoseAt(snaps, 1, 11, 15, out));
  r.near("interpolated position", out.p[0], 1, 1e-9);
  remotePoseAt(snaps, 1, 14, 15, out);
  r.near("on a snapshot: its position", out.p[0], 4, 1e-9);
  remotePoseAt(snaps, 1, 20, 15, out);
  r.near("past the newest: dead-reckoned at the velocity (6 ticks of 60 m/s = 6 m)", out.p[0], 4 + 6, 1e-9);
  remotePoseAt(snaps, 1, 100, 15, out);
  r.near("the horizon is capped (15 ticks of 60 m/s = 15 m)", out.p[0], 4 + 15, 1e-9);
  remotePoseAt(snaps, 1, 5, 15, out);
  r.near("before the first snapshot: reckoned back (at most the horizon)", out.p[0], 0 - 5, 1e-9);
  const jump = [snap(10, [{}, { p: [0, 0, 0] }]), snap(12, [{}, { p: [TELEPORT_DISTANCE + 10, 0, 0] }])];
  remotePoseAt(jump, 1, 11, 15, out);
  r.near("a respawn jump between snapshots is not blended", out.p[0], 0, 1e-9);
  const WR = CAR_FLAG_WRECKED;
  const respawn = [snap(10, [{}, { p: [0, 0, 0], f: WR }]), snap(12, [{}, { p: [9, 0, 0], f: 0 }])];
  remotePoseAt(respawn, 1, 11, 15, out);
  r.near("a respawn 9 m away is not blended (the wreck side)", out.p[0], 0, 1e-9);
  remotePoseAt(respawn, 1, 12, 15, out);
  r.near("... and the respawn side on the second snapshot", out.p[0], 9, 1e-9);
  const wrecked = [snap(10, [{}, { p: [0, 0, 0], f: WR }]), snap(12, [{}, { p: [4, 0, 0], f: WR }])];
  remotePoseAt(wrecked, 1, 11, 15, out);
  r.near("a wreck that still moves is blended", out.p[0], 2, 1e-9);
  const nine = [snap(10, [{}, { p: [0, 0, 0], f: 0 }]), snap(12, [{}, { p: [9, 0, 0], f: 0 }])];
  remotePoseAt(nine, 1, 11, 15, out);
  r.near("a normal car moving 9 m is blended", out.p[0], 4.5, 1e-9);
  r.ok("an unknown racer: false", !remotePoseAt(snaps, 5, 11, 15, out));
  r.ok("no snapshots: false", !remotePoseAt([], 1, 11, 15, out));

  const cd = [snap(0, [{}], { phase: "countdown", countdown: 3, raceTime: 0 }), snap(60, [{}], { phase: "countdown", countdown: 2, raceTime: 0 })];
  r.eq("a countdown tick is a countdown step", phaseAtTick(cd, 30), "countdown");
  r.eq("the tick the countdown has run out is racing (3 s = 180 ticks)", phaseAtTick(cd, 180), "racing");
  r.eq("one tick before it is still the countdown", phaseAtTick(cd, 179), "countdown");
  const rounded = [snap(0, [{}], { phase: "countdown", countdown: 0.083, raceTime: 0 })]; // 5 ticks = 0.08333, sent as 0.083
  r.eq("the wire rounding of the countdown does not move the end by a tick (4 ticks left)", phaseAtTick(rounded, 4), "countdown");
  r.eq("the wire rounding: tick 5 races", phaseAtTick(rounded, 5), "racing");
  r.eq("racing stays racing", phaseAtTick([snap(10, [{}])], 500), "racing");

  // the clock a racer is shown, at its input position
  const at = (list: typeof cd, t: number, max?: number): { phase: string; countdown: number; raceTime: number } =>
    clockAtTick(list, t, max)!;
  r.near("shown clock: the newest snapshot at or before the position, run forward (tick 90 = 1.5 s left)", at(cd, 90).countdown, 1.5, 1e-9);
  r.eq("shown clock: still the countdown just before its last tick", at([cd[0]!], 179.9, 600).phase, "countdown");
  r.eq("shown clock: GO at the first racing key (the tick phaseAtTick races on)", at([cd[0]!], 180, 600).phase, "racing");
  r.near("shown clock: the race time runs on from 0 after GO", at([cd[0]!], 186, 600).raceTime, 0.1, 1e-9);
  r.near("shown clock: racing runs forward", at([snap(10, [{}], { phase: "racing", countdown: 0, raceTime: 5 })], 40).raceTime, 5.5, 1e-9);
  r.near("shown clock: at most a second past the snapshot (a stalled link holds it)", at(cd, 60 + 600).countdown, 1, 1e-9);
  r.near("shown clock: finished stays", at([snap(10, [{}], { phase: "finished", countdown: 0, raceTime: 42 })], 40).raceTime, 42, 1e-9);
  r.near("shown clock: before the first snapshot it is that snapshot's", at([cd[1]!], 3).countdown, 2, 1e-9);
  r.ok("shown clock: no snapshots, none", clockAtTick([], 5) === null);
  r.eq("no snapshot: racing", phaseAtTick([], 5), "racing");

  const h = snap(20, [{}]);
  h.hazards = [{ id: 1, k: "oil", p: [0, 0, 0], yaw: 0, ttl: 10, ag: 1 }];
  const hz = hazardsAtTick([h], 26);
  r.eq("hazards come with the age to add", [hz.list.length, Math.round(hz.dtS * 600) / 600], [1, 0.1]);
}

function protocolChecks(r: UnitRecorder): void {
  r.eq("protocol version is 14", PROTOCOL_VERSION, 14);
  const input: InputState = { steer: -0.5, throttle: 1, brake: 0.25, drift: true, useItem: false, useSecondary: true, useFront: true, lookBack: false, reset: true };
  const back = decodeApplied(encodeApplied(input));
  r.eq("an applied input survives the compact form (to 1/100)", JSON.stringify(back, Object.keys(back).sort()), JSON.stringify(input, Object.keys(input).sort()));
  r.eq("compact form: steer, throttle, brake in hundredths and the bits", encodeApplied(input), [-50, 100, 25, 1 | 8 | 16 | 32]);
  r.eq("neutral encodes to zeros", encodeApplied(NEUTRAL_INPUT), [0, 0, 0, 0]);
  const rounded = roundDeep({ a: 1.23456789, b: [0.1234567891, { c: 2 }], d: "x", e: null, f: true }, 6);
  r.eq("roundDeep rounds every number to 6 decimals", rounded, { a: 1.234568, b: [0.123457, { c: 2 }], d: "x", e: null, f: true });
  const me = {
    s: carState(1),
    in: toNetInput(5, input),
    rm: { next: 0, armed: true, missed: false, lap: 0, p: 0, lapTimes: [], lapStart: 0, finishTime: null, finishPosition: 0, wrongTimer: 0, wrongWay: false, px: 0, py: 0, pz: 0, splits: [], bestSplits: null, bestLapTime: null, event: null, serial: 0 },
  };
  r.ok("a well-formed me passes", isNetMe(me));
  r.ok("a me without a state fails", !isNetMe({ ...me, s: undefined }));
  r.ok("a me with a short position fails", !isNetMe({ ...me, s: { ...me.s, pos: [1, 2] } }));
  r.ok("a me with NaN fails", !isNetMe({ ...me, s: { ...me.s, pos: [1, NaN, 3] } }));
  r.ok("a me without the applied input fails", !isNetMe({ ...me, in: undefined }));
  r.ok("null fails", !isNetMe(null));
}


/** v21 WP2: continuous near cars, history-delta steering (nearDelta / applyNearDelta / NearHistory / steerNear). */
function continuousChecks(r: UnitRecorder): void {
  const dt = 1 / 60;
  const pose = (p: number[], q: number[], v: number[], w: number[]): number[] => [...p, ...q, ...v, ...w];
  const wireOf = (a: number[]): Pick<NetCar, "p" | "q" | "v" | "w"> => ({
    p: [a[0]!, a[1]!, a[2]!],
    q: [a[3]!, a[4]!, a[5]!, a[6]!],
    v: [a[7]!, a[8]!, a[9]!],
    w: [a[10]!, a[11]!, a[12]!],
  });
  const base = pose([10, 0.5, -4], [0, Math.sin(0.3), 0, Math.cos(0.3)], [3, 0, 20], [0, 0.4, 0]);
  const d = newNearDelta();
  r.ok("no error: finite", nearDelta(wireOf(base), base, 0, d));
  const cur = Float64Array.from(base);
  applyNearDelta(cur, 0, d, 12, dt);
  r.near("zero error: no change", Math.max(...cur.map((x, i) => Math.abs(x - base[i]!))), 0, 1e-12);
  r.near("... and its position error is 0", d.posErr, 0, 1e-12);

  // a pure position error is transported (no velocity error: the same offset at every later tick)
  const w1 = pose([10.5, 0.5, -4.2], base.slice(3, 7), base.slice(7, 10), base.slice(10, 13));
  nearDelta(wireOf(w1), base, 0, d);
  r.near("position error length", d.posErr, Math.hypot(0.5, 0.2), 1e-12);
  const c1 = Float64Array.from(base);
  applyNearDelta(c1, 0, d, 20, dt);
  r.eq("a pure position error is added as it is, at any n", [c1[0], c1[1], c1[2]].map((x) => Math.round(x! * 1e9) / 1e9), [10.5, 0.5, -4.2]);
  r.eq("... the velocities stay", [c1[7], c1[8], c1[9], c1[10], c1[11], c1[12]], [3, 0, 20, 0, 0.4, 0]);

  // a velocity error grows by n * dt
  const w2 = pose([10, 0.5, -4], base.slice(3, 7), [3, 0, 21], base.slice(10, 13));
  nearDelta(wireOf(w2), base, 0, d);
  const c2 = Float64Array.from(base);
  applyNearDelta(c2, 0, d, 30, dt);
  r.near("a velocity error moves the position by error * n * dt", c2[2]! - base[2]!, 1 * 30 * dt, 1e-12);
  r.near("... and the velocity by the error", c2[9]! - base[9]!, 1, 1e-12);
  const c2b = Float64Array.from(base);
  applyNearDelta(c2b, 0, d, 0, dt);
  r.near("... at n = 0 the position is untouched", c2b[2]! - base[2]!, 0, 1e-12);

  // the yaw rate error is added; roll / pitch rates stay the car's own
  const w3 = pose([10, 0.5, -4], base.slice(3, 7), base.slice(7, 10), [0.1, 0.5, 0]);
  nearDelta(wireOf(w3), base, 0, d);
  const c3 = Float64Array.from(base);
  applyNearDelta(c3, 0, d, 5, dt);
  r.eq("a yaw rate error is added, a roll rate error is not", [c3[10]!.toFixed(9), c3[11]!.toFixed(9)], ["0.000000000", "0.500000000"]);

  // vertical errors are not carried (the car's ground contact decides height and tilt) but are reported
  const w5 = pose([10, 0.9, -4], base.slice(3, 7), [3, 2, 20], base.slice(10, 13));
  nearDelta(wireOf(w5), base, 0, d);
  r.eq("a vertical position / velocity error is reported and not carried", [d.vert.toFixed(3), d.vertV.toFixed(3), d.ePos[1], d.eVel[1]], ["0.400", "2.000", 0, 0]);
  const w6 = pose([10, 0.5, -4], [Math.sin(0.15), Math.sin(0.3), 0, Math.cos(0.3)], base.slice(7, 10), base.slice(10, 13));
  nearDelta(wireOf(w6), base, 0, d);
  r.ok("a roll error is reported as tilt and not carried", d.tilt > 0.25 && d.tilt < 0.35 && d.dq[0] === 0 && d.dq[2] === 0, String(d.tilt));

  // a rotation error composes (dq * rot reaches the wire's rotation) and stays normalised
  const yaw = (a: number): number[] => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
  const w4 = pose([10, 0.5, -4], yaw(0.9), base.slice(7, 10), base.slice(10, 13));
  const h4 = pose([10, 0.5, -4], yaw(0.6), base.slice(7, 10), base.slice(10, 13));
  nearDelta(wireOf(w4), h4, 0, d);
  const c4 = Float64Array.from(h4);
  applyNearDelta(c4, 0, d, 7, dt);
  r.near("a rotation error brings the local rotation to the wire's", Math.hypot(c4[3]! - w4[3]!, c4[4]! - w4[4]!, c4[5]! - w4[5]!, c4[6]! - w4[6]!), 0, 1e-12);
  const c4b = Float64Array.from(pose([0, 0, 0], yaw(1.5), [0, 0, 0], [0, 0, 0]));
  applyNearDelta(c4b, 0, d, 7, dt);
  r.near("... on a different rotation it composes (0.3 more yaw: 1.8)", 2 * Math.atan2(c4b[4]!, c4b[6]!), 1.8, 1e-9);
  r.near("... and stays normalised", Math.hypot(c4b[3]!, c4b[4]!, c4b[5]!, c4b[6]!), 1, 1e-12);
  // the shortest way: the wire's quaternion with the opposite sign is the same rotation
  nearDelta(wireOf(pose([10, 0.5, -4], h4.slice(3, 7).map((x) => -x), base.slice(7, 10), base.slice(10, 13))), h4, 0, d);
  r.near("an opposite-sign quaternion of the same rotation is no error", Math.abs(d.dq[3]), 1, 1e-12);
  r.ok("not finite is reported", !nearDelta({ ...wireOf(base), p: [Number.NaN, 0, 0] }, base, 0, d));
  r.ok("a zero quaternion is reported", !nearDelta({ ...wireOf(base), q: [0, 0, 0, 0] }, base, 0, d));

  // the history: a state per tick, shifted after S, so the same snapshot again gives no error
  const hist = new NearHistory();
  const truth = (t: number): number[] => pose([t * 0.5, 0.5, 0], [0, 0, 0, 1], [30, 0, 0], [0, 0, 0]); // 30 m/s
  const local = (t: number): number[] => pose([t * 0.5 + 0.8, 0.5, 0], [0, 0, 0, 1], [30, 0, 0], [0, 0, 0]); // 0.8 m ahead
  for (let t = 100; t <= 112; t++) hist.record(t, local(t), 0, 0);
  r.ok("history: kept ticks are found", hist.has(100) && hist.has(112) && !hist.has(113) && !hist.has(99));
  const out = new Float64Array(POSE_VEL);
  hist.record(113, local(113), 0, NEAR_FLAG_DRIFTING);
  r.eq("history: flags are stored per tick", [hist.read(113, out), hist.read(112, out), hist.read(500, out)], [NEAR_FLAG_DRIFTING, 0, -1]);
  hist.record(104 + 128, local(104), 0, 0);
  r.ok("history: bounded (an old tick is overwritten by the ring)", !hist.has(104));
  const hist2 = new NearHistory();
  for (let t = 100; t <= 112; t++) hist2.record(t, local(t), 0, 0);
  const body = Float64Array.from(local(112));
  const scratch = new Float64Array(POSE_VEL);
  const delta = newNearDelta();
  const res = steerNear(hist2, wireOf(truth(104)), 104, 112, dt, 3, body, scratch, delta);
  r.eq("steerNear applies a small error", res, "applied");
  r.near("... the body's error against the truth at its tick is gone", body[0]! - truth(112)[0]!, 0, 1e-9);
  hist2.read(108, out);
  r.near("... every entry after S moved the same way", out[0]! - truth(108)[0]!, 0, 1e-9);
  hist2.read(104, out);
  r.near("... S itself is not touched", out[0]! - local(104)[0]!, 0, 1e-12);
  const again = steerNear(hist2, wireOf(truth(108)), 108, 112, dt, 3, Float64Array.from(body), scratch, delta);
  r.eq("a second snapshot of the same truth is steered", again, "applied");
  r.near("... and finds no error (the first one was not counted twice)", delta.posErr, 0, 1e-9);
  r.eq("an error over the re-seed distance asks for a re-seed", steerNear(hist2, wireOf(pose([500, 0.5, 0], [0, 0, 0, 1], [30, 0, 0], [0, 0, 0])), 108, 112, dt, 3, Float64Array.from(body), scratch, delta), "reseed");
  r.eq("... so does a velocity error whose carried move is over it (a car that crashed locally)", steerNear(hist2, wireOf(pose([truth(108)[0]!, 0.5, 0], [0, 0, 0, 1], [30, 0, 80], [0, 0, 0])), 108, 112, dt, 3, Float64Array.from(body), scratch, delta), "reseed");
  r.eq("... but a small velocity error is carried", steerNear(hist2, wireOf(pose([truth(108)[0]!, 0.5, 0], [0, 0, 0, 1], [30, 0, 1], [0, 0, 0])), 108, 112, dt, 3, Float64Array.from(body), scratch, delta), "applied");
  r.eq("... so does a wire state that is not finite", steerNear(hist2, { ...wireOf(base), v: [Number.NaN, 0, 0] }, 108, 112, dt, 3, Float64Array.from(body), scratch, delta), "reseed");
  r.eq("a vertical error over the limit asks for a re-seed (a car in the air)", steerNear(hist2, wireOf(pose([truth(108)[0]!, 2.5, 0], [0, 0, 0, 1], [30, 0, 0], [0, 0, 0])), 108, 112, dt, 3, Float64Array.from(body), scratch, delta), "reseed");
  r.eq("no history for S (the car entered later): nothing", steerNear(hist2, wireOf(truth(90)), 90, 112, dt, 3, Float64Array.from(body), scratch, delta), "none");

  r.eq(
    "flags: drifting / boosting disagreement",
    [
      nearFlagsDiffer(0, 0),
      nearFlagsDiffer(CAR_FLAG_DRIFTING, NEAR_FLAG_DRIFTING),
      nearFlagsDiffer(CAR_FLAG_BOOSTING | CAR_FLAG_DRIFTING, NEAR_FLAG_BOOSTING | NEAR_FLAG_DRIFTING),
      nearFlagsDiffer(CAR_FLAG_DRIFTING, 0),
      nearFlagsDiffer(0, NEAR_FLAG_BOOSTING),
      nearFlagsDiffer(CAR_FLAG_WRECKED | 4, 0),
    ],
    [false, false, false, true, true, false],
  );
  r.eq(
    "contact risk: within the distance, closing fast, far and closing slowly, near but parting, same spot",
    [
      nearContactRisk(4, 0, 0, 0, 5.5, 0.3),
      nearContactRisk(10, 0, -20, 0, 5.5, 0.3),
      nearContactRisk(10, 0, -5, 0, 5.5, 0.3),
      nearContactRisk(7, 0, 20, 0, 5.5, 0.3),
      nearContactRisk(0, 0, 0, 0, 5.5, 0.3),
    ],
    [true, true, false, false, true],
  );
}

function nearChecks(r: UnitRecorder): void {
  const cfg = { ...defaultNearConfig(), count: 3, enterM: 60, leaveM: 75, swapM: 15 };
  const cand = (index: number, dist: number, eligible = true): NearCandidate => ({ index, dist, eligible });
  r.eq("the nearest cars within the enter radius are chosen", selectNear([cand(1, 10), cand(2, 30), cand(3, 50), cand(4, 55), cand(5, 59)], [], cfg), [1, 2, 3]);
  r.eq("a car outside the enter radius does not enter", selectNear([cand(1, 61), cand(2, 80)], [], cfg), []);
  r.eq("a car already in stays until the leave radius", selectNear([cand(1, 70)], [1], cfg), [1]);
  r.eq("... and goes beyond it", selectNear([cand(1, 76)], [1], cfg), []);
  r.eq("a car in keeps its place over a slightly nearer newcomer when the tier is full", selectNear([cand(1, 55), cand(2, 56), cand(3, 57), cand(4, 50)], [1, 2, 3], cfg), [1, 2, 3]);
  r.eq("... but a newcomer much nearer takes the farthest one's place (a car about to touch)", selectNear([cand(1, 55), cand(2, 56), cand(3, 57), cand(4, 5)], [1, 2, 3], cfg), [1, 2, 4]);
  // The two-wide start grid (flaky netsim `nearCars`): the neighbour beside (3.4 m) and two cars behind (7.9, 8.5 m) hold the three slots; the car
  // ahead (7.3 m) is the one the own car rear-ends a second after GO. As a kinematic proxy it cannot be pushed, the contact came out differently
  // from the server's and the own car took a 0.5-2 m correction in about a quarter of the runs.
  const grid = [cand(1, 3.4), cand(2, 7.9), cand(3, 8.5)];
  const carAhead = (dist: number, threat?: number): NearCandidate => ({ index: 4, dist, eligible: true, ...(threat === undefined ? {} : { threat }) });
  r.eq("grid: a car ahead that is closing in takes the slot of the car behind", selectNear([...grid, carAhead(7.3, 6.1)], [1, 2, 3], cfg), [1, 2, 4]);
  r.eq("grid: ... and so does a car ahead that is only a little nearer than the farthest member by threat", selectNear([...grid, carAhead(7.3, 5.9)], [1, 2, 3], cfg), [1, 2, 4]);
  r.eq("grid: the car ahead is not yet more threatening by the margin: nobody swaps (no flapping between equals)", selectNear([...grid, carAhead(7.3)], [1, 2, 3], cfg), [1, 2, 3]);
  r.eq("grid: a car beyond the contact reach does not displace members (the swapM rule alone)", selectNear([cand(1, 14), cand(2, 15), cand(3, 16), carAhead(13)], [1, 2, 3], { ...cfg, contactReachM: 12 }), [1, 2, 3]);
  r.eq("grid: the swap never takes out a member that threatens more than the newcomer", selectNear([cand(1, 3.4, true), cand(2, 4.4), cand(3, 5.4), carAhead(7.3, 6.1)], [1, 2, 3], cfg), [1, 2, 3]);
  r.eq("a free slot goes to the nearest newcomer", selectNear([cand(1, 55), cand(2, 56), cand(3, 45), cand(4, 20)], [1, 2], cfg), [1, 2, 4]);
  r.eq("a wrecked / finished / retired car (not eligible) is never in", selectNear([cand(1, 5, false), cand(2, 10)], [1], cfg), [2]);
  r.eq("count 0: nobody", selectNear([cand(1, 5)], [], { ...cfg, count: 0 }), []);
  // Flapping (contact swap): two cars racing nose to tail whose threat alternates by +-3 m per tick (cars 3 and 4), the other two
  // members are a real threat. Counted: enters + leaves over 120 ticks. Without the dwell the slot changes hands every tick.
  const churn = (dwell: number, jitter: (t: number, k: number) => number): number => {
    const clock = new NearTierClock();
    let cur = [1, 2, 3];
    let changes = 0;
    for (let t = 0; t < 120; t++) {
      const list: NearCandidate[] = [
        { index: 1, dist: 6, eligible: true, threat: 1, since: clock.since(1, t) },
        { index: 2, dist: 7, eligible: true, threat: 1.5, since: clock.since(2, t) },
        { index: 3, dist: 9, eligible: true, threat: 9 + jitter(t, 3), since: clock.since(3, t) },
        { index: 4, dist: 9, eligible: true, threat: 9 + jitter(t, 4), since: clock.since(4, t) },
      ];
      const next = selectNear(list, cur, { ...cfg, contactDwellTicks: dwell });
      for (const j of [1, 2, 3, 4]) if (cur.includes(j) !== next.includes(j)) {
        changes++;
        clock.change(j, t);
      }
      cur = next;
    }
    return changes;
  };
  const alt = (t: number, k: number): number => (((t + k) & 1) === 0 ? 3 : -3);
  let lcg = 12345;
  const noise = (t: number, k: number): number => {
    lcg = (Math.imul(lcg, 1664525) + 1013904223 + t * 7 + k) >>> 0;
    return (lcg / 4294967296) * 6 - 3;
  };
  const altNoDwell = churn(0, alt);
  const altDwell = churn(cfg.contactDwellTicks, alt);
  lcg = 12345;
  const noiseNoDwell = churn(0, noise);
  lcg = 12345;
  const noiseDwell = churn(cfg.contactDwellTicks, noise);
  r.ok(`flapping: without a dwell the alternating pair trades the slot every tick (${altNoDwell} changes in 120 ticks)`, altNoDwell >= 100);
  r.ok(`flapping: with the dwell the changes are at most one swap per ${cfg.contactDwellTicks} ticks (${altDwell} changes; noisy threats ${noiseNoDwell} -> ${noiseDwell})`, altDwell <= 2 * (120 / cfg.contactDwellTicks + 1) && noiseDwell <= 2 * (120 / cfg.contactDwellTicks + 1));
  r.eq("a car that has just left the tier cannot swap back in at once, one that waited the dwell can", [
    selectNear([cand(1, 3), cand(2, 4), cand(3, 5), { index: 4, dist: 3, eligible: true, threat: 0, since: 5 }], [1, 2, 3], { ...cfg, contactDwellTicks: 30 }).includes(4),
    selectNear([cand(1, 3), cand(2, 4), cand(3, 5), { index: 4, dist: 3, eligible: true, threat: 0, since: 40 }], [1, 2, 3], { ...cfg, contactDwellTicks: 30 }).includes(4),
  ], [false, true]);
  r.eq("count 1 on a phone", selectNear([cand(1, 20), cand(2, 10)], [], { ...cfg, count: 1 }), [2]);

  const inp = nearInput([-50, 100, 25, 1 | 4 | 8 | 16 | 32], { ...NEUTRAL_INPUT });
  r.eq("the repeated input: steer / pedals decoded, buttons kept, reset dropped", [inp.steer, inp.throttle, inp.brake, inp.drift, inp.useItem, inp.useSecondary, inp.useFront, inp.reset], [-0.5, 1, 0.25, true, true, true, true, false]);
  r.eq("no applied input: neutral", JSON.stringify(nearInput(undefined, { ...NEUTRAL_INPUT, throttle: 1 })), JSON.stringify(NEUTRAL_INPUT));
  r.ok("a respawn is a jump", jumped({ p: [0, 0, 0] }, { p: [100, 0, 0] }, 12));
  r.ok("driving is not", !jumped({ p: [0, 0, 0] }, { p: [1, 0, 0] }, 12));

  // carStateFromNet: the wire state decides the pose, velocities, flags, health, loadout; the template keeps its timers
  const net = snap(10, [{ p: [3, 0.5, 7], q: [0, 0, 0, 1], v: [1, 0, 20], w: [0, 0.2, 0], st: 0.3, f: 0, hp: 77, dm: [0, 5, 0, 0, 0, 0, 9], ld: ["missile", 2, null, 0, null, 0] as NetCar["ld"] }]).cars[0]!;
  const tmpl = carState(0, { gearbox: { gear: 4, rpm: 5000, shift: 0 } as unknown as CarState["gearbox"], hitCount: 6 });
  tmpl.vehicle.driftBlend = 0.9;
  tmpl.vehicle.prevLen = [0.31, 0.32, 0.33, 0.34];
  const st = carStateFromNet(net, tmpl, 0.6);
  r.eq("pose and velocities come from the wire", [st.pos, st.rot, st.linVel, st.angVel, st.prevVel], [[3, 0.5, 7], [0, 0, 0, 1], [1, 0, 20], [0, 0.2, 0], [1, 0, 20]]);
  r.eq("steer, health and part damage come from the wire", [st.vehicle.steer, st.hp.health, st.hp.parts], [0.3, 77, [0, 5, 0, 0, 0, 0, 9]]);
  r.eq("the loadout is decoded", [st.loadout.roof?.id, st.loadout.roof?.charges], ["missile", 2]);
  r.eq("the template's gearbox, hit count and suspension memory carry over", [st.gearbox, st.hitCount, st.vehicle.prevLen], [tmpl.gearbox, 6, [0.31, 0.32, 0.33, 0.34]]);
  r.ok("the result does not alias the template", st.vehicle !== tmpl.vehicle && st.hp !== tmpl.hp && st.vehicle.prevLen !== tmpl.vehicle.prevLen && st.hp.parts !== tmpl.hp.parts);
  r.eq("idle car: no drift, no boost", [st.vehicle.driftPhase, st.vehicle.drifting, st.vehicle.boostTimeLeft], [DRIFT_IDLE, false, 0]);
  const drifting = carStateFromNet({ ...net, f: CAR_FLAG_DRIFTING, v: [-4, 0, 20] }, tmpl, 0.6);
  r.eq("a car that starts to slide (no earlier state: we thought it did not) enters a powerslide", [drifting.vehicle.driftPhase, drifting.vehicle.drifting, drifting.vehicle.driftBlend], [DRIFT_ENTERING, true, 1]);
  const held = carStateFromNet({ ...net, f: CAR_FLAG_DRIFTING, v: [-4, 0, 20] }, tmpl, 0.6, { f: CAR_FLAG_DRIFTING });
  r.eq("... one that has been sliding since the last state is in a held powerslide", [held.vehicle.driftPhase, held.vehicle.driftBlend], [DRIFT_HOLDING, 1]);
  const stopped = carStateFromNet(net, tmpl, 0.6, { f: CAR_FLAG_DRIFTING });
  r.eq("... one that stopped sliding since the last state starts the exit", [stopped.vehicle.driftPhase, stopped.vehicle.exitReleased], [DRIFT_EXITING, true]);
  const idle = carStateFromNet(net, { ...tmpl, vehicle: { ...tmpl.vehicle, driftPhase: DRIFT_HOLDING, drifting: true, driftBlend: 1 } }, 0.6, { f: 0 });
  r.eq("... one that has not slid for a while, though we thought it did, is idle", [idle.vehicle.driftPhase, idle.vehicle.driftBlend], [DRIFT_IDLE, 0]);
  r.eq("... on the side it moves away from (moving left of the nose: nose right of the travel)", drifting.vehicle.driftSide, 1);
  const right = carStateFromNet({ ...net, f: CAR_FLAG_DRIFTING, v: [4, 0, 20] }, tmpl, 0.6);
  r.eq("... and the other side", right.vehicle.driftSide, -1);
  const exiting = carStateFromNet(net, { ...tmpl, vehicle: { ...tmpl.vehicle, driftPhase: DRIFT_HOLDING, drifting: true, driftSide: 1 } }, 0.6);
  r.eq("we think it slides, the server says not: exiting", [exiting.vehicle.driftPhase, exiting.vehicle.drifting], [DRIFT_EXITING, false]);
  const keep = carStateFromNet({ ...net, f: CAR_FLAG_DRIFTING }, { ...tmpl, vehicle: { ...tmpl.vehicle, driftPhase: DRIFT_HOLDING, driftSide: -1, driftPhaseTime: 1.5, drifting: true } }, 0.6);
  r.eq("a drift we already model is kept (side, timers)", [keep.vehicle.driftSide, keep.vehicle.driftPhaseTime], [-1, 1.5]);
  const boost = carStateFromNet({ ...net, f: CAR_FLAG_BOOSTING }, tmpl, 0.6);
  r.eq("a boosting car has the assumed boost left", boost.vehicle.boostTimeLeft, 0.6);
  const boost2 = carStateFromNet({ ...net, f: CAR_FLAG_BOOSTING }, { ...tmpl, vehicle: { ...tmpl.vehicle, boostTimeLeft: 1.4 } }, 0.6);
  r.eq("... or what the template knew, if more", boost2.vehicle.boostTimeLeft, 1.4);
  const wrecked = carStateFromNet({ ...net, f: CAR_FLAG_WRECKED }, tmpl, 0.6);
  r.ok("the wrecked flag is carried", wrecked.hp.wrecked);
  r.near("an unnormalised wire quaternion is normalised", Math.hypot(...carStateFromNet({ ...net, q: [0, 0.2, 0, 0.2] }, tmpl, 0.6).rot), 1, 1e-12);

  continuousChecks(r);

  // replayAt: a replay from a stored state although nothing differs (the near cars re-run with the own car)
  const p = recorded(10, 30);
  r.eq("matching state", p.decide(20, carState(2.0)).kind, "match");
  const j = p.replayAt(20, "near", true);
  r.eq("replayAt turns the match into a replay from that tick", j && j.kind === "replay" ? [j.from, j.to, j.hard, j.reason] : null, [20, 40, false, "near"]);
  r.eq("the take-back: the match is not counted", [p.stats.matches, p.stats.replays], [0, 1]);
  r.eq("no stored state: no replay", p.replayAt(3, "near"), null);

  // an incoming missile is drawn on along its path, up to the car and not past it
  const out: [number, number, number] = [0, 0, 0];
  incomingMissileAdvance([0, 0, 0], [0, 0, 50], [0, 0, 100], 0.2, out);
  r.eq("a missile heading for the car moves on by speed x lead", out, [0, 0, 10]);
  incomingMissileAdvance([0, 0, 0], [0, 0, 50], [0, 0, 6], 0.2, out);
  r.eq("... but never past the car (half a car short of it)", out, [0, 0, 4.5]);
  incomingMissileAdvance([0, 0, 0], [0, 0, 50], [30, 0, 0], 0.2, out);
  r.eq("a missile not heading for the car stays where it is", out, [0, 0, 0]);
  incomingMissileAdvance([0, 0, 0], [0, 0, 50], [0, 0, 0.5], 0.2, out);
  r.eq("a missile that is on the car does not move", out, [0, 0, 0]);
  r.eq("near cars by device: desktop all, tablet 2, phone 1", [nearCarLimit("desktop", 3), nearCarLimit("tablet", 3), nearCarLimit("phone", 3)], [3, 2, 1]);
  r.eq("... never more than the tuning count", [nearCarLimit("tablet", 1), nearCarLimit("phone", 0)], [1, 0]);
  r.near("tuning: the leave radius is wider than the enter radius", Math.sign(TUNING.net.prediction.near.leaveM - TUNING.net.prediction.near.enterM), 1);
}

function wp5Checks(r: UnitRecorder): void {
  // the gatling's rounds and heat are the server's: not compared (a predicted tick fires nothing), the rest of the item still is
  const gat = (charges: number, heat: number, extra: Record<string, number> = {}): CarState =>
    carState(0, {
      loadout: {
        roof: { id: "gatling", charges, heat, hp: 0, ttl: 0, cooldown: 0, ...extra },
        front: null,
        rear: null,
      },
    });
  r.eq("a gatling with other rounds and heat is the same state", stateMismatch(gat(80, 0), gat(52, 0.4)), null);
  r.eq(
    "... but its cooldown still counts",
    stateMismatch(gat(80, 0), gat(52, 0.4, { cooldown: 1 })),
    "loadout.roof.cooldown",
  );
  const mis = (id: "missile" | "darts"): CarState =>
    carState(0, {
      loadout: {
        roof: { id, charges: id === "darts" ? 3 : 1, heat: 0, hp: 0, ttl: 0, cooldown: 0 },
        front: null,
        rear: null,
      },
    });
  r.eq(
    "another item's charges are compared",
    stateMismatch(
      mis("darts"),
      carState(0, { loadout: { roof: { ...mis("darts").loadout.roof!, charges: 2 }, front: null, rear: null } }),
    ),
    "loadout.roof.charges",
  );
  r.ok("a gatling against a missile differs", stateMismatch(gat(80, 0), mis("missile")) !== null);
  r.ok("a gatling that ran out (the roof cleared) differs", stateMismatch(gat(1, 0), carState(0)) !== null);

  // the first input key a message sent now can still reach the server for
  const T = 60;
  r.eq("no latency: the server's tick itself", firstReachableKey(100, 0, T), 100);
  r.eq("80 ms RTT = 2.4 ticks one way, rounded up", firstReachableKey(100, 80, T), 103);
  r.eq("a fractional server tick rounds up", firstReachableKey(100.2, 20, T), 101);
  // normal driving samples `lead` = ceil(half RTT) + margin ahead of the server tick: never below that bound
  for (const rtt of [20, 80, 150]) {
    const lead = Math.ceil(((rtt / 2) * T) / 1000) + 2 + TUNING.net.prediction.leadMarginBonus;
    r.ok(
      `${rtt} ms RTT: the sampler's target is above the reachable bound`,
      Math.floor(100.7 + lead) >= firstReachableKey(100.7, rtt, T) + 2,
    );
  }

  // an "ahead" jump: the drawn car snaps beyond the threshold, blends below; other reasons never snap here
  const M = TUNING.net.prediction.aheadSnapM;
  r.ok("a small ahead jump blends", !aheadJumpSnaps("ahead", M * 0.9));
  r.ok("a big ahead jump snaps", aheadJumpSnaps("ahead", M * 1.1));
  r.ok("a big jump for another reason is left to the correction smoothing", !aheadJumpSnaps("pos", M * 5));
  r.ok("the ahead snap is under the teleport distance (else the correction would already snap)", M < TELEPORT_DISTANCE);

  // the decision for a server state past our newest tick: adopt it, replay nothing, blend (hard = false)
  const p = recorded(10, 10); // at key 20
  const d = p.decide(26, carState(2.6));
  r.eq(
    "a server state ahead of our newest tick: a replay of zero ticks",
    d.kind === "replay" ? [d.from, d.to, d.hard, d.reason] : null,
    [26, 26, false, "ahead"],
  );
  p.rebase(26, carState(2.6));
  r.eq("... and the history restarts at the server's tick", [p.nextKey, p.anchorTick], [26, 26]);

  // the ?netstats readout
  const s0: NetStatsSample = {
    atMs: 1000,
    replays: 10,
    hardReplays: 1,
    correctionCount: 4,
    lastCorrection: 0.02,
    replayMs: 20,
    lastReplayMs: 1.5,
    aheadSnaps: 0,
    nearSim: 2,
    nearSelected: 3,
    late: 5,
    repeated: 0,
  };
  const s1: NetStatsSample = {
    ...s0,
    atMs: 1250,
    replays: 12,
    correctionCount: 6,
    lastCorrection: 0.5,
    replayMs: 26,
    repeated: 18,
  };
  const rates = netStatsRates(s0, s1);
  r.near("corrections per second", rates.corrPerS, 8, 1e-9);
  r.near("replays per second", rates.replaysPerS, 8, 1e-9);
  r.eq("no previous sample: no rate", netStatsRates(null, s1), { corrPerS: 0, replaysPerS: 0 });
  const text = netStatsPredictionText(s0, s1);
  r.ok("the line names the corrections per second and the last size", text.includes("corr 8.0/s (last 50 cm)"));
  r.ok("... the replay cost (last and average)", text.includes("replay 1.5 ms (avg 2.2)"));
  r.ok(
    "... the near cars and the late / repeated inputs",
    text.includes("near 2/3") && text.includes("late 5 (repeated 18)"),
  );
  r.ok(
    "a small correction is shown in cm with a decimal",
    netStatsPredictionText(null, { ...s0, lastCorrection: 0.012 }).includes("last 1.2 cm"),
  );
}

/** v21 WP1: the input clock (net/inputClock.ts): the lead is held by time dilation, ticks per frame stay 0 / 1 / 2, no overshoot. */
function inputClockChecks(r: UnitRecorder): void {
  const C = TUNING.net.prediction.clock;
  r.near("rate at no error is 1", clockRate(0), 1, 1e-12);
  r.near("a big error is clamped to +maxDilation", clockRate(100), 1 + C.maxDilation, 1e-12);
  r.near("a big negative error is clamped to -maxDilation", clockRate(-100), 1 - C.maxDilation, 1e-12);
  r.ok("a small error is proportional", Math.abs(clockRate(0.2) - (1 + 0.2 * C.gain)) < 1e-12);
  r.near("position = newest key + the fraction", inputPosition(11, 0.25), 10.25, 1e-12);
  r.near("error = desired - position", clockError(12.5, 11, 0.25), 2.25, 1e-12);
  r.near("... less the ticks this frame will run", clockError(12.5, 11, 0.25, 1), 1.25, 1e-12);
  r.eq("a small error runs", clockMode(2, 1), "run");
  r.eq("a big error behind is a catch-up", clockMode(C.jumpTicks + 0.1, 1), "catchUp");
  r.eq("a stalled frame is a catch-up", clockMode(0, C.jumpTicks + 0.1), "catchUp");
  r.eq("a big error ahead holds", clockMode(-C.holdTicks - 0.1, 1), "hold");
  r.eq("a moderate error ahead only slows the clock", clockMode(-C.jumpTicks - 0.1, 1), "run");

  // the frame loop: server time advances one tick per frame (dt = 1/60 s), the lead steps at frame 30
  const simulate = (
    lead0: number,
    lead1: number,
    noise: number,
    frames: number,
  ): { errs: number[]; ticks: number[]; rates: number[] } => {
    let seed = 12345;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296 - 0.5;
    };
    const s: InputClockState = { next: 100, acc: 0.3 };
    const errs: number[] = [];
    const ticks: number[] = [];
    const rates: number[] = [];
    for (let f = 0; f < frames; f++) {
      const st = 100 - lead0 + 0.3 + f + rnd() * noise; // steady state at lead0: the projected error is 0 at frame 0
      const lead = f >= 30 ? lead1 : lead0;
      const desired = st + lead;
      const err = clockError(desired, s.next, s.acc, 1);
      errs.push(err);
      ticks.push(advanceInputClock(s, 1, desired));
      rates.push(clockRate(s.errS ?? 0));
    }
    return { errs, ticks, rates };
  };
  const steady = simulate(10, 10, 0, 120);
  r.ok("steady state: one tick every frame", steady.ticks.every((n) => n === 1), steady.ticks.slice(0, 8).join(","));
  r.ok("steady state: the error stays 0", steady.errs.every((e) => Math.abs(e) < 1e-9));
  for (const jump of [1, 2, 4.5]) {
    const m = simulate(10, 10 + jump, 0, 400);
    const e = m.errs;
    const settled = e.findIndex((x, i) => i >= 30 && Math.abs(x) < 0.05);
    const secs = (settled - 30) / 60;
    r.ok(`a lead step of +${jump} ticks is absorbed (error < 0.05 tick)`, settled > 0, `${secs.toFixed(2)} s`);
    // limited by the dilation: `jump` ticks at maxDilation per frame, plus the tail of the proportional part
    r.ok(`+${jump}: absorbed within the rate limit's time + 4 s`, secs <= jump / C.maxDilation / 60 + 4, secs.toFixed(2));
    r.ok(`+${jump}: no overshoot (error never below -0.05 tick)`, e.slice(30).every((x) => x > -0.05), String(Math.min(...e.slice(30))));
    r.ok(`+${jump}: ticks per frame stay 0 / 1 / 2`, m.ticks.every((n) => n >= 0 && n <= 2));
    r.ok(`+${jump}: the clock never runs more than maxDilation off`, m.rates.every((x) => Math.abs(x - 1) <= C.maxDilation + 1e-12));
    r.ok(`+${jump}: no two double-tick frames in a row`, !m.ticks.some((n, i) => n === 2 && m.ticks[i + 1] === 2));
  }
  const one = simulate(10, 11, 0, 200);
  const t1 = one.errs.findIndex((x, i) => i >= 30 && Math.abs(x) < 0.1);
  r.ok("a 1-tick lead step is absorbed to 0.1 tick in under 3 s", t1 > 0 && (t1 - 30) / 60 < 3, `${((t1 - 30) / 60).toFixed(2)} s`);
  const down = simulate(12, 10, 0, 600);
  r.ok("a lead decay of 2 ticks: no overshoot, ends at 0", down.errs.slice(30).every((x) => x < 0.05) && Math.abs(down.errs[599]!) < 0.05);
  r.ok("a lead decay: ticks per frame stay 0 / 1 / 2", down.ticks.every((n) => n >= 0 && n <= 2));
  // noise on the server time estimate (+-0.2 tick): the cadence stays 0 / 1 / 2
  const noisy = simulate(10, 10, 0.4, 600);
  r.ok("a noisy server clock: ticks per frame stay 0 / 1 / 2", noisy.ticks.every((n) => n >= 0 && n <= 2));
  const dev = noisy.rates.map((x) => Math.abs(x - 1));
  r.ok("a noisy server clock: the rate does not follow the noise (< 0.3% off)", dev.every((x) => x < 0.003), String(Math.max(...dev)));
  r.ok("a noisy server clock: the error stays within the noise", noisy.errs.every((x) => Math.abs(x) < 0.5), String(Math.max(...noisy.errs.map(Math.abs))));
  // a two-vsync frame takes 2 ticks
  const s2: InputClockState = { next: 100, acc: 0.5 };
  r.eq("a two-frame dt advances two ticks at no error", advanceInputClock(s2, 2, 100 - 1 + 0.5 + 2), 2);
}

/** A client whose race has ended is answered with tick 0; its clock must run on, not rewind behind the results. */
async function pongAfterRaceChecks(r: UnitRecorder): Promise<void> {
  let now = 1_000_000;
  let recv: (t: string) => void = () => {};
  let open: () => void = () => {};
  const net = new NetClient({
    now: () => now,
    inputSource: () => ({ ...NEUTRAL_INPUT }),
    createTransport: () => ({
      send: () => {},
      close: () => {},
      onMessage: (cb) => (recv = cb),
      onOpen: (cb) => (open = cb),
      onClose: () => {},
    }),
  });
  const msg = (m: object): void => recv(JSON.stringify(m));
  const connected = net.connect("x", "n");
  open();
  msg({ type: "welcome", playerId: 1 });
  msg({ type: "lobby", players: [], hostId: 1, mapId: "test-oval", laps: 1, phase: "race" });
  await connected;
  const racer = { index: 0, playerId: 1, name: "n", carClass: "striker", color: [0.1, 0.1, 0.1] };
  msg({ type: "raceStart", mapId: "test-oval", laps: 1, startTick: 0, gridSeed: 1, racers: [racer] });
  let tick = 0;
  const frame = (racing: boolean): void => {
    now += 1000 / 60;
    if (racing) {
      tick++;
      if (tick % 2 === 0) {
        const clock = { phase: "racing", countdown: 0, raceTime: tick / 60 };
        const lists = { cars: [], racers: [], pickups: [], projectiles: [], hazards: [], holes: [], events: [] };
        msg({ type: "snapshot", tick, ack: { lastInputTick: 0, late: 0 }, clock, ...lists });
      }
    }
    net.serverTick();
  };
  const pong = (at: number): void => msg({ type: "pong", t: now - 40, tick: at });
  for (let f = 1; f <= 600; f++) {
    frame(true);
    if (f % 30 === 0) pong(tick);
  }
  const atEnd = net.serverTick();
  let lowest = Infinity;
  let previous = atEnd;
  for (let f = 1; f <= 390; f++) {
    frame(false);
    if (f % 30 === 0) pong(0);
    const t = net.serverTick();
    lowest = Math.min(lowest, t - previous);
    previous = t;
  }
  r.ok("the estimate never goes back after the race's end", lowest >= 0, `smallest step ${lowest}`);
  r.ok("... and runs on by the local clock", Math.abs(previous - atEnd - 390) < 10, `+${previous - atEnd} ticks`);
  net.leave();
}

export function predictionSuites(): UnitSuite[] {
  return [
    { name: "unit: net clock after the race (a tick 0 pong only measures the RTT)", run: pongAfterRaceChecks },
    { name: "unit: near cars (tier selection, repeated input, state from the wire, missile lead)", run: nearChecks },
    { name: "unit: prediction render correction (decay, snap, stacking, rotation)", run: smoothingChecks },
    { name: "unit: prediction state comparison tolerances", run: stateCompareChecks },
    { name: "unit: prediction reconciliation (history, match / replay / hard / stale)", run: reconcileChecks },
    { name: "unit: prediction world (dead reckoning, remote poses, phase, hazards)", run: worldChecks },
    { name: "unit: protocol v9 (applied input, me, rounding)", run: protocolChecks },
    { name: "unit: input clock (v21 WP1: fixed-step ticks, the lead held by time dilation)", run: inputClockChecks },
    { name: "unit: prediction WP5 (gatling ammo, late-key bound, ahead snap, netstats line)", run: wp5Checks },
  ];
}
