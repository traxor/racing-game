// worldEventMath: the pure maths of scheduled world events (docs/PLAN-v31-maps.md section 1). DOM-, Babylon- and
// Havok-free, deterministic: the state of an event is a function of (resolved spec, worldSeed, race time), so the sim, the
// server, a client's prediction and the renderer evaluate the same thing and nothing is replicated per tick.
//
// Vocabulary: a CYCLE is one run of an event (a train passing, a leaf opening, a container move). Cycle n starts at
// `offsetS + n * periodS + jitter(n)`. `u` = seconds since the cycle's start. A CROSSING is a place where an event meets the
// road; it has an OCCUPIED WINDOW [a, b] (seconds from the cycle start) in which the event's body is over the road there,
// preceded by a warning of `warnS`.
import { TUNING } from "../config/tuning";
import type {
  AircraftEventSpec,
  BasculeEventSpec,
  CraneEventSpec,
  EventSchedule,
  TrainEventSpec,
  WorldEventSpec,
} from "../maps/types";

// ------------------------------------------------------------------------------------------------ hashing

/** A 32-bit integer hash of up to three integers (the seeded jitter and choices: never `Math.random`). */
export function hash32(a: number, b = 0, c = 0): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^
      Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b) ^
      Math.imul((c | 0) + 0x165667b1, 0xc2b2ae35)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}
export function hash01(a: number, b = 0, c = 0): number {
  return hash32(a, b, c) / 4294967296;
}
/** A string's hash (an event id's salt). */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** The world seed of a race: a pure function of the race's rng seed (or sent by the server in `raceStart.worldSeed`). */
export function deriveWorldSeed(rngSeed: number): number {
  return hash32(rngSeed | 0, 0x574f524c);
}

// ------------------------------------------------------------------------------------------------ schedule

/** Seconds at which cycle `n` starts. */
export function cycleStartS(s: EventSchedule, seed: number, salt: number, n: number): number {
  const j = s.jitterS > 0 ? (hash01(seed, salt, n) * 2 - 1) * s.jitterS : 0;
  return s.offsetS + n * s.periodS + j;
}

/**
 * The cycle n >= 0 whose span [start - leadS, start + durS + trailS] holds `t`, else -1. Needs
 * `periodS > leadS + durS + trailS + 2 * jitterS` for the answer to be unique (`scheduleProblem`).
 */
export function cycleAt(
  s: EventSchedule,
  seed: number,
  salt: number,
  t: number,
  leadS: number,
  durS: number,
  trailS: number,
): number {
  const n0 = Math.floor((t - s.offsetS) / s.periodS);
  for (let n = Math.max(0, n0 - 1); n <= n0 + 1; n++) {
    const st = cycleStartS(s, seed, salt, n);
    if (t >= st - leadS && t <= st + durS + trailS) return n;
  }
  return -1;
}

// ------------------------------------------------------------------------------------------------ paths

/** A polyline with cumulative lengths; sampling extends straight beyond both ends. */
export interface PathSamples {
  n: number;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** Height above the ground (aircraft: the wheels' height), per point. */
  agl: Float64Array;
  cum: Float64Array;
  length: number;
}

export interface PathPos {
  x: number;
  y: number;
  z: number;
  agl: number;
  /** Unit tangent in the xz plane. */
  tx: number;
  tz: number;
}

export function makePath(pts: readonly { x: number; z: number; y: number; agl?: number }[]): PathSamples {
  const n = pts.length;
  const p: PathSamples = {
    n,
    x: new Float64Array(n),
    y: new Float64Array(n),
    z: new Float64Array(n),
    agl: new Float64Array(n),
    cum: new Float64Array(n),
    length: 0,
  };
  for (let i = 0; i < n; i++) {
    p.x[i] = pts[i]!.x;
    p.y[i] = pts[i]!.y;
    p.z[i] = pts[i]!.z;
    p.agl[i] = pts[i]!.agl ?? 0;
    if (i > 0) p.cum[i] = p.cum[i - 1]! + Math.hypot(p.x[i]! - p.x[i - 1]!, p.z[i]! - p.z[i - 1]!);
  }
  p.length = p.cum[n - 1] ?? 0;
  return p;
}

/** The point at arc length `s` (extended straight past both ends) with its tangent. */
export function pathAt(p: PathSamples, s: number, out: PathPos): PathPos {
  const n = p.n;
  let i = 1;
  if (s > 0) while (i < n - 1 && p.cum[i]! < s) i++;
  const a = i - 1;
  const seg = p.cum[i]! - p.cum[a]!;
  const dx = p.x[i]! - p.x[a]!;
  const dz = p.z[i]! - p.z[a]!;
  const l = seg > 1e-9 ? seg : 1;
  out.tx = dx / l;
  out.tz = dz / l;
  const f = seg > 1e-9 ? (s - p.cum[a]!) / seg : 0;
  out.x = p.x[a]! + dx * f;
  out.z = p.z[a]! + dz * f;
  const cl = Math.min(1, Math.max(0, f));
  out.y = p.y[a]! + (p.y[i]! - p.y[a]!) * cl;
  out.agl = p.agl[a]! + (p.agl[i]! - p.agl[a]!) * cl;
  return out;
}

/** Arc length of the point of the path nearest to (x, z). */
export function projectOnPath(p: PathSamples, x: number, z: number): number {
  let best = Infinity;
  let bestS = 0;
  for (let i = 1; i < p.n; i++) {
    const ax = p.x[i - 1]!;
    const az = p.z[i - 1]!;
    const dx = p.x[i]! - ax;
    const dz = p.z[i]! - az;
    const l2 = dx * dx + dz * dz;
    const f = l2 > 1e-12 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const d2 = (x - ax - dx * f) ** 2 + (z - az - dz * f) ** 2;
    if (d2 < best) {
      best = d2;
      bestS = p.cum[i - 1]! + f * Math.sqrt(l2);
    }
  }
  return bestS;
}

// ------------------------------------------------------------------------------------------------ resolved events

export interface ResolvedCrossing {
  /** Index in the event's `crossings` list. */
  index: number;
  /** Lap distance (metres from the start line). */
  distance: number;
  /** World position of the road point (crane: the slot's). */
  x: number;
  y: number;
  z: number;
  /** Arc length on the event's path at the crossing (0 for bascule / crane). */
  pathS: number;
  /** Half extent of the hazard zone along the event's path, metres. */
  zoneHalfS: number;
  /** Radius of the circle around (x, z) that counts as "on the crossing" for the respawn finder, metres (without extra padding). */
  radius: number;
  /** Occupied window offsets from the cycle start, seconds. */
  winA: number;
  winB: number;
  /** false: the event passes high over the road here (an aircraft overhead): no warning, no hazard. */
  hazardous: boolean;
  /** Crane: the slot (0 / 1) this crossing is. -1 otherwise. */
  slot: number;
  /** The road piece of the crossing (0 = main road, 1.. = a route branch): a bot on another piece is not on this crossing. Default 0. */
  piece?: number;
}

export interface TrainVehicle {
  /** 0 locomotive, 1 freight wagon, 2 passenger coach, 3 straddle carrier. */
  type: 0 | 1 | 2 | 3;
  len: number;
  /** Distance of the front of the vehicle behind the head, metres. */
  front: number;
}

export interface BasculeGeom {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  /** Unit direction A -> B. */
  dx: number;
  dz: number;
  leafM: number;
  widthM: number;
  thickM: number;
  riseS: number;
  holdS: number;
  halfRad: number;
  upRad: number;
  opens: "half" | "up" | "alternate";
}

export interface CraneGeom {
  /** The two slots' container centre positions (x, y of the centre when resting, z) and the heading of the long axis. */
  sx: [number, number];
  sy: [number, number];
  sz: [number, number];
  yaw: [number, number];
  len: number;
  wid: number;
  hgt: number;
  liftS: number;
  travelS: number;
  dropS: number;
  carryH: number;
  start: 0 | 1;
}

export interface ResolvedEvent {
  spec: WorldEventSpec;
  index: number;
  id: string;
  kind: WorldEventSpec["kind"];
  salt: number;
  path: PathSamples | null;
  crossings: ResolvedCrossing[];
  /** Seconds from a cycle's start to the end of its transit. */
  durS: number;
  warnS: number;
  lethal: boolean;
  schedule: EventSchedule;
  // train
  speed: number;
  vehicles: TrainVehicle[];
  trainLen: number;
  // aircraft
  v0: number;
  v1: number;
  acc: number;
  acLen: number;
  acSpan: number;
  mode: "taxi" | "takeoff" | "landing";
  /** AircraftEventSpec.rollout: the lap range the path runs along, and the path length at its start (`s0`). */
  rollout: { from: number; to: number; s0: number; length: number } | null;
  // bascule / crane
  bas: BasculeGeom | null;
  crane: CraneGeom | null;
}

/** Map access the resolver needs (from a TrackLayout: `spotAt`, `halfWidthAt`, `heightAt`). */
export interface ResolveContext {
  /** The road frame point at `distance`, `lateral` metres right of the centre line. */
  locate(
    distance: number,
    lateral: number,
    branch?: string,
  ): { x: number; y: number; z: number; heading: number; piece?: number };
  /** The road's half width at a lap distance. */
  halfWidthAt(distance: number): number;
  /** Ground height at a point. */
  groundAt(x: number, z: number): number;
}

const W = (): typeof TUNING.world => TUNING.world;

/** Seconds into a constant-acceleration run at which arc length `s` is reached (v0 at 0, acc). */
export function arcTime(v0: number, acc: number, s: number): number {
  if (s <= 0) return 0;
  if (Math.abs(acc) < 1e-9) return s / Math.max(1e-6, v0);
  const d = v0 * v0 + 2 * acc * s;
  return (-v0 + Math.sqrt(Math.max(0, d))) / acc;
}
/** Arc length covered after `u` seconds of the run. */
export function arcAt(v0: number, acc: number, u: number): number {
  return v0 * u + 0.5 * acc * u * u;
}

export function resolveEvents(specs: readonly WorldEventSpec[], ctx: ResolveContext): ResolvedEvent[] {
  return specs.map((spec, index) => resolveEvent(spec, index, ctx));
}

export function resolveEvent(spec: WorldEventSpec, index: number, ctx: ResolveContext): ResolvedEvent {
  const re: ResolvedEvent = {
    spec,
    index,
    id: spec.id,
    kind: spec.kind,
    salt: hashString(spec.id),
    path: null,
    crossings: [],
    durS: 0,
    warnS: spec.warnS,
    lethal: spec.lethal,
    schedule: spec.schedule,
    speed: 0,
    vehicles: [],
    trainLen: 0,
    v0: 0,
    v1: 0,
    acc: 0,
    acLen: 0,
    acSpan: 0,
    mode: "taxi",
    rollout: null,
    bas: null,
    crane: null,
  };
  switch (spec.kind) {
    case "train":
      resolveTrain(re, spec, ctx);
      break;
    case "aircraft":
      resolveAircraft(re, spec, ctx);
      break;
    case "bascule":
      resolveBascule(re, spec, ctx);
      break;
    case "crane":
      resolveCrane(re, spec, ctx);
      break;
  }
  return re;
}

function pathFromSpec(spec: TrainEventSpec | AircraftEventSpec, ctx: ResolveContext, aircraft: boolean): PathSamples {
  return makePath(
    spec.path.map((p) => {
      const g = ctx.groundAt(p.x, p.z);
      if (aircraft) return { x: p.x, z: p.z, y: g + (p.y ?? 0), agl: p.y ?? 0 };
      return { x: p.x, z: p.z, y: p.y ?? g };
    }),
  );
}

/** Half extent along the event path of the road's width where the path crosses it at the road frame `heading`. */
function zoneHalf(path: PathSamples, s: number, heading: number, halfRoad: number): number {
  const t = pathAt(path, s, { x: 0, y: 0, z: 0, agl: 0, tx: 0, tz: 0 });
  const rx = Math.sin(heading);
  const rz = Math.cos(heading);
  // sin of the angle between the path and the road: 1 when the path crosses the road at a right angle
  const sinA = Math.abs(t.tx * rz - t.tz * rx);
  return halfRoad / Math.max(0.35, sinA) + T_HIT_PAD();
}
const T_HIT_PAD = (): number => TUNING.world.hitContactPadM;

function resolveTrain(re: ResolvedEvent, spec: TrainEventSpec, ctx: ResolveContext): void {
  const T = W().train;
  const path = pathFromSpec(spec, ctx, false);
  re.path = path;
  re.speed = spec.speedMs ?? T.speedMs;
  const locos = spec.consist?.locomotives ?? T.locomotives;
  const wagons = spec.consist?.wagons ?? T.wagons;
  const style = spec.consist?.style ?? "freight";
  let front = 0;
  const push = (type: 0 | 1 | 2 | 3, len: number): void => {
    re.vehicles.push({ type, len, front });
    front += len + T.couplerGapM;
  };
  if (style === "carrier")
    push(3, W().carrier.lengthM); // a straddle carrier: one vehicle
  else {
    for (let i = 0; i < locos; i++) push(0, T.locoLengthM);
    for (let i = 0; i < wagons; i++)
      push(style === "passenger" ? 2 : 1, style === "passenger" ? T.coachLengthM : T.freightLengthM);
  }
  re.trainLen = Math.max(0, front - T.couplerGapM);
  re.durS = (path.length + re.trainLen) / re.speed;
  spec.crossings.forEach((d, index) => {
    const p = ctx.locate(d, 0);
    const halfRoad = ctx.halfWidthAt(d);
    const pathS = projectOnPath(path, p.x, p.z);
    const zh = zoneHalf(path, pathS, p.heading, halfRoad);
    re.crossings.push({
      index,
      distance: d,
      x: p.x,
      y: p.y,
      z: p.z,
      pathS,
      zoneHalfS: zh,
      radius: Math.hypot(zh, T.widthM / 2 + W().zonePadM),
      winA: (pathS - zh) / re.speed,
      winB: (pathS + zh + re.trainLen) / re.speed,
      // a non-lethal train (a straddle carrier) only pushes: bots, warnings and respawns ignore it
      hazardous: re.lethal,
      slot: -1,
    });
  });
}

function resolveAircraft(re: ResolvedEvent, spec: AircraftEventSpec, ctx: ResolveContext): void {
  const A = W().aircraft;
  const path = pathFromSpec(spec, ctx, true);
  re.path = path;
  re.mode = spec.mode;
  const sp =
    spec.speedMs ??
    (spec.mode === "taxi"
      ? { start: A.taxiMs, end: A.taxiMs }
      : spec.mode === "takeoff"
        ? { start: A.takeoffMs[0]!, end: A.takeoffMs[1]! }
        : { start: A.landingMs[0]!, end: A.landingMs[1]! });
  re.v0 = sp.start;
  re.v1 = sp.end;
  re.acLen = spec.lengthM ?? A.lengthM;
  re.acSpan = spec.spanM ?? A.spanM;
  const L = Math.max(1, path.length);
  re.acc = (sp.end * sp.end - sp.start * sp.start) / (2 * L);
  re.durS = Math.abs(re.acc) < 1e-9 ? L / sp.start : (sp.end - sp.start) / re.acc;
  if (spec.rollout) {
    const p0 = ctx.locate(spec.rollout.from, 0);
    const len = Math.max(0, spec.rollout.to - spec.rollout.from); // a range that does not cross the start line
    re.rollout = { from: spec.rollout.from, to: spec.rollout.to, s0: projectOnPath(path, p0.x, p0.z), length: len };
  }
  spec.crossings.forEach((d, index) => {
    const p = ctx.locate(d, 0);
    const halfRoad = ctx.halfWidthAt(d);
    const pathS = projectOnPath(path, p.x, p.z);
    const zh = zoneHalf(path, pathS, p.heading, halfRoad);
    const agl = pathAt(path, pathS, { x: 0, y: 0, z: 0, agl: 0, tx: 0, tz: 0 }).agl;
    const reach = zh + re.acLen / 2;
    re.crossings.push({
      index,
      distance: d,
      x: p.x,
      y: p.y,
      z: p.z,
      pathS,
      zoneHalfS: zh,
      radius: Math.hypot(reach, re.acSpan / 2),
      winA: arcTime(re.v0, re.acc, pathS - reach),
      winB: arcTime(re.v0, re.acc, pathS + reach),
      hazardous: agl < A.overheadClearM,
      slot: -1,
    });
  });
}

function resolveBascule(re: ResolvedEvent, spec: BasculeEventSpec, ctx: ResolveContext): void {
  const B = W().bascule;
  const a = ctx.locate(spec.arc.from, 0);
  const b = ctx.locate(spec.arc.to, 0);
  const chord = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const leafM = Math.min(spec.leafM ?? chord / 2, chord / 2);
  const riseS = spec.riseS ?? B.riseS;
  const holdS = spec.holdS ?? B.holdS;
  re.bas = {
    ax: a.x,
    ay: a.y,
    az: a.z,
    bx: b.x,
    by: b.y,
    bz: b.z,
    dx: (b.x - a.x) / chord,
    dz: (b.z - a.z) / chord,
    leafM,
    widthM: spec.widthM ?? B.widthM,
    thickM: B.thickM,
    riseS,
    holdS,
    halfRad: (B.halfDeg * Math.PI) / 180,
    upRad: (B.upDeg * Math.PI) / 180,
    opens: spec.opens ?? "alternate",
  };
  re.durS = 2 * riseS + holdS;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
  const ds = spec.crossings.length > 0 ? spec.crossings : [(spec.arc.from + spec.arc.to) / 2];
  ds.forEach((d, index) =>
    re.crossings.push({
      index,
      distance: d,
      x: mid.x,
      y: mid.y,
      z: mid.z,
      pathS: 0,
      zoneHalfS: chord / 2,
      radius: chord / 2 + B.widthM / 2,
      winA: 0,
      winB: re.durS,
      hazardous: true,
      slot: -1,
    }),
  );
}

function resolveCrane(re: ResolvedEvent, spec: CraneEventSpec, ctx: ResolveContext): void {
  const C = W().crane;
  const len = spec.container?.lengthM ?? C.length;
  const wid = spec.container?.widthM ?? C.width;
  const hgt = spec.container?.heightM ?? C.height;
  const g: CraneGeom = {
    sx: [0, 0],
    sy: [0, 0],
    sz: [0, 0],
    yaw: [0, 0],
    len,
    wid,
    hgt,
    liftS: spec.liftS ?? C.liftS,
    travelS: spec.travelS ?? C.travelS,
    dropS: spec.dropS ?? C.dropS,
    carryH: C.carryHeightM,
    start: spec.start ?? 0,
  };
  const pieces: number[] = [0, 0];
  for (let k = 0; k < 2; k++) {
    const s = spec.slots[k]!;
    const p = ctx.locate(s.distance, s.lateral, s.branch);
    pieces[k] = p.piece ?? 0;
    g.sx[k] = p.x;
    g.sy[k] = p.y + hgt / 2 + 0.02;
    g.sz[k] = p.z;
    g.yaw[k] = p.heading + (s.headingOffset ?? 0);
  }
  re.crane = g;
  re.durS = g.liftS + g.travelS + g.dropS;
  for (let k = 0; k < 2; k++) {
    const s = spec.slots[k]!;
    re.crossings.push({
      index: k,
      distance: s.distance,
      x: g.sx[k]!,
      y: g.sy[k]! - hgt / 2,
      z: g.sz[k]!,
      pathS: 0,
      zoneHalfS: len / 2,
      radius: Math.hypot(len / 2, wid / 2),
      winA: g.liftS + g.travelS - 0.2,
      winB: re.durS + 0.3,
      hazardous: true,
      slot: k,
      piece: pieces[k]!,
    });
  }
}

/** `null` when the schedule is sound; else why not: the period must hold a whole cycle, its warning, the clear time and both jitters. */
export function scheduleProblem(re: ResolvedEvent): string | null {
  const s = re.schedule;
  const need = re.durS + re.warnS + W().clearS + 2 * s.jitterS;
  if (!(s.periodS > need))
    return `${re.id}: period ${s.periodS}s must exceed duration + warning + clear + 2 x jitter = ${need.toFixed(2)}s`;
  if (s.jitterS < 0 || re.warnS < 0) return `${re.id}: negative jitter / warning`;
  return null;
}

// ------------------------------------------------------------------------------------------------ cycles and crossings

/** Which cycle (if any) a query time is in, with its start. `n` -2 = a forced cycle (debug), -1 = none. */
export interface CycleInfo {
  n: number;
  startS: number;
  /** Seconds since the cycle start (negative during the warning lead). */
  u: number;
}

/** The cycle that holds time `t` (its warning lead, its transit and the clear trail). `forced`: a debug cycle start (seconds) or null. */
export function cycleOf(re: ResolvedEvent, seed: number, t: number, forced: number | null, out: CycleInfo): CycleInfo {
  const trail = W().clearS;
  if (forced !== null && t >= forced - re.warnS && t <= forced + re.durS + trail) {
    out.n = -2;
    out.startS = forced;
    out.u = t - forced;
    return out;
  }
  const n = cycleAt(re.schedule, seed, re.salt, t, re.warnS, re.durS, trail);
  out.n = n;
  out.startS = n >= 0 ? cycleStartS(re.schedule, seed, re.salt, n) : 0;
  out.u = n >= 0 ? t - out.startS : 0;
  return out;
}

export type EventPhase = "idle" | "warn" | "active" | "clear";

/** The event-level phase at `t`: the transit state of the event as a whole. */
export function eventPhase(
  re: ResolvedEvent,
  seed: number,
  t: number,
  forced: number | null,
  cy: CycleInfo,
): EventPhase {
  cycleOf(re, seed, t, forced, cy);
  if (cy.n === -1) return "idle";
  if (cy.u < 0) return "warn";
  if (cy.u <= re.durS) return "active";
  return "clear";
}

/** The crane's cycle count helper: the slot a cycle moves the container FROM. */
export function craneFromSlot(g: CraneGeom, n: number): 0 | 1 {
  return ((g.start + (n < 0 ? 0 : n)) & 1) as 0 | 1;
}

export interface CrossingWindow {
  /** Absolute seconds the window opens / closes (the event's body over the crossing). */
  a: number;
  b: number;
  /** The cycle it belongs to (-2 forced). */
  n: number;
}

/**
 * The current or the next occupied window of crossing `ci` at time `t`: the first whose end (plus the clear time) is not
 * behind `t`. Crane crossings: only cycles that drop on that slot. null when no window lies ahead within `maxAheadS` (or at all).
 */
export function crossingWindow(
  re: ResolvedEvent,
  ci: number,
  seed: number,
  t: number,
  forced: number | null,
  out: CrossingWindow,
  maxAheadS = 1e9,
): boolean {
  const c = re.crossings[ci];
  if (!c || !c.hazardous) return false;
  const trail = W().clearS;
  if (
    forced !== null &&
    forced + re.durS + trail >= t &&
    (re.crane === null || craneToSlotAt(re, forced, -2) === c.slot)
  ) {
    out.a = forced + c.winA;
    out.b = forced + c.winB;
    out.n = -2;
    return true;
  }
  const s = re.schedule;
  const n0 = Math.max(0, Math.floor((t - s.offsetS) / s.periodS) - 1);
  for (let n = n0; n < n0 + 5; n++) {
    const st = cycleStartS(s, seed, re.salt, n);
    if (re.crane && craneToSlotAt(re, st, n) !== c.slot) continue;
    const b = st + c.winB;
    if (b + trail < t) continue;
    const a = st + c.winA;
    if (a - t > maxAheadS) return false;
    out.a = a;
    out.b = b;
    out.n = n;
    return true;
  }
  return false;
}

function craneToSlotAt(re: ResolvedEvent, _startS: number, n: number): number {
  const g = re.crane!;
  return 1 - craneFromSlot(g, n);
}

export interface CrossingState {
  phase: EventPhase;
  /** Seconds until the window opens (<= 0 while it is open or after). */
  toOpenS: number;
  /** Seconds until the window closes. */
  toCloseS: number;
  window: CrossingWindow;
}

export function newCrossingState(): CrossingState {
  return { phase: "idle", toOpenS: Infinity, toCloseS: Infinity, window: { a: 0, b: 0, n: -1 } };
}

/** The phase of one crossing: idle, `warn` (lights: the last warnS before the window), `active`, `clear` (just after). */
export function crossingState(
  re: ResolvedEvent,
  ci: number,
  seed: number,
  t: number,
  forced: number | null,
  out: CrossingState,
): CrossingState {
  if (!crossingWindow(re, ci, seed, t, forced, out.window)) {
    out.phase = "idle";
    out.toOpenS = Infinity;
    out.toCloseS = Infinity;
    return out;
  }
  const w = out.window;
  out.toOpenS = w.a - t;
  out.toCloseS = w.b - t;
  out.phase = t < w.a - re.warnS ? "idle" : t < w.a ? "warn" : t <= w.b ? "active" : "clear";
  return out;
}

// ------------------------------------------------------------------------------------------------ bodies

/** One collision body of an event (also what its visual follows). Babylon yaw / pitch (pitch > 0 = nose down). */
export interface BodyPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  /** Half extents in the body's frame (x across, y up, z along). */
  hx: number;
  hy: number;
  hz: number;
  /** Contact above the lethal relative speed wrecks a car (this body, this tick). */
  lethal: boolean;
  /** A drivable deck (bascule leaf): cars drive on it (a road body for the wheel rays). */
  deck: boolean;
  /** 0 locomotive, 1 freight wagon, 2 coach (trains); aircraft: 0 fuselage, 1 wings; leaf: 0 / 1; container: 0. */
  part: number;
}

export function newBodyPose(): BodyPose {
  return { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, hx: 0, hy: 0, hz: 0, lethal: false, deck: false, part: 0 };
}

/** Where a rollout aircraft (AircraftEventSpec.rollout) is along the lap at race time `t`. */
export interface RolloutPos {
  /** Lap distance of the aircraft's centre (only meaningful on the range: `on`). */
  lapS: number;
  /** Ground speed, m/s. */
  speed: number;
  /** Wheels' height above the ground, metres. */
  agl: number;
  /** The aircraft is over the rollout range (its path between the range's ends). */
  on: boolean;
  /** World position of the aircraft's centre (horizontal). */
  x: number;
  z: number;
}

const ROLL_POS: PathPos = { x: 0, y: 0, z: 0, agl: 0, tx: 0, tz: 0 };
const ROLL_CY: CycleInfo = { n: -1, startS: 0, u: 0 };

/** The rollout aircraft's position at `t`; null when the event has no rollout or is not flying. Pure, allocation-free. */
export function rolloutAt(
  re: ResolvedEvent,
  seed: number,
  t: number,
  forced: number | null,
  lapLength: number,
  out: RolloutPos,
): RolloutPos | null {
  const r = re.rollout;
  if (!r || !re.path) return null;
  const cy = cycleOf(re, seed, t, forced, ROLL_CY);
  if (cy.n === -1 || cy.u < 0 || cy.u > re.durS) return null;
  const s = arcAt(re.v0, re.acc, cy.u);
  pathAt(re.path, s, ROLL_POS);
  const along = s - r.s0;
  out.lapS = (((r.from + along) % lapLength) + lapLength) % lapLength;
  out.speed = re.v0 + re.acc * cy.u;
  out.agl = ROLL_POS.agl;
  out.on = along >= -re.acLen && along <= r.length + re.acLen;
  out.x = ROLL_POS.x;
  out.z = ROLL_POS.z;
  return out;
}

/** The number of bodies an event keeps (constant for the event). */
export function bodyCount(re: ResolvedEvent): number {
  switch (re.kind) {
    case "train":
      return re.vehicles.length;
    case "aircraft":
      return 4; // fuselage, wings, the two engines
    case "bascule":
      return 2;
    case "crane":
      return 1;
  }
}

/** Half extents of body `i` (what the Havok shape is built from). */
export function bodyDims(re: ResolvedEvent, i: number): { hx: number; hy: number; hz: number } {
  const T = W();
  switch (re.kind) {
    case "train":
      if (re.vehicles[i]!.type === 3)
        return { hx: T.carrier.widthM / 2, hy: T.carrier.heightM / 2, hz: re.vehicles[i]!.len / 2 };
      return { hx: T.train.widthM / 2, hy: T.train.heightM / 2, hz: re.vehicles[i]!.len / 2 };
    case "aircraft":
      return i === 0
        ? { hx: T.aircraft.fuselageRadiusM, hy: T.aircraft.fuselageRadiusM, hz: re.acLen / 2 }
        : i === 1
          ? { hx: re.acSpan / 2, hy: T.aircraft.wingY[1]!, hz: T.aircraft.wingChordM / 2 }
          : { hx: T.aircraft.engine.radiusM, hy: T.aircraft.engine.radiusM, hz: T.aircraft.engine.lengthM / 2 };
    case "bascule":
      return { hx: re.bas!.widthM / 2, hy: re.bas!.thickM / 2, hz: re.bas!.leafM / 2 };
    case "crane":
      return { hx: re.crane!.wid / 2, hy: re.crane!.hgt / 2, hz: re.crane!.len / 2 };
  }
}

const smooth = (x: number): number => {
  const u = Math.min(1, Math.max(0, x));
  return u * u * (3 - 2 * u);
};

const SCRATCH_POS: PathPos = { x: 0, y: 0, z: 0, agl: 0, tx: 0, tz: 0 };
const SCRATCH_POS2: PathPos = { x: 0, y: 0, z: 0, agl: 0, tx: 0, tz: 0 };
const SCRATCH_CY: CycleInfo = { n: -1, startS: 0, u: 0 };

/** The target leaf angle (radians) the cycle opens to, and which kind of opening it is. */
export function basculeOpening(g: BasculeGeom, seed: number, salt: number, n: number): { rad: number; half: boolean } {
  const half = g.opens === "half" ? true : g.opens === "up" ? false : (hash32(seed, salt, n) & 1) === 1;
  return { rad: half ? g.halfRad : g.upRad, half };
}

export interface BasculeState {
  /** Current leaf angle, radians (0 = down, closed to traffic as a deck). */
  angle: number;
  /** "down" (the road is a deck), "half" (the tips form a jump), "up" (the road is closed): from the angle reached. */
  state: "down" | "half" | "up";
  /** The cycle's opening. */
  opening: "half" | "up";
  /** Seconds since the cycle start (-1 outside a cycle). */
  u: number;
}

/** The bascule's leaf angle at `t`. */
export function basculeAt(
  re: ResolvedEvent,
  seed: number,
  t: number,
  forced: number | null,
  out: BasculeState,
): BasculeState {
  const g = re.bas!;
  const cy = cycleOf(re, seed, t, forced, SCRATCH_CY);
  out.angle = 0;
  out.state = "down";
  out.opening = "half";
  out.u = -1;
  if (cy.n === -1 || cy.u < 0 || cy.u > re.durS) return out;
  const op = basculeOpening(g, seed, re.salt, cy.n);
  const u = cy.u;
  let k: number;
  if (u < g.riseS) k = smooth(u / g.riseS);
  else if (u <= g.riseS + g.holdS) k = 1;
  else k = smooth(1 - (u - g.riseS - g.holdS) / g.riseS);
  out.angle = op.rad * k;
  out.opening = op.half ? "half" : "up";
  out.u = u;
  out.state = out.angle <= 1e-3 ? "down" : op.half ? "half" : "up";
  return out;
}

/** Where the crane's container is at `t`. */
export interface ContainerState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** "rest" (a solid obstacle on `slot`), "lift", "travel", "drop". */
  phase: "rest" | "lift" | "travel" | "drop";
  /** The slot it rests on (rest) or is lifting from / dropping on; -1 while travelling. */
  slot: number;
  /** Height of the container's underside above the road at its slot. */
  clearM: number;
  /** Cycle index (-2 forced, -1 none yet). */
  n: number;
}

export function containerAt(
  re: ResolvedEvent,
  seed: number,
  t: number,
  forced: number | null,
  out: ContainerState,
): ContainerState {
  const g = re.crane!;
  const s = re.schedule;
  let n = -1;
  let startS = 0;
  const n0 = Math.floor((t - s.offsetS) / s.periodS);
  for (let k = n0 + 1; k >= Math.max(0, n0 - 2); k--) {
    const st = cycleStartS(s, seed, re.salt, k);
    if (st <= t) {
      n = k;
      startS = st;
      break;
    }
  }
  if (forced !== null && forced <= t && (n < 0 || forced >= startS || t - forced <= re.durS)) {
    // a debug cycle: lifts from whatever slot the schedule says holds the box now
    const from = n < 0 ? g.start : t - startS > re.durS ? 1 - craneFromSlot(g, n) : craneFromSlot(g, n);
    return craneCycle(g, re.durS, t - forced, from, out, -2);
  }
  if (n < 0) return craneRest(g, g.start, out, -1);
  const u = t - startS;
  const from = craneFromSlot(g, n);
  if (u >= re.durS) return craneRest(g, 1 - from, out, n);
  return craneCycle(g, re.durS, u, from, out, n);
}

function craneRest(g: CraneGeom, slot: number, out: ContainerState, n: number): ContainerState {
  out.x = g.sx[slot]!;
  out.y = g.sy[slot]!;
  out.z = g.sz[slot]!;
  out.yaw = g.yaw[slot]!;
  out.phase = "rest";
  out.slot = slot;
  out.clearM = 0;
  out.n = n;
  return out;
}

function craneCycle(
  g: CraneGeom,
  dur: number,
  u: number,
  from: number,
  out: ContainerState,
  n: number,
): ContainerState {
  const to = 1 - from;
  if (u >= dur) return craneRest(g, to, out, n);
  if (u < 0) return craneRest(g, from, out, n);
  out.n = n;
  if (u < g.liftS) {
    const k = smooth(u / g.liftS);
    out.x = g.sx[from]!;
    out.z = g.sz[from]!;
    out.yaw = g.yaw[from]!;
    out.y = g.sy[from]! + g.carryH * k;
    out.phase = "lift";
    out.slot = from;
    out.clearM = g.carryH * k;
    return out;
  }
  if (u < g.liftS + g.travelS) {
    const k = smooth((u - g.liftS) / g.travelS);
    out.x = g.sx[from]! + (g.sx[to]! - g.sx[from]!) * k;
    out.z = g.sz[from]! + (g.sz[to]! - g.sz[from]!) * k;
    out.yaw = g.yaw[from]! + (g.yaw[to]! - g.yaw[from]!) * k;
    out.y = g.sy[from]! + g.carryH;
    out.phase = "travel";
    out.slot = -1;
    out.clearM = g.carryH;
    return out;
  }
  const k = Math.min(1, (u - g.liftS - g.travelS) / g.dropS);
  const h = g.carryH * (1 - k * k); // falls under gravity: slow at first, fast at the end
  out.x = g.sx[to]!;
  out.z = g.sz[to]!;
  out.yaw = g.yaw[to]!;
  out.y = g.sy[to]! + h;
  out.phase = "drop";
  out.slot = to;
  out.clearM = h;
  return out;
}

const CONTAINER: ContainerState = { x: 0, y: 0, z: 0, yaw: 0, phase: "rest", slot: 0, clearM: 0, n: -1 };
const BASC: BasculeState = { angle: 0, state: "down", opening: "half", u: -1 };

/**
 * Fills `out[0 .. bodyCount)` with the bodies' poses at race time `t` (seconds). Returns false when the event has nothing in
 * the world at `t` (a train or aircraft between cycles): the bodies are then parked.
 */
export function evalBodies(
  re: ResolvedEvent,
  seed: number,
  t: number,
  forced: number | null,
  out: BodyPose[],
): boolean {
  const T = W();
  switch (re.kind) {
    case "train": {
      const cy = cycleOf(re, seed, t, forced, SCRATCH_CY);
      if (cy.n === -1 || cy.u < 0 || cy.u > re.durS) return false;
      const head = re.speed * cy.u;
      const path = re.path!;
      for (let k = 0; k < re.vehicles.length; k++) {
        const v = re.vehicles[k]!;
        const b = out[k]!;
        const c = head - v.front - v.len / 2;
        pathAt(path, c, SCRATCH_POS);
        b.x = SCRATCH_POS.x;
        b.z = SCRATCH_POS.z;
        const carrier = v.type === 3;
        const hy = carrier ? T.carrier.heightM / 2 : T.train.heightM / 2;
        b.y = SCRATCH_POS.y + 0.15 + hy;
        b.yaw = Math.atan2(SCRATCH_POS.tx, SCRATCH_POS.tz);
        b.pitch = 0;
        b.hx = carrier ? T.carrier.widthM / 2 : T.train.widthM / 2;
        b.hy = hy;
        b.hz = v.len / 2;
        b.lethal = re.lethal;
        b.deck = false;
        b.part = v.type;
      }
      return true;
    }
    case "aircraft": {
      const cy = cycleOf(re, seed, t, forced, SCRATCH_CY);
      if (cy.n === -1 || cy.u < 0 || cy.u > re.durS) return false;
      const A = T.aircraft;
      const u = Math.min(cy.u, re.durS);
      const s = arcAt(re.v0, re.acc, u);
      const path = re.path!;
      pathAt(path, s, SCRATCH_POS);
      pathAt(path, s + 8, SCRATCH_POS2);
      const dagl = SCRATCH_POS2.agl - SCRATCH_POS.agl;
      const climb = SCRATCH_POS.agl > 0.05 || SCRATCH_POS2.agl > 0.05 ? Math.atan2(dagl, 8) : 0;
      const pitchUp = Math.min((A.pitchMaxDeg * Math.PI) / 180, Math.max(-(A.pitchMaxDeg * Math.PI) / 180, climb));
      const yaw = Math.atan2(SCRATCH_POS.tx, SCRATCH_POS.tz);
      const cyc = SCRATCH_POS.y + A.wheelToCentreM;
      const f = out[0]!;
      f.x = SCRATCH_POS.x;
      f.z = SCRATCH_POS.z;
      f.y = cyc;
      f.yaw = yaw;
      f.pitch = -pitchUp;
      f.hx = A.fuselageRadiusM;
      f.hy = A.fuselageRadiusM;
      f.hz = re.acLen / 2;
      f.lethal = re.lethal;
      f.deck = false;
      f.part = 0;
      const w = out[1]!;
      w.x = SCRATCH_POS.x;
      w.z = SCRATCH_POS.z;
      w.y = cyc + A.wingY[0]!;
      w.yaw = yaw;
      w.pitch = -pitchUp;
      w.hx = re.acSpan / 2;
      w.hy = A.wingY[1]!;
      w.hz = A.wingChordM / 2;
      // the wing box is above a car's roof (cars drive under the wings, as under the model's): it only pushes
      w.lethal = false;
      w.deck = false;
      w.part = 1;
      // the engines hang under the wings, low enough to hit a car
      const E = A.engine;
      const fwdX = Math.sin(yaw);
      const fwdZ = Math.cos(yaw);
      for (let k = 0; k < 2; k++) {
        const side = k === 0 ? 1 : -1;
        const g = out[2 + k]!;
        g.x = SCRATCH_POS.x + fwdZ * E.lateralM * side + fwdX * E.forwardM;
        g.z = SCRATCH_POS.z - fwdX * E.lateralM * side + fwdZ * E.forwardM;
        g.y = cyc + E.y;
        g.yaw = yaw;
        g.pitch = -pitchUp;
        g.hx = E.radiusM;
        g.hy = E.radiusM;
        g.hz = E.lengthM / 2;
        g.lethal = re.lethal;
        g.deck = false;
        g.part = 2;
      }
      return true;
    }
    case "bascule": {
      const g = re.bas!;
      const st = basculeAt(re, seed, t, forced, BASC);
      const th = st.angle;
      const c = Math.cos(th);
      const sn = Math.sin(th);
      for (let k = 0; k < 2; k++) {
        const b = out[k]!;
        const hx = k === 0 ? g.ax : g.bx;
        const hy = k === 0 ? g.ay : g.by;
        const hz = k === 0 ? g.az : g.bz;
        const dx = k === 0 ? g.dx : -g.dx;
        const dz = k === 0 ? g.dz : -g.dz;
        const h = g.leafM / 2;
        // the deck's top is flush with the road at the hinge: the centre sits half a thickness below the top surface
        const upx = -sn * dx;
        const upy = c;
        const upz = -sn * dz;
        b.x = hx + dx * h * c - upx * (g.thickM / 2);
        b.y = hy + h * sn - upy * (g.thickM / 2);
        b.z = hz + dz * h * c - upz * (g.thickM / 2);
        b.yaw = Math.atan2(dx, dz);
        b.pitch = -th;
        b.hx = g.widthM / 2;
        b.hy = g.thickM / 2;
        b.hz = h;
        b.lethal = false;
        b.deck = true;
        b.part = k;
      }
      return true;
    }
    case "crane": {
      const g = re.crane!;
      const cs = containerAt(re, seed, t, forced, CONTAINER);
      const b = out[0]!;
      b.x = cs.x;
      b.y = cs.y;
      b.z = cs.z;
      b.yaw = cs.yaw;
      b.pitch = 0;
      b.hx = g.wid / 2;
      b.hy = g.hgt / 2;
      b.hz = g.len / 2;
      b.lethal = re.lethal && cs.phase === "drop";
      b.deck = false;
      b.part = 0;
      return true;
    }
  }
}

// ------------------------------------------------------------------------------------------------ contact

/** Does the oriented box (xz rectangle at `yaw`, half extents hx across / hz along) overlap another? Separating axis test. */
export function obbOverlap(
  ax: number,
  az: number,
  ayaw: number,
  ahx: number,
  ahz: number,
  bx: number,
  bz: number,
  byaw: number,
  bhx: number,
  bhz: number,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  // axes: A's across (cos, -sin) and along (sin, cos), then B's
  const axes = [ayaw, byaw];
  for (const yaw of axes) {
    const sn = Math.sin(yaw);
    const cs = Math.cos(yaw);
    for (let k = 0; k < 2; k++) {
      const ux = k === 0 ? cs : sn;
      const uz = k === 0 ? -sn : cs;
      const dist = Math.abs(dx * ux + dz * uz);
      const ra = projectRadius(ayaw, ahx, ahz, ux, uz);
      const rb = projectRadius(byaw, bhx, bhz, ux, uz);
      if (dist > ra + rb) return false;
    }
  }
  return true;
}

function projectRadius(yaw: number, hx: number, hz: number, ux: number, uz: number): number {
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);
  // across axis (cs, -sn), along axis (sn, cs)
  return hx * Math.abs(ux * cs - uz * sn) + hz * Math.abs(ux * sn + uz * cs);
}

/** Vertical half extent of a pitched body (its box rotated about its across axis). */
export function pitchedHalfHeight(b: Pick<BodyPose, "hy" | "hz" | "pitch">): number {
  const sp = Math.abs(Math.sin(b.pitch));
  return b.hy * Math.cos(b.pitch) + b.hz * sp;
}

// ------------------------------------------------------------------------------------------------ zone queries

export interface RestingObstacle {
  x: number;
  y: number;
  z: number;
  yaw: number;
  hx: number;
  hz: number;
  /** An id that stays the same while the obstacle does (bots' awareness). */
  id: number;
}

/**
 * The containers at rest (static obstacles on a lane slot) at `t`; fills `out` (cleared first). A container being lifted counts
 * until it is off the ground by a metre.
 */
export function restingObstacles(
  res: readonly ResolvedEvent[],
  seed: number,
  t: number,
  forced: (i: number) => number | null,
  out: RestingObstacle[],
): void {
  out.length = 0;
  for (const re of res) {
    if (re.kind !== "crane") continue;
    const cs = containerAt(re, seed, t, forced(re.index), CONTAINER);
    if (cs.phase === "rest" || (cs.phase === "lift" && cs.clearM < 1) || (cs.phase === "drop" && cs.clearM < 0.5)) {
      const g = re.crane!;
      out.push({
        x: cs.x,
        y: cs.y,
        z: cs.z,
        yaw: cs.yaw,
        hx: g.wid / 2,
        hz: g.len / 2,
        id: re.index * 8 + (cs.slot < 0 ? 0 : cs.slot),
      });
    }
  }
}

/** The slot a crane's container blocks at `t`: resting on it, being lifted off it (under a metre) or coming down onto it (under half a metre).
 *  -1 while it is in the air between the slots. The same test `restingObstacles` uses. */
export function craneBlockedSlot(re: ResolvedEvent, seed: number, t: number, forced: number | null): number {
  const cs = containerAt(re, seed, t, forced, CONTAINER);
  if (cs.phase === "rest" || (cs.phase === "lift" && cs.clearM < 1) || (cs.phase === "drop" && cs.clearM < 0.5))
    return cs.slot;
  return -1;
}

/** Is slot `slot` of crane `re` blocked at any moment of [t - padS, t + padS]? (A bot arriving at `t` with a margin.) */
export function craneBlocksSlot(
  re: ResolvedEvent,
  seed: number,
  t: number,
  forced: number | null,
  slot: number,
  padS: number,
): boolean {
  return (
    craneBlockedSlot(re, seed, t, forced) === slot ||
    craneBlockedSlot(re, seed, t - padS, forced) === slot ||
    craneBlockedSlot(re, seed, t + padS, forced) === slot
  );
}

const CS_TMP: CrossingState = newCrossingState();

/**
 * Is (x, z) within `pad` metres of a crossing that is warning, occupied or just cleared, or that will warn within `leadS`
 * seconds? The respawn spot finder uses it (nobody comes back onto the tracks). Resting containers count too.
 */
export function eventZoneAt(
  res: readonly ResolvedEvent[],
  seed: number,
  t: number,
  forced: (i: number) => number | null,
  x: number,
  z: number,
  pad: number,
  leadS: number,
): boolean {
  for (const re of res) {
    for (let ci = 0; ci < re.crossings.length; ci++) {
      const c = re.crossings[ci]!;
      if (!c.hazardous) continue;
      const r = c.radius + pad;
      const dx = x - c.x;
      const dz = z - c.z;
      if (dx * dx + dz * dz > r * r) continue;
      const st = crossingState(re, ci, seed, t, forced(re.index), CS_TMP);
      if (st.phase === "idle" && !(st.toOpenS - re.warnS <= leadS)) continue;
      if (st.toOpenS === Infinity) continue;
      return true;
    }
    if (re.crane) {
      const cs = containerAt(re, seed, t, forced(re.index), CONTAINER);
      const g = re.crane;
      for (let k = 0; k < 2; k++) {
        // the box lies on slot k (rest) or is on its way down onto it
        if (cs.phase !== "rest" || cs.slot !== k) continue;
        const r = Math.hypot(g.len / 2, g.wid / 2) + pad;
        const dx = x - g.sx[k]!;
        const dz = z - g.sz[k]!;
        if (dx * dx + dz * dz <= r * r) return true;
      }
    }
  }
  return false;
}

// ------------------------------------------------------------------------------------------------ debug

export interface EventDebugRow {
  id: string;
  kind: WorldEventSpec["kind"];
  phase: EventPhase;
  cycle: number;
  /** Seconds since the cycle start (negative: warning lead). */
  u: number;
  /** Seconds until the next window of crossing 0 opens (negative: open). Infinity: none. */
  nextOpenS: number;
  /** Bascule angle in degrees, crane container phase, else "". */
  detail: string;
}

export function debugRow(re: ResolvedEvent, seed: number, t: number, forced: number | null): EventDebugRow {
  const cy: CycleInfo = { n: -1, startS: 0, u: 0 };
  const phase = eventPhase(re, seed, t, forced, cy);
  const cs = newCrossingState();
  let nextOpenS = Infinity;
  for (let i = 0; i < re.crossings.length; i++) {
    crossingState(re, i, seed, t, forced, cs);
    if (cs.toOpenS < nextOpenS) nextOpenS = cs.toOpenS;
  }
  let detail = "";
  if (re.kind === "bascule") {
    const b = basculeAt(re, seed, t, forced, { angle: 0, state: "down", opening: "half", u: -1 });
    detail = `${((b.angle * 180) / Math.PI).toFixed(1)}deg ${b.state}`;
  } else if (re.kind === "crane") {
    const c = containerAt(re, seed, t, forced, { x: 0, y: 0, z: 0, yaw: 0, phase: "rest", slot: 0, clearM: 0, n: -1 });
    detail = `${c.phase} slot ${c.slot}`;
  }
  return { id: re.id, kind: re.kind, phase, cycle: cy.n, u: cy.u, nextOpenS, detail };
}
