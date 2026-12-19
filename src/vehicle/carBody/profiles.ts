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

  /** where the rear weapon stands on the roof (z; the cargo box has no deck behind the cab). Absent = on the deck behind the cabin. */
  rearMount?: { z: number };

  /**
   * An open load bed (pickup, v37): between z0 (the back of the cab, larger z) and z1 (the inner face of the tailgate) the top of
   * the lower body is a trough: the wall tops stay, the inner wall steps down by `wall` (m) to a flat floor at `floorY`. Behind z1
   * the body is closed again: that slab to the tail is the tailgate. Absent = the closed deck of every other class.
   */
  bed?: { z0: number; z1: number; floorY: number; wall: number };

  /**
   * Panel lines of the painted shell, for the damage geometry (carBody/damageBuild.ts): where the pieces that can come
   * off are cut out. Side lines follow the shell's own outline columns (the hood is the middle of the shell between its
   * 0.6 w columns, narrower in front, between the headlights; the door runs between the flank's two lines), the rest
   * follows from the profile: the hood from the windscreen base to the nose, the boot lid from the end of the cabin.
   */
  panels: {
    /**
     * twin rear doors (a panel van, v37): the shell behind z, above the tail bumper's line and between the tail lights, split on the
     * centre line into a left and a right door that hang on their outer edges. Absent = none.
     */
    rearDoors?: { z: number };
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
    /**
     * a unit on the flat nose face instead of over the hood (trucks): spans x0..x1 and y0..y1 there; zIn / zOut / depth are not read
     */
    face?: { y0: number; y1: number };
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
      /**
       * wing = swan-neck mounts, bigWing = straight tall pylons, ducktail = lip on the deck, roofSpoiler = over the hatch,
       * rollBar = a tube hoop over the front of an open bed (leadZ = its z, leadY = the top tube's y, halfSpan = half the
       * distance between the uprights, thickness = tube diameter; the other numbers are not read)
       */
      kind: "wing" | "bigWing" | "ducktail" | "roofSpoiler" | "rollBar" | "none";
      /** a ducktail lip that is part of the boot lid (hangs and comes off with it) instead of the `wing` part */
      onLid?: boolean;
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
    /** black protective cladding band around the wheel arches (width m, lift off the shell m, `inner` = where the band starts relative to the arch radius, default 0.004) */
    cladding?: { arch: number; lift: number; inner?: number };
    towHook?: { x: number; y: number };
    mudFlaps?: { width: number; height: number };
    roofScoop?: { zFront: number; zRear: number; halfWidth: number; height: number };
    /** sliding side door on a cargo box (no glass): panel gaps at z0 / z1 from y0 to y1 and a long rail along the flank at railY from railZ0 to railZ1 */
    slider?: { z0: number; z1: number; y0: number; y1: number; railY: number; railZ0: number; railZ1: number };
    /** twin rear doors' details: hinge strips, handles at height handleY and a centre gap (needs `panels.rearDoors`) */
    rearDoorDetails?: { handleY: number };
    /** a low roof rack: two rails along z at x = +-halfWidth from z0 to z1 and `bars` cross bars, `height` m over the roof */
    roofRack?: { z0: number; z1: number; halfWidth: number; height: number; tube: number; bars: number };
    /** a raised air scoop on the hood's centre line (muscle car): tall mouth at zFront, merging into the hood at zRear */
    hoodScoop?: { zFront: number; zRear: number; halfWidth: number; height: number };
    /**
     * a second door behind the first (a four-door body, one `door` panel spanning both): vertical panel gaps at the given z (door edges
     * and the B pillar) from y0 to y1, and a door handle at each z of `handles` (in addition to `aero.handle`)
     */
    doors?: { gaps: number[]; y0: number; y1: number; handles: { z: number; y: number }[] };
    /** side blade over an air intake on the flank, ahead of the rear wheel */
    blades?: { z0: number; z1: number; y0: number; y1: number; out: number };
    /** round lights on the nose face */
    auxLights?: {
      x: number;
      y: number;
      radius: number;
      /** stand on the front of the push bar's top tube (y is not read) */ onBar?: boolean;
    };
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

/**
 * Crew-cab pickup truck: a tall boxy body on big off-road wheels, a long flat hood, an upright crew cab, an open load bed
 * (`bed`: floor above the rear arches, low walls) behind a near-vertical rear screen, a tailgate, a roll bar over the bed,
 * a bull bar, cladding, mud flaps and tall vertical tail lights on the bed's corners.
 */
export const HAULER: CarProfile = {
  id: "hauler",
  nomWidth: 2.0,
  nomLength: 5.0,
  // z, half width, floor y, shoulder y, dip. The axle rows (z = +-1.6) get the arch flare added on top.
  body: [
    [2.5, 0.84, 0.46, 1.08, 0.0],
    [2.46, 0.92, 0.44, 1.1, 0.0],
    [2.3, 0.965, 0.42, 1.12, 0.0],
    [2.0, 0.985, 0.42, 1.14, 0.0],
    [1.0, 0.985, 0.42, 1.15, 0.0],
    [0.0, 0.985, 0.42, 1.2, 0.0],
    [-0.7, 0.985, 0.42, 1.22, 0.0],
    [-2.3, 0.985, 0.42, 1.22, 0.0],
    [-2.44, 0.985, 0.43, 1.22, 0.0],
    [-2.5, 0.925, 0.5, 1.2, 0.0],
  ],
  // z, belt half width, belt y, roof-edge half width, roof y
  cabin: [
    [0.96, 0.935, 1.22, 0.93, 1.24],
    [0.86, 0.93, 1.24, 0.88, 1.56],
    [0.64, 0.92, 1.25, 0.83, 1.87],
    [0.42, 0.92, 1.25, 0.8, 1.89],
    [-0.2, 0.92, 1.25, 0.8, 1.89],
    [-0.5, 0.92, 1.25, 0.8, 1.89],
    [-0.6, 0.925, 1.25, 0.82, 1.82],
    [-0.67, 0.93, 1.25, 0.88, 1.5],
    [-0.7, 0.94, 1.25, 0.93, 1.26],
  ],
  arch: {
    clearance: 0.05,
    sampleStep: 0.035,
    flareLength: 0.9,
    flareExtra: 0.0,
    innerGap: 0.04,
    lip: 0.014,
    shoulderMargin: 0.12,
  },
  roll: 0.25,
  bed: { z0: -0.72, z1: -2.3, floorY: 0.9, wall: 0.07 },

  panels: {
    bumperF: { z: 2.3, y: 0.7 },
    // 5 mm under the bed floor: the floor's own triangles (y = floorY) stay out of the bumper
    bumperR: { z: -2.44, y: 0.895 },
    bootLid: false,
    door: { z0: -0.6, z1: 0.72 },
  },
  wheel: {
    tyreHalfWidth: 0.15,
    sidewall: 0.17,
    tessellation: 32,
    spokes: {
      count: 6,
      pairs: false,
      split: 0,
      rootHalf: 0.034,
      tipHalf: 0.028,
      rootThick: 0.05,
      tipThick: 0.04,
      rootY: 0.06,
      tipY: 0.13,
    },
    lugs: 6,
    capRadius: 0.055,
    centreNut: false,
    rim: { albedo: [0.13, 0.14, 0.16], metallic: 0.8, roughness: 0.5 },
    caliperColor: [0.85, 0.62, 0.08],
    caliperAngleDeg: 40,
  },
  glass: {
    sideU: [1.1, 3.5],
    side: [
      { front: [0.82, 0.66], back: [0.1, 0.1] },
      { front: [0.0, 0.0], back: [-0.5, -0.56] },
    ],
    windscreen: { z: [0.94, 0.64], u: 3.75 },
    rear: { z: [-0.58, -0.68], u: 3.75 },
    frameZ: 0.025,
    frameU: 0.1,
    proud: 0.006,
  },
  mirror: { x: 1.08, y: 1.5, z: 0.8, halfWidth: 0.04, halfHeight: 0.085, length: 0.1, stalkX: 0.96, stalkY: 1.4 },
  headlight: {
    x0: 0.54,
    x1: 0.8,
    face: { y0: 0.79, y1: 0.97 },
    zIn: 2.34,
    zOut: 2.28,
    depthIn: 0.16,
    depthOut: 0.16,
    lensAt: [0.28, 0.72],
    brow: [0.84, 0.94],
    lift: 0.008,
    bezel: 0.014,
    lensRadius: 0.04,
  },
  taillight: { y: 1.05, xInner: 0.8, xOuter: 0.97, height: 0.22, barHeight: 0 },
  aero: {
    splitter: { overhang: 0.05, y: 0.36, thickness: 0.035 },
    grille: { halfWidth: 0.5, y0: 0.6, y1: 0.92, slats: 4 },
    intake: { x0: 0.55, x1: 0.8, y0: 0.49, y1: 0.55 },
    sill: { halfLength: 1.0, y0: 0.4, y1: 0.5, width: 0.05 },
    sideVent: null,
    handle: { z: 0.3, y: 1.1 },
    diffuser: { halfWidth: 0.9, y0: 0.5, y1: 0.58, fins: 0, finLength: 0 },
    plate: { halfWidth: 0.2, y: 0.7, height: 0.12 },
    exhaust: { x: 0.62, y: 0.5, tipZ: -2.58, radius: 0.05, length: 0.16 },
    rear: {
      kind: "rollBar",
      leadZ: -0.92,
      trailZ: -0.92,
      leadY: 1.78,
      trailY: 1.78,
      halfSpan: 0.94,
      thickness: 0.055,
      mountX: 0,
      plateHeight: 0,
    },
  },
  accents: {
    pushBar: { halfWidth: 0.88, y0: 0.5, y1: 0.98, out: 0.08, tube: 0.05 },
    cladding: { arch: 0.12, lift: 0.016, inner: -0.01 },
    towHook: { x: 0.45, y: 0.52 },
    mudFlaps: { width: 0.3, height: 0.24 },
    auxLights: { x: 0.62, y: 0.98, radius: 0.06, onBar: true },
  },
};

/**
 * Muscle car (the drift specialist): long flat hood with a power bulge and a scoop, a squared nose with a full-width grille band and
 * quad headlights on the face, a short cab set back, a fastback roof, wide hips over the rear arches and a short deck with a ducktail lip.
 */
export const TORQUE: CarProfile = {
  id: "torque",
  nomWidth: 1.95,
  nomLength: 4.7,
  // z, half width, floor y, shoulder y, dip (negative: the centre of the hood / deck stands above the shoulder: the bulge).
  // The axle rows (z = +-1.42) get the arch flare added on top; the hips (z < -0.6) are wider than the front fenders.
  body: [
    [2.35, 0.9, 0.3, 0.88, 0.0],
    [2.31, 0.935, 0.28, 0.89, -0.01],
    [2.1, 0.95, 0.27, 0.89, -0.025],
    [1.6, 0.95, 0.25, 0.89, -0.035],
    [1.0, 0.94, 0.24, 0.89, -0.035],
    [0.4, 0.94, 0.23, 0.9, -0.02],
    [-0.2, 0.95, 0.22, 0.91, 0.0],
    [-0.8, 0.985, 0.22, 0.93, 0.0],
    [-1.5, 0.99, 0.23, 0.95, 0.0],
    [-1.9, 0.995, 0.25, 0.97, 0.0],
    [-2.2, 0.97, 0.29, 0.97, 0.0],
    [-2.3, 0.93, 0.31, 0.94, 0.0],
    [-2.35, 0.88, 0.33, 0.9, 0.0],
  ],
  // z, belt half width, belt y, roof-edge half width, roof y
  cabin: [
    [0.6, 0.84, 0.9, 0.82, 0.91],
    [0.5, 0.83, 0.94, 0.78, 1.08],
    [0.3, 0.82, 0.95, 0.72, 1.25],
    [0.0, 0.81, 0.96, 0.68, 1.3],
    [-0.5, 0.8, 0.96, 0.66, 1.3],
    [-0.95, 0.81, 0.96, 0.68, 1.24],
    [-1.35, 0.84, 0.97, 0.74, 1.12],
    [-1.7, 0.9, 0.98, 0.84, 1.02],
    [-1.95, 0.95, 0.97, 0.92, 0.995],
  ],
  arch: {
    clearance: 0.05,
    sampleStep: 0.035,
    flareLength: 1.0,
    flareExtra: 0.012,
    innerGap: 0.04,
    lip: 0.018,
    shoulderMargin: 0.12,
  },
  roll: 0.25,

  panels: {
    bumperF: { z: 2.2, y: 0.43 },
    bumperR: { z: -2.2, y: 0.64 },
    bootLid: true,
    door: { z0: -0.75, z1: 0.45 },
  },
  wheel: {
    tyreHalfWidth: 0.16,
    sidewall: 0.115,
    tessellation: 32,
    spokes: {
      count: 8,
      pairs: false,
      split: 0,
      rootHalf: 0.022,
      tipHalf: 0.014,
      rootThick: 0.04,
      tipThick: 0.026,
      rootY: 0.06,
      tipY: 0.125,
    },
    lugs: 5,
    capRadius: 0.05,
    centreNut: false,
    rim: { albedo: [0.3, 0.31, 0.33], metallic: 0.9, roughness: 0.4 },
    caliperColor: [0.95, 0.78, 0.1],
    caliperAngleDeg: 38,
  },
  glass: {
    sideU: [1.35, 3.3],
    side: [{ front: [0.45, 0.28], back: [-1.4, -1.05] }],
    windscreen: { z: [0.56, 0.26], u: 3.75 },
    rear: { z: [-1.1, -1.9], u: 3.75 },
    frameZ: 0.022,
    frameU: 0.1,
    proud: 0.006,
  },
  mirror: { x: 0.92, y: 0.98, z: 0.5, halfWidth: 0.05, halfHeight: 0.035, length: 0.16, stalkX: 0.8, stalkY: 0.93 },
  headlight: {
    x0: 0.54,
    x1: 0.82,
    face: { y0: 0.45, y1: 0.63 },
    zIn: 2.3,
    zOut: 2.3,
    depthIn: 0.2,
    depthOut: 0.2,
    lensAt: [0.27, 0.73],
    brow: [0.84, 0.94],
    lift: 0.008,
    bezel: 0.012,
    lensRadius: 0.036,
  },
  taillight: { y: 0.74, xInner: 0.3, xOuter: 0.9, height: 0.12, barHeight: 0.02 },
  aero: {
    splitter: { overhang: 0.07, y: 0.235, thickness: 0.03 },
    grille: { halfWidth: 0.49, y0: 0.45, y1: 0.63, slats: 3 },
    intake: { x0: 0.3, x1: 0.68, y0: 0.35, y1: 0.4 },
    sill: { halfLength: 0.85, y0: 0.26, y1: 0.33, width: 0.035 },
    sideVent: null,
    handle: { z: -0.15, y: 0.85 },
    diffuser: { halfWidth: 0.7, y0: 0.4, y1: 0.46, fins: 3, finLength: 0.05 },
    plate: { halfWidth: 0.19, y: 0.62, height: 0.11 },
    exhaust: { x: 0.5, y: 0.43, tipZ: -2.4, radius: 0.055, length: 0.16 },
    rear: {
      kind: "ducktail",
      leadZ: -2.1,
      trailZ: -2.33,
      onLid: true,
      leadY: 0,
      trailY: 0,
      halfSpan: 0.6,
      thickness: 0.035,
      mountX: 0,
      plateHeight: 0,
    },
  },
  accents: {
    hoodScoop: { zFront: 1.3, zRear: 0.95, halfWidth: 0.17, height: 0.06 },
  },
};

/**
 * Three-box sports sedan (the hunter): a mild bonnet, an upright greenhouse with four doors (a B pillar and a rear door), a steep
 * C pillar, a separate boot with its own lid and a small lip spoiler, slim headlights.
 */
export const INTERCEPTOR: CarProfile = {
  id: "interceptor",
  nomWidth: 1.92,
  nomLength: 4.8,
  // z, half width, floor y, shoulder y, dip. The axle rows (z = +-1.45) get the arch flare added on top.
  body: [
    [2.4, 0.8, 0.34, 0.66, 0.0],
    [2.36, 0.86, 0.32, 0.7, 0.0],
    [2.24, 0.89, 0.3, 0.76, -0.004],
    [2.0, 0.94, 0.28, 0.85, -0.006],
    [1.75, 0.95, 0.27, 0.89, -0.008],
    [1.0, 0.95, 0.25, 0.9, -0.008],
    [0.3, 0.95, 0.24, 0.91, 0.0],
    [-0.6, 0.95, 0.24, 0.93, 0.0],
    [-1.2, 0.95, 0.24, 0.96, 0.0],
    [-1.9, 0.95, 0.25, 0.97, 0.0],
    [-2.2, 0.935, 0.28, 0.97, 0.0],
    [-2.34, 0.89, 0.31, 0.95, 0.0],
    [-2.4, 0.84, 0.33, 0.92, 0.0],
  ],
  // z, belt half width, belt y, roof-edge half width, roof y
  cabin: [
    [1.0, 0.84, 0.92, 0.82, 0.93],
    [0.78, 0.83, 0.97, 0.76, 1.12],
    [0.45, 0.82, 0.98, 0.7, 1.3],
    [0.1, 0.815, 0.99, 0.68, 1.38],
    [-0.4, 0.815, 0.99, 0.68, 1.39],
    [-0.85, 0.82, 0.99, 0.68, 1.37],
    [-1.1, 0.835, 0.99, 0.72, 1.28],
    [-1.28, 0.86, 0.99, 0.8, 1.1],
    [-1.42, 0.88, 0.99, 0.86, 0.96],
  ],
  arch: {
    clearance: 0.05,
    sampleStep: 0.035,
    flareLength: 0.95,
    flareExtra: 0.01,
    innerGap: 0.04,
    lip: 0.012,
    shoulderMargin: 0.12,
  },
  roll: 0.6,

  panels: {
    bumperF: { z: 2.14, y: 0.45 },
    bumperR: { z: -2.2, y: 0.66 },
    bootLid: true,
    door: { z0: -1.0, z1: 0.95 },
  },
  wheel: {
    tyreHalfWidth: 0.14,
    sidewall: 0.105,
    tessellation: 32,
    spokes: {
      count: 5,
      pairs: true,
      split: 0.13,
      rootHalf: 0.016,
      tipHalf: 0.01,
      rootThick: 0.034,
      tipThick: 0.02,
      rootY: 0.06,
      tipY: 0.125,
    },
    lugs: 5,
    capRadius: 0.035,
    centreNut: false,
    rim: { albedo: [0.62, 0.63, 0.66], metallic: 0.85, roughness: 0.3 },
    caliperColor: [0.65, 0.07, 0.06],
    caliperAngleDeg: 38,
  },
  glass: {
    sideU: [1.35, 3.3],
    side: [
      { front: [0.82, 0.5], back: [-0.2, -0.26] },
      { front: [-0.4, -0.44], back: [-1.16, -0.98] },
    ],
    windscreen: { z: [0.96, 0.46], u: 3.75 },
    rear: { z: [-0.96, -1.34], u: 3.75 },
    frameZ: 0.022,
    frameU: 0.1,
    proud: 0.006,
  },
  mirror: { x: 0.93, y: 1.04, z: 0.8, halfWidth: 0.05, halfHeight: 0.036, length: 0.17, stalkX: 0.82, stalkY: 0.97 },
  headlight: {
    x0: 0.46,
    x1: 0.76,
    face: { y0: 0.47, y1: 0.58 },
    zIn: 2.3,
    zOut: 2.3,
    depthIn: 0.2,
    depthOut: 0.2,
    lift: 0.008,
    bezel: 0.01,
    lensRadius: 0.022,
    lensAt: [0.3, 0.7],
    brow: [0.78, 0.9],
  },
  taillight: { y: 0.8, xInner: 0.32, xOuter: 0.84, height: 0.1, barHeight: 0.014 },
  aero: {
    splitter: { overhang: 0.05, y: 0.265, thickness: 0.025 },
    grille: { halfWidth: 0.38, y0: 0.45, y1: 0.6, slats: 3 },
    intake: { x0: 0.5, x1: 0.8, y0: 0.37, y1: 0.43 },
    sill: { halfLength: 0.95, y0: 0.27, y1: 0.33, width: 0.035 },
    sideVent: null,
    handle: { z: 0.4, y: 0.84 },
    diffuser: { halfWidth: 0.6, y0: 0.42, y1: 0.48, fins: 0, finLength: 0 },
    plate: { halfWidth: 0.2, y: 0.62, height: 0.11 },
    exhaust: { x: 0.55, y: 0.45, tipZ: -2.45, radius: 0.045, length: 0.14 },
    rear: {
      kind: "ducktail",
      leadZ: -2.1,
      trailZ: -2.37,
      onLid: true,
      leadY: 0,
      trailY: 0,
      halfSpan: 0.6,
      thickness: 0.04,
      mountX: 0,
      plateHeight: 0,
    },
  },
  accents: {
    doors: {
      gaps: [0.95, -0.33, -1.0],
      y0: 0.36,
      y1: 0.9,
      handles: [{ z: -0.55, y: 0.84 }],
    },
  },
};

/**
 * Armoured panel van (the heaviest, tallest car): a short blunt nose with a bull bar, a steep windscreen, a cab with one door each side
 * and glass only there, then a solid cargo box (the lower body steps up to the roof line behind the cab: no side glass) with a sliding
 * door line and rail, a roof rack, twin rear doors split down the middle, tall tail lights at the corners and a step bumper.
 */
export const COURIER: CarProfile = {
  id: "courier",
  nomWidth: 2.0,
  nomLength: 5.0,
  // z, half width, floor y, shoulder y, dip. The cab's beltline is 1.1; behind the cab (z < -0.12) the body rises to the roof (1.9).
  body: [
    [2.5, 0.84, 0.46, 0.92, 0.0],
    [2.46, 0.93, 0.44, 0.96, 0.0],
    [2.3, 0.985, 0.42, 1.0, 0.0],
    [1.9, 0.99, 0.38, 1.04, 0.0],
    [1.45, 0.99, 0.35, 1.09, 0.0],
    [0.9, 0.99, 0.34, 1.1, 0.0],
    [-0.115, 0.99, 0.33, 1.1, 0.0],
    [-0.12, 0.99, 0.33, 1.9, 0.0],
    [-1.2, 0.99, 0.33, 1.9, 0.0],
    [-2.3, 0.99, 0.34, 1.9, 0.0],
    [-2.4, 0.985, 0.36, 1.9, 0.0],
    [-2.44, 0.98, 0.4, 1.9, 0.0],
    [-2.47, 0.975, 0.43, 1.88, 0.0],
    [-2.5, 0.96, 0.46, 1.84, 0.0],
  ],
  // z, belt half width, belt y, roof-edge half width, roof y: the cab's roof runs on, under the cargo box's, to a buried end
  cabin: [
    [1.45, 0.97, 1.12, 0.96, 1.14],
    [1.25, 0.975, 1.15, 0.97, 1.45],
    [1.05, 0.98, 1.17, 0.975, 1.74],
    [0.96, 0.985, 1.17, 0.98, 1.875],
    [0.85, 0.985, 1.17, 0.984, 1.89],
    [0.2, 0.985, 1.17, 0.984, 1.89],
    [-0.1, 0.985, 1.17, 0.984, 1.89],
    [-0.14, 0.985, 1.17, 0.98, 1.88],
  ],
  arch: {
    clearance: 0.05,
    sampleStep: 0.035,
    flareLength: 1.0,
    flareExtra: -0.03,
    innerGap: 0.04,
    lip: 0.01,
    shoulderMargin: 0.12,
  },
  roll: 0.2,
  rearMount: { z: -1.95 },

  panels: {
    rearDoors: { z: -2.4 },
    bumperF: { z: 2.3, y: 0.6 },
    bumperR: { z: -2.38, y: 0.68 },
    bootLid: false,
    door: { z0: -0.02, z1: 1.1 },
  },
  wheel: {
    tyreHalfWidth: 0.16,
    sidewall: 0.13,
    tessellation: 32,
    spokes: {
      count: 8,
      pairs: false,
      split: 0,
      rootHalf: 0.03,
      tipHalf: 0.026,
      rootThick: 0.05,
      tipThick: 0.04,
      rootY: 0.06,
      tipY: 0.13,
    },
    lugs: 8,
    capRadius: 0.06,
    centreNut: false,
    rim: { albedo: [0.62, 0.64, 0.66], metallic: 0.5, roughness: 0.6 },
    caliperColor: [0.3, 0.32, 0.35],
    caliperAngleDeg: 40,
  },
  glass: {
    sideU: [1.1, 3.5],
    side: [{ front: [1.12, 0.98], back: [0.12, 0.08] }],
    windscreen: { z: [1.43, 0.98], u: 4 },
    // the rear opening is required by the body generator and the doors have no glass: a thin seam on the roof where the cab meets the box
    rear: { z: [-0.122, -0.138], u: 3.75 },
    frameZ: 0.025,
    frameU: 0.1,
    proud: 0.006,
  },
  mirror: { x: 1.1, y: 1.5, z: 1.1, halfWidth: 0.04, halfHeight: 0.1, length: 0.1, stalkX: 0.98, stalkY: 1.4 },
  headlight: {
    x0: 0.52,
    x1: 0.8,
    face: { y0: 0.66, y1: 0.82 },
    zIn: 2.46,
    zOut: 2.46,
    depthIn: 0.2,
    depthOut: 0.2,
    lensAt: [0.3, 0.7],
    brow: [0.84, 0.94],
    lift: 0.008,
    bezel: 0.014,
    lensRadius: 0.034,
  },
  taillight: { y: 1.2, xInner: 0.84, xOuter: 0.97, height: 0.5, barHeight: 0 },
  aero: {
    splitter: { overhang: 0.04, y: 0.4, thickness: 0.035 },
    grille: { halfWidth: 0.42, y0: 0.52, y1: 0.76, slats: 4 },
    intake: { x0: 0.5, x1: 0.85, y0: 0.46, y1: 0.5 },
    sill: { halfLength: 1.05, y0: 0.4, y1: 0.56, width: 0.05 },
    sideVent: null,
    handle: { z: 0.05, y: 1.0 },
    diffuser: { halfWidth: 0.92, y0: 0.44, y1: 0.5, fins: 0, finLength: 0 },
    plate: { halfWidth: 0.2, y: 0.6, height: 0.1 },
    exhaust: { x: 0.62, y: 0.4, tipZ: -2.56, radius: 0.05, length: 0.16 },
    rear: {
      kind: "none",
      leadZ: 0,
      trailZ: 0,
      leadY: 0,
      trailY: 0,
      halfSpan: 0,
      thickness: 0,
      mountX: 0,
      plateHeight: 0,
    },
  },
  accents: {
    pushBar: { halfWidth: 0.78, y0: 0.5, y1: 0.9, out: 0.07, tube: 0.045 },
    cladding: { arch: 0.1, lift: 0.014, inner: -0.01 },
    towHook: { x: 0.3, y: 0.47 },
    mudFlaps: { width: 0.3, height: 0.22 },
    slider: { z0: -0.3, z1: -1.12, y0: 0.62, y1: 1.78, railY: 1.5, railZ0: -0.2, railZ1: -2.15 },
    rearDoorDetails: { handleY: 1.0 },
    roofRack: { z0: -0.7, z1: -1.6, halfWidth: 0.78, height: 0.07, tube: 0.03, bars: 3 },
  },
};

// v37: every class has its own body. A class that borrows another's profile keeps that profile's id, so its damage parts
// (`damageParts.ts` `partsOfClass`) match the shell it builds.
const PROFILES: Record<CarClassId, CarProfile> = {
  striker: STRIKER,
  bulwark: BULWARK,
  wasp: WASP,
  lance: LANCE,
  hauler: HAULER,
  torque: TORQUE,
  interceptor: INTERCEPTOR,
  courier: COURIER,
};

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
  const behind = p.id === "lance" ? 0.02 : p.id === "wasp" ? 0.12 : 0.2;
  const rz = last[0]! * sz - behind * sz;
  // an open bed: the rear weapon stands on the bed floor, in the middle of the bed
  const rear: MountPoint & { pitch: number } = p.bed
    ? { x: 0, y: p.bed.floorY + 0.02, z: ((p.bed.z0 + p.bed.z1) / 2) * sz, pitch: 0 }
    : p.rearMount
      ? { x: 0, y: shoulderAt(p, sz, p.rearMount.z * sz) + 0.02, z: p.rearMount.z * sz, pitch: 0 }
      : { x: 0, y: shoulderAt(p, sz, rz) + 0.02, z: rz, pitch: 0 };
  return {
    roof: mp.roof,
    front: { x: 0, y: shoulderAt(p, sz, fz) + 0.02, z: fz, pitch: Math.atan(slope) },
    rear,
  };
}
