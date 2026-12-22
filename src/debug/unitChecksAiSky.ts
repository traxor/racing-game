// unit: checks for the bots' Skyhammer logic (docs/PLAN-v26-skyhammer.md WP3, ai/coverMap.ts): the covered-range merge, the cover map of a
// small synthetic track (a tunnel and an overpass), the landing-arc hold decision and the world view of Skyhammers in flight.
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { buildCoverMap, coveredIn, mergeCoverSamples, skyFlightTime, skyShouldHold } from "../ai/coverMap";
import type { CoverMap } from "../ai/coverMap";
import { HZ_BARRIER, HZ_SKY, WorldView } from "../ai/Perception";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { planFlight } from "../weapons/skyFlight";
import { SkyMissile } from "../weapons/SkyMissile";
import type { TrackLayout } from "../track/TrackLayout";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function merge(r: UnitRecorder): void {
  const flags = new Uint8Array(100);
  for (let i = 10; i <= 20; i++) flags[i] = 1;
  for (let i = 24; i <= 30; i++) flags[i] = 1; // a gap of 3 samples (15 m) at step 5
  for (let i = 60; i <= 62; i++) flags[i] = 1;
  const m = mergeCoverSamples(flags, 5, 500, 5, 10);
  r.eq("merge: a gap wider than joinM keeps two ranges apart: 2 ranges", m.from.length, 2);
  r.eq("merge: the first range starts padM before its first sample", m.from[0], 45);
  r.eq("merge: ... and ends padM after its last sample", m.to[0], 155);
  const m2 = mergeCoverSamples(flags, 5, 500, 5, 20);
  r.eq(
    "merge: a gap below joinM is bridged: 2 ranges, the first spans both",
    [m2.from.length, m2.from[0], m2.to[0]],
    [2, 45, 155],
  );
  const none = mergeCoverSamples(new Uint8Array(20), 5, 100, 5, 10);
  r.eq("merge: nothing flagged, no ranges", none.from.length, 0);
}

function lookup(r: UnitRecorder): void {
  const m: CoverMap = { length: 1000, from: Float64Array.from([100, 950]), to: Float64Array.from([200, 1030]) };
  r.ok("lookup: inside", coveredIn(m, 150));
  r.ok("lookup: before the range", !coveredIn(m, 90));
  r.ok("lookup: the slack widens it", coveredIn(m, 90, 15));
  r.ok("lookup: a range over the line covers the start", coveredIn(m, 20));
  r.ok("lookup: ... and a lap-wrapped query", coveredIn(m, 1010 + 1000 * 3));
  r.ok("lookup: just past the wrapped end", !coveredIn(m, 40));
}

function hold(r: UnitRecorder): void {
  const m: CoverMap = { length: 3000, from: Float64Array.from([1000]), to: Float64Array.from([1400]) };
  r.ok("hold: the target is under cover now", skyShouldHold(m, 1100, 50, 4, 10));
  // 50 m/s * 4.5 s = 225 m: it lands at 1000 + 5 = under cover
  r.ok("hold: it will be under cover when the missile lands", skyShouldHold(m, 780, 50, 4.5, 10));
  r.ok(
    "hold: covered now, out of it by the landing: still held (the shot would be refused now)",
    skyShouldHold(m, 1300, 50, 4.5, 10),
  );
  r.ok("hold: out of the cover by the landing and clear now: fires", !skyShouldHold(m, 1405 + 30, 50, 4.5, 10));
  r.ok("hold: a clear road ahead for the whole flight fires", !skyShouldHold(m, 100, 50, 4.5, 10));
  r.ok("hold: out of the cover (past its end, moving away) fires", !skyShouldHold(m, 1450, 50, 4.5, 10));
  r.ok("hold: a stopped target before the cover is not held", !skyShouldHold(m, 900, 0, 4.5, 10));
  r.ok(
    "hold: a map without cover never holds",
    !skyShouldHold({ length: 3000, from: new Float64Array(0), to: new Float64Array(0) }, 1100, 50, 4, 10),
  );
  const f = skyFlightTime({ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 });
  r.range("flight time: 100 m shot lands 3.5 .. 6 s after the press", f, 3.5, 6);
  const far = skyFlightTime({ x: 0, y: 0, z: 0 }, { x: 900, y: 0, z: 0 });
  for (const dx of [20, 100, 300, 600, 900]) {
    const a = { x: 3, y: 2, z: -7 };
    const b = { x: 3 + dx, y: 5, z: -7 + 40 };
    const T = TUNING.weapons.skyhammer;
    const apex = { x: a.x, y: a.y + T.launchUp + T.apexM, z: a.z };
    const plan = planFlight(apex, { x: b.x, y: b.y + T.diveHeightM, z: b.z }, T);
    r.near(`flight time: ${dx} m equals the missile's own plan`, skyFlightTime(a, b), plan.totalS, 1e-9);
  }
  r.ok("flight time: a far shot takes at least as long", far >= f - 1e-9, `${far} ${f}`);
}

/** A straight 600 m lap loop of 5 m waypoints: a road that goes out east on y = 0, turns and comes back on a deck 8 m up over its first half. */
function fakeTrack(tunnel: boolean): TrackLayout {
  const wp: { x: number; y: number; z: number }[] = [];
  const step = 5;
  const n = 240; // 1200 m: out 600 m east, then back 600 m west 4 m north, raised over the first 300 m by 8 m
  for (let i = 0; i < n; i++) {
    if (i < 120) wp.push({ x: i * step, y: 0, z: 0 });
    else {
      const k = i - 120;
      const x = 600 - k * step;
      const y = x < 300 ? 8 : 0;
      wp.push({ x, y, z: x < 300 ? 0 : 40 });
    }
  }
  const inTunnel = (d: number): number => (tunnel && d >= 400 && d <= 460 ? 1 : 0);
  return {
    waypoints: wp,
    length: n * step,
    halfWidth: 6,
    halfWidthAt: () => 6,
    inTunnel,
  } as unknown as TrackLayout;
}

function build(r: UnitRecorder): void {
  const flat = buildCoverMap(fakeTrack(false));
  // the lower road under the deck: waypoints 0..60 (x 0..300) lie under the returning deck (waypoints 180..240, x 300..0)
  r.eq("build: one covered range (the overpass)", flat.from.length, 1);
  r.ok("build: the lower road under the deck is covered", coveredIn(flat, 100));
  r.ok("build: the deck itself is not (nothing above it)", !coveredIn(flat, 1000));
  r.ok("build: the flat road beyond the overpass is open", !coveredIn(flat, 450 + 400));
  const tun = buildCoverMap(fakeTrack(true));
  r.eq("build: a tunnel adds its arc range", tun.from.length, 2);
  r.ok("build: inside the tunnel", coveredIn(tun, 430));
  r.ok("build: a tunnel needs no deck", coveredIn(tun, 440) && !coveredIn(tun, 520));
  const C = TUNING.ai.combat;
  r.ok("build: the pad widens the ends", coveredIn(tun, 400 - C.skyCoverPadM + 0.5));
}

function world(r: UnitRecorder): void {
  const w = new WorldView();
  w.beginMissiles();
  r.ok("world: no Skyhammer, nobody aimed at", !w.skyOn(2));
  w.addSky(2, 1);
  w.addSky(-1, 2);
  r.ok("world: car 2 is aimed at", w.skyOn(2));
  r.ok("world: a lost lock aims at nobody (-1 is no car)", !w.skyOn(3));
  w.beginMissiles();
  r.eq("world: cleared each tick", w.skyCount, 0);
}

/** What the session hands the bots (RaceSession.captureWorld) with a Skyhammer in flight and no chain, without and with a
 *  barrier on the road. */
async function capture(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    dummies: false,
    racers: ["a", "b"].map((name) => ({ name, control: "external" as const, carClass: "striker" as const })),
  });
  try {
    const world = new WorldView();
    const look = (): void =>
      (session as unknown as { captureWorld(t: { world: WorldView }): void }).captureWorld({ world });
    const listed = (kind: number): number[] =>
      Array.from({ length: world.hazardCount }, (_, k) => k).filter((k) => world.hKind[k] === kind);
    session.debug.reset();
    while (session.debug.snapshot().phase !== "racing") session.debug.advance(TUNING.sim.fixedDt);
    const [target, owner] = [session.racers[0]!, session.racers[1]!];
    const missile = new SkyMissile(session, owner, target);
    session.spawnWeapon(missile);
    look();
    r.eq(
      "bot view: a Skyhammer is listed with no chain in flight, aimed at its car",
      [world.skyCount, world.skyOn(0)],
      [1, true],
    );
    r.eq("bot view: both racers are listed as still racing", Array.from(world.racerLive), [1, 1]);
    for (let t = 0; t < 8 && !missile.done && missile.phase !== "dive"; t += TUNING.sim.fixedDt)
      session.debug.advance(TUNING.sim.fixedDt);
    r.eq("bot view: the missile reaches its dive", [missile.phase, missile.done], ["dive", false]);
    look();
    r.eq("bot view: a dive with no barrier marks the reticle", listed(HZ_SKY).length, 1);
    const spot = session.track.spotAt(100, 0);
    const b = session.spawnBarrier(
      { x: spot.position.x, y: spot.position.y, z: spot.position.z, yaw: spot.heading },
      1,
    );
    look();
    const bar = listed(HZ_BARRIER);
    r.eq("bot view: barrier and reticle are both listed", [bar.length, listed(HZ_SKY).length], [1, 1]);
    r.eq(
      "bot view: the barrier entry keeps its id, owner and place",
      [world.hId[bar[0]!], world.hOwner[bar[0]!], world.hx[bar[0]!], world.hz[bar[0]!]],
      [b.id, 1, b.position.x, b.position.z],
    );
  } finally {
    session.dispose();
  }
}

export function aiSkySuites(): UnitSuite[] {
  return [
    { name: "unit: ai skyhammer cover merge", run: merge },
    { name: "unit: ai skyhammer cover lookup", run: lookup },
    { name: "unit: ai skyhammer hold decision", run: hold },
    { name: "unit: ai skyhammer cover map build", run: build },
    { name: "unit: ai skyhammer world view", run: world },
    { name: "unit: ai skyhammer session capture", run: capture },
  ];
}
