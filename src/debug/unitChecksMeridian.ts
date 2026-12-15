// unit: Meridian International (src/maps/meridianInternational.ts, meridianAirport.ts, src/scenery/AirportGeometry.ts, airliner.ts,
// src/track/airportMarkings.ts, airportSolids.ts): the lap and the airport data are sound, no airport solid stands on the road,
// the covered sections (hangar, terminal deck, jet-bridge arcade) are on the Skyhammer's cover map, the aircraft events
// have valid schedules and the geometry is finite and inside its triangle budgets.
import { Scene } from "@babylonjs/core/scene";
import { coverMap, coveredIn } from "../ai/coverMap";
import { initPhysics } from "../core/Physics";
import { MERIDIAN_AIRPORT } from "../maps/meridianAirport";
import { MERIDIAN, MERIDIAN_ROAD_SPEC, lapAt } from "../maps/meridianInternational";
import { roadLength, roadPoseAt } from "../maps/roadDsl";
import { resolveEvents, scheduleProblem } from "../race/worldEventMath";
import { buildAirliner, placeSoup } from "../scenery/airliner";
import {
  buildingGroups,
  containerBlocks,
  fence,
  groundEquipment,
  jetBridges,
  lightBoxes,
  masts,
  stopBarLights,
} from "../scenery/AirportGeometry";
import { Soup } from "../scenery/CityGeometry";
import { airportPaint } from "../track/airportMarkings";
import { airportSolids } from "../track/airportSolids";
import { Track } from "../track/Track";
import type { SolidObstacle } from "../track/TrackLayout";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const finite = (s: Soup): boolean =>
  s.pos.every(Number.isFinite) && s.nor.every(Number.isFinite) && s.idx.every((i) => i >= 0 && i < s.pos.length / 3);

/** Is world (x, z) inside the oriented box of a solid, grown by `pad` metres? */
function inside(o: SolidObstacle, x: number, z: number, pad: number): boolean {
  const h = o.heading ?? 0;
  const dx = x - o.x;
  const dz = z - o.z;
  const u = dx * Math.cos(h) - dz * Math.sin(h); // across (the heading's right)
  const v = dx * Math.sin(h) + dz * Math.cos(h); // along
  return Math.abs(u) <= o.radius + pad && Math.abs(v) <= (o.halfAlong ?? o.radius) + pad;
}

function mapData(r: UnitRecorder): void {
  const L = roadLength(MERIDIAN_ROAD_SPEC.segments);
  r.range("lap length (m)", L, 5000, 5800);
  r.eq("a circuit-scale map", MERIDIAN.scale, "circuit");
  r.eq("two aircraft crossings", MERIDIAN_AIRPORT.crossings.length, 2);
  r.eq("two runways, one of them closed", MERIDIAN_AIRPORT.runways.filter((q) => q.closed).length, 1);
  r.ok("five or more parked gate aircraft", MERIDIAN_AIRPORT.aircraft.length >= 7);
  r.eq("three covered sections", MERIDIAN.tunnels?.length, 3);
  r.ok(
    "every covered section is a building",
    (MERIDIAN.tunnels ?? []).every((t) => t.build === "building" && t.look !== undefined),
  );
  r.ok("items and pads exist", (MERIDIAN.itemRows?.length ?? 0) >= 10 && (MERIDIAN.boostPads?.length ?? 0) >= 3);
  r.eq("two repair kits", MERIDIAN.repairKits?.length, 2);
  // no solid of the airport stands on the road (the buildings round the covered sections are the tunnels themselves)
  const solids = airportSolids(MERIDIAN_AIRPORT, 0);
  let worst = Infinity;
  let at = "";
  for (let s = 0; s < L; s += 3) {
    const p = roadPoseAt(MERIDIAN_ROAD_SPEC, s);
    const hw = Math.abs(p.z) < 20 && p.x > -1100 && p.x < 1000 ? 16 : 9; // the runway road is 32 m wide
    for (const [i, o] of solids.entries()) {
      if (inside(o, p.x, p.z, hw + 2)) {
        worst = Math.min(worst, 0);
        at = `solid ${i} at (${o.x.toFixed(0)}, ${o.z.toFixed(0)}) near s ${s}`;
      }
    }
  }
  r.ok(`no airport solid within 2 m of the road edge (${at || "ok"})`, worst > 0);
  // the crossing points are on the road
  for (const c of MERIDIAN_AIRPORT.crossings) {
    let best = Infinity;
    for (let s = 0; s < L; s += 2) {
      const p = roadPoseAt(MERIDIAN_ROAD_SPEC, s);
      best = Math.min(best, Math.hypot(p.x - c.x, p.z - c.z));
    }
    r.range(`crossing ${c.id}: distance of the road to the crossing point (m)`, best, 0, 8);
  }
}

function events(r: UnitRecorder): void {
  const ev = MERIDIAN.events ?? [];
  const ids = ev.map((e) => e.id);
  r.eq("event ids are unique", new Set(ids).size, ids.length);
  r.ok(
    "a take-off and a landing pass exist",
    ev.some((e) => e.kind === "aircraft" && e.mode === "takeoff") &&
      ev.some((e) => e.kind === "aircraft" && e.mode === "landing"),
  );
  const taxi = ev.filter((e) => e.kind === "aircraft" && e.mode === "taxi");
  r.eq("four taxi events (two per crossing)", taxi.length, 4);
  r.ok(
    "taxi events are lethal with a warning",
    taxi.every((e) => e.lethal && e.warnS >= 4),
  );
  const res = resolveEvents(ev, {
    locate: (d: number) => {
      const p = roadPoseAt(MERIDIAN_ROAD_SPEC, d);
      return { x: p.x, y: 0, z: p.z, heading: p.heading };
    },
    halfWidthAt: () => 9,
    groundAt: () => 0,
  });
  for (const re of res) r.eq(`${re.id}: schedule has no problem`, scheduleProblem(re), null);
  // two taxi events per crossing (their windows are separated by the schedule check above and the cycle length)
  for (const x of [-240, -700]) {
    const rows = taxi.filter((q) => q.kind === "aircraft" && q.path[0]!.x === x);
    r.eq(`crossing x ${x}: two taxi events`, rows.length, 2);
    const offsets = rows.map((q) => q.schedule.offsetS).sort((p, q) => p - q);
    r.range(
      `crossing x ${x}: the two cycles start this far apart (s)`,
      (offsets[1] ?? 0) - (offsets[0] ?? 0),
      100,
      200,
    );
  }
  // the wake zones: ordered along the runway, each on for a few seconds of every landing cycle
  const wakes = (MERIDIAN.forceZones ?? []).filter((z) => z.id.startsWith("wake"));
  r.ok("wake zones along the runway", wakes.length >= 12);
  let ordered = true;
  for (let i = 1; i < wakes.length; i++) if (!(wakes[i]!.distance > wakes[i - 1]!.distance)) ordered = false;
  r.ok("wake zones are in lap order", ordered);
  r.ok(
    "wake zone offsets grow along the runway (the aircraft flies with the lap direction)",
    wakes.every((z, i) => i === 0 || (z.duty?.offset ?? 0) > (wakes[i - 1]!.duty?.offset ?? 0)),
  );
  r.ok(
    "the three jet blast zones are named",
    ["threshold", "runup1", "runup2"].every((id) => MERIDIAN.forceZones?.some((z) => z.id === id)),
  );
}

async function cover(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, MERIDIAN, { lite: true });
    const cm = coverMap(track);
    for (const [i, t] of (track.tunnels ?? []).entries()) {
      const mid = (t.from + (t.to > t.from ? t.to : t.to + track.length)) / 2;
      r.ok(`covered section ${i} (${t.look}) is on the cover map`, coveredIn(cm, mid));
    }
    // open road is not covered: the runway middle and the gate road start
    r.ok("the runway is open to the sky", !coveredIn(cm, lapAt(0, 0)));
    r.ok("the start line is open to the sky", !coveredIn(cm, 5));
    r.ok("the track reports the hangar as a tunnel", track.inTunnel(lapAt(745, -390)) > 0.5);
  } finally {
    scene.dispose();
  }
}

function geometry(r: UnitRecorder): void {
  const a = MERIDIAN_AIRPORT;
  const near = buildAirliner(0, 0);
  const far = buildAirliner(1, 0);
  r.range("airliner near triangles", near.triangles, 300, 1400);
  r.range("airliner far triangles", far.triangles, 60, 350);
  r.ok("airliner geometry is finite", finite(near) && finite(far));
  // the airliner stays inside its collision box (length 66, span 62, tail 19.5)
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < near.pos.length; i += 3) {
    maxX = Math.max(maxX, Math.abs(near.pos[i]!));
    maxY = Math.max(maxY, near.pos[i + 1]!);
    minZ = Math.min(minZ, near.pos[i + 2]!);
    maxZ = Math.max(maxZ, near.pos[i + 2]!);
  }
  r.range("airliner length (m)", maxZ - minZ, 60, 70);
  r.range("airliner half span (m)", maxX, 28, 33);
  r.range("airliner height (m)", maxY, 18, 21);
  const placed = new Soup();
  placeSoup(near, placed, 100, 0, 50, 1, 1);
  r.eq("placeSoup keeps the triangle count", placed.triangles, near.triangles);
  const groups = buildingGroups(a);
  r.ok(
    "every building group has geometry",
    Object.values(groups).every((g) => g.triangles > 0 && finite(g)),
  );
  const extras: [string, Soup][] = [
    ["jet bridges", jetBridges(a)],
    ["ground equipment", groundEquipment(a)],
    ["containers", containerBlocks(a.containers)],
    ["masts", masts(a)],
    ["fence", fence(a.fence!)],
    ["lights", lightBoxes(a)],
    ["stop bars", stopBarLights(a)],
  ];
  for (const [name, s] of extras) r.ok(`${name}: geometry is non-empty and finite`, s.triangles > 0 && finite(s));
  const total =
    Object.values(groups).reduce((n, g) => n + g.triangles, 0) + extras.reduce((n, [, s]) => n + s.triangles, 0);
  r.range("all static airport triangles (excluding the aircraft)", total, 20000, 120000);
  // the paint
  const paint = airportPaint(a);
  r.range("paint rectangles", paint.length, 200, 1200);
  r.ok(
    "paint rectangles are finite and positive",
    paint.every((q) => Number.isFinite(q.x + q.z + q.heading) && q.hu > 0 && q.hv > 0),
  );
  r.ok("the closed runway has yellow crosses", paint.filter((q) => q.color[0] > 0.8 && q.color[2] < 0.3).length > 6);
}

export function meridianSuites(): UnitSuite[] {
  return [
    { name: "unit: meridian international map data", run: mapData },
    { name: "unit: meridian international aircraft events and force zones", run: events },
    { name: "unit: meridian international cover map", run: cover },
    { name: "unit: meridian international airport geometry", run: geometry },
  ];
}
