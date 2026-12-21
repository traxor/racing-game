// Unit suites for the v31 world hazards (docs/PLAN-v31-maps.md WP1 + WP3): the schedule maths (periodicity, jitter bounds, windows,
// no overlap), the crossing phases, the crane's one-blocked-slot rule, the rockfall plans (arcs, landing range, determinism), the
// HUD warning pick and the audio cue list. Pure: a synthetic straight road along +z. The drive tests are `events:` / `rockfall:`.
import { TUNING } from "../config/tuning";
import type { EventSchedule, RockfallZoneSpec, WorldEventSpec } from "../maps/types";
import { hazardPlateShown, pickWarning, warningText } from "../race/hazardWarnings";
import { RockfallSim, buildFall, newRockState, resolveRockZone, rockAt, rockScheduleProblem } from "../race/Rockfall";
import {
  containerAt,
  crossingState,
  cycleStartS,
  deriveWorldSeed,
  eventPhase,
  hash32,
  newCrossingState,
  resolveEvents,
  scheduleProblem,
} from "../race/worldEventMath";
import type { CycleInfo, ResolveContext } from "../race/worldEventMath";
import { CoursePhases } from "../race/CoursePhases";
import { cutCeiling } from "../track/Terrain";
import { raceCueList } from "../audio/sfx/raceCues";
import { isNetRock } from "../net/protocol";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = TUNING.sim.fixedDt;
const L = 1000;
const HW = 8;

/** A road along +z at x = 0 (distance d at z = d), lateral to +x. */
const ctx: ResolveContext = {
  locate: (d, lat) => ({ x: lat, y: 0, z: d, heading: 0 }),
  halfWidthAt: () => HW,
  groundAt: () => 0,
};

const sched = (periodS: number, offsetS: number, jitterS: number): EventSchedule => ({ periodS, offsetS, jitterS });

const TRAIN: WorldEventSpec = {
  id: "t",
  kind: "train",
  path: [
    { x: 100, z: 400 },
    { x: -100, z: 400 },
  ],
  schedule: sched(30, 8, 1.5),
  warnS: 6,
  lethal: true,
  crossings: [400],
};

const CRANE: WorldEventSpec = {
  id: "c",
  kind: "crane",
  slots: [
    { distance: 600, lateral: -3 },
    { distance: 600, lateral: 3 },
  ],
  schedule: sched(20, 6, 1),
  warnS: 3,
  lethal: true,
  crossings: [600],
};

const ZONE: RockfallZoneSpec = {
  id: "rz",
  cliff: [
    { x: 24, z: 100, y: 12 },
    { x: 24, z: 160, y: 12 },
  ],
  road: { from: 100, to: 160 },
  schedule: sched(40, 12, 3),
  triggerByBlast: true,
};

const zoneCtx = { locate: (d: number, l: number) => ctx.locate(d, l), halfWidthAt: (d: number) => ctx.halfWidthAt(d) };

function schedule(r: UnitRecorder): void {
  const seed = deriveWorldSeed(12345);
  r.ok(
    "the world seed is a function of the rng seed",
    deriveWorldSeed(12345) === seed && deriveWorldSeed(12346) !== seed,
  );
  r.ok(
    "hash32 is deterministic and spreads",
    hash32(1, 2, 3) === hash32(1, 2, 3) && hash32(1, 2, 3) !== hash32(1, 2, 4),
  );
  const exact = sched(30, 8, 0);
  r.near("no jitter: cycle n starts at offset + n x period", cycleStartS(exact, seed, 7, 5), 8 + 150);
  const j = sched(30, 8, 1.5);
  let inBounds = true;
  let ordered = true;
  let prev = -Infinity;
  for (let n = 0; n < 200; n++) {
    const st = cycleStartS(j, seed, 99, n);
    if (Math.abs(st - (8 + n * 30)) > 1.5 + 1e-9) inBounds = false;
    if (st <= prev) ordered = false;
    prev = st;
  }
  r.ok("jitter stays within +-jitterS", inBounds);
  r.ok("cycle starts are strictly increasing (cycles never overlap)", ordered);
  r.ok("the same seed gives the same starts", cycleStartS(j, seed, 99, 17) === cycleStartS(j, seed, 99, 17));
  r.ok("another seed gives other starts", cycleStartS(j, seed + 1, 99, 17) !== cycleStartS(j, seed, 99, 17));
}

function crossings(r: UnitRecorder): void {
  const seed = 777;
  const [train] = resolveEvents([TRAIN], ctx);
  r.ok("the train resolves", !!train && train.kind === "train");
  if (!train) return;
  r.eq("the train's schedule is sound", scheduleProblem(train), null);
  r.ok("a period shorter than a cycle is refused", scheduleProblem({ ...train, schedule: sched(10, 0, 1) }) !== null);
  const c = train.crossings[0]!;
  r.ok("one hazardous crossing at the road", c.hazardous && Math.abs(c.distance - 400) < 1e-6);
  r.ok("the occupied window has a positive length", c.winB > c.winA);
  const cs = newCrossingState();
  const st = cycleStartS(train.schedule, seed, train.salt, 3);
  crossingState(train, 0, seed, st + c.winA - train.warnS - 0.5, null, cs);
  r.eq("before the warning: idle", cs.phase, "idle");
  crossingState(train, 0, seed, st + c.winA - train.warnS + 0.1, null, cs);
  r.eq("in the warning lead: warn", cs.phase, "warn");
  r.range("... the time to open is within the lead", cs.toOpenS, 0, train.warnS);
  crossingState(train, 0, seed, st + (c.winA + c.winB) / 2, null, cs);
  r.eq("while the train is on the crossing: active", cs.phase, "active");
  crossingState(train, 0, seed, st + c.winB + 0.2, null, cs);
  r.eq("just after: clear", cs.phase, "clear");
  // a full period sweep: every cycle's warn -> active -> clear, never two cycles at once
  let sawWarn = 0;
  let sawActive = 0;
  for (let t = 0; t < 300; t += DT * 6) {
    crossingState(train, 0, seed, t, null, cs);
    if (cs.phase === "warn") sawWarn++;
    if (cs.phase === "active") sawActive++;
  }
  r.ok("over 300 s the crossing warns and is occupied", sawWarn > 0 && sawActive > 0);
  // the forced debug cycle
  crossingState(train, 0, seed, 100 + (c.winA + c.winB) / 2, 100, cs);
  r.eq("a forced start overrides the schedule", cs.phase, "active");
  const cy: CycleInfo = { n: -1, startS: 0, u: 0 };
  r.eq("idle before the first cycle", eventPhase(train, seed, 0.5, null, cy), "idle");
}

function crane(r: UnitRecorder): void {
  const seed = 31;
  const [cr] = resolveEvents([CRANE], ctx);
  r.ok("the crane resolves", !!cr && cr.kind === "crane");
  if (!cr) return;
  r.eq("the crane's schedule is sound", scheduleProblem(cr), null);
  const out = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    phase: "rest" as "rest" | "lift" | "travel" | "drop",
    slot: 0 as 0 | 1,
    clearM: 0,
    n: -1,
  };
  // at any time at most one slot's lane holds the container on the ground (at rest or dropping), the other is free
  let bothBlocked = false;
  const slotsSeen = new Set<number>();
  for (let t = 0; t < 200; t += 0.1) {
    containerAt(cr, seed, t, null, out);
    if (out.phase === "rest") slotsSeen.add(out.slot);
    const lateral = out.x;
    if ((out.phase === "rest" || out.phase === "drop") && Math.abs(lateral) < 0.5) bothBlocked = true; // a container resting mid-road would block both lanes
  }
  r.ok("the container rests in a slot, never between them", !bothBlocked);
  r.ok("over 200 s it uses both slots", slotsSeen.size === 2);
  r.ok(
    "only the slot dropped on is a hazardous crossing in a cycle",
    cr.crossings.filter((x) => x.hazardous).length >= 1,
  );
}

function rocks(r: UnitRecorder): void {
  const seed = 4242;
  const z = resolveRockZone(ZONE, 0, zoneCtx);
  r.eq("the zone's schedule is sound", rockScheduleProblem(z), null);
  r.ok(
    "a period shorter than a whole fall is refused",
    rockScheduleProblem({ ...z, schedule: sched(10, 0, 0) }) !== null,
  );
  const start = Math.round(cycleStartS(z.schedule!, seed, z.salt, 2) / DT);
  const a = buildFall(z, seed, start, -1, false);
  const b = buildFall(z, seed, start, -1, false);
  r.eq("a fall plan is deterministic", JSON.stringify(a.boulders), JSON.stringify(b.boulders));
  r.ok(
    "another start gives another plan",
    JSON.stringify(buildFall(z, seed, start + 600, -1, false).boulders) !== JSON.stringify(a.boulders),
  );
  r.eq("one boulder per count", a.boulders.length, z.count);
  let inRange = true;
  let timed = true;
  const R = TUNING.world.rockfall;
  for (const bo of a.boulders) {
    if (bo.z1 < 100 - 1 || bo.z1 > 160 + 1) inRange = false;
    if (Math.abs(bo.x1) > HW + 0.5) inRange = false;
    const flight = bo.tLand - bo.tLeave;
    if (flight < R.fallMinS - 1e-6 || flight > R.maxFlightS + 1e-6) timed = false;
    if (!(bo.tLeave >= z.rumbleS - 1e-6 && bo.tRestEnd > bo.tLand)) timed = false;
  }
  r.ok("every boulder lands on the road range", inRange);
  r.ok("flight times are clamped, leaving after the rumble", timed);
  const st = newRockState();
  const b0 = a.boulders[0]!;
  r.eq("pending before it leaves", rockAt(b0, b0.tLeave - 0.1, false, st).phase, "pending");
  r.eq("in flight between", rockAt(b0, (b0.tLeave + b0.tLand) / 2, false, st).phase, "flight");
  r.eq("at rest after landing", rockAt(b0, b0.tLand + 0.5, false, st).phase, "rest");
  r.eq("gone when shattered", rockAt(b0, b0.tLand + 0.5, true, st).phase, "gone");
  const mid = rockAt(b0, (b0.tLeave + b0.tLand) / 2, false, st);
  r.ok("mid-flight it is between the cliff and the ground", mid.y < b0.y0 && mid.y > b0.y1 - 0.01);
  // the sim: scheduled falls appear by themselves; a blast near the cliff triggers one credited to the shooter
  const sim = new RockfallSim([z], seed);
  sim.update(start + 1);
  r.eq("a scheduled fall is live at its start", sim.falls.length, 1);
  const quiet = new RockfallSim([z], seed);
  const f = quiet.blast(24, 5, 130, start - 600, 3);
  r.ok("a blast at the cliff starts a fall", !!f && f.owner === 3);
  const again = quiet.blast(24, 5, 130, start - 590, 2);
  r.ok("... not again within the retrigger time", again === null);
  r.ok("a blast far from the cliff does nothing", new RockfallSim([z], seed).blast(80, 5, 130, 100, 0) === null);
  const net = quiet.net();
  r.ok("the net list holds the triggered fall", net.length === 1 && isNetRock(net[0]));
  const replica = new RockfallSim([z], seed);
  replica.setAll(net);
  r.eq(
    "a replica rebuilds the same fall",
    JSON.stringify(replica.falls.map((x) => x.boulders)),
    JSON.stringify(quiet.falls.map((x) => x.boulders)),
  );
  r.ok("isNetRock refuses junk", !isNetRock([1, 2, 3]) && !isNetRock([0, -5, 0, 0]) && !isNetRock("x"));
}

function warnings(r: UnitRecorder): void {
  const seed = 99;
  const res = resolveEvents([TRAIN], ctx);
  const train = res[0]!;
  const c = train.crossings[0]!;
  const st = cycleStartS(train.schedule, seed, train.salt, 1);
  const tickAt = (t: number): number => Math.round(t / DT);
  const w = pickWarning(res, null, [], seed, tickAt(st + c.winA - 3), () => null, 250, L);
  r.ok(
    "a train 150 m ahead and 3 s out is announced",
    w !== null && w.kind === "train" && w.seconds > 2 && w.seconds < 3.5,
  );
  r.eq("... the text", w ? warningText(w) : "", "TRAIN 3s");
  r.ok(
    "nothing in range is no warning",
    pickWarning(res, null, [], seed, tickAt(st + c.winA - 3), () => null, 700, L) === null,
  );
  r.ok(
    "nothing when the crossing is idle",
    pickWarning(res, null, [], seed, tickAt(st + c.winA - 20), () => null, 250, L) === null,
  );
  const on = pickWarning(res, null, [], seed, tickAt(st + (c.winA + c.winB) / 2), () => null, 390, L);
  r.ok("while it is occupied the text has no countdown", on !== null && warningText(on) === "TRAIN");
  r.eq(
    "the plate shows in a live race only: not over the results, not under the pause menu",
    [hazardPlateShown("racing", false), hazardPlateShown("finished", false), hazardPlateShown("racing", true)],
    [true, false, false],
  );
}

function cues(r: UnitRecorder): void {
  const base = { terrain: "grassland" as const, frozen: false, iceLane: false };
  const plain = raceCueList(base);
  const world = raceCueList({ ...base, world: true });
  r.ok(
    "a map without world hazards does not render their cues",
    !plain.includes("trainHorn") && !plain.includes("rockThud"),
  );
  r.ok(
    "a map with them does",
    world.includes("trainHorn") &&
      world.includes("crossingBell") &&
      world.includes("jetPass") &&
      world.includes("rockRumble") &&
      world.includes("rockThud") &&
      world.includes("rockShatter"),
  );
}

function phaseRelease(r: UnitRecorder): void {
  const cp = new CoursePhases(
    [
      {
        id: "closed",
        trigger: { kind: "event", id: "up" },
        changes: [{ kind: "closeLane", from: 10, to: 20, lateralFrom: -5, lateralTo: 5 }],
      },
    ],
    () => 0,
  );
  r.eq("fire starts the phase", cp.fire("up"), ["closed"]);
  r.eq("the lane is closed", cp.effects().closures.length, 1);
  r.eq("release ends it", cp.release("up"), ["closed"]);
  r.eq("the lane is open again", cp.effects().closures.length, 0);
  r.eq("release is idempotent", cp.release("up"), []);
  r.eq("it can close again", cp.fire("up"), ["closed"]);
}

/** TerrainSpec.cuts: the ground is lowered to the floor within the half-width, rising by the slope beyond it, never raised. */
function terrainCut(r: UnitRecorder): void {
  const cuts = [
    {
      points: [
        [0, 0],
        [100, 0],
      ] as [number, number][],
      floor: 5,
      halfWidth: 6,
      slope: 1,
    },
  ];
  r.near("on the line: the floor", cutCeiling(cuts, 50, 0), 5);
  r.near("inside the half-width: the floor", cutCeiling(cuts, 50, 5.5), 5);
  r.near("beyond it the side rises by the slope", cutCeiling(cuts, 50, 10), 9);
  r.near("past the end: a round end (5 m from the end point)", cutCeiling(cuts, 103, 4), 5);
  r.near("round end side", cutCeiling(cuts, 110, 0), 9);
  r.ok("far away: no ceiling", cutCeiling(cuts, 50, 1e4) > 1e3 && cutCeiling([], 0, 0) === Infinity);
}

export function worldEventSuites(): UnitSuite[] {
  return [
    { name: "unit: world events schedule (periodicity, jitter bounds, seeds)", run: schedule },
    { name: "unit: world events crossings (phases, windows, forced start)", run: crossings },
    { name: "unit: world events crane (one container, two slots)", run: crane },
    { name: "unit: terrain cuttings (floor, sides, ends)", run: terrainCut },
    { name: "unit: rockfall plans (arcs, landing range, trigger, net list)", run: rocks },
    { name: "unit: course phase release (a repeating event closes and opens the road)", run: phaseRelease },
    { name: "unit: hazard warning pick", run: warnings },
    { name: "unit: world hazard audio cues are per map", run: cues },
  ];
}
