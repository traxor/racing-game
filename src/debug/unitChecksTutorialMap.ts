// Unit suites: tutorial Training Grounds zones and placements (WP1). Pure logic: the map data, its spline and the script.
import {
  ALL_MAPS,
  DEV_MAPS,
  MAPS,
  ROAD_SPECS,
  TUTORIAL_MAPS,
  TUTORIAL_MAP_ID,
  getMap,
  isDevMap,
  menuMaps,
} from "../maps";
import { TUNING } from "../config/tuning";
import { closureError, roadLength, widthProblems } from "../maps/roadDsl";
import { PLAYGROUND_RECT, TRAINING_GROUNDS } from "../maps/trainingGrounds";
import { runSync } from "../core/slicing";
import { prepareTrack } from "../track/Track";
import { pointInPolygon } from "../track/Terrain";
import type { TrackPlacement } from "../maps/types";
import { TUTORIAL_STEPS, TUTORIAL_ZONE_IDS, stepCheckpoint } from "../tutorial/script";
import type { TutorialZoneId } from "../tutorial/script";
import { rampFlightZones } from "../track/Checkpoints";
import { TrackSpline } from "../track/TrackSpline";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const MAP = TRAINING_GROUNDS;
const zoneMap = new Map(MAP.tutorialZones!.map((z) => [z.id, z.distance]));
/** Distance of a zone id (throws when missing: the zones suite reports that first). */
const zone = (id: string): number => {
  const d = zoneMap.get(id);
  if (d === undefined) throw new Error(`zone ${id} missing`);
  return d;
};
const rows = (): number[] => (MAP.itemRows ?? []).map((r) => r.distance);
const dummiesIn = (from: number, to: number): TrackPlacement[] =>
  MAP.dummies.filter((d) => d.distance >= from && d.distance < to);

/** Mean |curvature| (1/m) over [a, b]. */
function meanCurvature(sp: TrackSpline, a: number, b: number): number {
  let sum = 0;
  let n = 0;
  for (let s = a; s <= b; s += sp.ds, n++) sum += Math.abs(sp.curvature[sp.wrap(Math.round(s / sp.ds))]!);
  return sum / Math.max(1, n);
}

/** Largest |curvature| (1/m) of the road over [a, b] metres from the start line. */
function maxCurvature(sp: TrackSpline, a: number, b: number): number {
  let m = 0;
  for (let s = a; s <= b; s += sp.ds) m = Math.max(m, Math.abs(sp.curvature[sp.wrap(Math.round(s / sp.ds))]!));
  return m;
}

function zones(r: UnitRecorder): void {
  const zs = MAP.tutorialZones ?? [];
  const sp = new TrackSpline(MAP.controlPoints, MAP.halfWidth);
  r.eq(
    "zones: every script id, in the script's order",
    zs.map((z) => z.id),
    [...TUTORIAL_ZONE_IDS],
  );
  let ascending = true;
  for (let i = 1; i < zs.length; i++) if (zs[i]!.distance <= zs[i - 1]!.distance) ascending = false;
  r.ok("zones: strictly ascending lap distance", ascending);
  r.ok(
    "zones: all inside the lap, the last 150 m+ before the line",
    zs.every((z) => z.distance > 0) && zs[zs.length - 1]!.distance + 150 <= sp.length,
    `${sp.length.toFixed(0)} m lap`,
  );
  r.range("lap length 4 .. 11 km", sp.length, 4000, 11000);
  r.ok("start straight: >= 250 m from the spawn to bendsIn", zone("bendsIn") + 5 >= 250);
  r.eq("the map id is the tutorial map id", MAP.id, TUTORIAL_MAP_ID);
}

function registry(r: UnitRecorder): void {
  r.ok("in ALL_MAPS and found by getMap", ALL_MAPS.includes(MAP) && getMap(TUTORIAL_MAP_ID) === MAP);
  r.eq(
    "TUTORIAL_MAPS is just it",
    TUTORIAL_MAPS.map((m) => m.id),
    [TUTORIAL_MAP_ID],
  );
  r.ok("not in MAPS or DEV_MAPS", !MAPS.some((m) => m.id === MAP.id) && !DEV_MAPS.some((m) => m.id === MAP.id));
  r.ok(
    "not in menuMaps(true) or menuMaps(false)",
    ![true, false].some((d) => menuMaps(d).some((m) => m.id === MAP.id)),
  );
  r.ok("isDevMap is false (plays without debug)", !isDevMap(MAP.id));
  r.ok(
    "road spec registered, widths fine",
    MAP.id in ROAD_SPECS && widthProblems(ROAD_SPECS[MAP.id]!).length === 0,
    widthProblems(ROAD_SPECS[MAP.id]!).join("; "),
  );
  r.eq(
    "one lap, easy, two repair kits (chapter 6 and the playground)",
    [MAP.defaultLaps, MAP.difficulty, MAP.repairKits?.length],
    [1, "easy", 2],
  );
}

function road(r: UnitRecorder): void {
  const spec = ROAD_SPECS[MAP.id]!;
  const e = closureError(spec);
  r.ok(
    "road closes: < 0.5 m and < 0.001 rad",
    Math.hypot(e.dx, e.dz) < 0.5 && Math.abs(e.dh) < 1e-3,
    `${Math.hypot(e.dx, e.dz).toFixed(3)} m, ${e.dh.toExponential(2)} rad`,
  );
  const sp = new TrackSpline(MAP.controlPoints, MAP.halfWidth);
  r.near("spline length = DSL length", sp.length, roadLength(spec.segments), 1);
  // the spline smooths curvature over ~7 m, so a straight's window keeps 30 m off the corners around it
  const k = (a: number, b: number): number => maxCurvature(sp, a + 30, b - 30);
  const mean = (a: number, b: number): number => meanCurvature(sp, a + 30, b - 30);
  r.ok("start straight is straight", k(0, zone("bendsIn")) < 1 / 1500);
  r.range("S-bends: radius 120-150 m", 1 / mean(zone("bendsIn") + 70, zone("bendsOut") - 70), 120, 150);
  r.ok("braking straight is straight", k(zone("bendsOut") + 20, zone("hairpinIn") - 20) < 1 / 1500);
  r.range("hairpin: radius 22-30 m", 1 / mean(zone("hairpinIn") + 10, zone("hairpinOut") - 10), 22, 30);
  r.ok(
    "grassHint on a straight, 60 m after the hairpin",
    k(zone("hairpinOut") + 15, zone("grassHint") + 20) < 1 / 1500 && zone("grassHint") - zone("hairpinOut") === 60,
  );
  r.ok(">= 200 m straight before sweeperIn", k(zone("sweeperIn") - 200, zone("sweeperIn") - 5) < 1 / 1500);
  r.range("sweeper: radius 65-90 m", 1 / mean(zone("sweeperIn") - 10, zone("sweeperOut") + 10), 65, 90);
  r.ok(
    "kicker straight (pad to ramp, to the next zone) straight",
    k(zone("sweeperOut") + 20, zone("itemsCard") - 100) < 1 / 1500,
  );
  r.ok("chapter 3 bends are gentle (radius >= 350 m)", k(zone("itemsCard") - 100, zone("pairOut") + 100) < 1 / 350);
  r.ok("chain zones on a straight", k(zone("chainAim") - 20, zone("pairOut")) < 1 / 1500);
  r.ok("harpoon straight: harpoonAim to breakOut", k(zone("harpoonAim") - 20, zone("breakOut") + 10) < 1 / 1500);
  r.range(
    "anchor hairpin: radius 24-34 m",
    1 / mean(zone("anchorIn") + 20, zone("anchorIn") + 10 + Math.PI * 28 - 10),
    24,
    34,
  );
  r.ok("ramZone: >= 200 m straight", k(zone("ramZone") - 20, zone("ramZone") + 200) < 1 / 1500);
  r.ok("smokeZone: >= 300 m straight", k(zone("smokeZone"), zone("smokeZone") + 300) < 1 / 1500);
  for (const d of ["oilDrop", "spikesDrop", "mineDrop", "barrierDrop"])
    r.ok(`${d}: >= 220 m of straight or very gentle road after it`, k(zone(d), zone(d) + 220) < 1 / 600);
  r.ok("flaresZone: >= 350 m straight", k(zone("flaresZone"), zone("flaresZone") + 350) < 1 / 1500);
  r.ok("guardZone: >= 300 m straight", k(zone("guardZone"), zone("guardZone") + 300) < 1 / 1500);
  r.ok("boostZone: >= 400 m straight", k(zone("boostZone"), zone("boostZone") + 400) < 1 / 1500);
  r.ok("chapter 5 zones on a straight", k(zone("damageZone") - 50, zone("scoreZone") + 90) < 1 / 1500);
  // no zone sits in a corner except the ones the script sets in one
  const corner = new Set([
    "bendsIn",
    "bendsOut",
    "hairpinIn",
    "hairpinOut",
    "sweeperIn",
    "sweeperMid",
    "sweeperOut",
    "anchorIn", // the card sits 10 m before the anchor hairpin: the post must be within the grapple's 30 m reach
  ]);
  for (const z of MAP.tutorialZones!) {
    if (corner.has(z.id)) continue;
    r.ok(
      `${z.id}: not in a corner`,
      k(z.distance - 10, z.distance + 10) < 1 / 450,
      `curvature radius ${(1 / Math.max(1e-9, k(z.distance - 10, z.distance + 10))).toFixed(0)} m`,
    );
  }
  r.ok(
    "chapter 3 road is 14-16 m wide",
    [zone("itemsCard"), zone("tailOut")].every((d) => sp.frame(d).hw * 2 >= 14 && sp.frame(d).hw * 2 <= 16),
  );
  r.ok(
    "chapter 1 road is 12-14+ m wide on the straights",
    [zone("bendsIn"), zone("brakeBoard")].every((d) => sp.frame(d).hw * 2 >= 12),
  );
}

function placements(r: UnitRecorder): void {
  const sp = new TrackSpline(MAP.controlPoints, MAP.halfWidth);
  const lat = (d: TrackPlacement): number => d.lateral;
  // chapter 2
  const pad = MAP.boostPads.map((p) => p.distance).filter((d) => d > zone("boostPad") && d <= zone("boostPad") + 80);
  r.eq("a boost pad within 80 m after boostPad", pad.length, 1);
  const ramps = (MAP.ramps ?? []).filter((x) => x.distance > zone("rampIn") && x.distance <= zone("rampIn") + 120);
  r.ok(
    "a kicker with an air box within 120 m after rampIn",
    ramps.length === 1 && ramps[0]!.kind === "kicker" && ramps[0]!.airBox === true,
  );
  // chapter 3
  const seeker = dummiesIn(zone("seekerAim") + 60, zone("seekerAim") + 130);
  r.ok(
    "seekerAim: 1 dummy ~90 m ahead, right of centre",
    seeker.length === 1 && seeker[0]!.lateral > 1,
    seeker.map((d) => d.distance).join(),
  );
  const darts = dummiesIn(zone("dartsAim") + 60, zone("dartsAim") + 110);
  r.ok(
    "dartsAim: 2 dummies side by side ~80 m ahead",
    darts.length === 2 &&
      darts[0]!.distance === darts[1]!.distance &&
      darts
        .map(lat)
        .sort((a, b) => a - b)
        .join() === "-3.5,1",
  );
  // v24: a car driving straight down the middle hits one of them with Darts (unguided, fuse `TUNING.weapons.darts.fuseRadius`)
  r.ok(
    "dartsAim: a dummy within the dart fuse radius of the road centre line",
    darts.some((d) => Math.abs(d.lateral) < TUNING.weapons.darts.fuseRadius - 0.2),
    darts.map(lat).join(),
  );
  const hornet = dummiesIn(zone("hornetAim") + 60, zone("hornetAim") + 125);
  r.ok(
    "hornetAim: 3 dummies at ~70 / 90 / 110 m, a drivable gap",
    hornet.length === 3 && new Set(hornet.map((d) => d.distance)).size === 3,
  );
  const gat = dummiesIn(zone("gatlingAim") + 40, zone("gatlingAim") + 100);
  r.ok("gatlingAim: 2 dummies at ~50 and ~90 m", gat.length === 2 && gat[0]!.distance < gat[1]!.distance);
  for (const [id, out] of [
    ["seekerAim", "seekerOut"],
    ["dartsAim", "dartsOut"],
    ["hornetAim", "hornetOut"],
    ["gatlingAim", "gatlingOut"],
  ] as const)
    r.ok(
      `${id}: its dummies are before ${out}`,
      dummiesIn(zone(id), zone(out)).length > 0 &&
        MAP.dummies.every((d) => !(d.distance >= zone(id) && d.distance < zone(out)) || d.distance < zone(out) - 20),
    );
  for (const [id, out] of [
    ["lookBackAim", "lookBackOut"],
    ["tailAim", "tailOut"],
  ] as const) {
    const side = dummiesIn(zone(id) - 60, zone(id) - 20);
    r.ok(
      `${id}: a pair at the road sides 20-60 m BEHIND it`,
      side.length === 2 &&
        side.every((d) => Math.abs(d.lateral) >= 4 && Math.abs(d.lateral) <= sp.frame(d.distance).hw - 1) &&
        side[0]!.lateral === -side[1]!.lateral,
    );
    r.ok(`${id}: no dummy ahead of it before ${out}`, dummiesIn(zone(id), zone(out)).length === 0);
  }
  // chapter 3 (v23): the chain shot
  const chain = dummiesIn(zone("chainAim") + 40, zone("chainAim") + 90);
  r.ok(
    "chainAim: 1 dummy ~60 m ahead, off centre but inside the span",
    chain.length === 1 && Math.abs(chain[0]!.lateral) <= 2,
  );
  const pair = dummiesIn(zone("pairAim") + 40, zone("pairAim") + 90);
  r.ok(
    "pairAim: 2 dummies side by side ~60 m ahead, inside one chain span",
    pair.length === 2 &&
      pair[0]!.distance === pair[1]!.distance &&
      Math.abs(pair[0]!.lateral + pair[1]!.lateral) < 1e-9 &&
      Math.abs(pair[0]!.lateral) * 2 + 1.9 <= 3.5 + 1.9, // the footprints (1.9 m wide) must touch a 3.5 m span at both ends
  );
  // chapter 4 (v23): front items
  const harpoon = dummiesIn(zone("harpoonAim") + 20, zone("harpoonAim") + 70);
  r.ok(
    "harpoonAim: 1 dummy ~50 m ahead (inside the 60 m harpoon reach), dead ahead",
    harpoon.length === 1 && Math.abs(harpoon[0]!.lateral) <= 1,
  );
  const ram = dummiesIn(zone("ramZone") + 60, zone("ramZone") + 100);
  r.ok("ramZone: 1 dummy in the middle of the lane ~80 m ahead", ram.length === 1 && Math.abs(ram[0]!.lateral) <= 1);
  r.eq("chapter 4 has two dummies: harpoon and ram", dummiesIn(zone("frontIntro"), zone("rookieIntro")).length, 2);
  r.eq("chapter 5 (rear) has no dummy", dummiesIn(zone("rookieIntro"), zone("damageZone")).length, 0);
  r.eq("no dummy within 400 m after flaresZone", dummiesIn(zone("flaresZone"), zone("flaresZone") + 400).length, 0);
  r.eq("no dummy within 400 m after guardZone", dummiesIn(zone("guardZone"), zone("guardZone") + 400).length, 0);
  r.eq("dummies: 17 on the road + 10 in the playground", MAP.dummies.length, 27);
  // the anchor post: at the centre of the first hairpin, inside the grapple's reach from the card, and alone
  const posts = MAP.posts ?? [];
  r.eq("three marked posts: the anchor and two in the playground", posts.length, 3);
  r.ok(
    "the post is 10 m after anchorIn (the hairpin start) and 28 m off the line, on the inside (right)",
    posts.length >= 1 && posts[0]!.distance === zone("anchorIn") + 10 && posts[0]!.lateral === 28,
  );
  r.ok(
    "every dummy and row box lies on the road",
    MAP.dummies.every((d) => d.distance >= zone("playground") || Math.abs(d.lateral) <= sp.frame(d.distance).hw - 1) &&
      rows().every((d) => sp.frame(d).hw >= 6),
  );
  // every give step with a zone has an item row between the previous step's zone and its own
  let prev: number | null = null;
  for (const st of TUTORIAL_STEPS) {
    if (st.at === null) continue;
    const here = zone(st.at);
    if (st.give && prev !== null) {
      const have = rows().filter((d) => d >= prev! - 60 && d < here);
      r.ok(
        `step ${st.id}: an item row between the previous step's zone and ${st.at}`,
        have.length >= 1,
        `${have.join()}`,
      );
    }
    prev = here;
  }
  // v24: Reset / a wreck / a restart put the player at a step's checkpoint: never on a parked dummy (15 m clear of every dummy
  // within 4 m of the road centre line, along the lap distance)
  for (const st of TUTORIAL_STEPS) {
    const cp = stepCheckpoint(st, (id: TutorialZoneId) => zone(id), null);
    if (!cp) {
      r.ok(`step ${st.id}: no checkpoint of its own (at: null: where the previous step ended)`, st.at === null);
      continue;
    }
    const near = MAP.dummies.filter((d) => Math.abs(d.lateral) <= 4 && Math.abs(d.distance - cp.s) < 15);
    r.ok(
      `step ${st.id}: its checkpoint (${cp.s.toFixed(0)} m) is 15 m clear of every dummy near the line`,
      near.length === 0 && cp.s > 20,
      near.map((d) => d.distance).join(),
    );
  }
  // chapter 5
  const kit = (MAP.repairKits ?? []).filter((k) => k.distance < zone("playground"));
  r.ok(
    "repair kit between repairIn and repairOut, ~80 m after repairIn, off centre",
    kit.length === 1 &&
      kit[0]!.distance > zone("repairIn") &&
      kit[0]!.distance < zone("repairOut") &&
      Math.abs(kit[0]!.distance - zone("repairIn") - 80) < 5 &&
      kit[0]!.lateral > 1 &&
      kit[0]!.lateral <= 4,
  );
  // checkpoints
  const cps = MAP.checkpoints ?? [];
  r.ok(
    "checkpoints ascending",
    cps.every((d, i) => i === 0 || d > cps[i - 1]!),
  );
  const near = (d: number, lo: number, hi: number): boolean => cps.some((c) => c >= d - hi && c <= d - lo);
  r.ok("a gate just before bendsIn", near(zone("bendsIn"), 0, 60));
  r.ok(
    "a gate before sweeperIn - 250 (after the hairpin)",
    cps.some((c) => c > zone("hairpinOut") && c <= zone("sweeperIn") - 200),
  );
  r.ok("a gate at itemsCard - 100", near(zone("itemsCard"), 80, 120));
  r.ok("a gate just before rookieIntro", near(zone("rookieIntro"), 0, 40));
  r.ok("a gate just before damageZone", near(zone("damageZone"), 0, 40));
  r.ok(
    "no gate after the last chapter: nothing between the playground's U-turn and the finish line can be missed",
    cps.every((c) => c < zone("playground") - 500),
  );
  const fz = rampFlightZones(sp, MAP.ramps ?? []);
  r.ok(
    "no gate in a ramp's flight zone",
    cps.every((c) => fz.every(([a, b]) => c < a - 3 || c > b + 3)),
  );
  r.ok(
    "gates at most 950 m apart",
    cps.every((c, i) => c - (i === 0 ? 0 : cps[i - 1]!) <= 950) && sp.length - cps[cps.length - 1]! <= 3000,
  );
}

/** World position of a lap-distance / lateral placement (heading 0 = +Z, lateral + = right). */
function worldOf(sp: TrackSpline, p: TrackPlacement): { x: number; z: number } {
  const f = sp.frame(p.distance);
  return { x: f.x + Math.cos(f.heading) * p.lateral, z: f.z - Math.sin(f.heading) * p.lateral };
}

/** Distance from (x, z) to the rectangle (0 inside). */
function rectDistance(x: number, z: number, m = 0): number {
  const R = PLAYGROUND_RECT;
  return Math.hypot(Math.max(R.minX + m - x, 0, x - (R.maxX - m)), Math.max(R.minZ + m - z, 0, z - (R.maxZ - m)));
}

function playground(r: UnitRecorder): void {
  const R = PLAYGROUND_RECT;
  const sp = new TrackSpline(MAP.controlPoints, MAP.halfWidth);
  const roadX = sp.frame(zone("playground") + 20).x;
  r.range("playground: 150-200 m wide", R.maxX - R.minX, 150, 200);
  r.range("playground: 250-300 m long", R.maxZ - R.minZ, 250, 300);
  r.ok(
    "playground: centred on the road, which runs straight through it from end to end",
    Math.abs((R.minX + R.maxX) / 2 - roadX) < 0.5 &&
      [R.minZ, (R.minZ + R.maxZ) / 2, R.maxZ].every((z, i) => {
        const f = sp.frame(zone("playground") + 20 + (i * (R.maxZ - R.minZ)) / 2);
        return Math.abs(f.x - roadX) < 0.5 && Math.abs(f.z - z) < 1 && Math.abs(Math.sin(f.heading)) < 1e-3;
      }),
  );
  r.ok(
    "playground: >= 100 m of road between scoreZone and the zone; the zone is 20 m before the entrance",
    zone("playground") - zone("scoreZone") >= 100 && Math.abs(sp.frame(zone("playground")).z + 20 - R.minZ) < 1,
  );
  r.ok("playground: the finish line is beyond the area, on the same straight", sp.frame(sp.length - 1).z > R.maxZ + 50);
  // props
  const inArea = (d: number): boolean => d >= zone("playground");
  const boxes: { x: number; z: number }[] = [];
  const singles = MAP.pickups.filter((p) => inArea(p.distance));
  for (const p of singles) boxes.push(worldOf(sp, p));
  const rowSpots = (MAP.itemRows ?? []).filter((w) => inArea(w.distance));
  for (const w of rowSpots) {
    const n = w.count;
    const sep = w.spacing ?? TUNING.pickup.rowSpacing;
    for (let i = 0; i < n; i++)
      boxes.push(worldOf(sp, { distance: w.distance, lateral: (w.lateral ?? 0) + (i - (n - 1) / 2) * sep }));
  }
  r.ok(
    "playground: >= 24 single boxes and 2 item rows",
    singles.length >= 24 && rowSpots.length === 2,
    `${singles.length}`,
  );
  r.ok(
    "playground: every box is inside the paved rect (5 m in)",
    boxes.every((b) => rectDistance(b.x, b.z, 5) === 0),
  );
  const dummies = MAP.dummies.filter((d) => inArea(d.distance)).map((d) => ({ d, ...worldOf(sp, d) }));
  r.eq("playground: 10 dummies", dummies.length, 10);
  r.ok(
    "playground: every dummy is inside the paved rect (5 m in)",
    dummies.every((d) => rectDistance(d.x, d.z, 5) === 0),
  );
  r.ok(
    "playground: every dummy >= 8 m off the road centre line",
    dummies.every((d) => Math.abs(d.x - roadX) >= 8),
  );
  const zp = sp.frame(zone("playground"));
  r.ok(
    "playground: no dummy within 30 m of the zone point",
    dummies.every((d) => Math.hypot(d.x - zp.x, d.z - zp.z) >= 30),
  );
  const heads = new Set(dummies.map((d) => d.d.headingOffset ?? 0));
  r.ok("playground: dummies in different headings", heads.size >= 8);
  let nearest = Infinity;
  for (const d of dummies) for (const b of boxes) nearest = Math.min(nearest, Math.hypot(d.x - b.x, d.z - b.z));
  r.ok("playground: no box within 12 m of a dummy", nearest >= 12, `nearest ${nearest.toFixed(1)} m`);
  const kits = (MAP.repairKits ?? []).filter((k) => inArea(k.distance));
  r.ok(
    "playground: one repair kit, off the centre line, inside the rect",
    kits.length === 1 &&
      Math.abs(kits[0]!.lateral) >= 8 &&
      rectDistance(worldOf(sp, kits[0]!).x, worldOf(sp, kits[0]!).z, 5) === 0,
  );
  const posts = (MAP.posts ?? []).filter((p) => inArea(p.distance));
  r.ok(
    "playground: two posts, off the centre line, inside the rect",
    posts.length === 2 &&
      posts.every((p) => Math.abs(p.lateral) >= 15 && rectDistance(worldOf(sp, p).x, worldOf(sp, p).z, 5) === 0),
  );
  // the centre line is clear: nothing but item-row boxes within 8 m of it
  const clear = [...dummies.map((d) => d), ...posts.map((p) => worldOf(sp, p)), ...kits.map((k) => worldOf(sp, k))];
  r.ok(
    "playground: the centre line is clear (no dummy, post or kit within 8 m of it)",
    clear.every((c) => Math.abs(c.x - roadX) >= 8),
  );
  r.ok(
    "playground: no single box on the centre line (>= 20 m off)",
    singles.every((p) => Math.abs(p.lateral) >= 20),
  );
  r.ok(
    "playground: the area is paved terrain, with 20 m of scenery clearance",
    MAP.terrain.paved?.length === 1 && MAP.terrain.paved[0] === R && (MAP.terrain.pavedClear ?? 0) >= 20,
  );
}

function playgroundBoundary(r: UnitRecorder): void {
  const R = PLAYGROUND_RECT;
  const prep = runSync(prepareTrack(MAP));
  const polys = prep.boundary.map((c) => c.map((p): [number, number] => [p.x, p.z]));
  // even-odd over every contour: the outer loop is the wall, islands are holes
  const inside = (x: number, z: number): boolean =>
    polys.reduce((n, poly) => n + (pointInPolygon(poly, x, z) ? 1 : 0), 0) % 2 === 1;
  const cx = (R.minX + R.maxX) / 2;
  const cz = (R.minZ + R.maxZ) / 2;
  const pts: [number, number][] = [];
  for (let u = 0; u <= 10; u++)
    for (let v = 0; v <= 10; v++)
      pts.push([R.minX + ((R.maxX - R.minX) * u) / 10, R.minZ + ((R.maxZ - R.minZ) * v) / 10]);
  r.ok(
    "boundary: every sample point of the area, corners included, is drivable",
    pts.every(([x, z]) => inside(x, z)),
  );
  r.ok(
    "boundary: 30 m outside each edge and corner is still inside the wall (a wall 40 m out)",
    [
      [R.minX - 30, cz],
      [R.maxX + 30, cz],
      [cx, R.minZ - 30],
      [cx, R.maxZ + 30],
    ].every(([x, z]) => inside(x!, z!)),
  );
  r.ok(
    "boundary: 50 m east of the area and off its north-east corner are outside the wall, 22 m diagonal off the corner inside",
    !inside(R.maxX + 50, cz) &&
      !inside(R.maxX + 35, R.maxZ + 35) &&
      inside(R.maxX + 22, R.maxZ + 22) &&
      inside(R.maxX + 22, R.minZ - 22),
  );
  // elsewhere the wall is the usual 40 m from the road edge: a point 30 m off the road beside the start straight is inside, 50 m is not
  const sp = prep.spline;
  const f = sp.frame(300);
  const side = (m: number): [number, number] => [
    f.x + Math.cos(f.heading) * (f.hw + m),
    f.z - Math.sin(f.heading) * (f.hw + m),
  ];
  r.ok("boundary: 30 m off the start straight inside, 50 m outside", inside(...side(30)) && !inside(...side(50)));
  // scenery: nothing solid within 18 m of the paved area
  let near = Infinity;
  for (const o of prep.solid.obstacles) near = Math.min(near, rectDistance(o.x, o.z));
  r.ok("scenery: no tree or rock within 18 m of the playground", near >= 18, `nearest ${near.toFixed(1)} m`);
}

export function tutorialMapSuites(): UnitSuite[] {
  return [
    { name: "unit: tutorial map zones", run: zones },
    { name: "unit: tutorial map registry", run: registry },
    { name: "unit: tutorial map road", run: road },
    { name: "unit: tutorial map placements", run: placements },
    { name: "unit: tutorial map playground", run: playground },
    { name: "unit: tutorial map playground boundary", run: playgroundBoundary },
  ];
}
