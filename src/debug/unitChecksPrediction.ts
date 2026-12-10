// Unit suites for own-car prediction, WP2 (docs/PLAN-v20-netcode-prediction.md): the render correction maths, the
// reconciliation bookkeeping (net/Prediction.ts), the remote proxies / phase helpers (net/predictionWorld.ts) and the
// protocol v9 helpers. Pure logic: no physics.
import { TUNING } from "../config/tuning";
import {
  applyCorrection,
  clearCorrection,
  correctionAngle,
  correctionBetween,
  correctionSize,
  decayCorrection,
  isClear,
  newCorrection,
} from "../net/correctionSmoothing";
import { TELEPORT_DISTANCE } from "../net/Interpolator";
import { Prediction, defaultPredictionConfig, stateMismatch } from "../net/Prediction";
import { deadReckon, hazardsAtTick, newProxyPose, phaseAtTick, remotePoseAt } from "../net/predictionWorld";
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
  r.eq("no snapshot: racing", phaseAtTick([], 5), "racing");

  const h = snap(20, [{}]);
  h.hazards = [{ id: 1, k: "oil", p: [0, 0, 0], yaw: 0, ttl: 10, ag: 1 }];
  const hz = hazardsAtTick([h], 26);
  r.eq("hazards come with the age to add", [hz.list.length, Math.round(hz.dtS * 600) / 600], [1, 0.1]);
}

function protocolChecks(r: UnitRecorder): void {
  r.eq("protocol version is 9", PROTOCOL_VERSION, 9);
  const input: InputState = { steer: -0.5, throttle: 1, brake: 0.25, drift: true, useItem: false, useSecondary: true, lookBack: false, reset: true };
  const back = decodeApplied(encodeApplied(input));
  r.eq("an applied input survives the compact form (to 1/100)", JSON.stringify(back, Object.keys(back).sort()), JSON.stringify(input, Object.keys(input).sort()));
  r.eq("compact form: steer, throttle, brake in hundredths and the bits", encodeApplied(input), [-50, 100, 25, 1 | 8 | 16]);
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

export function predictionSuites(): UnitSuite[] {
  return [
    { name: "unit: prediction render correction (decay, snap, stacking, rotation)", run: smoothingChecks },
    { name: "unit: prediction state comparison tolerances", run: stateCompareChecks },
    { name: "unit: prediction reconciliation (history, match / replay / hard / stale)", run: reconcileChecks },
    { name: "unit: prediction world (dead reckoning, remote poses, phase, hazards)", run: worldChecks },
    { name: "unit: protocol v9 (applied input, me, rounding)", run: protocolChecks },
  ];
}
