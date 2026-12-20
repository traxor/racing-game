// Unit suite: AI recovery. The turning-circle maths, the hazard grid query and the recovery state machine on synthetic
// inputs. Pure logic (no physics).
import { HazardGrid, hazardGrid, obstacleRadius, segmentDistance } from "../ai/Hazards";
import { maxSteerAngle } from "../ai/Controller";
import {
  RecoveryMachine,
  newSense,
  turningRadius,
  uTurnFits,
  uTurnSide,
  uTurnWidth,
  NO_MISSED_GATE,
  farRejoinCap,
} from "../ai/Recovery";
import type { RecoverySense } from "../ai/Recovery";
import type { BotWhy } from "../ai/types";
import { TUNING } from "../config/tuning";
import type { SolidObstacle, TrackLayout } from "../track/TrackLayout";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import { JamTracker } from "./jamTracker";
import { reasonOf, tallyLines } from "./raceTrace";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = TUNING.sim.fixedDt;
const C = TUNING.ai.recovery;

/** Runs the machine for `seconds` of identical sense; returns the last state. */
function run(m: RecoveryMachine, s: RecoverySense, seconds: number): string {
  let state = m.state as string;
  const n = Math.round(seconds / DT);
  const t = { ...s };
  for (let i = 0; i < n; i++) {
    state = m.update(t, DT);
    if (s.speedKmh >= 20) t.x += (s.speedKmh / 3.6) * DT; // a car at speed gets somewhere
  }
  return state;
}

function obstacle(x: number, z: number, radius: number, extra: Partial<SolidObstacle> = {}): SolidObstacle {
  return { kind: "conifer", x, y: 0, z, radius, height: 8, ...extra };
}

function geometryChecks(r: UnitRecorder): void {
  r.near("turning radius: wheelbase / tan(steer)", turningRadius(2.4, Math.atan(0.5)), 4.8, 1e-9);
  r.ok("turning radius never divides by zero", Number.isFinite(turningRadius(2.4, 0)));
  r.near("turning radius ignores the steer sign", turningRadius(2.4, -0.4), turningRadius(2.4, 0.4));
  for (const id of CAR_CLASSES) {
    const spec = resolveCarSpec(id);
    const steer = maxSteerAngle(spec, C.turnKmh / 3.6, 1);
    const w = uTurnWidth(spec, steer);
    r.range(`${id}: U-turn width is a few car lengths`, w, spec.length * 2, spec.length * 5);
    r.ok(`${id}: a very wide road fits a U-turn`, uTurnFits(spec, 60));
    r.ok(`${id}: a one-lane road needs a 3-point turn`, !uTurnFits(spec, 5));
    r.ok(
      `${id}: the threshold is the width plus the slack`,
      uTurnFits(spec, w + C.turnWidthSlack + 0.01) && !uTurnFits(spec, w + C.turnWidthSlack - 0.01),
    );
    r.ok(`${id}: less steering lock needs a wider road`, uTurnWidth(spec, steer * 0.7) > w);
  }
  const striker = resolveCarSpec("striker");
  const bulwark = resolveCarSpec("bulwark");
  r.ok(
    "a heavy car needs more room than the all-rounder",
    uTurnWidth(bulwark, maxSteerAngle(bulwark, C.turnKmh / 3.6, 1)) >
      uTurnWidth(striker, maxSteerAngle(striker, C.turnKmh / 3.6, 1)),
  );
}

function hazardChecks(r: UnitRecorder): void {
  r.near("segment distance: perpendicular foot", segmentDistance(5, 3, 0, 0, 10, 0), 3);
  r.near("segment distance: past the end", segmentDistance(13, 4, 0, 0, 10, 0), 5);
  r.near("segment distance: degenerate segment", segmentDistance(3, 4, 0, 0, 0, 0), 5);

  r.near("obstacle radius: a tree is its trunk", obstacleRadius(obstacle(0, 0, 0.4)), 0.4);
  r.near("obstacle radius: a log is half its length", obstacleRadius(obstacle(0, 0, 0.4, { length: 5 })), 2.5);
  r.near(
    "obstacle radius: a rock is its longest half-extent",
    obstacleRadius(obstacle(0, 0, 0.8, { halfAlong: 1.9 })),
    1.9,
  );

  const square = [
    { x: -50, z: -50 },
    { x: 50, z: -50 },
    { x: 50, z: 50 },
    { x: -50, z: 50 },
  ];
  const g = new HazardGrid([obstacle(10, 10, 1), obstacle(11.9, 0, 0.5), obstacle(-30, 20, 2)], [square]);
  r.eq("grid counts", [g.circleCount, g.segmentCount], [3, 4]);
  r.near("clearance: rim of a circle", g.clearance(10, 13), 2);
  r.near("clearance: inside a circle is negative", g.clearance(10, 10.5), -0.5);
  r.near("clearance: nothing near returns the limit", g.clearance(0, 30, 7), 7);
  r.near("clearance: across a cell border (x = 12)", g.clearance(12.6, 0), 0.2, 1e-9);
  r.near("clearance: the nearest of two", g.clearance(11, 8), Math.hypot(1, 2) - 1);
  r.near("clearance: boundary segment", g.clearance(0, 47), 3);
  r.near("clearance: boundary corner", g.clearance(48, 49), Math.min(1, 2), 1e-9);
  r.near("clearance: a far point sees neither", g.clearance(0, 0, 5), 5);
  const tr = { obstacles: [obstacle(1, 1, 1)], boundary: [square] } as unknown as TrackLayout;
  r.same("the grid is cached per track", hazardGrid(tr), hazardGrid(tr));
  r.ok(
    "a different track gets its own grid",
    hazardGrid({ obstacles: [], boundary: [] } as unknown as TrackLayout) !== hazardGrid(tr),
  );
  // deterministic and repeatable
  let same = true;
  for (let i = 0; i < 50; i++)
    if (g.clearance(i * 1.3 - 20, i * 0.7 - 10) !== g.clearance(i * 1.3 - 20, i * 0.7 - 10)) same = false;
  r.ok("clearance is a pure function", same);
}

function machineChecks(r: UnitRecorder): void {
  const base = (): RecoverySense => ({ ...newSense(), speedKmh: 120, fwd: 33, throttleCmd: 1, lineErr: 0.5 });

  // normal driving stays racing
  let m = new RecoveryMachine();
  r.eq("a healthy lap stays racing", run(m, base(), 20), "racing");
  r.eq("... with no recovery ticks", m.recoveryTicks, 0);

  // not racing (countdown, finished): never recovers, even standing still
  m = new RecoveryMachine();
  r.eq(
    "countdown: standing still is fine",
    run(m, { ...base(), racing: false, speedKmh: 0, throttleCmd: 1 }, 5),
    "racing",
  );

  // wrecked: neutral state until the respawn
  m = new RecoveryMachine();
  r.eq("wrecked", run(m, { ...base(), wrecked: true }, 1), "wrecked");
  r.eq("wrecked: stays while wrecked", run(m, { ...base(), wrecked: true, speedKmh: 0 }, 2.5), "wrecked");
  r.eq("after the wreck: rejoin (until it is back on the line)", run(m, { ...base(), lineErr: 6 }, DT), "rejoin");

  // rejoin
  m = new RecoveryMachine();
  const grass = { ...base(), wheelsOffRoad: 4, lineErr: 9 };
  r.eq("off the road for a moment: still racing", run(m, grass, C.offRoadSeconds * 0.7), "racing");
  r.eq("off the road for longer than the limit: rejoin", run(m, grass, C.offRoadSeconds * 0.7), "rejoin");
  r.eq("one wheel off is not enough", run(new RecoveryMachine(), { ...base(), wheelsOffRoad: 1 }, 5), "racing");
  r.eq(
    "two wheels off at the road edge for a while: normal driving's job",
    run(new RecoveryMachine(), { ...base(), wheelsOffRoad: 2 }, C.offRoadFewSeconds * 0.9),
    "racing",
  );
  r.eq(
    "... but not for ever",
    run(new RecoveryMachine(), { ...base(), wheelsOffRoad: 2 }, C.offRoadFewSeconds * 1.1),
    "rejoin",
  );
  r.eq(
    "grass while the tactics overtake: a longer grace",
    run(new RecoveryMachine(), { ...base(), wheelsOffRoad: 4, trafficBusy: true }, C.offRoadSeconds * 3),
    "racing",
  );
  r.eq("still on the grass: stays in rejoin", run(m, grass, 3), "rejoin");
  r.eq("on the road but far from the line: stays", run(m, { ...base(), lineErr: 6 }, 2), "rejoin");
  r.eq("on the road, near the line, for 0.3 s: racing", run(m, { ...base(), lineErr: 1 }, 0.4), "racing");
  r.eq("rejoin entered once", m.entries.rejoin, 1);

  // off the line: only after the car was on it (a grid spot far from the line is not an error), and for over a second
  m = new RecoveryMachine();
  r.eq("far from the line at the start: not an error", run(m, { ...base(), lineErr: 8 }, 3), "racing");
  m = new RecoveryMachine();
  run(m, { ...base(), lineErr: 1 }, 0.5);
  r.eq("3 m off the line (an overtake): racing", run(m, { ...base(), lineErr: 3 }, 3), "racing");
  r.eq("8 m off the line for 0.5 s: racing", run(m, { ...base(), lineErr: 8 }, 0.5), "racing");
  r.eq("8 m off the line for over 1 s: rejoin", run(m, { ...base(), lineErr: 8 }, 0.7), "rejoin");

  // unstuck: speed below 3 km/h while throttling for 1.2 s
  m = new RecoveryMachine();
  const stuck = { ...base(), speedKmh: 0.5, fwd: 0, wantSteer: 0.8 };
  r.eq("stopped for 1.1 s: racing", run(m, stuck, 1.1), "racing");
  r.eq("stopped for 1.2 s: unstuck", run(m, stuck, 0.2), "unstuck");
  r.eq("unstuck: reverse with the opposite steer", [m.phase, m.turnSign], ["rev", -1]);
  r.eq("unstuck: still reversing after 1 s", run(m, stuck, 1), "unstuck");
  r.eq("unstuck: forward again after the reverse time", run(m, { ...base(), speedKmh: 10 }, 0.5), "racing");
  r.eq(
    "coasting at a standstill without throttle is not stuck",
    run(new RecoveryMachine(), { ...stuck, throttleCmd: 0 }, 2.5),
    "racing",
  );
  m = new RecoveryMachine();
  r.eq("no steer wish: the first attempt steers right", (run(m, { ...stuck, wantSteer: 0 }, 1.3), m.turnSign), 1);

  // pushing on something: moving a little but not getting anywhere
  m = new RecoveryMachine();
  const scrape = { ...base(), speedKmh: 6, fwd: 1.6, throttleCmd: 0.9, x: 100, z: 100 };
  r.eq("scraping along an obstacle for 1.9 s: racing", run(m, scrape, 1.9), "racing");
  r.eq("... for 2.1 s: unstuck", run(m, scrape, 0.3), "unstuck");
  m = new RecoveryMachine();
  let moved = "racing";
  for (let i = 0; i < 600; i++) moved = m.update({ ...base(), speedKmh: 30, throttleCmd: 0.9, x: i * 0.2, z: 0 }, DT);
  r.eq("slow but getting somewhere (12 m/s over 10 s): racing", moved, "racing");

  // held by traffic: no throttle although the profile wants speed, for 3 s
  m = new RecoveryMachine();
  const held = { ...base(), speedKmh: 0, fwd: 0, throttleCmd: 0, intentMs: 30 };
  r.eq("held by traffic for 2.9 s: racing", run(m, held, 2.9), "racing");
  r.eq("held by traffic for 3.1 s: unstuck", run(m, held, 0.3), "unstuck");
  r.eq(
    "no intent to move (a red flag, a parked bot): never stuck",
    run(new RecoveryMachine(), { ...held, intentMs: 2 }, 10),
    "racing",
  );

  // three failed attempts, then the reset button
  m = new RecoveryMachine();
  for (let attempt = 0; attempt < 4; attempt++) {
    run(m, stuck, 1.5);
    run(m, { ...base(), speedKmh: 5, throttleCmd: 0 }, 2.6); // the reverse finishes and the cooldown passes
  }
  r.eq("attempts 1-3 are reverses", [m.entries.unstuck], [3]);
  r.ok("the fourth detection presses reset", m.resets === 1, String(m.resets), "1");
  m = new RecoveryMachine();
  for (let attempt = 0; attempt < 6; attempt++) {
    run(m, stuck, 1.5);
    run(m, { ...base(), speedKmh: 5, throttleCmd: 0 }, 8); // attempts spread over more than 15 s
  }
  r.eq("slow attempts never add up to a reset", m.resets, 0);

  // flipped
  m = new RecoveryMachine();
  const roof = { ...base(), upY: -0.9, speedKmh: 0, fwd: 0 };
  r.eq("on the roof: flipped", run(m, roof, 0.5), "flipped");
  r.ok("... no reset yet", !m.pressReset);
  run(m, roof, 1.6);
  r.ok("on the roof for 2 s: reset pressed", m.pressReset && m.resets === 1);
  r.eq("upright again: rejoin (until it is back on the line)", run(m, { ...base(), lineErr: 6 }, DT), "rejoin");
  m = new RecoveryMachine();
  run(m, roof, 1);
  r.eq("flipped back by the game within 2 s: no reset", (run(m, base(), 0.1), m.resets), 0);

  // water
  m = new RecoveryMachine();
  const lake = { ...base(), waterDepth: 0.3, waterBog: 0.3, speedKmh: 10 };
  r.eq("in the water: water", run(m, lake, 0.1), "water");
  r.eq("shallow water for long: no reset", (run(m, lake, 6), m.resets), 0);
  const deep = { ...lake, waterDepth: 0.8, waterBog: 0.8 };
  run(m, deep, 2.9);
  r.eq("deep for 2.9 s: no reset yet", m.resets, 0);
  run(m, deep, 0.3);
  r.eq("deep for 3 s: reset", m.resets, 1);
  r.eq("out of the water: rejoin (until it is back on the line)", run(m, { ...base(), lineErr: 6 }, DT), "rejoin");

  // wrong way: only when turned away from the track and on the road
  m = new RecoveryMachine();
  const back = { ...base(), headingErr: 3, speedKmh: 4, fwd: 1, turnDir: -1, uTurnFits: false };
  r.eq("facing backwards at a crawl: wrong way", run(m, back, 0.5), "wrongWay");
  r.eq("wrong way: a turn on a narrow road is a 3-point turn", m.uTurn, false);
  r.eq("wrong way: the forward leg turns toward the track", [m.phase, m.turnSign], ["fwd", -1]);
  r.eq("wrong way: forward until the front reaches the road edge", run(m, { ...back, speedKmh: 12 }, 1), "wrongWay");
  r.eq("... then reverse", (run(m, { ...back, speedKmh: 12, frontEdge: true }, DT), m.phase), "rev");
  r.eq(
    "... then forward again at the rear edge",
    (run(m, { ...back, speedKmh: 12, rearEdge: true }, DT), m.phase),
    "fwd",
  );
  r.eq(
    "a leg that does not move for 0.8 s ends",
    (run(m, { ...back, speedKmh: 0, throttleCmd: 1 }, 0.9), m.phase),
    "rev",
  );
  r.eq("pointing along the track: turn done, rejoin", run(m, { ...base(), headingErr: 0.5 }, DT), "rejoin");
  m = new RecoveryMachine();
  run(m, { ...back, uTurnFits: true }, 0.5);
  r.eq("wrong way on a wide road: a U-turn", m.uTurn, true);
  r.eq(
    "U-turn facing back beside the left wall: toward the centre, not the short way into the wall",
    uTurnSide(2.84, -10),
    -1,
  );
  r.eq("... beside the right wall", uTurnSide(-2.84, 10), 1);
  r.eq("... in the middle of the road: the short way", [uTurnSide(2.84, -1), uTurnSide(-2.84, 1)], [1, -1]);
  r.eq("... across the road: the short way", [uTurnSide(2, -10), uTurnSide(-2, 10)], [1, -1]);
  r.eq(
    "a U-turn's forward leg is not cut short by the road edge",
    (run(m, { ...back, uTurnFits: true, frontEdge: true, speedKmh: 12 }, 3), m.phase),
    "fwd",
  );
  m = new RecoveryMachine();
  r.eq(
    "fast and wrong way: brake first",
    (run(m, { ...back, speedKmh: 60, fwd: 17, wrongWayFlag: true }, DT), m.phase),
    "brake",
  );
  r.eq("... then turn once slow", (run(m, { ...back, speedKmh: 8, fwd: 2, wrongWayFlag: true }, DT), m.phase), "fwd");
  r.eq(
    "the race's warning with the nose along the track (reversing): no turn",
    run(new RecoveryMachine(), { ...base(), wrongWayFlag: true, headingErr: 0.3, speedKmh: 8 }, 2),
    "racing",
  );
  r.eq(
    "facing backwards on the grass: the rejoin does it, not the turn states",
    run(new RecoveryMachine(), { ...back, wheelsOffRoad: 4 }, 2),
    "rejoin",
  );
  m = new RecoveryMachine();
  run(m, base(), 0.5); // (off the line counts once the bot has been on it)
  r.eq(
    "facing backwards past the road edge with wheels in the air (thrown onto a slope): no turn states either",
    run(m, { ...back, wheelsOffRoad: 1, pastRoad: true, wrongWayFlag: true, lineErr: 25 }, 2),
    "rejoin",
  );
  m = new RecoveryMachine();
  r.eq(
    "a turn that never finishes gives up",
    (run(m, { ...back, uTurnFits: true, speedKmh: 12 }, C.turnMax + 1), m.state),
    "rejoin",
  );
  r.eq("... and does not start again at once", run(m, { ...back, uTurnFits: true, speedKmh: 12 }, 2), "rejoin");

  // missed gate
  m = new RecoveryMachine();
  const missed = { ...base(), speedKmh: 20, missedBehind: 15 };
  r.eq("a missed gate 15 m behind: back up to it", run(m, missed, 0.5), "missed");
  r.eq("still behind it: keep backing up", run(m, { ...missed, missedBehind: 6 }, 1), "missed");
  r.eq(
    "the gate is ahead again by the clearance: forward",
    run(m, { ...missed, missedBehind: -C.missedClearM - 1 }, DT),
    "rejoin",
  );
  m = new RecoveryMachine();
  run(m, { ...base(), missedBehind: 200 }, 0.4);
  r.eq("a missed gate far behind: no reset yet", m.resets, 0);
  run(m, { ...base(), missedBehind: 200 }, 0.3);
  r.eq("a missed gate far behind: reset", m.resets, 1);
  r.eq("no missed gate: nothing", run(new RecoveryMachine(), { ...base(), missedBehind: NO_MISSED_GATE }, 3), "racing");
  r.eq(
    "a gate ahead of the car: nothing to do",
    run(new RecoveryMachine(), { ...base(), missedBehind: -40 }, 3),
    "racing",
  );

  // idle (held by traffic, not throttling): a shove from the queue behind that moves the car less than idleBumpM does not restart the count
  m = new RecoveryMachine();
  const idle = { ...base(), speedKmh: 0, throttleCmd: 0, intentMs: C.idleIntentMs + 10 };
  run(m, idle, C.idleSeconds - 0.6);
  run(m, { ...idle, speedKmh: 16 }, 0.2); // a bump: a moment over stuckKmh, the car has not moved
  r.eq("idle: a bump that moves nothing does not restart the count", run(m, idle, 0.8), "unstuck");
  m = new RecoveryMachine();
  run(m, idle, C.idleSeconds - 0.6);
  run(m, { ...idle, speedKmh: 16, x: idle.x + C.crawlM + 2 }, 0.2); // the car really moved (past the crawl watchdog's radius too)
  r.eq(
    "idle: a car that moved past idleBumpM and crawlM starts over",
    run(m, { ...idle, x: idle.x + C.crawlM + 2 }, 0.8),
    "racing",
  );

  // crawl watchdog (v25 WP3): micro-creeping above stuckKmh (shoved by the queue behind) in one spot is a wedge all the same
  const creep = { ...base(), speedKmh: C.stuckKmh + 2, throttleCmd: 1, intentMs: C.idleIntentMs + 10 };
  const backs = (sense: typeof creep, secs: number): number => {
    const mm = new RecoveryMachine();
    run(mm, sense, secs);
    return mm.entries.unstuck;
  };
  r.eq("crawl: creeping in place for crawlSeconds: backs out", backs(creep, C.crawlSeconds + 0.4), 1);
  r.eq("crawl: not yet after one second", backs(creep, 1), 0);
  r.eq("crawl: above crawlMaxKmh it is driving", backs({ ...creep, speedKmh: C.crawlMaxKmh + 10 }, C.crawlSeconds + 2), 0);

  // boxed in right behind something: a car that has raced is in a jam and backs off at once, one on a grid slot waits a moment
  const boxed = { ...idle, boxedIn: 1 };
  r.eq("boxed in after racing: backs out at once", backs({ ...boxed, raced: true }, C.boxedInRacedSeconds + 0.1), 1);
  r.eq("boxed in on a standing start: not yet", backs({ ...boxed, raced: false }, C.boxedInRacedSeconds + 0.1), 0);
  r.eq("boxed in on a standing start: after boxedInSeconds", backs({ ...boxed, raced: false }, C.boxedInSeconds + 0.1), 1);

  // priorities: wrecked beats everything, flipped beats stuck
  m = new RecoveryMachine();
  r.eq(
    "wrecked and flipped and in water: wrecked",
    run(m, { ...base(), wrecked: true, upY: -1, waterDepth: 1 }, 0.1),
    "wrecked",
  );
  m = new RecoveryMachine();
  r.eq("flipped and stopped: flipped", run(m, { ...stuck, upY: -1 }, 2.5), "flipped");

  // reset() forgets everything
  m = new RecoveryMachine();
  run(m, stuck, 1.3);
  m.reset();
  r.eq("reset: racing, no pending press", [m.state, m.pressReset], ["racing", false]);

  // determinism
  const a = new RecoveryMachine();
  const b = new RecoveryMachine();
  let same = true;
  for (let i = 0; i < 2000; i++) {
    const s = {
      ...base(),
      wheelsOffRoad: i % 400 < 100 ? 4 : 0,
      speedKmh: i % 700 < 90 ? 0 : 80,
      lineErr: (i % 300) / 40,
      headingErr: i % 900 < 60 ? 3 : 0.2,
    };
    if (a.update(s, DT) !== b.update(s, DT)) same = false;
  }
  r.ok("two machines on the same inputs agree", same);
}

function jamChecks(r: UnitRecorder): void {
  const cfg = { minCars: 3, maxS: 4, hitGraceS: 3 };
  const feed = (t: JamTracker, cars: number, sinceHit: number, seconds: number): void => {
    for (let i = 0; i < Math.round(seconds / 0.1); i++) t.step(cars, sinceHit, 0.1);
  };
  let t = new JamTracker(cfg);
  feed(t, 3, 99, 3.9);
  r.eq("jam: 3 slow cars for 3.9 s is not a jam", [t.jams, t.longestS > 3.85 && t.longestS < 3.95], [0, true]);
  feed(t, 3, 99, 0.3);
  r.eq("jam: ... 4.2 s is one, counted once", [t.jams, t.longestS > 4.15], [1, true]);
  feed(t, 5, 99, 5);
  r.eq("jam: a longer stretch is still one jam", t.jams, 1);
  t = new JamTracker(cfg);
  feed(t, 2, 99, 30);
  r.eq("jam: two slow cars never make a jam", [t.jams, t.longestS], [0, 0]);
  t = new JamTracker(cfg);
  feed(t, 3, 99, 3);
  feed(t, 2, 99, 0.1);
  feed(t, 3, 99, 3);
  r.eq("jam: a break resets the stretch", [t.jams, t.longestS < 3.1], [0, true]);
  t = new JamTracker(cfg);
  feed(t, 4, 1, 30);
  r.eq("jam: right after a weapon hit nothing counts, however long", [t.jams, t.longestS], [0, 0]);
  t = new JamTracker(cfg);
  feed(t, 4, 99, 3.5);
  feed(t, 4, 0.5, 0.1);
  feed(t, 4, 99, 3.5);
  r.eq("jam: a hit restarts the stretch", [t.jams, t.longestS < 3.6], [0, true]);
}

/** v22: a bot that never gets back to racing (here: driving off the road, never back on the line) presses reset after giveUpSeconds. */
function giveUpChecks(r: UnitRecorder): void {
  const base = (): RecoverySense => ({ ...newSense(), speedKmh: 120, fwd: 33, throttleCmd: 1, lineErr: 0.5 });
  const lost = { ...base(), wheelsOffRoad: 4, lineErr: 20, speedKmh: 30, fwd: 30 / 3.6 };
  const m = new RecoveryMachine();
  run(m, lost, C.giveUpSeconds - 1);
  r.eq("lost for a while: rejoining, no reset yet", [m.state, m.resets], ["rejoin", 0]);
  run(m, lost, 1.5);
  r.eq("lost for giveUpSeconds: the reset button", m.resets, 1);
  const back = new RecoveryMachine();
  run(back, lost, C.giveUpSeconds * 0.8);
  run(back, base(), C.backSeconds + 0.5);
  run(back, lost, C.giveUpSeconds * 0.8);
  r.eq("back to racing in between: the give-up timer starts over", back.resets, 0);
}

/** The race trace's words: what holds a slow car, and the tally over a jam (debug/raceTrace.ts). */
function raceTraceChecks(r: UnitRecorder): void {
  const why: BotWhy = {
    state: "overtake L", holds: [], lead: null, leadGapM: Infinity, offsetM: 0, targetM: 0, corridor: false, shut: false,
    leg: null, planned: false, stuckBy: "", wantMs: 40, throttle: 0, brake: 0, steer: 0,
  };
  r.eq("trace: no limit, rolling", reasonOf(why, 4), "overtake: free, rolling");
  r.eq("trace: the lowest limit is the reason", reasonOf({ ...why, holds: [{ by: "behind", capMs: 0 }, { by: "crawl", capMs: 1.5 }] }, 0.2), "overtake: behind, standing");
  r.eq("trace: a limit the car is nowhere near holds nothing", reasonOf({ ...why, holds: [{ by: "behind", capMs: 12 }] }, 4), "overtake: free, rolling");
  r.eq("trace: an unstuck leg", reasonOf({ ...why, state: "unstuck", leg: "rev", planned: true }, -3), "unstuck rev planned");
  r.eq("trace: the tally, longest first", tallyLines(new Map([["a", 1], ["b", 2.5], ["c", 1]]), 2), ["2.5 s b", "1.0 s a"]);
}

/** A rejoin far from the line is slow (the probe sees 24 m); a rejoin near it is as before. */
function farRejoinChecks(r: UnitRecorder): void {
  const far = C.farSpeedMs;
  r.eq("far rejoin: past farOffM a 44 m/s limit drops to the far limit", farRejoinCap(44, C.farOffM + 0.1, false), far);
  r.eq("far rejoin: far and already slow stays slow", farRejoinCap(6, C.farOffM + 30, false), 6);
  r.eq("far rejoin: inside farOffM the limit is unchanged", farRejoinCap(44, C.farOffM - 0.1, false), 44);
  r.eq("far rejoin: exactly at farOffM is still inside", farRejoinCap(44, C.farOffM, false), 44);
  r.eq("far rejoin: on the grass the limit is unchanged (the grass speed rules there)", farRejoinCap(44, C.farOffM + 30, true), 44);
  r.ok("far rejoin: the far limit is a sane speed (>= the rejoin floor, <= 80 km/h)", far >= C.minSpeedMs && far * 3.6 <= 80);
}

export function aiRecoverySuites(): UnitSuite[] {
  return [
    { name: "unit: pack jam metric", run: jamChecks },
    { name: "unit: race trace", run: raceTraceChecks },
    { name: "unit: ai recovery geometry", run: geometryChecks },
    { name: "unit: ai hazard grid", run: hazardChecks },
    { name: "unit: ai recovery state machine", run: machineChecks },
    { name: "unit: ai recovery give-up", run: giveUpChecks },
    { name: "unit: ai far rejoin", run: farRejoinChecks },
  ];
}
