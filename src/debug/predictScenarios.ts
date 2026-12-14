// Prediction determinism checks ("predict: ..." in npm run sim; docs/PLAN-v20-netcode-prediction.md WP1). An online client
// will predict its own car by running the same per-car tick the server runs (RaceSession.stepPredicted), rewinding to the
// server's CarState and replaying the inputs it stored. That only works if
//   (a) the predicted car, driven alone through the shared step in a world where every other car is a kinematic proxy,
//       follows the authoritative race bit for bit while nothing touches it, and
//   (b) restoring any recorded state and replaying K ticks of the recorded inputs gives exactly the recorded state K
//       ticks later (the reconciliation replay).
// Each case records an authoritative headless session (external racers fed per tick, the predicted racer 0 plus two
// others) and replays it in a second session ("predictor": same racers, the others made ANIMATED like Car.makeReplicaProxy
// and placed at their recorded poses every tick). The comparison is exact (stateDiff, Object.is on every field), not a
// tolerance: the measured divergence is printed per case. A final `perf:` scenario prices a replayed tick.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { autopilotInput } from "../race/Autopilot";
import { RaceSession } from "../race/RaceSession";
import type { CarClassId } from "../vehicle/CarClass";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarState } from "../vehicle/CarState";
import { stateDiff, stateDivergence } from "../vehicle/CarState";
import type { InputState, ItemId, RacePhase, RacerSpec } from "../types";
import { NEUTRAL_INPUT } from "../types";
/** v28: the road anchor reads the gate window, which a predicted session only has as lagging replica state (the server's
 *  anchor arrives in `me` and wins on every reconcile), so the exact comparison leaves it out. */
const noAnchor = (st: CarState): CarState => ({ ...st, anchor: undefined });
import type { Check, ScenarioResult } from "./scenarios";
import { bestOfAsync, workMs } from "./hostLoad";
import { timeBudget } from "./timeBudget";
import { carStateFromNet, nearInput } from "../net/nearCars";
import { nearLaunchScenario, proxyGapScenario, REMOTE_SCENARIO_NAMES } from "./predictRemoteScenarios";

const DT = TUNING.sim.fixedDt;
/** Ticks replayed after each restore (the plan's "10 ticks"), and how often a restore happens. */
const REPLAY_K = 10;
const REPLAY_EVERY = 2;
/** The long-horizon drift check: restore every DRIFT_EVERY ticks and run DRIFT_TICKS (one second). */
const DRIFT_TICKS = 60;
const DRIFT_EVERY = 40;
/**
 * What a restore + replay may differ from the recorded run by (windows that touched nothing; windows through a wall,
 * tree or car are only reported: the contact solver turns any noise into centimetres to metres, and the server corrects
 * those anyway). Everything in CarState restores exactly except the angular velocity: Havok keeps it in a frame and
 * precision the API cannot reproduce (setAngularVelocity then getAngularVelocity returns the target only to about two
 * float32 ulps of the largest component; measured: 28 of 400 states restore exactly, and no nearby input does better),
 * so a replayed run starts one rounding step off. Typical result: 4e-5 m (one float32 ulp of the position) after 10
 * ticks; rarely it is amplified by a ground-ray seam or a suspension discontinuity to millimetres or a few centimetres
 * without any chassis contact. WP2's reconciliation threshold has to sit above this (the plan's 1 mm is below the
 * worst case measured here; the 99th percentile is under 1 mm).
 */
const REPLAY_P99_LIMIT_M = 3e-3;
const REPLAY_POS_LIMIT_M = 5e-2;
const REPLAY_VEL_LIMIT = 5e-1;
const DRIFT_POS_LIMIT_M = 5e-2;
const DRIFT_VEL_LIMIT = 5e-1;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** Where a case starts: the grid (with the countdown) or a spot some metres before a map feature. */
type Start = { kind: "grid" } | { kind: "ice" } | { kind: "tunnel" };

interface CaseSpec {
  name: string;
  map: string;
  carClass: CarClassId;
  seconds: number;
  start: Start;
  /** Items mounted on the predicted racer at the start (both sessions), and the button script. */
  items?: ItemId[];
  /** An oil slick dropped on the racing line this many metres ahead of the start (both sessions). */
  oilAhead?: number;
  /** No forced powerslide (the oil case: the slick must be on the line). */
  noSlide?: boolean;
  /** The run must cross a boost pad. */
  expectPad?: boolean;
  /** Target speed of the predicted racer's autopilot, km/h. */
  speedKmh?: number;
}

/** The recorded authoritative race: per tick t, the input racer 0 ran with and the state of every car at the START of
 *  tick t (index `ticks` = the end), the clock phase and the hazard ages. */
interface Tape {
  ticks: number;
  u: InputState[];
  phase: RacePhase[];
  states: CarState[][];
  hzAge: number[][];
  minGap: number;
  /** Ticks racer 0 was inside a pad by Havok's events / by the pose test, and the ticks they disagreed (A's own run). */
  padTicks: number;
  padMismatch: number;
  /** Ticks racer 0 drove with oil on a wheel, with a boost running, and in a powerslide (what the case exercises). */
  contact: boolean[];
  oilTicks: number;
  boostTicks: number;
  driftTicks: number;
}

const OTHERS: RacerSpec[] = [
  { name: "B1", control: "external", carClass: "striker" },
  { name: "B2", control: "external", carClass: "lance" },
];

function racersFor(carClass: CarClassId): RacerSpec[] {
  return [{ name: "P", control: "external", carClass }, ...OTHERS];
}

async function makeSession(ctx: Ctx, mapId: string, carClass: CarClassId): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: racersFor(carClass),
    dummies: false,
    laps: 3,
  });
}

/** Racer 0's scripted input at tick t: the waypoint autopilot, plus a drift held for a while every 4 s and, with items,
 *  presses of the roof item (every third second) and a held Secondary (the Boost) in the second second. */
function scriptedInput(session: RaceSession, spec: CaseSpec, t: number): InputState {
  const car = session.racers[0]!;
  const ap = autopilotInput(car, session.track, spec.speedKmh ?? 150);
  const cycle = t % 240;
  const slide = !spec.noSlide && t < 480 && cycle >= 150 && cycle < 210 && car.speedKmh > 60;
  const input: InputState = {
    ...ap,
    drift: slide,
    steer: slide && Math.abs(ap.steer) < 0.3 ? 0.3 * (cycle < 180 ? 1 : -1) : ap.steer,
  };
  if (spec.items) {
    input.useItem = t % 40 >= 20 && t > 90;
    input.useSecondary = t >= 100 && t < 220;
  }
  return input;
}

function startSpot(session: RaceSession, spec: CaseSpec): { x: number; z: number; heading: number } | null {
  const track = session.track;
  const from =
    spec.start.kind === "ice"
      ? session.map.surfaces?.find((s) => s.kind === "ice")?.from
      : spec.start.kind === "tunnel"
        ? track.tunnels[0]?.from
        : undefined;
  if (from === undefined) return null;
  const s = track.spotAt(from - 120, 0);
  return { x: s.position.x, z: s.position.z, heading: s.heading };
}

/** Puts racer 0 of `session` at the case's start (same call in both sessions). */
function prepare(session: RaceSession, spec: CaseSpec): void {
  const d = session.debug;
  d.reset({ countdown: spec.start.kind === "grid" });
  const spot = startSpot(session, spec);
  if (spot) d.teleportCar(0, spot.x, spot.z, spot.heading, 30);
  // the other racers wait 100 m / 200 m behind the start and drive slowly: nothing touches racer 0 (the check is about
  // the solo path; contacts are the reconciliation's business, see the plan's part C)
  const track = session.track;
  const origin = track.nearest(session.racers[0]!.position).progress * track.length;
  for (let j = 1; j < session.racers.length; j++) {
    const back = track.spotAt((((origin - 100 * j) % track.length) + track.length) % track.length, 0);
    d.teleportCar(j, back.position.x, back.position.z, back.heading, 0);
  }
  for (const item of spec.items ?? []) d.giveItemTo(0, item);
  if (spec.oilAhead !== undefined) {
    const track = session.track;
    const here = track.nearest(session.racers[0]!.position);
    const wp =
      track.waypoints[
        (here.index + Math.round(spec.oilAhead / (track.length / track.waypoints.length))) % track.waypoints.length
      ]!;
    session.hazards.spawn({ kind: "oil", owner: -1, x: wp.x, y: track.heightAt(wp.x, wp.z), z: wp.z, yaw: 0 });
  }
}

/** Runs the authoritative session and records the tape. */
function record(session: RaceSession, spec: CaseSpec): Tape {
  const ticks = Math.round(spec.seconds / DT);
  const n = session.racers.length;
  const tape: Tape = {
    ticks,
    u: [],
    phase: [],
    states: [],
    hzAge: [],
    minGap: Infinity,
    padTicks: 0,
    padMismatch: 0,
    contact: [],
    oilTicks: 0,
    boostTicks: 0,
    driftTicks: 0,
  };
  const prevOv: boolean[] = session.boostPadList.map((pad) => pad.overlaps(session.racers[0]!));
  const snap = (): CarState[] => Array.from({ length: n }, (_, i) => session.debug.carState(i));
  for (let t = 0; t < ticks; t++) {
    tape.states.push(snap());
    tape.phase.push(session.racePhase);
    const u = scriptedInput(session, spec, t);
    tape.u.push(u);
    session.pushInput(0, t, u);
    for (let j = 1; j < n; j++) session.pushInput(j, t, autopilotInput(session.racers[j]!, session.track, 50 + 10 * j));
    session.stepTick();
    tape.hzAge.push(session.hazards.list.map((h) => h.age));
    session.boostPadList.forEach((pad, k) => {
      const car = session.racers[0]!;
      const havok = pad.isInside(car);
      const ov = pad.overlaps(car);
      const model = ov || (prevOv[k] ?? false);
      prevOv[k] = ov;
      if (havok) tape.padTicks++;
      if (havok !== model) {
        tape.padMismatch++;
      }
    });
    tape.contact.push(session.racers[0]!.inContact);
    const st = session.debug.carState(0);
    if (st.oil) tape.oilTicks++;
    if (st.vehicle.boostTimeLeft > 0) tape.boostTicks++;
    if (st.vehicle.driftPhase !== 0) tape.driftTicks++;
    const p0 = session.racers[0]!.position;
    for (let j = 1; j < n; j++) {
      const q = session.racers[j]!.position;
      tape.minGap = Math.min(tape.minGap, Math.hypot(p0.x - q.x, p0.z - q.z));
    }
  }
  tape.states.push(snap());
  return tape;
}

/** Puts every car but racer 0 at its recorded pose of tick t (the predictor's kinematic proxies). */
function placeOthers(predictor: RaceSession, tape: Tape, t: number): void {
  for (let j = 1; j < predictor.racers.length; j++) predictor.racers[j]!.setState(tape.states[t]![j]!);
}

/** Sets the predictor's hazard ages to the recorded ones of tick t (what a replicated hazard list would hold). */
function placeHazards(predictor: RaceSession, tape: Tape, t: number): void {
  const ages = tape.hzAge[t]!;
  const list = predictor.hazards.list;
  for (let i = 0; i < list.length && i < ages.length; i++) list[i]!.age = ages[i]!;
}

/** Item boxes belong to the server: a pickup in the tape reaches the predictor like a server state would. A case whose
 *  racer presses no item button takes the tape's whole loadout; one that does (items given at the start) only fills a
 *  mount its own presses emptied, so what the predictor itself consumed is still compared. */
function syncPickup(predictor: RaceSession, tape: Tape, spec: CaseSpec, t: number): void {
  const want = tape.states[t]![0]!.loadout;
  const car = predictor.racers[0]!;
  const pick = tape.states[t]![0]!.pick; // the server's pickup count rides along with the box
  car.pickCount = pick?.n ?? 0;
  car.lastPick = pick?.id ?? null;
  if (!spec.items) {
    if (JSON.stringify(car.loadout) !== JSON.stringify(want))
      car.loadout = JSON.parse(JSON.stringify(want)) as typeof want;
    return;
  }
  for (const slot of ["roof", "front", "rear"] as const)
    if (car.loadout[slot] === null && want[slot] !== null)
      car.loadout[slot] = JSON.parse(JSON.stringify(want[slot])) as NonNullable<typeof want.roof>;
}

function stepOne(predictor: RaceSession, tape: Tape, spec: CaseSpec, t: number): void {
  syncPickup(predictor, tape, spec, t);
  placeOthers(predictor, tape, t);
  placeHazards(predictor, tape, t);
  predictor.stepPredicted([0], [tape.u[t]!], { phase: tape.phase[t]! });
}

interface CaseResult {
  name: string;
  minGap: number;
  solo: { posMax: number; velMax: number; firstDiff: string | null; firstDiffTick: number; ticks: number };
  replay: {
    posMax: number;
    velMax: number;
    bad: number;
    replays: number;
    firstDiff: string | null;
    firstTick: number;
    pos: number[];
  };
  /** The same for windows that touched a wall, tree or car (the contact solver amplifies the restore noise): reported, not limited. */
  replayContact: { posMax: number; velMax: number; replays: number };
  driftContact: { posMax: number; velMax: number; windows: number };
  /** Restore, then run DRIFT_TICKS ticks: the largest divergence from the tape at any tick of the window. */
  drift: { posMax: number; velMax: number; windows: number };
  weapons: number;
  pads: { ticks: number; mismatch: number };
  used: { oil: number; boost: number; drift: number };
}

/** (a) continuous run of the predictor from the recorded start state, compared with the tape after every tick;
 *  (b) restore + replay K ticks from every REPLAY_EVERY-th recorded state. */
function replayCase(predictor: RaceSession, tape: Tape, spec: CaseSpec): CaseResult {
  const res: CaseResult = {
    name: spec.name,
    minGap: tape.minGap,
    solo: { posMax: 0, velMax: 0, firstDiff: null, firstDiffTick: -1, ticks: tape.ticks },
    replay: { posMax: 0, velMax: 0, bad: 0, replays: 0, firstDiff: null, firstTick: -1, pos: [] },
    drift: { posMax: 0, velMax: 0, windows: 0 },
    replayContact: { posMax: 0, velMax: 0, replays: 0 },
    driftContact: { posMax: 0, velMax: 0, windows: 0 },
    weapons: 0,
    pads: { ticks: tape.padTicks, mismatch: tape.padMismatch },
    used: { oil: tape.oilTicks, boost: tape.boostTicks, drift: tape.driftTicks },
  };
  const car = predictor.racers[0]!;
  // (a)
  predictor.racers[0]!.setState(tape.states[0]![0]!);
  predictor.setPreviousInput(0, NEUTRAL_INPUT);
  for (let t = 0; t < tape.ticks; t++) {
    stepOne(predictor, tape, spec, t);
    syncPickup(predictor, tape, spec, t + 1); // a box taken during this tick (server-side) shows in the tape's state
    const got = car.getState();
    const want = tape.states[t + 1]![0]!;
    const dv = stateDivergence(got, want);
    res.solo.posMax = Math.max(res.solo.posMax, dv.pos);
    res.solo.velMax = Math.max(res.solo.velMax, dv.vel);
    if (res.solo.firstDiff === null) {
      const diff = stateDiff(noAnchor(got), noAnchor(want), "state");
      if (diff) {
        res.solo.firstDiff = diff;
        res.solo.firstDiffTick = t;
      }
    }
  }
  res.weapons = predictor.liveWeapons.length;
  // (b)
  const touched = (from: number, to: number): boolean => {
    for (let t = Math.max(0, from); t <= to; t++) if (tape.contact[t]) return true;
    return false;
  };
  for (let s = 0; s + REPLAY_K <= tape.ticks; s += REPLAY_EVERY) {
    car.setState(tape.states[s]![0]!);
    predictor.setPreviousInput(0, s > 0 ? tape.u[s - 1]! : NEUTRAL_INPUT);
    for (let t = s; t < s + REPLAY_K; t++) stepOne(predictor, tape, spec, t);
    syncPickup(predictor, tape, spec, s + REPLAY_K);
    const got = car.getState();
    const want = tape.states[s + REPLAY_K]![0]!;
    const dv = stateDivergence(got, want);
    const hit = touched(s - 1, s + REPLAY_K - 1);

    const bucket = hit ? res.replayContact : res.replay;
    bucket.posMax = Math.max(bucket.posMax, dv.pos);
    bucket.velMax = Math.max(bucket.velMax, dv.vel);
    bucket.replays++;
    if (!hit) res.replay.pos.push(dv.pos);
    const diff = hit ? null : stateDiff(noAnchor(got), noAnchor(want), "state");
    if (diff) {
      res.replay.bad++;
      if (res.replay.firstDiff === null) {
        res.replay.firstDiff = diff;
        res.replay.firstTick = s;
      }
    }
  }
  // (c) how far a restored car wanders from the tape over a second (the replay noise growing: when it passes the
  // reconciliation threshold the client replays again)
  for (let s = 0; s + DRIFT_TICKS <= tape.ticks; s += DRIFT_EVERY) {
    car.setState(tape.states[s]![0]!);
    predictor.setPreviousInput(0, s > 0 ? tape.u[s - 1]! : NEUTRAL_INPUT);
    const bucket = touched(s - 1, s + DRIFT_TICKS - 1) ? res.driftContact : res.drift;
    for (let t = s; t < s + DRIFT_TICKS; t++) {
      stepOne(predictor, tape, spec, t);
      const dv = stateDivergence(car.getState(), tape.states[t + 1]![0]!);
      bucket.posMax = Math.max(bucket.posMax, dv.pos);
      bucket.velMax = Math.max(bucket.velMax, dv.vel);
    }
    bucket.windows++;
  }
  return res;
}

const PINEWOOD = "pinewood-ridge";
const FROSTLINE = "frostline-pass";

function cases(): CaseSpec[] {
  const out: CaseSpec[] = [];
  for (const c of CAR_CLASSES) {
    out.push({
      name: `${PINEWOOD} ${c} grid + countdown`,
      map: PINEWOOD,
      carClass: c,
      seconds: 20,
      start: { kind: "grid" },
      expectPad: c === "striker",
    });
  }
  for (const c of CAR_CLASSES) {
    out.push({ name: `${FROSTLINE} ${c} ice lane`, map: FROSTLINE, carClass: c, seconds: 14, start: { kind: "ice" } });
    out.push({ name: `${FROSTLINE} ${c} tunnel`, map: FROSTLINE, carClass: c, seconds: 12, start: { kind: "tunnel" } });
  }
  out.push({
    name: `${PINEWOOD} striker items (boost burn, missile / darts presses spawn nothing)`,
    map: PINEWOOD,
    carClass: "striker",
    seconds: 10,
    start: { kind: "grid" },
    items: ["boost", "missile"],
  });
  out.push({
    name: `${PINEWOOD} wasp items (flares, darts)`,
    map: PINEWOOD,
    carClass: "wasp",
    seconds: 8,
    start: { kind: "grid" },
    items: ["flares", "darts"],
  });
  out.push({
    name: `${PINEWOOD} bulwark through an oil slick`,
    map: PINEWOOD,
    carClass: "bulwark",
    seconds: 12,
    start: { kind: "grid" },
    oilAhead: 100,
    speedKmh: 120,
    noSlide: true,
  });
  return out;
}

export const PREDICT_SCENARIO_NAMES = [
  "predict: replay (exact, per map and class)",
  "perf: predicted replay cost per tick",
  "predict: near-car state from the wire (forward-sim accuracy)",
];

/** Prints the numbers of one case and turns them into checks. */
/** Prints the numbers of one case and turns them into checks. */
function p99of(v: readonly number[]): number {
  const a = [...v].sort((x, y) => x - y);
  return a.length > 0 ? a[Math.min(a.length - 1, Math.floor(a.length * 0.99))]! : 0;
}

function reportCase(r: CaseResult, spec: CaseSpec, checks: Check[]): void {
  const e = (v: number): string => v.toExponential(2);
  console.log(
    `  ${r.name}: solo ${r.solo.ticks} ticks pos ${e(r.solo.posMax)} m vel ${e(r.solo.velMax)} m/s; ` +
      `restore+replay x${r.replay.replays} (${REPLAY_K} ticks) pos max ${e(r.replay.posMax)} m p99 ${e(p99of(r.replay.pos))} vel ${e(r.replay.velMax)} m/s ` +
      `(${r.replay.replays - r.replay.bad} bit-exact; through a contact x${r.replayContact.replays}: pos ${e(r.replayContact.posMax)} m); ` +
      `1 s after a restore x${r.drift.windows}: pos ${e(r.drift.posMax)} m vel ${e(r.drift.velMax)} m/s (contact x${r.driftContact.windows}: ${e(r.driftContact.posMax)} m); closest car ${r.minGap.toFixed(1)} m; ` +
      `pad ticks ${r.pads.ticks} (pose model vs Havok mismatches ${r.pads.mismatch}), oil ${r.used.oil} boost ${r.used.boost} drift ${r.used.drift} ticks`,
  );
  const ok = (name: string, cond: boolean, value: string, expect: string): void => {
    checks.push({ name: `${r.name}: ${name}`, ok: cond, value, expect });
  };
  ok(
    "no car came within 6 m (no contact: the check is about the solo path)",
    r.minGap > 6,
    r.minGap.toFixed(1),
    "> 6 m",
  );
  ok(
    "solo run is bit-exact against the authoritative race",
    r.solo.firstDiff === null,
    r.solo.firstDiff === null ? "exact" : `tick ${r.solo.firstDiffTick}: ${r.solo.firstDiff}`,
    "exact",
  );
  const p99 = p99of(r.replay.pos);
  const sorted = r.replay.pos;
  ok(
    `restore + replay ${REPLAY_K} ticks (no contact): 99th percentile of ${sorted.length} replays within 3 mm`,
    p99 <= REPLAY_P99_LIMIT_M,
    `${e(p99)} m`,
    `<= ${REPLAY_P99_LIMIT_M} m`,
  );
  ok(
    `restore + replay ${REPLAY_K} ticks (no contact): worst case within the noise bound`,
    r.replay.posMax <= REPLAY_POS_LIMIT_M && r.replay.velMax <= REPLAY_VEL_LIMIT,
    `${e(r.replay.posMax)} m, ${e(r.replay.velMax)} m/s`,
    `<= ${REPLAY_POS_LIMIT_M} m, ${REPLAY_VEL_LIMIT} m/s`,
  );
  ok(
    "a second after a restore the car is still within the reconciliation threshold of the recorded run",
    r.drift.posMax <= DRIFT_POS_LIMIT_M && r.drift.velMax <= DRIFT_VEL_LIMIT,
    `${e(r.drift.posMax)} m, ${e(r.drift.velMax)} m/s`,
    `<= ${DRIFT_POS_LIMIT_M} m, ${DRIFT_VEL_LIMIT} m/s`,
  );
  ok("the predictor spawned no weapon", r.weapons === 0, String(r.weapons), "0");
  // the cases must actually exercise what they claim to (otherwise "exact" says nothing)
  if (spec.oilAhead !== undefined) ok("the car drove through the oil", r.used.oil > 5, String(r.used.oil), "> 5 ticks");
  if (spec.items?.includes("boost")) ok("the Boost item burned", r.used.boost > 20, String(r.used.boost), "> 20 ticks");
  if (spec.expectPad) ok("the run crossed a boost pad", r.pads.ticks > 0, String(r.pads.ticks), "> 0 ticks");
  if (!spec.noSlide) ok("the run powerslid", r.used.drift > 20, String(r.used.drift), "> 20 ticks");
  ok("boost pad overlap by pose matches Havok's trigger events", r.pads.mismatch === 0, String(r.pads.mismatch), "0");
}

/** The "predict: replay" scenario (every case) when `filter` matches its name. */
export async function runPredictScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const out: ScenarioResult[] = [];
  const wants = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  if (wants(PREDICT_SCENARIO_NAMES[0]!)) {
    const checks: Check[] = [];
    let error: string | undefined;
    const started = Date.now();
    try {
      // one authoritative and one predictor session per map x class (reset between cases of the same pair)
      for (const spec of cases()) {
        const auth = await makeSession(ctx, spec.map, spec.carClass);
        const pred = await makeSession(ctx, spec.map, spec.carClass);
        try {
          for (let j = 1; j < pred.racers.length; j++) pred.racers[j]!.makeReplicaProxy();
          prepare(pred, spec);
          prepare(auth, spec);
          const tape = record(auth, spec);
          prepare(pred, spec);
          reportCase(replayCase(pred, tape, spec), spec, checks);
        } finally {
          auth.dispose();
          pred.dispose();
        }
      }
    } catch (e) {
      error = e instanceof Error ? (e.stack ?? e.message) : String(e);
    }
    console.log(`  (predict: replay ${((Date.now() - started) / 1000).toFixed(1)} s)`);
    out.push({
      name: PREDICT_SCENARIO_NAMES[0]!,
      ok: !error && checks.every((c) => c.ok),
      checks,
      ...(error ? { error } : {}),
    });
  }
  if (wants(PREDICT_SCENARIO_NAMES[1]!)) out.push(await perfScenario(ctx));
  if (wants(PREDICT_SCENARIO_NAMES[2]!)) out.push(await nearStateScenario(ctx));
  if (wants(REMOTE_SCENARIO_NAMES[0]!)) out.push(await nearLaunchScenario(ctx));
  if (wants(REMOTE_SCENARIO_NAMES[1]!)) out.push(await proxyGapScenario(ctx));
  return out;
}

const pctl = (v: readonly number[], p: number): number => {
  const a = [...v].sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))]! : 0;
};

/**
 * The near cars are rebuilt from the wire (`NetCar`, rounded as the server sends it) plus a template, not from a full
 * CarState (net/nearCars.ts). How good is that? Three racers drive a lap of Pinewood (racer 1 slides in windows); every half
 * second racer 1's NetCar is taken from the authoritative race, and a second session rebuilds the car from it and runs
 * H ticks forward, compared tick by tick with what the authoritative car did: (a) from the exact CarState (the restore
 * noise alone), (b) from the wire state with the true inputs (the approximation alone), (c) from the wire state with the last
 * applied input repeated (what the forward simulation does). The other racers are kinematic proxies at their true poses.
 */
async function nearStateScenario(ctx: Ctx): Promise<ScenarioResult> {
  const checks: Check[] = [];
  let error: string | undefined;
  try {
    const H = 30;
    const EVERY = 30;
    const TICKS = 1500;
    const mk = (): Promise<RaceSession> =>
      RaceSession.create({
        engine: ctx.engine,
        map: getMap(PINEWOOD)!,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary: ctx.wasmBinary,
        racers: [
          { name: "A", control: "external", carClass: "striker" },
          { name: "B", control: "external", carClass: "wasp" },
          { name: "C", control: "external", carClass: "lance" },
        ],
        dummies: false,
      });
    const auth = await mk();
    const pred = await mk();
    try {
      const setup = (s: RaceSession): void => {
        s.debug.reset({ countdown: false });
        const track = s.track;
        for (let j = 0; j < 3; j++) {
          const sp = track.spotAt(60 + j * 90, 0);
          s.debug.teleportCar(j, sp.position.x, sp.position.z, sp.heading, 25);
        }
      };
      setup(auth);
      setup(pred);
      pred.racers[0]!.makeReplicaProxy();
      pred.racers[2]!.makeReplicaProxy();
      const states: CarState[][] = [];
      const inputs: InputState[] = [];
      type WireCar = ReturnType<RaceSession["captureNet"]>["cars"][number];
      const wire: { tick: number; car: WireCar; prev: WireCar }[] = [];
      let prevWire: WireCar | null = null;
      for (let t = 0; t < TICKS; t++) {
        states.push([0, 1, 2].map((i) => auth.debug.carState(i)));
        const u1 = autopilotInput(auth.racers[1]!, auth.track, 150);
        const cycle = t % 240;
        const slide = cycle >= 100 && cycle < 170 && auth.racers[1]!.speedKmh > 60;
        const u: InputState = { ...u1, drift: slide, steer: slide && Math.abs(u1.steer) < 0.3 ? 0.3 : u1.steer };
        inputs.push(u);
        auth.pushInput(0, t, autopilotInput(auth.racers[0]!, auth.track, 120));
        auth.pushInput(1, t, u);
        auth.pushInput(2, t, autopilotInput(auth.racers[2]!, auth.track, 130));
        auth.stepTick();
        if ((t + 1) % EVERY === EVERY - 2) prevWire = auth.captureNet().cars[1]!; // the snapshot before (2 ticks earlier)
        if ((t + 1) % EVERY === 0 && prevWire) wire.push({ tick: t + 1, car: auth.captureNet().cars[1]!, prev: prevWire });
      }
      states.push([0, 1, 2].map((i) => auth.debug.carState(i)));
      const car = pred.racers[1]!;
      const errExact: number[][] = [[], [], []];
      const errTrue: number[][] = [[], [], []];
      const errRepeat: number[][] = [[], [], []];
      const marks = [0, 9, H - 1]; // errors after 1, 10, 30 ticks
      const run = (reset: () => void, input: (T: number, k: number) => InputState, T: number, sink: number[][]): void => {
        reset();
        for (let k = 0; k < H && T + k < TICKS; k++) {
          pred.racers[0]!.setState(states[T + k]![0]!);
          pred.racers[2]!.setState(states[T + k]![2]!);
          pred.stepPredicted([1], [input(T, k)], { phase: "racing" });
          const m = marks.indexOf(k);
          if (m >= 0) {
            const want = states[T + k + 1]![1]!;
            const p = car.position;
            sink[m]!.push(Math.hypot(p.x - want.pos[0], p.y - want.pos[1], p.z - want.pos[2]));
          }
        }
      };
      for (const w of wire) {
        const T = w.tick;
        const inN = (): InputState => nearInput(w.car.in, { ...NEUTRAL_INPUT });
        const resetWire = (): void => {
          car.restorePhysicsPose();
          const built = carStateFromNet(w.car, car.getState(), TUNING.net.prediction.near.boostAssumedS, w.prev);
          car.setState(built, true);
          car.settleSuspension();
          for (const pad of pred.boostPadList) pad.setInside(car, pad.overlaps(car));
          const i = inN();
          pred.setPreviousInput(1, i);
        };
        const resetExact = (): void => {
          car.restorePhysicsPose();
          car.setState(states[T]![1]!, true);
          pred.setPreviousInput(1, inputs[T - 1]!);
        };
        run(resetExact, (t0, k) => inputs[t0 + k]!, T, errExact);
        run(resetWire, (t0, k) => inputs[t0 + k]!, T, errTrue);
        run(resetWire, inN, T, errRepeat);
      }
      const row = (name: string, e: number[][]): string =>
        `${name}: ` + marks.map((m, i) => `${m + 1} ticks p50 ${pctl(e[i]!, 0.5).toFixed(3)} p95 ${pctl(e[i]!, 0.95).toFixed(3)} max ${Math.max(0, ...e[i]!).toFixed(3)} m`).join(", ");
      console.log(`  near-car state from the wire (${wire.length} windows of ${H} ticks, racer 1 slides in part of them):`);
      console.log(`    exact CarState restore + true inputs      ${row("", errExact)}`);
      console.log(`    wire state + true inputs (approximation)  ${row("", errTrue)}`);
      console.log(`    wire state + last input repeated          ${row("", errRepeat)}`);
      const ok = (name: string, cond: boolean, value: string, expect: string): void => {
        checks.push({ name, ok: cond, value, expect });
      };
      ok("windows were measured", wire.length >= 40, String(wire.length), ">= 40");
      ok(
        "the wire state with true inputs follows the car within 25 cm after 10 ticks (p95)",
        pctl(errTrue[1]!, 0.95) < 0.25,
        pctl(errTrue[1]!, 0.95).toFixed(4),
        "< 0.25 m",
      );
      ok(
        "... and within 2.5 m after 30 ticks (p95: the slides amplify the guessed drift timers)",
        pctl(errTrue[2]!, 0.95) < 2.5,
        pctl(errTrue[2]!, 0.95).toFixed(4),
        "< 2.5 m",
      );
      ok(
        "repeating the last input stays within 40 cm after 10 ticks and 3 m after 30 (p95)",
        pctl(errRepeat[1]!, 0.95) < 0.4 && pctl(errRepeat[2]!, 0.95) < 3,
        `${pctl(errRepeat[1]!, 0.95).toFixed(3)}, ${pctl(errRepeat[2]!, 0.95).toFixed(3)}`,
        "< 0.4 m, < 3 m",
      );
    } finally {
      auth.dispose();
      pred.dispose();
    }
  } catch (e) {
    error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  }
  return {
    name: PREDICT_SCENARIO_NAMES[2]!,
    ok: !error && checks.every((c) => c.ok),
    checks,
    ...(error ? { error } : {}),
  };
}

/** Runs of each perf measurement; the cost is the best one (CPU time, see debug/hostLoad.ts). */
const PERF_RUNS = 3;

/** perf: ms per replayed tick, 1 predicted racer (the other three kinematic) and 4 predicted racers stepped together. */
async function perfScenario(ctx: Ctx): Promise<ScenarioResult> {
  const checks: Check[] = [];
  let error: string | undefined;
  try {
    const specs: RacerSpec[] = [
      { name: "P", control: "external", carClass: "striker" },
      { name: "B1", control: "external", carClass: "wasp" },
      { name: "B2", control: "external", carClass: "lance" },
      { name: "B3", control: "external", carClass: "bulwark" },
    ];
    const measure = async (predicted: number): Promise<number> => {
      const session = await RaceSession.create({
        engine: ctx.engine,
        map: getMap(PINEWOOD)!,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary: ctx.wasmBinary,
        racers: specs,
        dummies: false,
      });
      try {
        for (let j = predicted; j < session.racers.length; j++) session.racers[j]!.makeReplicaProxy();
        session.debug.reset({ countdown: false });
        const idx = Array.from({ length: predicted }, (_, i) => i);
        const inputs: InputState[] = idx.map(() => NEUTRAL_INPUT);
        const total = 360;
        const warm = 120;
        let ms = 0;
        for (let t = 0; t < total; t++) {
          for (const i of idx) inputs[i] = autopilotInput(session.racers[i]!, session.track, 140);
          const t0 = workMs();
          session.stepPredicted(idx, inputs, { phase: "racing" });
          if (t >= warm) ms += workMs() - t0;
        }
        return ms / (total - warm);
      } finally {
        session.dispose();
      }
    };
    // CPU time of the stepping (not wall time: a busy host only delays the process) and the best of PERF_RUNS runs (a
    // regression moves the minimum, scheduler noise and a cold cache only the others)
    const one = await bestOfAsync(PERF_RUNS, () => measure(1));
    const four = await bestOfAsync(PERF_RUNS, () => measure(4));
    // rebuilding a near car from the wire (template state, state from the wire, restore, wheel probe, pad membership)
    const measureReset = async (): Promise<number> => {
      const session = await RaceSession.create({
        engine: ctx.engine,
        map: getMap(PINEWOOD)!,
        graphics: HEADLESS_GRAPHICS,
        headless: true,
        wasmBinary: ctx.wasmBinary,
        racers: specs,
        dummies: false,
      });
      try {
        session.debug.reset({ countdown: false });
        for (let t = 0; t < 120; t++) session.stepTick();
        const net = session.captureNet().cars[1]!;
        const car = session.racers[1]!;
        const t0 = workMs();
        const n = 300;
        for (let i = 0; i < n; i++) {
          car.setState(carStateFromNet(net, car.getState(), TUNING.net.prediction.near.boostAssumedS, net), true);
          car.settleSuspension();
          for (const pad of session.boostPadList) pad.setInside(car, pad.overlaps(car));
        }
        return (workMs() - t0) / n;
      } finally {
        session.dispose();
      }
    };
    const resetMs = await bestOfAsync(PERF_RUNS, measureReset);
    console.log(
      `  perf: predicted replay cost: 1 car ${one.toFixed(3)} ms/tick, 4 cars together ${four.toFixed(3)} ms/tick (` +
        `10-tick replay: ${(one * 10).toFixed(2)} ms / ${(four * 10).toFixed(2)} ms); joint replay of the own car + 3 near cars, ` +
        `20 ticks: ${(four * 20 + resetMs * 3).toFixed(2)} ms (${resetMs.toFixed(3)} ms to rebuild one near car)`,
    );
    checks.push({
      name: "a joint replay of 4 cars over 20 ticks (3 rebuilt from the wire) fits the 4 ms budget",
      ok: four * 20 + resetMs * 3 < timeBudget(4),
      value: (four * 20 + resetMs * 3).toFixed(2),
      expect: `< ${timeBudget(4)} ms`,
    });
    checks.push({
      name: "one predicted car costs under 2 ms per replayed tick",
      ok: one < timeBudget(2),
      value: one.toFixed(3),
      expect: `< ${timeBudget(2)} ms`,
    });
    checks.push({
      name: "four predicted cars together cost under 6 ms per replayed tick",
      ok: four < timeBudget(6),
      value: four.toFixed(3),
      expect: `< ${timeBudget(6)} ms`,
    });
  } catch (e) {
    error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  }
  return {
    name: PREDICT_SCENARIO_NAMES[1]!,
    ok: !error && checks.every((c) => c.ok),
    checks,
    ...(error ? { error } : {}),
  };
}
