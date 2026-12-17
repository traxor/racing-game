// Training Grounds: the tutorial's map (docs/PLAN-v16-tutorial.md, src/tutorial/script.ts). A hidden map: in ALL_MAPS (so
// getMap and the caches find it) but in neither MAPS nor DEV_MAPS. Flat day grassland, light scenery, one lap, five
// chapters one after the other, separated by plain links so no freeze lands in a corner:
//   1 driving      start straight, S-bends, a braking straight into a hairpin
//   2 handling     a long straight, one 180 degree sweeper, a boost pad, a kicker with an air box
//   3 roof weapons a wide gently bending range with parked dummies (the targets) and an item row before each weapon
//   4 front items  (v23) the Grapple: a harpoon on a dummy, the Rookie's harpoon to break free of, a painted post to swing
//                  round in a hairpin pair; then the Ram plate on a dummy
//   5 rear items   the Rookie follows; drops, flares, smoke, rear guard, a long boost straight
//   6 survival     damage, the repair kit, reset, the scoreboard
//   7 hazards      (v31, tutorial version 4) a level crossing with a train on a timetable, a puddle at speed, a mandatory jump
//                  over a gap, a rockfall under a bluff: all four on the closing straight, then the playground and the finish
// Everything is placed from the zone distances below (lap metres from the start line), so moving a zone moves its
// props. The script names the zones by id (TUTORIAL_ZONE_IDS); `tutorialZones` lists them in that order, ascending.
import { buildRoad, closureError, roadLength, roadPoseAt } from "./roadDsl";
import type { RoadSegment, RoadSpec, WidthSection } from "./roadDsl";
import type {
  ItemRow,
  MandatoryJumpSpec,
  MapDefinition,
  PostSpec,
  RampSpec,
  RockfallZoneSpec,
  SetPieceSpec,
  SurfaceRange,
  TrackPlacement,
  TutorialZone,
  WorldEventSpec,
} from "./types";

const DEG = Math.PI / 180;
const arc = (turn: number, radius: number): number => Math.abs(turn) * DEG * radius;
const TUTORIAL_MAP_ID = "training-grounds"; // = TUTORIAL_MAP_ID in ./index (not imported: index imports this file)

// ------------------------------------------------------------------ zones (lap distance from the start line, m)
// chapter 1: driving. S-bends (radius 140), a braking straight, a hairpin (radius 26)
const BENDS_IN = 275; // >= 250 m of start straight (the spawn is 5 m behind the line)
const BEND_R = 140;
const BENDS_OUT = BENDS_IN + arc(30, BEND_R) + arc(60, BEND_R) + arc(30, BEND_R);
const HAIRPIN_R = 26;
const HAIRPIN_IN = 760;
const BRAKE_BOARD = HAIRPIN_IN - 100; // full braking from ~190 km/h to 80 takes ~57 m; the hairpin holds ~80 at full throttle
const HAIRPIN_OUT = HAIRPIN_IN + arc(180, HAIRPIN_R);
const GRASS_HINT = HAIRPIN_OUT + 60;
// chapter 2: handling. A 180 degree sweeper (radius 70), the pad just after it, a kicker on the straight after
const SWEEPER_R = 70;
const SWEEPER_IN = 1110; // 268 m of straight after the hairpin
const SWEEPER_OUT = SWEEPER_IN + arc(180, SWEEPER_R);
const SWEEPER_MID = SWEEPER_IN + arc(180, SWEEPER_R) / 2;
const BOOST_PAD_AT = SWEEPER_OUT + 70; // the pad
const BOOST_PAD = BOOST_PAD_AT - 40; // zone: 40 m before the pad
const RAMP_LIP = BOOST_PAD_AT + 140; // the kicker's lip
const RAMP_IN = RAMP_LIP - 70;
// chapter 3: roof weapons. An item row ~70 m before each weapon zone, dummies ahead of it
const ITEMS_CARD = 1780;
const ROW_ITEMS = ITEMS_CARD - 50;
const SEEKER_AIM = ITEMS_CARD + 90;
const SEEKER_OUT = SEEKER_AIM + 170;
const DARTS_AIM = SEEKER_OUT + 130;
const ROW_DARTS = DARTS_AIM - 70;
const DARTS_OUT = DARTS_AIM + 160;
const HORNET_AIM = DARTS_OUT + 130;
const ROW_HORNET = HORNET_AIM - 70;
const HORNET_OUT = HORNET_AIM + 180;
const GATLING_AIM = HORNET_OUT + 130;
const ROW_GATLING = GATLING_AIM - 70;
const GATLING_OUT = GATLING_AIM + 170;
const LOOKBACK_AIM = GATLING_OUT + 150;
const ROW_LOOKBACK = LOOKBACK_AIM - 110;
const LOOKBACK_DUMMIES = LOOKBACK_AIM - 40; // the pair the player has just passed
const LOOKBACK_OUT = LOOKBACK_AIM + 150;
const TAIL_AIM = LOOKBACK_OUT + 150;
const ROW_TAIL = TAIL_AIM - 110;
const TAIL_DUMMIES = TAIL_AIM - 40;
const TAIL_OUT = TAIL_AIM + 150;
// v23: the Chain shot (one dummy, then a pair side by side)
const CHAIN_AIM = TAIL_OUT + 110;
const ROW_CHAIN = CHAIN_AIM - 70;
const CHAIN_OUT = CHAIN_AIM + 150;
const PAIR_AIM = CHAIN_OUT + 110;
const ROW_PAIR = PAIR_AIM - 70;
const PAIR_OUT = PAIR_AIM + 150;
// v26: the Skyhammer card stands at pairOut; its item row is 40 m before it, after the pair dummies
const ROW_SKY = PAIR_OUT - 40;
// the link between chapters 3 and 4: a U-turn (radius U1_R) back south
const U1_R = 120;
const U1_IN = PAIR_OUT + 130;
const U1_OUT = U1_IN + arc(180, U1_R);
// chapter 4: front items (v23). A harpoon straight, the Rookie's harpoon straight, then a hairpin pair: the first turns round
// a marked post (the anchor), the second brings the road back south; the Ram plate dummy follows
const FRONT_INTRO = U1_OUT + 80;
const ROW_FRONT = FRONT_INTRO - 70;
const HARPOON_AIM = FRONT_INTRO + 130;
const ROW_HARPOON = HARPOON_AIM - 60;
const HARPOON_DUMMY = HARPOON_AIM + 50;
const HARPOON_OUT = HARPOON_AIM + 180;
const BREAK_IN = HARPOON_OUT + 110;
const BREAK_OUT = BREAK_IN + 260;
const ANCHOR_R = 28; // the post stands at the centre of this hairpin
const ANCHOR_IN = BREAK_OUT + 110; // the card: about 10 m before the hairpin, so the post is in reach (30 m) of the press
const ANCHOR_START = ANCHOR_IN + 10;
const ROW_ANCHOR = ANCHOR_IN - 60;
const ANCHOR_END = ANCHOR_START + arc(180, ANCHOR_R);
const ANCHOR_OUT = ANCHOR_END + 40;
const BACK_R = 30;
const BACK_START = ANCHOR_END + 90;
const BACK_END = BACK_START + arc(180, BACK_R);
const RAM_ZONE = BACK_END + 110; // its dummy lies 80 m ahead
const ROW_RAM = RAM_ZONE - 70;
const RAM_OUT = RAM_ZONE + 150;
// chapter 5: rear items. The Rookie follows; no dummy at all
const ROOKIE_INTRO = RAM_OUT + 130;
const OIL_DROP = ROOKIE_INTRO + 120;
const SPIKES_DROP = OIL_DROP + 240;
const MINE_DROP = SPIKES_DROP + 240;
const BARRIER_DROP = MINE_DROP + 240; // each drop has >= 240 m of road after it
const FLARES_ZONE = BARRIER_DROP + 250; // start of a 370 m straight
const SMOKE_ZONE = FLARES_ZONE + 370; // start of a 330 m straight: the Rookie's missile, then the hint
const SMOKE_BACK = SMOKE_ZONE + 200;
const GUARD_ZONE = SMOKE_BACK + 140; // start of a 340+ m straight
const BOOST_ZONE = GUARD_ZONE + 340; // start of a 400+ m straight
const BOOST_OUT = BOOST_ZONE + 250;
// chapter 6: survival
const DAMAGE_ZONE = BOOST_OUT + 170;
const REPAIR_IN = DAMAGE_ZONE + 120;
const REPAIR_KIT = REPAIR_IN + 80;
const REPAIR_OUT = REPAIR_IN + 150;
const RESET_ZONE = REPAIR_OUT + 100;
const SCORE_ZONE = RESET_ZONE + 100;
// chapter 7 (v31): the world hazards sit on the closing straight, so the link before the last U-turn is `CH7_LINK` longer: the
// loop must close, and the closing straight is as long as the southbound run plus a constant
const CH7_LINK = 170;
const U2_IN = SCORE_ZONE + 120 + CH7_LINK; // the link back to the start straight: a U-turn whose radius closes the loop

// ------------------------------------------------------------------ road
/** Curves by lap distance (turn degrees, + = right); straights fill the gaps. Net turn of the lap: -360 (counter-clockwise). */
const CURVES: { at: number; turn: number; radius: number }[] = [
  // chapter 1: S-bends west (away from the hairpin's return leg), the hairpin east
  { at: BENDS_IN, turn: -30, radius: BEND_R },
  { at: BENDS_IN + arc(30, BEND_R), turn: 60, radius: BEND_R },
  { at: BENDS_IN + arc(30, BEND_R) + arc(60, BEND_R), turn: -30, radius: BEND_R },
  { at: HAIRPIN_IN, turn: 180, radius: HAIRPIN_R },
  // chapter 2: the sweeper turns east, away from the start area, and leaves north
  { at: SWEEPER_IN, turn: -180, radius: SWEEPER_R },
  // chapter 3: gentle bends in the gaps between the weapon zones (net zero)
  { at: SEEKER_OUT + 10, turn: 8, radius: 500 },
  { at: DARTS_OUT + 10, turn: -8, radius: 500 },
  { at: HORNET_OUT + 10, turn: 8, radius: 500 },
  { at: GATLING_OUT + 10, turn: -8, radius: 500 },
  // link: U-turn back south
  { at: U1_IN, turn: -180, radius: U1_R },
  // chapter 4: the hairpin pair (right round the post, then left: the road is heading south again, shifted west)
  { at: ANCHOR_START, turn: 180, radius: ANCHOR_R },
  { at: BACK_START, turn: -180, radius: BACK_R },
  // chapter 4: a wide, very gentle S on the Rookie's straight (net zero)
  { at: OIL_DROP + 30, turn: 12, radius: 800 },
  { at: MINE_DROP + 30, turn: -12, radius: 800 },
];

/** Segments of the road for a final U-turn of radius `r2` and a closing straight `lfin`. */
function segments(r2: number, lfin: number): RoadSegment[] {
  const out: RoadSegment[] = [];
  let cur = 0;
  for (const c of [...CURVES, { at: U2_IN, turn: -180, radius: r2 }]) {
    out.push({ straight: c.at - cur }, { turn: c.turn, radius: c.radius });
    cur = c.at + arc(c.turn, c.radius);
  }
  out.push({ straight: lfin });
  return out;
}

/** Newton on the end pose: the last U-turn's radius and the closing straight bring the road back to the start line. */
function solveClosure(): { r2: number; lfin: number } {
  let r2 = 54;
  let lfin = 350;
  const err = (a: number, b: number): [number, number] => {
    const e = closureError({ segments: segments(a, b) });
    return [e.dx, e.dz];
  };
  for (let i = 0; i < 40; i++) {
    const e = err(r2, lfin);
    const d = 0.01;
    const er = err(r2 + d, lfin);
    const el = err(r2, lfin + d);
    const j00 = (er[0] - e[0]) / d;
    const j01 = (el[0] - e[0]) / d;
    const j10 = (er[1] - e[1]) / d;
    const j11 = (el[1] - e[1]) / d;
    const det = j00 * j11 - j01 * j10;
    r2 -= (j11 * e[0] - j01 * e[1]) / det;
    lfin -= (-j10 * e[0] + j00 * e[1]) / det;
  }
  return { r2, lfin };
}
const CLOSE = solveClosure();
const SEGMENTS = segments(CLOSE.r2, CLOSE.lfin);
const LENGTH = roadLength(SEGMENTS);

// ------------------------------------------------------------------ the playground (the free-roam area after the tutorial)
// The closing straight (x = TRAINING_GROUNDS_ROAD_SPEC.x, heading +Z, ~990 m long after the last U-turn U2) runs through
// a flat paved rectangle PG_WIDTH wide and PG_LENGTH long, centred on the road: item boxes, parked dummies, a repair
// kit and two grapple posts, no scenery near it. A car that just drives on reaches the finish line (no gate in the area).
const U2_OUT = LENGTH - CLOSE.lfin; // lap distance where the closing straight starts
const PG_ENTRY = 845; // metres from U2_OUT to the area's south edge (the entrance): chapter 7 comes first
const PG_LENGTH = 260; // along the road
const PG_HALF = 90; // half width across the road: 180 m
const PG_START = U2_OUT + PG_ENTRY; // lap distance of the entrance
const PLAYGROUND_AT = PG_START - 20; // the zone: 20 m before the entrance
const PG_ROAD_X = -46; // = the road's x (RoadSpec.x): the closing straight runs along it
// the start line's z: the lap's bounding box is centred on the flat terrain (the longer lap of chapter 7 moved it north)
const ROAD_Z0 = -1102;

// ------------------------------------------------------------------ chapter 7: world hazards (lap distances; c = metres after U2_OUT)
const C7 = U2_OUT;
const CROSS_IN = C7 + 40; // the crossing card; the rails lie 80 m on
const CROSS_AT = C7 + 120; // the rails cross the road here
const CROSS_OUT = C7 + 160;
const PUDDLE_WARN = C7 + 180; // the puddle card
const PUDDLE_FROM = C7 + 265; // the puddle (a `puddle` surface range): aquaplaning above ~100 km/h
const PUDDLE_TO = C7 + 295;
const PUDDLE_IN = PUDDLE_FROM;
const JUMP_IN = C7 + 335; // the jump card, in the run-up
const JUMP_LIP = C7 + 520; // the kicker's lip: its run-up zone starts after the puddle (run-up >= TUNING.world.jump.minRunUpM)
const JUMP_GAP = 28; // the same kicker and gap as Iron Gorge
const JUMP_OUT = JUMP_LIP + JUMP_GAP + 55;
const ROCK_IN = C7 + 625; // the rockfall card: past the jump's landing
const ROCK_FROM = C7 + 690; // the road range the boulders land on, under a bluff on the left
const ROCK_TO = C7 + 735;
const ROCK_OUT = C7 + 750;

/** World rectangle of the paved area (heading +Z: lap distance and z grow together, lateral + = +x). */
const PG_Z0 = ROAD_Z0 - CLOSE.lfin + PG_ENTRY;
export const PLAYGROUND_RECT = {
  minX: PG_ROAD_X - PG_HALF,
  maxX: PG_ROAD_X + PG_HALF,
  minZ: PG_Z0,
  maxZ: PG_Z0 + PG_LENGTH,
};
/** A place in the area: `a` metres from the entrance along the road, `u` metres right of the road centre line. */
const pg = (a: number, u: number, headingOffset?: number): TrackPlacement => ({
  distance: PG_START + a,
  lateral: u,
  ...(headingOffset === undefined ? {} : { headingOffset }),
});

/** The zones in the order of TUTORIAL_ZONE_IDS (src/tutorial/script.ts), ascending. */
export const TRAINING_ZONES: TutorialZone[] = [
  { id: "bendsIn", distance: BENDS_IN },
  { id: "bendsOut", distance: BENDS_OUT },
  { id: "brakeBoard", distance: BRAKE_BOARD },
  { id: "hairpinIn", distance: HAIRPIN_IN },
  { id: "hairpinOut", distance: HAIRPIN_OUT },
  { id: "grassHint", distance: GRASS_HINT },
  { id: "sweeperIn", distance: SWEEPER_IN },
  { id: "sweeperMid", distance: SWEEPER_MID },
  { id: "sweeperOut", distance: SWEEPER_OUT },
  { id: "boostPad", distance: BOOST_PAD },
  { id: "rampIn", distance: RAMP_IN },
  { id: "itemsCard", distance: ITEMS_CARD },
  { id: "seekerAim", distance: SEEKER_AIM },
  { id: "seekerOut", distance: SEEKER_OUT },
  { id: "dartsAim", distance: DARTS_AIM },
  { id: "dartsOut", distance: DARTS_OUT },
  { id: "hornetAim", distance: HORNET_AIM },
  { id: "hornetOut", distance: HORNET_OUT },
  { id: "gatlingAim", distance: GATLING_AIM },
  { id: "gatlingOut", distance: GATLING_OUT },
  { id: "lookBackAim", distance: LOOKBACK_AIM },
  { id: "lookBackOut", distance: LOOKBACK_OUT },
  { id: "tailAim", distance: TAIL_AIM },
  { id: "tailOut", distance: TAIL_OUT },
  { id: "chainAim", distance: CHAIN_AIM },
  { id: "chainOut", distance: CHAIN_OUT },
  { id: "pairAim", distance: PAIR_AIM },
  { id: "pairOut", distance: PAIR_OUT },
  { id: "frontIntro", distance: FRONT_INTRO },
  { id: "harpoonAim", distance: HARPOON_AIM },
  { id: "harpoonOut", distance: HARPOON_OUT },
  { id: "breakIn", distance: BREAK_IN },
  { id: "breakOut", distance: BREAK_OUT },
  { id: "anchorIn", distance: ANCHOR_IN },
  { id: "anchorOut", distance: ANCHOR_OUT },
  { id: "ramZone", distance: RAM_ZONE },
  { id: "ramOut", distance: RAM_OUT },
  { id: "rookieIntro", distance: ROOKIE_INTRO },
  { id: "oilDrop", distance: OIL_DROP },
  { id: "spikesDrop", distance: SPIKES_DROP },
  { id: "mineDrop", distance: MINE_DROP },
  { id: "barrierDrop", distance: BARRIER_DROP },
  { id: "flaresZone", distance: FLARES_ZONE },
  { id: "smokeZone", distance: SMOKE_ZONE },
  { id: "smokeBack", distance: SMOKE_BACK },
  { id: "guardZone", distance: GUARD_ZONE },
  { id: "boostZone", distance: BOOST_ZONE },
  { id: "boostOut", distance: BOOST_OUT },
  { id: "damageZone", distance: DAMAGE_ZONE },
  { id: "repairIn", distance: REPAIR_IN },
  { id: "repairOut", distance: REPAIR_OUT },
  { id: "resetZone", distance: RESET_ZONE },
  { id: "scoreZone", distance: SCORE_ZONE },
  { id: "crossIn", distance: CROSS_IN },
  { id: "crossOut", distance: CROSS_OUT },
  { id: "puddleWarn", distance: PUDDLE_WARN },
  { id: "puddleIn", distance: PUDDLE_IN },
  { id: "jumpIn", distance: JUMP_IN },
  { id: "jumpOut", distance: JUMP_OUT },
  { id: "rockIn", distance: ROCK_IN },
  { id: "rockOut", distance: ROCK_OUT },
  { id: "playground", distance: PLAYGROUND_AT },
];

// Road widths: 14 m (half 7) by default; a wider hairpin and the 15 m weapon range.
const widths: WidthSection[] = [
  { from: HAIRPIN_IN - 15, to: HAIRPIN_OUT + 15, ramp: 12, halfWidth: 8.5 },
  { from: ITEMS_CARD - 130, to: PAIR_OUT + 100, ramp: 20, halfWidth: 7.5 },
  { from: ANCHOR_START - 15, to: ANCHOR_END + 15, ramp: 12, halfWidth: 8.5 },
  { from: BACK_START - 15, to: BACK_END + 15, ramp: 12, halfWidth: 8.5 },
];

/** The road as DSL data (exported for the unit: checks: closure, width tapers). The origin is placed so the lap's
 *  bounding box is centred on the (flat, 5 km) terrain. */
export const TRAINING_GROUNDS_ROAD_SPEC: RoadSpec = {
  x: -46,
  z: ROAD_Z0,
  heading: 0,
  segments: SEGMENTS,
  startAt: 0,
  halfWidth: 7,
  widths,
};

// ------------------------------------------------------------------ props
const at = (distance: number, lateral = 0): TrackPlacement => ({ distance, lateral });
const row = (distance: number, count = 3): ItemRow => ({ distance, count });

/** Playground item boxes: a loose 6 x 4 grid of singles (the item rows cross the middle at a = 75 and 215). */
const PLAYGROUND_BOXES: TrackPlacement[] = [];
for (const a of [40, 110, 180, 250]) for (const u of [-75, -50, -25, 25, 50, 75]) PLAYGROUND_BOXES.push(pg(a, u));
const PLAYGROUND_ROWS: ItemRow[] = [row(PG_START + 75, 5), row(PG_START + 215, 5)];

const ITEM_ROWS: ItemRow[] = [
  row(ROW_ITEMS),
  row(ROW_DARTS),
  row(ROW_HORNET),
  row(ROW_GATLING),
  row(ROW_LOOKBACK),
  row(ROW_TAIL),
  row(ROW_CHAIN),
  row(ROW_PAIR),
  row(ROW_SKY),
  // chapter 4 (front): the Grapple before its card, before each use, and the Ram plate
  row(ROW_FRONT),
  row(ROW_HARPOON),
  row(ROW_ANCHOR),
  row(ROW_RAM),
  // chapter 5: 70 m before each drop / zone
  row(OIL_DROP - 70),
  row(SPIKES_DROP - 70),
  row(MINE_DROP - 70),
  row(BARRIER_DROP - 70),
  row(FLARES_ZONE - 70),
  row(SMOKE_ZONE - 70),
  row(GUARD_ZONE - 70),
  row(BOOST_ZONE - 70),
  ...PLAYGROUND_ROWS,
];

/** The parked dummies (the weapon targets), at the distances the script's aim zones expect. */
const DUMMIES: TrackPlacement[] = [
  at(SEEKER_AIM + 90, 3), // Seeker: one
  at(DARTS_AIM + 80, -3.5), // Darts: two side by side, one on the nose line of a car driving down the middle (fuse 1.4 m)
  at(DARTS_AIM + 80, 1),
  at(HORNET_AIM + 70, -4), // Hornet: three spread
  at(HORNET_AIM + 90, 4),
  at(HORNET_AIM + 110, 0),
  at(GATLING_AIM + 50, 2), // Gatling: two
  at(GATLING_AIM + 90, -2),
  at(LOOKBACK_DUMMIES, -5), // Look back: a pair at the road sides, passed before the zone
  at(LOOKBACK_DUMMIES, 5),
  at(TAIL_DUMMIES, -5), // Tail-gunner: the same
  at(TAIL_DUMMIES, 5),
  at(CHAIN_AIM + 60, 1.5), // Chain shot: one a little right of centre (the span is 3.5 m wide)
  at(PAIR_AIM + 60, -1.3), // Chain shot pair: side by side inside one span
  at(PAIR_AIM + 60, 1.3),
  at(HARPOON_DUMMY, 0), // Harpoon: one dead ahead in the cone
  at(RAM_ZONE + 80, 0), // Ram plate: one in the middle of the lane
  // the playground: pairs and singles in different headings, all >= 28 m off the centre line and >= 12 m from every box
  pg(75, -50, 0.5),
  pg(75, -62, 2.2),
  pg(75, 55, 1.0),
  pg(145, -30, 3.0),
  pg(153, -42, -1.2),
  pg(145, 28, 1.6),
  pg(145, 70, -0.7),
  pg(215, 45, 0.2),
  pg(215, 58, -2.5),
  pg(215, -55, 2.6),
];

/** The anchor: a painted post at the centre of the first hairpin (a right turn: the centre lies on the right, lateral > 0). */
const POSTS: PostSpec[] = [
  { distance: ANCHOR_START, lateral: ANCHOR_R },
  pg(130, 40), // the playground's two grapple anchors
  pg(190, -40),
];

const RAMPS: RampSpec[] = [
  // a kicker in the middle of the road (6 of 14 m: the sides stay free) with an air box at the apex
  { distance: RAMP_LIP, lateral: 0, width: 6, length: 7, height: 1.2, kind: "kicker", airBox: true },
  // chapter 7: the kicker of the mandatory jump (Iron Gorge's: 12 of 14 m wide, 11 m long, 1.3 m high); the road has no deck for JUMP_GAP m past its lip
  { distance: JUMP_LIP, lateral: 0, width: 12, length: 11, height: 1.3, kind: "kicker" },
];
const JUMPS: MandatoryJumpSpec[] = [{ id: "gap", kicker: 1, gap: JUMP_GAP }];

// ------------------------------------------------------------------ chapter 7 props: the railway, the puddle, the bluff
/** A place `u` metres right of the road at lap distance `d` (the closing straight runs north along x = PG_ROAD_X). */
const roadAt = (d: number, u = 0): { x: number; z: number } => {
  const q = roadPoseAt(TRAINING_GROUNDS_ROAD_SPEC, d);
  return { x: q.x + Math.cos(q.heading) * u, z: q.z - Math.sin(q.heading) * u };
};
const CROSS_POINT = roadAt(CROSS_AT);
/** The rails run across the road, west to east. */
const RAIL_LINE: [number, number][] = [
  [CROSS_POINT.x - 90, CROSS_POINT.z],
  [CROSS_POINT.x + 90, CROSS_POINT.z],
];
const railSide = (dz: number): [number, number][] => RAIL_LINE.map(([x, z]) => [x, z + dz]);

const SURFACES: SurfaceRange[] = [{ from: PUDDLE_FROM, to: PUDDLE_TO, kind: "puddle" }];

const EVENTS: WorldEventSpec[] = [
  // a freight train on a timetable: 6 s of flashing lights, then a ~9 s transit; a free road for ~8 s of every 24 s
  {
    id: "freight",
    kind: "train",
    path: RAIL_LINE.map(([x, z]) => ({ x, z })),
    speedMs: 30,
    consist: { locomotives: 1, wagons: 4, style: "freight" },
    schedule: { periodS: 24, offsetS: 8, jitterS: 0 },
    warnS: 6,
    lethal: true,
    crossings: [CROSS_AT],
  },
];

/** The bluff beside the road under which the boulders fall (left of the road, 8 m back, 9 m high, 75 m long). */
const BLUFF = { from: ROCK_FROM - 10, to: ROCK_TO + 10, back: 8, depth: 16, height: 9 };
const ROCKFALL: RockfallZoneSpec[] = [
  {
    id: "rocks",
    cliff: [0, 1, 2, 3, 4].map((i) => {
      const q = roadAt(BLUFF.from + ((BLUFF.to - BLUFF.from) * i) / 4, -(7 + BLUFF.back));
      return { x: q.x, z: q.z, y: BLUFF.height };
    }),
    road: { from: ROCK_FROM, to: ROCK_TO },
    schedule: { periodS: 22, offsetS: 5, jitterS: 0 },
    count: 3,
    sizeM: [0.9, 1.4],
    restS: 6,
  },
];

function setPieces(): SetPieceSpec[] {
  const out: SetPieceSpec[] = [];
  // the railway: a gravel bed, two steel rails and ties, planked where it crosses the road
  out.push({ kind: "strip", line: RAIL_LINE, width: 4.4, lift: 0.1, mat: "gravel" });
  out.push({ kind: "ties", line: RAIL_LINE, every: 2.4, len: 2.7, w: 0.3, h: 0.16, lift: 0.05, mat: "darkWood" });
  for (const side of [-0.72, 0.72])
    out.push({ kind: "strip", line: railSide(side), width: 0.14, lift: 0.35, mat: "steel" });
  out.push({
    kind: "strip",
    line: [
      [CROSS_POINT.x - 9, CROSS_POINT.z],
      [CROSS_POINT.x + 9, CROSS_POINT.z],
    ],
    width: 4.6,
    lift: 0.28, // over the tie tops (0.21), under the rails (0.35): no shared plane
    mat: "wood",
  });
  // the bluff: a solid block of stone, its road side 8 m from the road edge
  const mid = (BLUFF.from + BLUFF.to) / 2;
  const c = roadAt(mid, -(7 + BLUFF.back + BLUFF.depth / 2));
  out.push({
    kind: "box",
    x: c.x,
    z: c.z,
    w: BLUFF.depth,
    h: BLUFF.height,
    d: BLUFF.to - BLUFF.from,
    heading: roadPoseAt(TRAINING_GROUNDS_ROAD_SPEC, mid).heading,
    mat: "stone",
    solid: true,
  });
  return out;
}

/** A gate near the start of every chapter (reset lands in the right one) and one about every 800 m between. */
const CHECKPOINTS: number[] = [
  BENDS_IN - 20,
  SWEEPER_IN - 250,
  ITEMS_CARD - 100,
  DARTS_OUT + 40,
  GATLING_OUT + 5,
  PAIR_AIM - 20,
  U1_IN + arc(180, U1_R) / 2,
  FRONT_INTRO - 10,
  BREAK_IN - 20,
  ANCHOR_IN - 40,
  RAM_ZONE - 40,
  ROOKIE_INTRO - 10,
  BARRIER_DROP + 100,
  SMOKE_ZONE + 120,
  BOOST_ZONE - 60,
  DAMAGE_ZONE - 10,
  // chapter 7 (no gate in the 500 m before the playground, see unit: tutorial map placements)
  SCORE_ZONE + 300,
  U2_IN + 60,
  C7 + 30,
];

export const TRAINING_GROUNDS: MapDefinition = {
  id: TUTORIAL_MAP_ID,
  name: "Training Grounds",
  blurb: "A wide, forgiving test track that teaches every control, weapon and item in turn.",
  difficulty: "easy",
  defaultLaps: 1,
  halfWidth: 7,
  controlPoints: buildRoad(TRAINING_GROUNDS_ROAD_SPEC),
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: DUMMIES,
  pickups: PLAYGROUND_BOXES,
  itemRows: ITEM_ROWS,
  ramps: RAMPS,
  jumps: JUMPS,
  surfaces: SURFACES,
  events: EVENTS,
  rockfall: ROCKFALL,
  setPieces: setPieces(),
  sceneryClear: [{ line: RAIL_LINE, halfWidth: 9 }],
  boostPads: [at(BOOST_PAD_AT)],
  repairKits: [at(REPAIR_KIT, 3), pg(145, 9)], // the chapter 6 kit, and one in the playground
  posts: POSTS,
  barriers: false,
  // 40 m beyond the road, and beyond the playground's edge (areas): no wall inside it
  boundary: { distance: 40, areas: [PLAYGROUND_RECT] },
  checkpoints: CHECKPOINTS,
  tutorialZones: TRAINING_ZONES,
  theme: {
    sunDirection: [-0.55, -0.4, -0.73],
    sunColor: [1.0, 0.8, 0.58],
    sunIntensity: 2.0,
    skyZenith: [0.38, 0.56, 0.82],
    skyHorizon: [0.66, 0.78, 0.92],
    haze: [0.93, 0.8, 0.68],
    fogDensity: 0.0013,
    fillIntensity: 0.55,
    saturation: 1.1,
    contrast: 1.12,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
  },
  // Flat ground (resolution 2 is a single plane, like the test oval), just below the road surface.
  terrain: {
    size: 5200,
    resolution: 2,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06,
    surface: "grassland",
    paved: [PLAYGROUND_RECT],
    pavedClear: 20,
  },
  // Light grassland dressing. The boundary is 40 m: grass, flowers and bushes inside it, trees and rocks only well
  // away from the road (the solid ones stand at least 18 m from the road edge).
  scenery: [
    {
      kind: "grass",
      density: 900,
      minRoadDistance: 2.5,
      maxRoadDistance: 45,
      scale: [0.8, 1.3],
      roadFalloff: [
        [0, 1],
        [25, 0.7],
        [45, 0.35],
      ],
    },
    {
      kind: "grassTall",
      density: 120,
      minRoadDistance: 6,
      maxRoadDistance: 50,
      scale: [0.8, 1.4],
      cluster: { scale: 20, threshold: 0.5 },
    },
    {
      kind: "flowers",
      density: 200,
      minRoadDistance: 4,
      maxRoadDistance: 50,
      scale: [0.8, 1.3],
      cluster: { scale: 16, threshold: 0.55 },
    },
    { kind: "bush", density: 3, minRoadDistance: 10, maxRoadDistance: 120, scale: [0.8, 1.3] },
    { kind: "rock", density: 1.2, minRoadDistance: 18, maxRoadDistance: 120, scale: [0.8, 2], maxSlope: Math.PI / 2.4 },
    {
      kind: "conifer",
      density: 3,
      minRoadDistance: 20,
      maxRoadDistance: 170,
      scale: [0.9, 1.6],
      cluster: { scale: 40, threshold: 0.4 },
    },
    {
      kind: "broadleaf",
      density: 2,
      minRoadDistance: 20,
      maxRoadDistance: 170,
      scale: [0.9, 1.4],
      cluster: { scale: 45, threshold: 0.45 },
    },
  ],
};
