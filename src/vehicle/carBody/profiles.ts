// Car body profiles: every number the procedural body generator needs, per car class, as plain data (no Babylon).
// The generator (body.ts, wheel.ts, details.ts) reads only a profile plus the CarSpec dimensions. Coordinates are in
// the "ground-up" model frame: y = 0 is the road, +z front, x right, metres. Tables are drawn for the nominal width and
// length and are scaled to the spec; wheel arches and wheels always follow the spec (trackHalf, wheelBaseHalf, wheelRadius).
import type { CarClassId, CarSpec } from "../CarClass";

/** Piecewise table rows, first column z, sorted descending. */
export type ProfileRow = readonly number[];

export interface WindowQuad {
  /** z of the front edge at the bottom (u0) and top (u1) of the window */
  front: [number, number];
  /** z of the rear edge at u0 and u1 */
  back: [number, number];
}

export interface CarProfile {
  id: string;
  nomWidth: number;
  nomLength: number;

  /** Lower body: z, half width (waisted, before the arch flare), floor y, shoulder y, centre dip (hood/deck below fender crown). */
  body: readonly ProfileRow[];
  /** Greenhouse: z, belt half width, belt y, roof-edge half width, roof y. */
  cabin: readonly ProfileRow[];

  arch: {
    /** gap between tyre and arch ceiling */
    clearance: number;
    /** z spacing of the slices that make the arch round */
    sampleStep: number;
    /** half length (z) over which the fender flares out around each axle */
    flareLength: number;
    /** body half width at the axle = trackHalf + tyreHalfWidth + this */
    flareExtra: number;
    /** wall inside the arch sits this far inside the tyre's inner face */
    innerGap: number;
    /** outward step of the fender lip around the arch */
    lip: number;
    /** the shoulder is kept at least this far above the arch ceiling */
    shoulderMargin: number;
  };

  /** Side roll-off of the shoulder: 1 = rounded (Striker), small = boxy squared-off shoulders. */
  roll: number;

  /**
   * Panel lines of the painted shell, for the damage geometry (carBody/damageBuild.ts): where the pieces that can come
   * off are cut out. Side lines follow the shell's own outline columns (the hood is the middle of the shell between its
   * 0.6 w columns, narrower in front, between the headlights; the door runs between the flank's two lines), the rest
   * follows from the profile: the hood from the windscreen base to the nose, the boot lid from the end of the cabin.
   */
  panels: {
    /** nose bumper: the shell ahead of z and below y */
    bumperF: { z: number; y: number };
    /** tail bumper: the shell behind z and below y */
    bumperR: { z: number; y: number };
    /** false = no boot lid (a hatch: the cabin paint is the tailgate) */
    bootLid: boolean;
    /** door: rear and front edge (z) */
    door: { z0: number; z1: number };
  };

  wheel: {
    tyreHalfWidth: number;
    /** tyre sidewall height (radius minus rim radius) */
    sidewall: number;
    tessellation: number;
    spokes: {
      count: number;
      /** twin spokes: each spoke becomes a pair split by +-`split` rad */
      pairs: boolean;
      split: number;
      /** half width / axial thickness at the hub end and at the rim end, and the outer face height there */
      rootHalf: number;
      tipHalf: number;
      rootThick: number;
      tipThick: number;
      rootY: number;
      tipY: number;
    };
    /** lug nuts (0 = none) and the radius of the hub cap */
    lugs: number;
    capRadius: number;
    /** one big centre nut instead of lugs + cap */
    centreNut: boolean;
    /** rim finish: written onto the car's own rim material (shared with the body's bright metal trim) */
    rim: { albedo: [number, number, number]; metallic?: number; roughness?: number };
    caliperColor: [number, number, number];
    /** caliper position around the disc, degrees up from the rear horizontal */
    caliperAngleDeg: number;
  };

  /** Window openings in (z, u) space; u indexes the cabin half section (0 belt .. 7 roof centre). */
  glass: {
    sideU: [number, number];
    side: WindowQuad[];
    /** windscreen / rear screen: z range and the u index where the glass starts on each side of the roof */
    windscreen: { z: [number, number]; u: number };
    rear: { z: [number, number]; u: number };
    /** frame width: z margin and u margin around each opening */
    frameZ: number;
    frameU: number;
    /** glass and frame stand this far proud of the paint */
    proud: number;
  };

  mirror: {
    x: number;
    y: number;
    z: number;
    halfWidth: number;
    halfHeight: number;
    length: number;
    stalkX: number;
    stalkY: number;
  };

  /** Conformal swept-back unit on the shell: spans x0..x1; its z centre runs from zIn (inner end) to zOut (outer end), depth tapers. */
  headlight: {
    x0: number;
    x1: number;
    zIn: number;
    zOut: number;
    depthIn: number;
    depthOut: number;
    /** lens discs: positions along the unit (0..1); [] = a plain light bar */
    lensAt: number[];
    /** LED brow extent along the unit's depth (0..1) */
    brow: [number, number];
    /** housing stands this far off the shell (m) */
    lift: number;
    /** bezel ramp width (m) around the housing */
    bezel: number;
    lensRadius: number;
  };

  taillight: { y: number; xInner: number; xOuter: number; height: number; barHeight: number };

  aero: {
    splitter: { overhang: number; y: number; thickness: number };
    grille: { halfWidth: number; y0: number; y1: number; slats: number };
    intake: { x0: number; x1: number; y0: number; y1: number };
    sill: { halfLength: number; y0: number; y1: number; width: number };
    sideVent: { z: number; y: number; length: number; height: number } | null;
    handle: { z: number; y: number } | null;
    diffuser: { halfWidth: number; y0: number; y1: number; fins: number; finLength: number };
    plate: { halfWidth: number; y: number; height: number } | null;
    exhaust: { x: number; y: number; tipZ: number; radius: number; length: number };
    rear: {
      /** wing = swan-neck mounts, bigWing = straight tall pylons, ducktail = lip on the deck, roofSpoiler = over the hatch */
      kind: "wing" | "bigWing" | "ducktail" | "roofSpoiler";
      /** wing: leading / trailing edge z and y of the main plane, half span, thickness (ducktail/roofSpoiler: height), mounts */
      leadZ: number;
      trailZ: number;
      leadY: number;
      trailY: number;
      halfSpan: number;
      thickness: number;
      mountX: number;
      plateHeight: number;
    };
  };

  /** Class accents; absent = not fitted. */
  accents: {
    pushBar?: { halfWidth: number; y0: number; y1: number; out: number; tube: number };
    /** black protective cladding band around the wheel arches (width m, lift off the shell m) */
    cladding?: { arch: number; lift: number };
    towHook?: { x: number; y: number };
    mudFlaps?: { width: number; height: number };
    roofScoop?: { zFront: number; zRear: number; halfWidth: number; height: number };
    /** side blade over an air intake on the flank, ahead of the rear wheel */
    blades?: { z0: number; z1: number; y0: number; y1: number; out: number };
    /** round lights on the nose face */
    auxLights?: { x: number; y: number; radius: number };
  };
}

export const STRIKER: CarProfile = {
  id: "striker",
  nomWidth: 1.9,
  nomLength: 4.4,

  // z, half width, floor y, shoulder y, dip.  The axle rows (z = +-1.35) get the arch flare added on top.
  body: [
    [2.14, 0.6, 0.31, 0.44, -0.004],
    [2.09, 0.7, 0.29, 0.465, -0.006],
    [2.0, 0.81, 0.27, 0.5, -0.008],
    [1.85, 0.88, 0.255, 0.58, -0.01],
    [1.7, 0.91, 0.245, 0.7, -0.012],
    [1.55, 0.925, 0.24, 0.8, -0.012],
    [1.35, 0.935, 0.23, 0.88, -0.012],
    [0.95, 0.925, 0.22, 0.88, -0.01],
    [0.3, 0.915, 0.21, 0.86, 0.0],
    [-0.6, 0.915, 0.21, 0.86, 0.0],
    [-1.35, 0.935, 0.23, 0.9, 0.0],
    [-1.8, 0.91, 0.26, 0.9, 0.0],
    [-2.0, 0.89, 0.3, 0.89, 0.0],
    [-2.1, 0.86, 0.33, 0.85, 0.0],
    [-2.14, 0.82, 0.35, 0.8, 0.0],
  ],
  // z, belt half width, belt y, roof half width, roof y
  cabin: [
    [0.98, 0.8, 0.8, 0.78, 0.81],
    [0.7, 0.78, 0.84, 0.7, 0.99],
    [0.4, 0.77, 0.85, 0.64, 1.14],
    [0.1, 0.76, 0.85, 0.6, 1.22],
    [-0.25, 0.755, 0.86, 0.585, 1.25],
    [-0.65, 0.755, 0.87, 0.58, 1.245],
    [-1.05, 0.77, 0.88, 0.6, 1.17],
    [-1.45, 0.8, 0.89, 0.67, 1.04],
    [-1.85, 0.84, 0.9, 0.78, 0.95],
  ],

  arch: {
    clearance: 0.05,
    sampleStep: 0.035,
    flareLength: 0.95,
    flareExtra: 0.01,
    innerGap: 0.04,
    lip: 0.01,
    shoulderMargin: 0.12,
  },

  roll: 1,

  panels: {
    bumperF: { z: 1.9, y: 0.41 },
    bumperR: { z: -1.95, y: 0.62 },
    bootLid: true,
    door: { z0: -0.26, z1: 0.86 },
  },

  wheel: {
    tyreHalfWidth: 0.15,
    sidewall: 0.095,
    tessellation: 32,
    spokes: {
      count: 5,
      pairs: true,
      split: 0.11,
      rootHalf: 0.015,
      tipHalf: 0.009,
      rootThick: 0.036,
      tipThick: 0.02,
      rootY: 0.062,
      tipY: 0.124,
    },
    lugs: 5,
    capRadius: 0.0325,
    centreNut: false,
    rim: { albedo: [0.78, 0.79, 0.82] },
    caliperColor: [0.72, 0.05, 0.04],
    caliperAngleDeg: 38,
  },

  glass: {
    sideU: [1.35, 3.3],
    side: [
      { front: [0.6, 0.34], back: [-0.17, -0.17] },
      { front: [-0.35, -0.35], back: [-1.12, -0.92] },
    ],
    windscreen: { z: [0.88, 0.27], u: 3.75 },
    rear: { z: [-1.14, -1.8], u: 3.75 },
    frameZ: 0.022,
    frameU: 0.1,
    proud: 0.006,
  },

  mirror: { x: 0.9, y: 0.945, z: 0.5, halfWidth: 0.05, halfHeight: 0.036, length: 0.17, stalkX: 0.78, stalkY: 0.875 },

  headlight: {
    x0: 0.34,
    x1: 0.74,
    zIn: 2.07,
    zOut: 1.9,
    depthIn: 0.11,
    depthOut: 0.07,
    lift: 0.008,
    bezel: 0.012,
    lensRadius: 0.026,
    lensAt: [0.3, 0.68],
    brow: [0.78, 0.9],
  },

  taillight: { y: 0.7, xInner: 0.27, xOuter: 0.8, height: 0.09, barHeight: 0.012 },

  aero: {
    splitter: { overhang: 0.06, y: 0.205, thickness: 0.025 },
    grille: { halfWidth: 0.28, y0: 0.335, y1: 0.405, slats: 2 },
    intake: { x0: 0.38, x1: 0.52, y0: 0.325, y1: 0.375 },
    sill: { halfLength: 0.88, y0: 0.235, y1: 0.3, width: 0.035 },
    sideVent: { z: -0.82, y: 0.58, length: 0.34, height: 0.1 },
    handle: { z: -0.02, y: 0.77 },
    diffuser: { halfWidth: 0.58, y0: 0.35, y1: 0.41, fins: 5, finLength: 0.06 },
    plate: { halfWidth: 0.14, y: 0.55, height: 0.1 },
    exhaust: { x: 0.4, y: 0.46, tipZ: -2.19, radius: 0.046, length: 0.14 },
    rear: {
      kind: "wing",
      leadZ: -1.9,
      trailZ: -2.12,
      leadY: 1.06,
      trailY: 1.12,
      halfSpan: 0.62,
      thickness: 0.024,
      mountX: 0.32,
      plateHeight: 0.1,
    },
  },
  accents: {},
};

/** Heavy armoured GT / brawler: long blunt bonnet, upright screen, boxy shoulders, tall flanks, cladding, push bar. */
export const BULWARK: CarProfile = {
  id: "bulwark",
  nomWidth: 2.0,
  nomLength: 4.8,
  body: [
    [2.4, 0.78, 0.36, 0.78, 0.0],
    [2.34, 0.88, 0.34, 0.84, 0.0],
    [2.2, 0.96, 0.31, 0.9, 0.0],
    [1.9, 0.99, 0.28, 0.96, 0.0],
    [1.48, 0.99, 0.26, 1.0, 0.0],
    [0.9, 0.99, 0.25, 1.0, 0.0],
    [0.0, 0.99, 0.25, 1.02, 0.0],
    [-1.0, 0.99, 0.25, 1.04, 0.0],
    [-1.48, 0.99, 0.26, 1.06, 0.0],
    [-2.1, 0.98, 0.3, 1.05, 0.0],
    [-2.4, 0.95, 0.4, 1.0, 0.0],
  ],
  cabin: [
    [0.5, 0.88, 1.02, 0.86, 1.04],
    [0.32, 0.87, 1.04, 0.8, 1.3],
    [0.12, 0.86, 1.05, 0.76, 1.46],
    [-0.3, 0.85, 1.06, 0.75, 1.48],
    [-1.0, 0.85, 1.07, 0.75, 1.48],
    [-1.4, 0.86, 1.08, 0.78, 1.42],
    [-1.55, 0.88, 1.08, 0.84, 1.28],
    [-1.65, 0.9, 1.07, 0.88, 1.09],
  ],
  arch: {
    clearance: 0.05,
    sampleStep: 0.035,
    flareLength: 1.0,
    flareExtra: 0.01,
    innerGap: 0.04,
    lip: 0.014,
    shoulderMargin: 0.12,
  },
  roll: 0.45,

  panels: {
    bumperF: { z: 2.0, y: 0.74 },
    bumperR: { z: -2.2, y: 0.79 },
    bootLid: true,
    door: { z0: -0.75, z1: 0.45 },
  },
  wheel: {
    tyreHalfWidth: 0.155,
    sidewall: 0.12,
    tessellation: 32,
    spokes: {
      count: 6,
      pairs: false,
      split: 0,
      rootHalf: 0.03,
      tipHalf: 0.022,
      rootThick: 0.05,
      tipThick: 0.036,
      rootY: 0.06,
      tipY: 0.12,
    },
    lugs: 6,
    capRadius: 0.04,
    centreNut: false,
    rim: { albedo: [0.2, 0.21, 0.23], metallic: 0.85, roughness: 0.5 },
    caliperColor: [0.9, 0.5, 0.05],
    caliperAngleDeg: 40,
  },
  glass: {
    sideU: [1.35, 3.3],
    side: [
      { front: [0.4, 0.2], back: [-0.65, -0.65] },
      { front: [-0.85, -0.85], back: [-1.38, -1.3] },
    ],
    windscreen: { z: [0.47, 0.15], u: 3.75 },
    rear: { z: [-1.42, -1.56], u: 3.75 },
    frameZ: 0.025,
    frameU: 0.1,
    proud: 0.006,
  },
  mirror: { x: 1.0, y: 1.14, z: 0.42, halfWidth: 0.06, halfHeight: 0.05, length: 0.2, stalkX: 0.88, stalkY: 1.07 },
  headlight: {
    x0: 0.5,
    x1: 0.86,
    zIn: 2.3,
    zOut: 2.24,
    depthIn: 0.15,
    depthOut: 0.15,
    lensAt: [0.28, 0.72],
    brow: [0.86, 0.95],
    lift: 0.008,
    bezel: 0.014,
    lensRadius: 0.05,
  },
  taillight: { y: 0.88, xInner: 0.5, xOuter: 0.94, height: 0.14, barHeight: 0 },
  aero: {
    splitter: { overhang: 0.03, y: 0.24, thickness: 0.03 },
    grille: { halfWidth: 0.5, y0: 0.46, y1: 0.7, slats: 4 },
    intake: { x0: 0.5, x1: 0.7, y0: 0.38, y1: 0.44 },
    sill: { halfLength: 0.95, y0: 0.24, y1: 0.42, width: 0.05 },
    sideVent: null,
    handle: { z: -0.05, y: 0.96 },
    diffuser: { halfWidth: 0.5, y0: 0.405, y1: 0.465, fins: 0, finLength: 0 },
    plate: { halfWidth: 0.16, y: 0.72, height: 0.11 },
    exhaust: { x: 0.55, y: 0.52, tipZ: -2.43, radius: 0.06, length: 0.16 },
    rear: {
      kind: "ducktail",
      leadZ: -2.0,
      trailZ: -2.42,
      leadY: 0,
      trailY: 0,
      halfSpan: 0.85,
      thickness: 0.07,
      mountX: 0,
      plateHeight: 0,
    },
  },
  accents: {
    pushBar: { halfWidth: 0.6, y0: 0.36, y1: 0.74, out: 0.04, tube: 0.035 },
    cladding: { arch: 0.1, lift: 0.014 },
    towHook: { x: 0.3, y: 0.42 },
  },
};

/** Light rally hatch: short overhangs, tall two-box cabin with a near-vertical hatch, big flares, roof scoop + spoiler. */
export const WASP: CarProfile = {
  id: "wasp",
  nomWidth: 1.78,
  nomLength: 3.9,
  body: [
    [1.95, 0.55, 0.28, 0.55, 0.0],
    [1.88, 0.68, 0.26, 0.6, 0.0],
    [1.75, 0.8, 0.25, 0.68, -0.006],
    [1.55, 0.86, 0.24, 0.78, -0.01],
    [1.22, 0.86, 0.23, 0.84, -0.01],
    [0.8, 0.85, 0.23, 0.86, -0.01],
    [0.0, 0.85, 0.23, 0.88, 0.0],
    [-1.22, 0.86, 0.24, 0.9, 0.0],
    [-1.7, 0.85, 0.26, 0.92, 0.0],
    [-1.88, 0.8, 0.3, 0.92, 0.0],
    [-1.95, 0.75, 0.34, 0.9, 0.0],
  ],
  cabin: [
    [0.78, 0.8, 0.84, 0.78, 0.85],
    [0.55, 0.79, 0.88, 0.72, 1.1],
    [0.25, 0.78, 0.9, 0.66, 1.34],
    [-0.2, 0.77, 0.92, 0.64, 1.42],
    [-1.2, 0.77, 0.93, 0.64, 1.41],
    [-1.75, 0.78, 0.93, 0.66, 1.39],
    [-1.9, 0.8, 0.93, 0.72, 1.2],
    [-1.96, 0.82, 0.92, 0.8, 0.96],
  ],
  arch: {
    clearance: 0.05,
    sampleStep: 0.035,
    flareLength: 0.8,
    flareExtra: 0.02,
    innerGap: 0.035,
    lip: 0.016,
    shoulderMargin: 0.12,
  },
  roll: 0.8,

  panels: {
    bumperF: { z: 1.66, y: 0.52 },
    bumperR: { z: -1.7, y: 0.5 },
    bootLid: false,
    door: { z0: -0.19, z1: 0.72 },
  },
  wheel: {
    tyreHalfWidth: 0.125,
    sidewall: 0.11,
    tessellation: 32,
    spokes: {
      count: 10,
      pairs: false,
      split: 0,
      rootHalf: 0.012,
      tipHalf: 0.008,
      rootThick: 0.03,
      tipThick: 0.018,
      rootY: 0.05,
      tipY: 0.12,
    },
    lugs: 5,
    capRadius: 0.03,
    centreNut: false,
    rim: { albedo: [0.9, 0.89, 0.84], metallic: 0.4, roughness: 0.35 },
    caliperColor: [0.95, 0.75, 0.08],
    caliperAngleDeg: 38,
  },
  glass: {
    sideU: [1.35, 3.3],
    side: [
      { front: [0.5, 0.2], back: [-0.1, -0.1] },
      { front: [-0.28, -0.28], back: [-1.55, -1.7] },
    ],
    windscreen: { z: [0.74, 0.28], u: 3.75 },
    rear: { z: [-1.78, -1.93], u: 3.75 },
    frameZ: 0.02,
    frameU: 0.1,
    proud: 0.006,
  },
  mirror: { x: 0.87, y: 1.0, z: 0.5, halfWidth: 0.045, halfHeight: 0.034, length: 0.15, stalkX: 0.78, stalkY: 0.93 },
  headlight: {
    x0: 0.34,
    x1: 0.66,
    zIn: 1.84,
    zOut: 1.68,
    depthIn: 0.1,
    depthOut: 0.06,
    lensAt: [0.3, 0.7],
    brow: [0.78, 0.9],
    lift: 0.008,
    bezel: 0.012,
    lensRadius: 0.026,
  },
  taillight: { y: 0.66, xInner: 0.56, xOuter: 0.74, height: 0.26, barHeight: 0 },
  aero: {
    splitter: { overhang: 0.02, y: 0.2, thickness: 0.02 },
    grille: { halfWidth: 0.34, y0: 0.32, y1: 0.48, slats: 0 },
    intake: { x0: 0.4, x1: 0.5, y0: 0.29, y1: 0.33 },
    sill: { halfLength: 0.75, y0: 0.24, y1: 0.3, width: 0.03 },
    sideVent: null,
    handle: { z: -0.05, y: 0.82 },
    diffuser: { halfWidth: 0.45, y0: 0.345, y1: 0.385, fins: 0, finLength: 0 },
    plate: { halfWidth: 0.14, y: 0.55, height: 0.1 },
    exhaust: { x: 0.3, y: 0.42, tipZ: -2.0, radius: 0.035, length: 0.1 },
    rear: {
      kind: "roofSpoiler",
      leadZ: -1.62,
      trailZ: -2.02,
      leadY: 0,
      trailY: 0,
      halfSpan: 0.66,
      thickness: 0.05,
      mountX: 0,
      plateHeight: 0,
    },
  },
  accents: {
    mudFlaps: { width: 0.22, height: 0.18 },
    roofScoop: { zFront: 0.3, zRear: -0.1, halfWidth: 0.13, height: 0.06 },
    auxLights: { x: 0.2, y: 0.4, radius: 0.045 },
  },
};

/** Low wedge hypercar: very low wedge nose, cab-forward bubble canopy, long tail, big wing on tall pylons, blades. */
export const LANCE: CarProfile = {
  id: "lance",
  nomWidth: 1.98,
  nomLength: 4.6,
  body: [
    [2.3, 0.55, 0.2, 0.34, -0.003],
    [2.2, 0.72, 0.17, 0.38, -0.005],
    [2.0, 0.88, 0.16, 0.5, -0.01],
    [1.75, 0.93, 0.15, 0.66, -0.012],
    [1.4, 0.94, 0.15, 0.8, -0.012],
    [0.8, 0.93, 0.15, 0.8, -0.01],
    [0.0, 0.92, 0.15, 0.82, 0.0],
    [-1.4, 0.94, 0.16, 0.88, 0.0],
    [-1.9, 0.9, 0.2, 0.86, 0.0],
    [-2.2, 0.82, 0.28, 0.78, 0.0],
    [-2.3, 0.76, 0.32, 0.72, 0.0],
  ],
  cabin: [
    [1.15, 0.8, 0.8, 0.78, 0.81],
    [0.85, 0.76, 0.82, 0.66, 0.98],
    [0.4, 0.74, 0.83, 0.56, 1.07],
    [-0.2, 0.74, 0.84, 0.52, 1.1],
    [-0.7, 0.76, 0.84, 0.56, 1.04],
    [-1.2, 0.8, 0.84, 0.66, 0.9],
    [-1.6, 0.88, 0.84, 0.84, 0.86],
  ],
  arch: {
    clearance: 0.04,
    sampleStep: 0.035,
    flareLength: 1.0,
    flareExtra: 0.01,
    innerGap: 0.04,
    lip: 0.012,
    shoulderMargin: 0.05,
  },
  roll: 0.7,

  panels: {
    bumperF: { z: 1.95, y: 0.3 },
    bumperR: { z: -2.0, y: 0.62 },
    bootLid: true,
    door: { z0: -0.5, z1: 0.98 },
  },
  wheel: {
    tyreHalfWidth: 0.165,
    sidewall: 0.08,
    tessellation: 32,
    spokes: {
      count: 5,
      pairs: false,
      split: 0,
      rootHalf: 0.032,
      tipHalf: 0.022,
      rootThick: 0.04,
      tipThick: 0.026,
      rootY: 0.07,
      tipY: 0.125,
    },
    lugs: 0,
    capRadius: 0.03,
    centreNut: true,
    rim: { albedo: [0.55, 0.56, 0.6], metallic: 0.95, roughness: 0.25 },
    caliperColor: [0.1, 0.35, 0.85],
    caliperAngleDeg: 36,
  },
  glass: {
    sideU: [1.35, 3.3],
    side: [{ front: [0.9, 0.5], back: [-1.1, -0.8] }],
    windscreen: { z: [1.08, 0.5], u: 3.75 },
    rear: { z: [-0.85, -1.5], u: 3.75 },
    frameZ: 0.02,
    frameU: 0.1,
    proud: 0.006,
  },
  mirror: { x: 0.86, y: 0.9, z: 0.8, halfWidth: 0.04, halfHeight: 0.03, length: 0.14, stalkX: 0.74, stalkY: 0.84 },
  headlight: {
    x0: 0.3,
    x1: 0.82,
    zIn: 2.1,
    zOut: 1.88,
    depthIn: 0.05,
    depthOut: 0.04,
    lensAt: [],
    brow: [0.15, 0.85],
    lift: 0.008,
    bezel: 0.01,
    lensRadius: 0,
  },
  taillight: { y: 0.67, xInner: 0.2, xOuter: 0.72, height: 0.04, barHeight: 0.03 },
  aero: {
    splitter: { overhang: 0.05, y: 0.095, thickness: 0.02 },
    grille: { halfWidth: 0.28, y0: 0.21, y1: 0.27, slats: 0 },
    intake: { x0: 0.5, x1: 0.66, y0: 0.205, y1: 0.265 },
    sill: { halfLength: 0.85, y0: 0.17, y1: 0.24, width: 0.03 },
    sideVent: null,
    handle: null,
    diffuser: { halfWidth: 0.72, y0: 0.335, y1: 0.5, fins: 7, finLength: 0.05 },
    plate: null,
    exhaust: { x: 0.26, y: 0.56, tipZ: -2.36, radius: 0.042, length: 0.12 },
    rear: {
      kind: "bigWing",
      leadZ: -1.98,
      trailZ: -2.3,
      leadY: 1.12,
      trailY: 1.2,
      halfSpan: 0.88,
      thickness: 0.03,
      mountX: 0.5,
      plateHeight: 0.22,
    },
  },
  accents: {
    blades: { z0: -0.95, z1: -0.55, y0: 0.38, y1: 0.62, out: 0.035 },
  },
};

const PROFILES: Record<CarClassId, CarProfile> = { striker: STRIKER, bulwark: BULWARK, wasp: WASP, lance: LANCE };

/** Profile for a car class. */
export function carProfile(classId: CarClassId): CarProfile {
  return PROFILES[classId] ?? STRIKER;
}

/** Where the exhaust tips end, in the car's ground-up frame: Particles puts the exhaust emitter here (x = +-x). */
export function exhaustAnchor(spec: Pick<CarSpec, "width" | "length" | "classId">): {
  x: number;
  y: number;
  z: number;
} {
  const p = carProfile(spec.classId);
  const e = p.aero.exhaust;
  return { x: e.x * (spec.width / p.nomWidth), y: e.y, z: e.tipZ * (spec.length / p.nomLength) - 0.01 };
}

/** A weapon mount point in the car's ground-up frame (y = 0 is the road, +z front, x right), metres. */
export interface MountPoint {
  x: number;
  y: number;
  z: number;
}
export interface MountPoints {
  roof: MountPoint;
  front: MountPoint;
  rear: MountPoint;
}

/**
 * Where the roof, front and rear mounts sit, derived from the profile and the spec's dimensions: the roof mount is on
 * the highest point of the cabin (a little behind its middle), the bumper mounts at the nose and tail at bumper height.
 */
export function mountPoints(spec: Pick<CarSpec, "width" | "length" | "classId">): MountPoints {
  const p = carProfile(spec.classId);
  const sz = spec.length / p.nomLength;
  let top = p.cabin[0]!;
  for (const row of p.cabin) if (row[4]! > top[4]!) top = row;
  const roofZ = top[0]! * sz - 0.1 * sz;
  return {
    roof: { x: 0, y: top[4]! + 0.02, z: roofZ },
    front: { x: 0, y: 0.45, z: spec.length / 2 - 0.1 },
    rear: { x: 0, y: 0.5, z: -spec.length / 2 + 0.1 },
  };
}

/** Where a weapon MODEL sits (the bumper-height mount points above are the gameplay anchors and stay as they are). */
export interface WeaponPlacement {
  roof: MountPoint;
  /** On the hood just behind the nose, `pitch` rad nose down (the hood slope). */
  front: MountPoint & { pitch: number };
  /** On the rear deck behind the cabin. */
  rear: MountPoint & { pitch: number };
}

/** Height of the body shoulder at the centre line at z (model frame, spec-scaled), clamped to the table. */
function shoulderAt(p: CarProfile, sz: number, z: number): number {
  const rows = p.body;
  const zn = z / sz;
  if (zn >= rows[0]![0]!) return rows[0]![3]!;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1]!;
    const b = rows[i]!;
    if (zn >= b[0]!) {
      const t = (zn - b[0]!) / (a[0]! - b[0]!);
      return b[3]! + (a[3]! - b[3]!) * t;
    }
  }
  return rows[rows.length - 1]![3]!;
}

/** Roof as mountPoints; the nose and tail models on the hood and the rear deck, where the chase camera sees them. */
export function weaponPlacement(spec: Pick<CarSpec, "width" | "length" | "classId">): WeaponPlacement {
  const p = carProfile(spec.classId);
  const sz = spec.length / p.nomLength;
  const mp = mountPoints(spec);
  const noseZ = p.body[0]![0]! * sz;
  const fz = noseZ - 0.55 * sz;
  const slope = (shoulderAt(p, sz, fz + 0.25) - shoulderAt(p, sz, fz - 0.25)) / 0.5; // rises toward the cabin: > 0
  const last = p.cabin[p.cabin.length - 1]!;
  // how far behind the cabin the rack sits (fractions of the length): Lance's wing and Wasp's short tail want it further forward
  const behind = spec.classId === "lance" ? 0.02 : spec.classId === "wasp" ? 0.12 : 0.2;
  const rz = last[0]! * sz - behind * sz;
  return {
    roof: mp.roof,
    front: { x: 0, y: shoulderAt(p, sz, fz) + 0.02, z: fz, pitch: Math.atan(slope) },
    rear: { x: 0, y: shoulderAt(p, sz, rz) + 0.02, z: rz, pitch: 0 },
  };
}
