// New York bridges (plan v31): Brooklyn Bridge, Manhattan Bridge, Williamsburg Bridge. Each bridge is two kinds: the
// towers and cables (`brooklynBridge`, `manhattanBridge`) and the deck structure (`brooklynDeck`, `manhattanDeck`:
// trusses under the road, the raised promenade), both authored on the same frame (v along the bridge, towers at
// +-towerV, y = 0 at the water, the deck at `deckY`), so the map can run its road as its own bridge range at
// deckY x heightScale between the two pieces. The deck structure stays below the road surface (deckY - 0.35) and
// outside +-deckHw except for the promenade frames, so it never fights the road mesh.
import type { M } from "../LandmarkModels";
import { ANCHORAGE, BROOKLYN, BROOKLYN_PIERS, MANHATTAN, MANHATTAN_PIERS } from "../../track/landmarksNewYork";
import { arcPts, extrude, pointedArch } from "./nyKit";
import type { Mat } from "./nyKit";

type P2 = [number, number];

/** A polyline of tubes in the plane u = const through (v, y) points. */
function cablePath(m: M, mat: Mat, u: number, pts: readonly P2[], r: number, sides: number): void {
  const s = m.s[mat];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    s.tube([u, a[1], a[0]], [u, b[1], b[0]], r, r, sides, [1, 1, 1], false, false);
  }
}

/** Main cable: side span, the parabola over the main span, side span. y(v) at the towers = saddle, at midspan = mid. */
function mainCablePts(
  towerV: number,
  halfLen: number,
  saddle: number,
  mid: number,
  sideDrop: number,
  step: number,
  /** The anchorage point the side spans run down to ([v >= halfLen, y]); default [halfLen, saddle - sideDrop]. */
  anchor?: P2,
): P2[] {
  const end: P2 = anchor ?? [halfLen, saddle - sideDrop];
  const pts: P2[] = [[-end[0], end[1]]];
  const n = Math.max(4, Math.round((2 * towerV) / step));
  for (let i = 0; i <= n; i++) {
    const v = -towerV + (2 * towerV * i) / n;
    const t = v / towerV;
    pts.push([v, saddle - (saddle - mid) * (1 - t * t)]);
  }
  pts.push(end);
  return pts;
}

/** Anchorage dimensions: shared with the piers' colliders (track/landmarksNewYork.ts). */
const ANCHOR_LEN = ANCHORAGE.length;
const ANCHOR_CABLE_V = ANCHORAGE.cableV;

/**
 * The anchorage at each end of a suspension bridge: a masonry block under the roadway (from the water / ground up to just
 * below the road surface) that the deck trusses run into, and a pier each side of the roadway, outside its edge, that
 * the outer cables run down into. `gate`: a beam over the roadway between the piers at that height (the Brooklyn
 * Bridge's promenade and inner cables end in it). Without it the deck and the cables ended in mid-air 40 m up.
 */
function anchorages(
  m: M,
  mat: Mat,
  halfLength: number,
  deckY: number,
  piers: readonly [number, number][],
  pierTop: number,
  gate?: [number, number],
): void {
  const L = halfLength;
  const uMin = Math.min(...piers.map((p) => p[0]));
  const uMax = Math.max(...piers.map((p) => p[1]));
  const uc = (uMin + uMax) / 2;
  const hu = (uMax - uMin) / 2;
  for (const sv of [-1, 1]) {
    const vc = sv * (L + ANCHOR_LEN / 2 - 2);
    const hv = ANCHOR_LEN / 2 + 2;
    m.frustum(mat, uc, vc, 0, deckY - 0.4, hu + 2.5, hv + 2, hu + 0.5, hv, false); // battered block
    m.box(mat, uc, vc, deckY - 1.6, deckY - 0.4, hu + 1, hv + 0.6, true); // a coping course under the road
    const pv = sv * (L + ANCHOR_CABLE_V);
    const phv = ANCHORAGE.pierHalfV;
    for (const [u0, u1] of piers) {
      const pu = (u0 + u1) / 2;
      const phu = (u1 - u0) / 2;
      m.box(mat, pu, pv, deckY - 0.4, pierTop, phu, phv, true);
      m.box("cream", pu, pv, pierTop, pierTop + 0.8, phu + 0.4, phv + 0.4, true);
    }
    if (gate) {
      m.box(mat, uc, pv, gate[0], gate[1], hu, phv * 0.6, true);
      m.box("cream", uc, pv, gate[1], gate[1] + 0.6, hu + 0.3, phv * 0.6 + 0.3, true);
    }
  }
}

/** Height of the main cable at v (inside the main span). */
function cableY(towerV: number, saddle: number, mid: number, v: number): number {
  const t = v / towerV;
  return saddle - (saddle - mid) * (1 - t * t);
}

/** Thin vertical or slanted wires from a cable down to the deck, every `step` metres along the main span. */
function suspenders(
  m: M,
  mat: Mat,
  uCable: number,
  uDeck: number,
  towerV: number,
  saddle: number,
  mid: number,
  deckY: number,
  step: number,
): void {
  const s = m.s[mat];
  for (let v = -towerV + step; v < towerV - step * 0.5; v += step)
    s.tube(
      [uCable, cableY(towerV, saddle, mid, v), v],
      [uDeck, deckY - 0.6, v],
      0.09,
      0.09,
      3,
      [1, 1, 1],
      false,
      false,
    );
}

// ------------------------------------------------------------------------------------------------ Brooklyn

/**
 * Brooklyn Bridge, towers and cables. Real: granite and limestone towers 84 m above the water, 41 m wide and 16 m
 * deep, each with two pointed-arch openings 10.2 m wide for the roadway and a deep cornice; four main cables (two outer,
 * two inner beside the promenade) over a 486 m main span; the diagonal stays of Roebling's web fan out from the tower tops
 * over about 150 m; 87 m of the side span is modelled.
 */
export function brooklynBridge(m: M): void {
  const t = BROOKLYN;
  const detail = m.opt.detail;
  for (const sv of [-1, 1]) {
    const z0 = sv * t.towerV - t.towerHv;
    const z1 = sv * t.towerV + t.towerHv;
    // the footing up to the roadway (a small batter), then the tower with its two pointed arches cut out of the outline
    m.frustum("grey", 0, sv * t.towerV, 0, t.deckY, t.towerHu + 1.4, t.towerHv + 0.8, t.towerHu, t.towerHv, false);
    const c = t.archCentre;
    const hw = t.archHw;
    const ys = t.deckY + 6;
    const arch = pointedArch(0, ys, hw, t.archRise - 6, detail ? 10 : 6);
    const outline: P2[] = [
      [-t.towerHu, t.deckY],
      [-t.towerHu, t.towerH],
      [t.towerHu, t.towerH],
      [t.towerHu, t.deckY],
    ];
    // the openings, walked right to left: up the jamb, over the arch (reversed), down the other jamb
    for (const sc of [1, -1]) {
      const uc = sc * c;
      outline.push([uc + hw, t.deckY], [uc + hw, ys]);
      for (const [u, y] of arch.slice().reverse()) outline.push([uc + u, y]);
      outline.push([uc - hw, ys], [uc - hw, t.deckY]);
    }
    extrude(m, "grey", outline, z0, z1);
    // cornice, a heavy cap and the blind pointed panels above the openings
    m.box("cream", 0, sv * t.towerV, t.towerH - 1.4, t.towerH + 0.6, t.towerHu + 0.5, t.towerHv + 0.5, true);
    m.box("grey", 0, sv * t.towerV, t.deckY - 0.6, t.deckY + 0.2, t.towerHu + 0.4, t.towerHv + 0.4, false);
    for (const face of [-1, 1]) {
      for (const sc of [-1, 1]) {
        const a = pointedArch(sc * c, 62, 4.2, 12, 8);
        m.s.tin.poly(
          a.map(([u, y]): [number, number, number] => [u, y, sv * t.towerV + face * (t.towerHv + 0.08)]),
          [0, 0, face],
        );
      }
    }
    // a small gabled frame on top of each leg line (the tower tops are flat; the saddles carry the cables)
    for (const u of t.cableU)
      for (const su of [-1, 1]) m.box("tin", su * u, sv * t.towerV, t.saddleY - 1.4, t.saddleY + 0.4, 0.8, 1.6);
  }
  // the anchorages: the outer cables run down into a pier each side, the inner ones and the promenade into the gate beam
  // the road runs through the +u arch: its pier stands beyond the road, so every cable ends in the gate beam over the road
  const py = t.deckY + t.promenadeRise;
  anchorages(m, "grey", t.halfLength, t.deckY, BROOKLYN_PIERS, py + 3, [py - 0.4, py + 3]);
  // the four main cables
  const T = t.towerV;
  const L = t.halfLength;
  for (let ci = 0; ci < t.cableU.length; ci++) {
    const mid = t.deckY + (ci === 0 ? 1.2 : 4.4);
    const anchor: P2 = [L + ANCHOR_CABLE_V, py + 1.5];
    for (const su of [-1, 1]) {
      const u = su * t.cableU[ci]!;
      cablePath(m, "tin", u, mainCablePts(T, L, t.saddleY, mid, 11.9, detail ? 12 : 24, anchor), 0.4, detail ? 6 : 4);
      if (detail) suspenders(m, "tin", u, u, T, t.saddleY, mid, t.deckY, 12);
      // Roebling's stays: from the saddle down to the deck, fanning along both spans
      const stay = m.s.tin;
      const stepMain = detail ? 9 : 18;
      for (const sv of [-1, 1]) {
        for (let d = stepMain; d <= 150; d += stepMain)
          stay.tube(
            [u, t.saddleY - 1.5, sv * T],
            [u, t.deckY + (ci === 0 ? 0.5 : 3), sv * T - sv * d],
            0.07,
            0.07,
            3,
            [1, 1, 1],
            false,
            false,
          );
        for (let d = stepMain; d < L - T - 1; d += stepMain)
          stay.tube(
            [u, t.saddleY - 1.5, sv * T],
            [u, t.deckY + (ci === 0 ? 0.5 : 3), sv * T + sv * d],
            0.07,
            0.07,
            3,
            [1, 1, 1],
            false,
            false,
          );
      }
    }
  }
}

/**
 * Brooklyn Bridge, deck: the stiffening trusses (a steel Warren web 5 m deep) under the road edges, the floor, and the
 * raised timber promenade down the middle on frames every 24 m. The roadway itself is the map's road range.
 */
export function brooklynDeck(m: M): void {
  const t = BROOKLYN;
  const L = t.halfLength;
  const y = t.deckY;
  m.box("steel", 0, 0, y - 1.3, y - 0.35, t.deckHw + 0.3, L, true);
  const panel = m.opt.detail ? 6.1 : 12.2;
  const s = m.s.steel;
  for (const su of [-1, 1]) {
    const u = su * (t.deckHw + 0.05);
    m.box("steel", u, 0, y - 5.2, y - 4.7, 0.3, L, true); // bottom chord
    m.box("steel", u, 0, y - 1.7, y - 1.3, 0.3, L, true); // top chord
    let k = 0;
    for (let v = -L; v + panel <= L + 1e-6; v += panel, k++) {
      const a = k % 2 === 0 ? [y - 5, y - 1.5] : [y - 1.5, y - 5];
      s.tube([u, a[0]!, v], [u, a[1]!, v + panel], 0.14, 0.14, 3, [1, 1, 1], false, false);
    }
  }
  // the promenade: planks on cross beams, a rail each side, frames of posts every 24 m
  const py = y + t.promenadeRise;
  // (it runs on past the deck's end to the anchorage's gate beam, `brooklynBridge`)
  const PL = L + ANCHOR_CABLE_V;
  m.box("sand", 0, 0, py - 0.4, py, t.promenadeHw, PL, true);
  for (const su of [-1, 1]) m.box("steel", su * t.promenadeHw, 0, py, py + 1.1, 0.07, PL, true);
  for (let v = -L + 12; v < L; v += 24) {
    m.box("steel", 0, v, py - 0.7, py - 0.4, t.deckHw + 0.2, 0.3, true);
    for (const su of [-1, 1]) m.box("steel", su * t.deckHw, v, y - 0.35, py - 0.7, 0.28, 0.28, false);
  }
}

// ------------------------------------------------------------------------------------------------ suspension towers

interface Suspension {
  mat: Mat;
  towerV: number;
  legU: number;
  legHu: number;
  legHv: number;
  towerH: number;
  deckY: number;
  deckHw: number;
  saddleY: number;
  halfLength: number;
  /** u offsets of the two cables of a leg from the leg's centre line. */
  cableOff: number;
  /** Heights of the horizontal struts between the legs. */
  struts: readonly number[];
  sideDrop: number;
  /** Fewer parts (skyline). */
  light: boolean;
}

/** Two braced steel legs per tower, struts with X bracing, a portal arch near the top, four cables and suspenders. */
function suspensionTowers(m: M, p: Suspension): void {
  const detail = m.opt.detail && !p.light;
  for (const sv of [-1, 1]) {
    const tv = sv * p.towerV;
    for (const su of [-1, 1]) {
      const lu = su * p.legU;
      m.frustum(p.mat, lu, tv, 0, p.towerH, p.legHu, p.legHv, p.legHu * 0.75, p.legHv * 0.75, true);
      m.box(p.mat, lu, tv, p.towerH, p.towerH + 1.6, p.legHu * 1.2, p.legHv * 1.3, true);
      if (detail) {
        // lattice panel marks: a ring every 12 m
        for (let y = 12; y < p.towerH - 6; y += 12)
          m.box(
            p.mat,
            lu,
            tv,
            y,
            y + 0.7,
            p.legHu * (1 - 0.25 * (y / p.towerH)) + 0.2,
            p.legHv * (1 - 0.25 * (y / p.towerH)) + 0.2,
            true,
          );
      }
    }
    const inner = p.legU - p.legHu * 0.8;
    const ys = p.struts;
    for (const y of ys) m.box(p.mat, 0, tv, y, y + 1.6, inner, 1.1, true);
    const s = m.s[p.mat];
    for (let i = 0; i + 1 < ys.length; i++) {
      const a = ys[i]! + 1.6;
      const b = ys[i + 1]!;
      if (b - a < 4) continue;
      s.tube([-inner, a, tv], [inner, b, tv], 0.4, 0.4, 4, [1, 1, 1], false, false);
      s.tube([inner, a, tv], [-inner, b, tv], 0.4, 0.4, 4, [1, 1, 1], false, false);
    }
    // the portal arch under the top strut
    const top = ys[ys.length - 1]!;
    const arc = arcPts(0, 0, inner, 0, Math.PI, detail ? 10 : 6);
    const at = (k: number): [number, number, number] => [arc[k]![0], top - 14 + arc[k]![1] * (12 / inner), tv];
    for (let i = 0; i + 1 < arc.length; i++) s.tube(at(i), at(i + 1), 0.45, 0.45, 4, [1, 1, 1], false, false);
  }
  const pu: [number, number] = [p.deckHw + 0.6, p.legU + p.cableOff + 2];
  anchorages(
    m,
    p.mat,
    p.halfLength,
    p.deckY,
    p === MANHATTAN_PARAMS ? MANHATTAN_PIERS : [[-pu[1], -pu[0]], pu],
    p.deckY + ANCHORAGE.pierTopRise,
  );
  const T = p.towerV;
  for (const su of [-1, 1]) {
    for (const co of [-1, 1]) {
      const uc = su * (p.legU + co * p.cableOff);
      const mid = p.deckY + 2;
      cablePath(
        m,
        p.mat === "blue" ? "steel" : "tin",
        uc,
        mainCablePts(T, p.halfLength, p.saddleY, mid, 26, detail ? 14 : 28, [
          p.halfLength + ANCHOR_CABLE_V,
          p.deckY + 5,
        ]),
        0.5,
        detail ? 6 : 4,
      );
      if (detail) suspenders(m, p.mat === "blue" ? "steel" : "tin", uc, su * p.deckHw, T, p.saddleY, mid, p.deckY, 14);
    }
  }
}

const MANHATTAN_PARAMS: Suspension = {
  mat: "blue",
  towerV: MANHATTAN.towerV,
  legU: MANHATTAN.legU,
  legHu: MANHATTAN.legHu,
  legHv: MANHATTAN.legHv,
  towerH: MANHATTAN.towerH,
  deckY: MANHATTAN.deckY,
  deckHw: MANHATTAN.deckHw,
  saddleY: MANHATTAN.saddleY,
  halfLength: MANHATTAN.halfLength,
  cableOff: 1.2,
  struts: [12, 52, 72, 90, 97],
  sideDrop: 26,
  light: false,
};

/**
 * Manhattan Bridge, towers and cables. Real: blue-painted steel towers 102 m high (two braced legs with struts and a
 * portal), four 0.5 m cables over a 448 m main span (the deck 41 m over the water), 110 m of side span modelled.
 */
export function manhattanBridge(m: M): void {
  suspensionTowers(m, MANHATTAN_PARAMS);
}

/** Manhattan Bridge deck: two Warren trusses 7.6 m deep under the road edges and the deck floor between them. */
export function manhattanDeck(m: M): void {
  const t = MANHATTAN;
  const L = t.halfLength;
  const y = t.deckY;
  m.box("blue", 0, 0, y - 1.5, y - 0.35, t.deckHw + 0.3, L, true);
  const panel = m.opt.detail ? 8 : 16;
  const s = m.s.blue;
  for (const su of [-1, 1]) {
    const u = su * (t.deckHw + 0.05);
    m.box("blue", u, 0, y - 7.6, y - 7.0, 0.4, L, true);
    m.box("blue", u, 0, y - 2.0, y - 1.5, 0.4, L, true);
    let k = 0;
    for (let v = -L; v + panel <= L + 1e-6; v += panel, k++) {
      const a = k % 2 === 0 ? [y - 7.3, y - 1.8] : [y - 1.8, y - 7.3];
      s.tube([u, a[0]!, v], [u, a[1]!, v + panel], 0.18, 0.18, 3, [1, 1, 1], false, false);
      if (m.opt.detail) s.tube([u, y - 7.3, v], [u, y - 1.8, v], 0.14, 0.14, 3, [1, 1, 1], false, false);
    }
  }
}

const WILLIAMSBURG_PARAMS: Suspension = {
  mat: "steel",
  towerV: 244,
  legU: 21.5,
  legHu: 2.6,
  legHv: 2,
  towerH: 100,
  deckY: 40,
  deckHw: 18,
  saddleY: 98,
  halfLength: 340,
  cableOff: 1.2,
  struts: [14, 56, 78, 96],
  sideDrop: 28,
  light: true,
};

/** Williamsburg Bridge (skyline): two grey steel towers 100 m high, braced, the cables and a plain truss deck. */
export function williamsburgBridge(m: M): void {
  const p = WILLIAMSBURG_PARAMS;
  suspensionTowers(m, p);
  m.box("steel", 0, 0, p.deckY - 8, p.deckY - 0.35, p.deckHw + 0.3, p.halfLength, true);
}
