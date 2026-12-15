// New York skyline silhouettes (plan v31): low-poly landmarks seen from far away, placed by the map at their real bearings.
// One World Trade Center, the Statue of Liberty and four Billionaires' Row supertalls; the Williamsburg Bridge is in
// newYorkBridges.ts. Budget: <= 4 draw calls and 3.5k triangles each (curtain walls with a few glass strips for the night).
import type { V3 } from "../CityGeometry";
import type { M } from "../LandmarkModels";
import type { NewYorkKind } from "../../track/landmarksNewYork";
import { TAU, arcPts, prismPlan, stack, strips } from "./nyKit";
import type { Tier } from "./nyKit";

/** One World Trade Center (2014). Real: 541 m (415 m roof + 124 m spire); a 61 m square base, eight tall triangular facets
 *  narrowing to the roof, glass curtain wall, the mast with the beacon. */
function oneWorldTrade(m: M): void {
  m.box("steel", 0, 0, 0, 20, 30.5, 30.5, true);
  m.lathe(
    "curtain",
    0,
    0,
    [
      [33, 20],
      [34, 150],
      [31.5, 300],
      [28, 400],
      [20.5, 415],
    ],
    8,
    { flat: true, rot: Math.PI / 8 },
  );
  m.lathe(
    "steel",
    0,
    0,
    [
      [20.5, 415],
      [3, 417],
    ],
    8,
    { flat: true, rot: Math.PI / 8 },
  );
  m.frustum("steel", 0, 0, 417, 541, 3, 3, 0.35, 0.35, false);
  m.box("lit", 0, 0, 530, 541, 0.5, 0.5, true);
  // a few glass strips on the facets for the night
  const n = m.opt.detail ? 3 : 2;
  for (let f = 0; f < 8; f++) {
    const a = (f + 0.5) * (TAU / 8) + Math.PI / 8;
    const apothem = 31;
    const c = Math.cos(a);
    const s = Math.sin(a);
    for (let k = 0; k < n; k++) {
      const t = ((k - (n - 1) / 2) * 7) / apothem;
      const px = c * apothem - s * apothem * t;
      const pz = s * apothem + c * apothem * t;
      const hw = 1.6;
      const o = 0.3;
      const d: [number, number] = [-s * hw, c * hw];
      const n3: V3 = [c, 0, s];
      m.s.glass.poly(
        [
          [px - d[0] + c * o, 30, pz - d[1] + s * o],
          [px + d[0] + c * o, 30, pz + d[1] + s * o],
          [px + d[0] * 0.8 + c * o * 0.2, 400, pz + d[1] * 0.8 + s * o * 0.2],
          [px - d[0] * 0.8 + c * o * 0.2, 400, pz - d[1] * 0.8 + s * o * 0.2],
        ],
        n3,
      );
    }
  }
}

/** Statue of Liberty (1886). Real: 93 m from the ground to the torch: the 11-pointed star of Fort Wood, a 47 m granite
 *  pedestal and the 46 m copper statue, the raised torch, the tablet and the seven-ray crown. */
function statueOfLiberty(m: M): void {
  const star: [number, number][] = [];
  for (let i = 0; i < 22; i++) {
    const a = (i * TAU) / 22;
    const r = i % 2 === 0 ? 30 : 22.5;
    star.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  prismPlan(m, "grey", star, 0, 8, true);
  m.box("grey", 0, 0, 8, 16, 13, 13, true);
  m.frustum("grey", 0, 0, 16, 47, 12, 12, 7.6, 7.6);
  m.box("grey", 0, 0, 47, 48.4, 8.6, 8.6, true);
  // the robe, the head, crown rays, the raised arm with the torch, the tablet
  m.lathe(
    "copper",
    0,
    0,
    [
      [4.8, 48.4],
      [4.3, 56],
      [3.5, 66],
      [3.4, 74],
      [2.4, 78],
    ],
    12,
    { smooth: true },
  );
  m.lathe(
    "copper",
    0,
    0,
    [
      [1.8, 77],
      [2.3, 80],
      [2.2, 83],
      [1.2, 85],
      [0.01, 86],
    ],
    10,
    { smooth: true },
  );
  const s = m.s.copper;
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI / 2 - 1.1 + (i * 2.2) / 6;
    const dx = Math.cos(a) * 0.5;
    const dz = Math.sin(a) * 0.5;
    s.tube(
      [dx * 3.4, 84.4, dz * 3.4],
      [dx * 9.2, 85.8 + Math.abs(Math.sin(a)) * 0.6, dz * 9.2],
      0.3,
      0.1,
      3,
      [1, 1, 1],
      false,
      true,
    );
  }
  s.tube([2.6, 74, 0], [4.2, 92, 0], 0.8, 0.6, 5, [1, 1, 1], false, true);
  m.box("copper", -3.6, 0, 66, 71.5, 1.6, 0.35, true);
  m.box("copper", -3.6, 0, 64, 66.2, 0.5, 0.35, true);
  m.lathe(
    "gold",
    4.2,
    0,
    [
      [1.6, 90],
      [1.6, 91.2],
      [0.9, 91.8],
    ],
    8,
  );
  m.lathe(
    "lit",
    4.2,
    0,
    [
      [0.9, 91.8],
      [1.1, 93],
      [0.6, 95],
      [0.01, 96.4],
    ],
    8,
    { smooth: true },
  );
}

/** A slender curtain-wall supertower from tiers, with a few glass strips for the night. */
function slender(m: M, tiers: Tier[], mat: "curtain" | "cream" | "sand"): void {
  stack(m, mat, 0, 0, tiers);
}

/** 432 Park Avenue (2015). Real: 426 m, a 28.5 m square white concrete shaft, one repeating grid of 3 m square windows,
 *  open mechanical floors near the top. */
function park432(m: M): void {
  m.box("cream", 0, 0, 0, 426, 14.25, 14.25, true);
  const cells = m.opt.detail ? 4 : 3;
  const rows = m.opt.detail ? 40 : 20;
  const hgt = m.opt.detail ? 10.1 : 20.3;
  for (let f = 0; f < 4; f++)
    for (let r = 0; r < rows; r++) {
      const y = 10 + r * hgt;
      for (let c = 0; c < cells; c++) {
        const u = ((c + 0.5) / cells - 0.5) * 22;
        const w = 3.4;
        const o = 14.25 + 0.1;
        const a: V3 = f === 0 ? [u, y, -o] : f === 1 ? [-u, y, o] : f === 2 ? [o, y, u] : [-o, y, -u];
        const up: V3 = [0, 4, 0];
        const side: V3 = f < 2 ? [w / 2, 0, 0] : [0, 0, w / 2];
        const n3: V3 = f === 0 ? [0, 0, -1] : f === 1 ? [0, 0, 1] : f === 2 ? [1, 0, 0] : [-1, 0, 0];
        m.s.glass.poly(
          [
            [a[0] - side[0], a[1], a[2] - side[2]],
            [a[0] + side[0], a[1], a[2] + side[2]],
            [a[0] + side[0] + up[0], a[1] + up[1], a[2] + side[2] + up[2]],
            [a[0] - side[0] + up[0], a[1] + up[1], a[2] - side[2] + up[2]],
          ],
          n3,
        );
      }
    }
  m.box("steel", 0, 0, 416, 426.6, 14.4, 14.4, true);
}

/** 111 West 57th (Steinway Tower, 2021). Real: 435 m on a 18 x 15 m plan, about 1:24 slenderness, bronze and terracotta
 *  banding, three setbacks. */
function steinwayTower(m: M): void {
  slender(
    m,
    [
      { y0: 0, y1: 245, hu: 9, hv: 7, win: { pitch: 3.0, w: 1.8, y0: 8, y1: 240 } },
      { y0: 245, y1: 330, hu: 8, hv: 6.2, win: { pitch: 3.0, w: 1.8 } },
      { y0: 330, y1: 435, hu: 6.8, hv: 5.4, win: { pitch: 3.0, w: 1.6 } },
    ],
    "sand",
  );
  m.box("steel", 0, 0, 435, 437, 7, 5.6, true);
}

/** Central Park Tower (2020). Real: 472 m, a stepped glass tower with a cantilevered base and a tapering crown. */
function centralParkTower(m: M): void {
  slender(
    m,
    [
      { y0: 0, y1: 100, hu: 21, hv: 18, win: { pitch: 4, w: 2.4, y0: 8, y1: 98 } },
      { y0: 100, y1: 260, hu: 17, hv: 15, win: { pitch: 4, w: 2.4 } },
      { y0: 260, y1: 400, hu: 15, hv: 13, win: { pitch: 4, w: 2.4 } },
      { y0: 400, y1: 472, hu: 11, hv: 9, win: { pitch: 4, w: 2.2 } },
    ],
    "curtain",
  );
  m.frustum("lit", 0, 0, 472, 478, 11, 9, 4, 3, true);
}

/** One57 (2014). Real: 306 m, blue glass with a cascading, stepped crown. */
function one57(m: M): void {
  slender(
    m,
    [
      { y0: 0, y1: 60, hu: 18, hv: 18, win: { pitch: 4, w: 2.4, y0: 6, y1: 58 } },
      { y0: 60, y1: 200, hu: 16, hv: 16, win: { pitch: 4, w: 2.4 } },
      { y0: 200, y1: 250, hu: 14, hv: 14, win: { pitch: 4, w: 2.4 } },
      { y0: 250, y1: 285, hu: 11, hv: 11, win: { pitch: 4, w: 2.2 } },
      { y0: 285, y1: 306, hu: 6, hv: 6 },
    ],
    "curtain",
  );
  void arcPts;
  void strips;
}

export function buildSkyline(kind: NewYorkKind, m: M): void {
  switch (kind) {
    case "oneWorldTrade":
      return oneWorldTrade(m);
    case "statueOfLiberty":
      return statueOfLiberty(m);
    case "park432":
      return park432(m);
    case "steinwayTower":
      return steinwayTower(m);
    case "centralParkTower":
      return centralParkTower(m);
    case "one57":
      return one57(m);
    default:
      return;
  }
}
