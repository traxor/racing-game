// New York landmark data (plan v31, map 9 "Five Boroughs"): nominal half extents and collider boxes of the New York
// landmark kinds, merged into src/track/landmarks.ts (LANDMARK_NOMINAL, SOLIDS). Pure (no Babylon, no DOM). Every
// dimension is real metres in the landmark's local frame (u across, v along, the front is local -Z, y up from the
// ground); `LandmarkSpec.heightScale` (the city scale, 0.9) shrinks the heights, the spec's half extents the plan.
// The numbers shared with the models (src/scenery/landmarks/newYork.ts) live here too, so a collider cannot drift from
// the mesh it approximates.
import type { LandmarkKind } from "../maps/types";
import type { NominalBox } from "./landmarks";

export const NEW_YORK_KINDS = [
  // hero
  "empireState",
  "chrysler",
  "flatiron",
  "brooklynBridge",
  "brooklynDeck",
  "manhattanBridge",
  "manhattanDeck",
  "manhattanArch",
  "grandCentral",
  "timesSquare",
  // secondary
  "nypl",
  "stPatricks",
  "rockefeller30",
  "atlasStatue",
  "plazaHotel",
  "washingtonArch",
  "woolworth",
  "cityHall",
  "unHeadquarters",
  "janesCarousel",
  // skyline silhouettes
  "oneWorldTrade",
  "statueOfLiberty",
  "park432",
  "steinwayTower",
  "centralParkTower",
  "one57",
  "williamsburgBridge",
] as const satisfies readonly LandmarkKind[];

export type NewYorkKind = (typeof NEW_YORK_KINDS)[number];

/** Which tier a kind belongs to (draw-call and triangle budgets per tier: NEW_YORK_BUDGET). */
export type LandmarkTier = "hero" | "secondary" | "skyline";

export const NEW_YORK_TIER: Record<NewYorkKind, LandmarkTier> = {
  empireState: "hero",
  chrysler: "hero",
  flatiron: "hero",
  brooklynBridge: "hero",
  brooklynDeck: "hero",
  manhattanBridge: "hero",
  manhattanDeck: "hero",
  manhattanArch: "hero",
  grandCentral: "hero",
  timesSquare: "hero",
  nypl: "secondary",
  stPatricks: "secondary",
  rockefeller30: "secondary",
  atlasStatue: "secondary",
  plazaHotel: "secondary",
  washingtonArch: "secondary",
  woolworth: "secondary",
  cityHall: "secondary",
  unHeadquarters: "secondary",
  janesCarousel: "secondary",
  oneWorldTrade: "skyline",
  statueOfLiberty: "skyline",
  park432: "skyline",
  steinwayTower: "skyline",
  centralParkTower: "skyline",
  one57: "skyline",
  williamsburgBridge: "skyline",
};

/** Budgets per tier: draw calls (surface classes a landmark uses; the window glass is one of them and only drawn within
 *  ~480 m) and triangles of the full-detail model (the low graphics model is about 60% of it). */
export const NEW_YORK_BUDGET: Record<LandmarkTier, { draws: number; triangles: number }> = {
  hero: { draws: 8, triangles: 26000 },
  secondary: { draws: 6, triangles: 10000 },
  skyline: { draws: 4, triangles: 3500 },
};

/** Half extents (real metres) the models are authored in. */
export const NEW_YORK_NOMINAL: Record<NewYorkKind, { hw: number; hd: number }> = {
  empireState: { hw: 65, hd: 29 }, // 129 x 57 m base on Fifth Avenue
  chrysler: { hw: 31, hd: 31 },
  flatiron: { hw: 30, hd: 47 }, // 56 m base on 22nd Street, 87 m deep to the prow
  brooklynBridge: { hw: 21, hd: 330 },
  brooklynDeck: { hw: 21, hd: 330 },
  manhattanBridge: { hw: 23, hd: 334 },
  manhattanDeck: { hw: 23, hd: 334 },
  manhattanArch: { hw: 66, hd: 40 },
  grandCentral: { hw: 46, hd: 60 },
  timesSquare: { hw: 60, hd: 55 },
  nypl: { hw: 59, hd: 50 },
  stPatricks: { hw: 35, hd: 60 },
  rockefeller30: { hw: 32, hd: 24 },
  atlasStatue: { hw: 4.5, hd: 4.5 },
  plazaHotel: { hw: 44, hd: 36 },
  washingtonArch: { hw: 9.5, hd: 6 },
  woolworth: { hw: 30, hd: 30 },
  cityHall: { hw: 33, hd: 20 },
  unHeadquarters: { hw: 50, hd: 45 },
  janesCarousel: { hw: 9, hd: 9 },
  oneWorldTrade: { hw: 32, hd: 32 },
  statueOfLiberty: { hw: 30, hd: 30 },
  park432: { hw: 14.5, hd: 14.5 },
  steinwayTower: { hw: 11, hd: 8 },
  centralParkTower: { hw: 21, hd: 18 },
  one57: { hw: 20, hd: 20 },
  williamsburgBridge: { hw: 25, hd: 340 },
};

// ------------------------------------------------------------------------------------------------ shared numbers

/** Brooklyn Bridge (1883): granite towers 84 m over the water, 41 m x 16 m, two pointed arches 10.2 m wide; main span
 *  486 m (towers at +-243 m), roadway 41 m above the water, deck 26 m wide; the model runs to +-330 m (87 m of side
 *  span). The model's y = 0 is the water: the map raises its road range to `deckY` (x the city scale). */
export const BROOKLYN = {
  towerV: 243,
  towerHu: 20.5,
  towerHv: 8,
  towerH: 84,
  archHw: 5.1,
  archCentre: 8.3,
  /** Rise of the arch apex above the deck. */
  archRise: 19,
  deckY: 41,
  deckHw: 13,
  /** Cable planes: the two outer cables flank the roadway, the two inner ones the raised promenade. */
  cableU: [12.9, 3.1] as readonly number[],
  /** Saddle height of the cables on the tower tops. */
  saddleY: 80,
  /** Promenade height above the deck and half width. */
  promenadeRise: 5.2,
  promenadeHw: 2.3,
  halfLength: 330,
};

/** Manhattan Bridge (1909): blue steel towers 102 m high, two legs 32 m apart braced by a portal, main span 448 m
 *  (towers at +-224 m), the deck 41 m over the water. */
export const MANHATTAN = {
  towerV: 224,
  legU: 19.5,
  legHu: 2.4,
  legHv: 1.8,
  towerH: 102,
  deckY: 41,
  deckHw: 16.5,
  saddleY: 99,
  halfLength: 334,
};

/**
 * The anchorages at the ends of the two bridges (`scenery/landmarks/newYorkBridges.ts` draws them): the cables run down
 * into a pier each side of the roadway, `cableV` past the deck's end, `pierHalfV` long either way, `pierTopRise` above the
 * deck; a masonry block under the roadway runs `length` past the end. The piers are solid (they stand at the road edge).
 */
export const ANCHORAGE = { length: 42, cableV: 26, pierHalfV: 9, pierTopRise: 6 };
/** How far (nominal metres along the bridge axis) a suspension bridge's model may run past its nominal half depth: the
 *  anchorage block (its length + 2 m of batter) stands beyond the deck end. Its pier colliders end at cableV + pierHalfV. */
export const ANCHORAGE_REACH = ANCHORAGE.length + 2;
/** And how far (nominal metres) it may stand out to each side: the battered anchorage block is wider than the deck. */
export const ANCHORAGE_SIDE = 4.5;
/** The kinds that carry anchorages past their nominal half depth (the decks run on to the gate beam). */
export const ANCHORED_KINDS: ReadonlySet<NewYorkKind> = new Set([
  "brooklynBridge",
  "brooklynDeck",
  "manhattanBridge",
  "manhattanDeck",
  "williamsburgBridge",
]);
/** Signed lateral extents [u0, u1] of each bridge's two anchorage piers. The Brooklyn road runs through the +u tower arch
 *  (u ~ 8.3, up to 8.9 m half width at the ends): its +u pier stands beyond it, and the cables end in a gate beam over
 *  the road between the piers. */
export const BROOKLYN_PIERS: readonly [number, number][] = [
  [-16, -11.3],
  [18.6, 22.6],
];
export const MANHATTAN_PIERS: readonly [number, number][] = [
  [-22.7, -17.1],
  [17.1, 22.7],
];

/** The two anchorage piers each end (solid from the ground to their top). */
function pierSolids(halfLength: number, piers: readonly [number, number][], top: number): NominalBox[] {
  const out: NominalBox[] = [];
  for (const sv of [-1, 1]) {
    const vc = sv * (halfLength + ANCHORAGE.cableV);
    for (const [u0, u1] of piers) out.push(B(u0, u1, vc - ANCHORAGE.pierHalfV, vc + ANCHORAGE.pierHalfV, top));
  }
  return out;
}

const B = (u0: number, u1: number, v0: number, v1: number, h: number, rot?: number): NominalBox =>
  rot === undefined ? { u0, u1, v0, v1, h } : { u0, u1, v0, v1, h, rot };

/** The Flatiron's triangular plan sliced along v into boxes, each narrower than the triangle at its narrow end (no
 *  invisible wall past the facades). Apex (2 m wide) at v = -44, 56 m wide base at v = +44. */
function flatironBoxes(): NominalBox[] {
  const out: NominalBox[] = [];
  const n = 8;
  for (let i = 0; i < n; i++) {
    const v0 = -44 + (88 * i) / n;
    const v1 = -44 + (88 * (i + 1)) / n;
    const hu = Math.max(0.8, (2 + (54 * i) / n) / 2 - 0.2);
    out.push(B(-hu, hu, v0, v1, 87));
  }
  return out;
}

function brooklynSolids(): NominalBox[] {
  const t = BROOKLYN;
  const out: NominalBox[] = [];
  for (const sv of [-1, 1]) {
    const v0 = sv * t.towerV - t.towerHv;
    const v1 = sv * t.towerV + t.towerHv;
    const a0 = t.archCentre - t.archHw;
    const a1 = t.archCentre + t.archHw;
    out.push(B(a1, t.towerHu, v0, v1, t.towerH)); // outer legs
    out.push(B(-t.towerHu, -a1, v0, v1, t.towerH));
    out.push(B(-a0, a0, v0, v1, t.towerH)); // the central pier
  }
  out.push(...pierSolids(t.halfLength, BROOKLYN_PIERS, t.deckY + t.promenadeRise + 3)); // up to the gate beam
  return out;
}

function manhattanSolids(): NominalBox[] {
  const t = MANHATTAN;
  const out: NominalBox[] = [];
  for (const sv of [-1, 1])
    for (const su of [-1, 1])
      out.push(
        B(su * t.legU - t.legHu, su * t.legU + t.legHu, sv * t.towerV - t.legHv, sv * t.towerV + t.legHv, t.towerH),
      );
  out.push(...pierSolids(t.halfLength, MANHATTAN_PIERS, t.deckY + ANCHORAGE.pierTopRise));
  return out;
}

/** The Manhattan Bridge colonnade: two quarter ellipses of paired columns round the plaza in front of the arch (-v),
 *  from the arch's flanks (+-a, cv) out to the plaza's far end (0 .. , cv - b), as chord boxes (rotated about their centre). */
export const COLONNADE = { a: 56, b: 28, cv: -6, steps: 6 };
export function colonnadePoints(side: -1 | 1): [number, number][] {
  const { a, b, cv, steps } = COLONNADE;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const p = (i / steps) * (Math.PI / 2);
    pts.push([side * a * Math.cos(p), cv - b * Math.sin(p)]);
  }
  return pts;
}
function colonnadeBoxes(): NominalBox[] {
  const out: NominalBox[] = [];
  for (const side of [-1, 1] as const) {
    const pts = colonnadePoints(side);
    // the last chord stops short of the axis (a gap for the road)
    for (let i = 0; i < pts.length - 2; i++) {
      const [u0, v0] = pts[i]!;
      const [u1, v1] = pts[i + 1]!;
      const len = Math.hypot(u1 - u0, v1 - v0);
      const cu = (u0 + u1) / 2;
      const cv = (v0 + v1) / 2;
      out.push(B(cu - 1.6, cu + 1.6, cv - len / 2, cv + len / 2, 13, Math.atan2(u1 - u0, v1 - v0)));
    }
  }
  return out;
}

/** Collider boxes per kind (nominal metres, real heights), inside the nominal half extents. */
export const NEW_YORK_SOLIDS: Record<NewYorkKind, NominalBox[]> = {
  empireState: [B(-64, 64, -28, 28, 61), B(-40, 40, -25, 25, 250)],
  chrysler: [B(-31, 31, -31, 31, 61), B(-24, 24, -24, 24, 200)],
  flatiron: flatironBoxes(),
  brooklynBridge: brooklynSolids(),
  brooklynDeck: [],
  manhattanBridge: manhattanSolids(),
  manhattanDeck: [],
  // the arch block (clipped by the spec's passage) and its two pylons, then the colonnade curving round the plaza
  manhattanArch: [B(-22, 22, 6, 18, 30), B(-34, -22, 6, 18, 24), B(22, 34, 6, 18, 24), ...colonnadeBoxes()],
  grandCentral: [B(-46, 46, -22, 60, 47), B(-14, 14, -26, -22, 56)],
  timesSquare: [
    B(-60, -34, -52, -20, 70),
    B(-60, -34, -18, 14, 108),
    B(-60, -34, 16, 52, 85),
    B(34, 60, -52, -16, 95),
    B(34, 60, -14, 20, 120),
    B(34, 60, 22, 52, 75),
    B(-10, 10, 38, 50, 8), // the red steps
  ],
  nypl: [B(-59, 59, -24, 50, 27), B(-30, 30, -32, -24, 27)],
  stPatricks: [B(-26, 26, -60, 36, 30), B(-35, 35, 0, 14, 30), B(-20, -7, -60, -48, 58), B(7, 20, -60, -48, 58)],
  rockefeller30: [B(-28, 28, -22, 22, 60), B(-24, 24, -14, 14, 259)],
  atlasStatue: [B(-1.6, 1.6, -1.6, 1.6, 14)],
  plazaHotel: [B(-42, 42, -34, 34, 76)],
  washingtonArch: [B(-9.5, -4.6, -6, 6, 23.5), B(4.6, 9.5, -6, 6, 23.5)],
  woolworth: [B(-30, 30, -30, 30, 95), B(-13, 13, -13, 13, 241)],
  cityHall: [B(-33, 33, -14, 14, 20), B(-6, 6, -6, 6, 38)],
  unHeadquarters: [B(-44, 44, -11, 11, 154), B(-40, 40, 18, 44, 22)],
  janesCarousel: [B(-8.5, 8.5, -8.5, 8.5, 9)],
  oneWorldTrade: [B(-31, 31, -31, 31, 120), B(-26, 26, -26, 26, 415)],
  statueOfLiberty: [B(-13, 13, -13, 13, 47), B(-6, 6, -6, 6, 93)],
  park432: [B(-14, 14, -14, 14, 426)],
  steinwayTower: [B(-9, 9, -7, 7, 435)],
  centralParkTower: [B(-18, 18, -16, 16, 472)],
  one57: [B(-18, 18, -18, 18, 306)],
  williamsburgBridge: [],
};
