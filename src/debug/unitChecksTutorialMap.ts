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
import { TRAINING_GROUNDS } from "../maps/trainingGrounds";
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
  r.eq("one lap, easy, one repair kit", [MAP.defaultLaps, MAP.difficulty, MAP.repairKits?.length], [1, "easy", 1]);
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
  r.eq("dummies: 17 in all", MAP.dummies.length, 17);
  // the anchor post: at the centre of the first hairpin, inside the grapple's reach from the card, and alone
  const posts = MAP.posts ?? [];
  r.eq("one marked post", posts.length, 1);
  r.ok(
    "the post is 10 m after anchorIn (the hairpin start) and 28 m off the line, on the inside (right)",
    posts.length === 1 && posts[0]!.distance === zone("anchorIn") + 10 && posts[0]!.lateral === 28,
  );
  r.ok(
    "every dummy and row box lies on the road",
    MAP.dummies.every((d) => Math.abs(d.lateral) <= sp.frame(d.distance).hw - 1) &&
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
  const kit = MAP.repairKits ?? [];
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

export function tutorialMapSuites(): UnitSuite[] {
  return [
    { name: "unit: tutorial map zones", run: zones },
    { name: "unit: tutorial map registry", run: registry },
    { name: "unit: tutorial map road", run: road },
    { name: "unit: tutorial map placements", run: placements },
  ];
}
