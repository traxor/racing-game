// Unit suites for the bot fixes of v33: the awareness clock after a respawn, which road an object or car lies on near a fork
// (ai/forks.ts), the conditional jump variants (ai/jumpState.ts, the `rampsOff` speed profiles) and the load-time route priming.
import { Scene } from "@babylonjs/core/scene";
import { onOtherRoad } from "../ai/forks";
import { scheduledJumpOn, rampsOffMask } from "../ai/jumpState";
import { racingLine } from "../ai/RacingLine";
import { rampPlan, rampGone } from "../ai/Ramps";
import { RouteChooser } from "../ai/routes";
import { resolveBotSkill } from "../ai/skill";
import { primeProfileGrid, profileKey, rampZones, speedProfile } from "../ai/SpeedProfile";
import { Tactics } from "../ai/Tactics";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { mulberry32 } from "../core/rng";
import { getMap } from "../maps";
import { THAMES_REACH } from "../maps/thamesReach";
import { resolveEvents } from "../race/worldEventMath";
import { Track } from "../track/Track";
import type { TrackLayout } from "../track/TrackLayout";
import { resolveCarSpec } from "../vehicle/CarClass";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = TUNING.sim.fixedDt;
const MOUTH = TUNING.ai.route.mouthM;

/** A track that is only a lap length and branch ranges. */
function fake(length: number, ranges: [number, number][]): TrackLayout {
  return {
    length,
    branches: ranges.map(([from, to], i) => ({
      id: `F${i}`,
      piece: i + 1,
      from,
      to,
      length: to - from,
      waypoints: [],
    })),
  } as unknown as TrackLayout;
}

function awarenessChecks(r: UnitRecorder): void {
  const spec = resolveCarSpec("striker");
  const skill = resolveBotSkill("expert", mulberry32(5));
  const t = new Tactics(skill, 1, spec, DT);
  const delay = Math.round(skill.reactionMs / 1000 / DT);
  const knowsAt = (tick: number): boolean => t.awareness.knows(77, -1, 30, tick, skill, delay, DT, true);
  // a long race: the hazard is first seen at tick 5000 of the old epoch
  r.ok("a hazard seen for the first time is not known at once", !knowsAt(5000));
  t.forget(); // a respawn: the tactics clock starts at 0 again
  let known = -1;
  for (let tick = 1; tick < 600 && known < 0; tick++) if (knowsAt(tick)) known = tick;
  r.ok(
    "after a respawn the hazard is known again within a second",
    known > 0 && known * DT <= 1,
    String(known),
    "<= 1 s",
  );
}

function forkChecks(r: UnitRecorder): void {
  // one fork 400..900 on a 2000 m lap; the bot on the branch (piece 1)
  const t = fake(2000, [[400, 900]]);
  r.ok(
    "the shared road before the fork binds everybody (a bot that chose the branch still sees it)",
    !onOtherRoad(t, 250, 0, 1),
  );
  r.ok("... the shared road after the merge too", !onOtherRoad(t, 1200, 0, 1));
  r.ok("inside the fork: the main road is another road to a bot on the branch", onOtherRoad(t, 650, 0, 1));
  r.ok("inside the fork: the branch is the bot's own road", !onOtherRoad(t, 650, 1, 1));
  r.ok("inside the fork: the branch is another road to a bot on the main road", onOtherRoad(t, 650, 1, 0));
  r.ok("inside the fork: the main road is the bot's own road on the main road", !onOtherRoad(t, 650, 0, 0));
  r.ok(
    "the mouth after the fork is never filtered",
    !onOtherRoad(t, 400 + MOUTH - 1, 1, 0) && !onOtherRoad(t, 400 + 1, 0, 1),
  );
  r.ok("the mouth before the merge is never filtered", !onOtherRoad(t, 900 - MOUTH + 1, 1, 0));
  r.ok("just past the mouth the filter holds", onOtherRoad(t, 400 + MOUTH + 1, 1, 0));
  r.ok(
    "a bot that chose the branch does not take the main road's piece into account before the fork (route 1 on the trunk)",
    !onOtherRoad(t, 390, 0, 1),
  );
  // the lap wrap: a fork from 1800 to 300 (the range crosses the finish line)
  const w = fake(2000, [[1800, 2300]]);
  r.ok("wrap: before the fork's start (trunk)", !onOtherRoad(w, 1700, 0, 1));
  r.ok("wrap: inside the range before the line", onOtherRoad(w, 1900, 0, 1));
  r.ok("wrap: inside the range after the line", onOtherRoad(w, 150, 0, 1) && !onOtherRoad(w, 150, 1, 1));
  r.ok("wrap: after the merge", !onOtherRoad(w, 400, 0, 1));
  // consecutive forks: the first merges at 700, the second starts at 750
  const c = fake(2000, [
    [200, 700],
    [750, 1250],
  ]);
  r.ok(
    "two forks: the shared stretch between them binds everybody",
    !onOtherRoad(c, 725, 0, 1) && !onOtherRoad(c, 725, 0, 2),
  );
  r.ok(
    "two forks: each range filters its own pieces",
    onOtherRoad(c, 450, 0, 1) && onOtherRoad(c, 1000, 0, 2) && !onOtherRoad(c, 1000, 2, 2),
  );
  r.ok(
    "two forks: a bot on branch 2 treats branch 1's road as the main road before its fork",
    onOtherRoad(c, 450, 1, 2),
  );
  r.ok(
    "no branches: the plain piece comparison",
    onOtherRoad({ length: 1000 } as unknown as TrackLayout, 10, 1, 0) &&
      !onOtherRoad({ length: 1000 } as unknown as TrackLayout, 10, 0, 0),
  );
}

function maskChecks(r: UnitRecorder): void {
  const lap = 1000;
  const plan = {
    ramps: [{ condBit: 0, jump: 0, lip: 500, landTo: 560 }],
    condCount: 1,
  } as unknown as Parameters<typeof rampsOffMask>[0];
  // the jump is enabled between t = 4 s and t = 9 s from now
  const window = (j: number, ahead: number): boolean => j === 0 && ahead >= 4 && ahead <= 9;
  const now = (j: number, ahead: number): boolean => j === 0 && ahead <= 0;
  const never = (): boolean => false;
  r.eq("a jump on now stays pinned", rampsOffMask(plan, now, 100, 30, lap), 0);
  r.eq(
    "a jump that will be on when the bot arrives is pinned (400 m at 50 m/s = 8 s)",
    rampsOffMask(plan, window, 100, 50, lap),
    0,
  );
  r.eq("a jump that is off for the whole approach is free", rampsOffMask(plan, never, 100, 50, lap), 1);
  r.eq(
    "a jump that opens only after the bot has crossed is free (60 m at 60 m/s)",
    rampsOffMask(plan, (j, a) => j === 0 && a >= 20, 450, 60, lap),
    1,
  );
  r.eq(
    "a jump far beyond the horizon is not looked at",
    rampsOffMask(plan, window, 500 - TUNING.ai.jump.horizonM - 100, 50, 5000),
    1,
  );
  r.eq("past the landing zone the jump is free", rampsOffMask(plan, never, 700, 50, lap), 1);
  r.eq("the lap wraps (lip 500 of 2000, bot at 1800: 700 m ahead)", rampsOffMask(plan, window, 1800, 100, 2000), 0);
  r.ok(
    "rampGone reads the bit",
    rampGone({ condBit: 0, absent: true } as never, 1) &&
      !rampGone({ condBit: 0, absent: true } as never, 0) &&
      !rampGone({ condBit: 0, absent: false } as never, 1),
  );
}

const aLat = 9;

async function withTrack(ctx: UnitContext, id: string, fn: (track: Track) => void): Promise<void> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    fn(new Track(scene, getMap(id)!, { lite: true }));
  } finally {
    scene.dispose();
  }
}

function thamesChecks(r: UnitRecorder, track: Track): void {
  const plan = rampPlan(track);
  r.eq("Thames Reach: one conditional jump ramp", plan.condCount, 1);
  const ramp = plan.ramps.find((q) => q.condBit === 0)!;
  r.ok("... the kicker exists only while the jump is on (absent when off)", !!ramp && ramp.absent);
  const line = racingLine(track);
  r.eq("the pinned plan has the bridge's ramp zone", rampZones(line, 0).length, 1);
  r.eq("the free plan has none (the kicker is gone with the jump)", rampZones(line, 1).length, 0);
  const spec = resolveCarSpec("striker");
  const pinned = speedProfile(line, spec, aLat, 0, undefined, undefined, 0);
  const free = speedProfile(line, spec, aLat, 0, undefined, undefined, 1);
  r.ok(
    "the profile variants are distinct cache entries",
    pinned !== free && profileKey(aLat, 0, 0, 0) !== profileKey(aLat, 0, 0, 1),
  );
  const z = rampZones(line, 0)[0]!;
  const mid = Math.round((z.from + z.to) / 2) % line.n;
  r.ok(
    "the free profile is faster than the pinned one over the closed bridge",
    free[mid]! > pinned[mid]! + 5,
    `${free[mid]!.toFixed(1)} vs ${pinned[mid]!.toFixed(1)}`,
    "> +5 m/s",
  );
  r.ok(
    "the pinned profile holds the jump's floor at the lip",
    pinned[mid]! >= ramp.jumpFloor - 0.5 && pinned[mid]! <= ramp.jumpFloor * 1.1,
    pinned[mid]!.toFixed(1),
    `~${ramp.jumpFloor.toFixed(1)}`,
  );
  r.ok(
    "the pinned profile never rises above the free one before the zone",
    pinned.every((v, i) => v <= free[i]! + 1e-6 || i >= z.from),
  );
  // the same variants after priming come out of the cache unchanged
  const copy = Float64Array.from(pinned);
  for (const g of primeProfileGrid(line, spec, aLat, aLat, 0, undefined, 1)) void g;
  const again = speedProfile(line, spec, aLat, 0, undefined, undefined, 0);
  r.ok(
    "priming the free variant leaves the pinned one untouched",
    again.length === copy.length && again.every((v, i) => v === copy[i]),
  );
}

function scheduleChecks(r: UnitRecorder): void {
  const evs = resolveEvents(THAMES_REACH.events ?? [], {
    locate: (d: number) => ({ x: d, y: 0, z: 0, heading: 0 }),
    halfWidthAt: () => 7.5,
    groundAt: () => 0,
  });
  const seed = 4242;
  let on = 0;
  let off = 0;
  let nulls = 0;
  for (let t = 0; t < 300; t += 0.5) {
    const v = scheduledJumpOn(evs, seed, t, () => null, "tb-jump");
    if (v === null) nulls++;
    else if (v) on++;
    else off++;
  }
  r.ok("Tower Bridge's jump has on and off windows over 300 s", on > 0 && off > 0, `${on} / ${off}`, "both > 0");
  r.eq("the schedule knows the jump", nulls, 0);
  r.eq(
    "an unknown jump id has no schedule",
    scheduledJumpOn(evs, seed, 10, () => null, "nope"),
    null,
  );
  r.ok(
    "the schedule is a pure function of the seed and the time",
    scheduledJumpOn(evs, seed, 77, () => null, "tb-jump") === scheduledJumpOn(evs, seed, 77, () => null, "tb-jump"),
  );
}

function primeChecks(r: UnitRecorder, track: Track): void {
  const spec = resolveCarSpec("striker");
  const a = new RouteChooser(7, spec);
  const b = new RouteChooser(7, spec);
  const cached = (c: RouteChooser): number[] | null => (c as unknown as { times: number[] | null }).times;
  r.ok("a fresh chooser has no lap times yet", cached(a) === null);
  for (const g of a.prime(track, aLat)) void g;
  r.ok("priming computes the route lap times", cached(a) !== null && cached(a)!.length === track.branches!.length + 1);
  const fresh = (b as unknown as { lapTimes(t: TrackLayout, a: number): number[] }).lapTimes(track, aLat);
  r.eq(
    "the primed lap times are what the first fork window computes",
    JSON.stringify(cached(a)),
    JSON.stringify(fresh),
  );
}

export function aiForkSuites(): UnitSuite[] {
  return [
    { name: "ai forks: the awareness clock restarts with the tactics clock", run: awarenessChecks },
    { name: "ai forks: which road an object or car lies on (mouths, wrap, consecutive forks)", run: forkChecks },
    { name: "ai jump: rampsOff mask from the live state and the schedule", run: maskChecks },
    {
      name: "ai jump: Thames Reach profile variants (pinned vs free), bridge schedule",
      run: async (r, ctx) => {
        scheduleChecks(r);
        await withTrack(ctx, "thames-reach", (track) => thamesChecks(r, track));
      },
    },
    {
      name: "ai routes: load-time priming fills the lap-time cache",
      run: async (r, ctx) => withTrack(ctx, "container-port", (track) => primeChecks(r, track)),
    },
  ];
}
