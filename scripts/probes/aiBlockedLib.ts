// Shared helpers of scripts/probes/aiBlocked.ts (WP0 of docs/PLAN-v32-bot-brains.md). Public session / debug APIs only; bot internals
// (recover machine, tactic) are read through optional chaining so a later AI rewrite cannot break the probe.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import type { RacerSpec } from "../../src/race/RaceSession";
import type { DebugSnapshot, RacerSnapshot } from "../../src/types";
import type { TrackLayout } from "../../src/track/TrackLayout";
import type { BotDifficulty } from "../../src/ai/types";
import type { CarClassId } from "../../src/vehicle/CarClass";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";
import { TUNING } from "../../src/config/tuning";

export const DT = TUNING.sim.fixedDt;
export const SAMPLE_TICKS = 6; // 10 Hz sampling
export const SAMPLE_DT = SAMPLE_TICKS * DT;

export interface Ctx {
  wasmBinary: ArrayBuffer;
  engine: NullEngine;
}

export interface MakeOpts {
  /** A modified copy of the map (e.g. without force zones) instead of getMap(id). */
  mapObj?: import("../../src/maps/types").MapDefinition;

  racers: RacerSpec[];
  gridSeed?: number;
  laps?: number;
  dummies?: boolean;
  worldSeed?: number;
}

export async function makeSession(ctx: Ctx, mapId: string, o: MakeOpts): Promise<RaceSession> {
  const map = o.mapObj ?? getMap(mapId);
  if (!map) throw new Error(`unknown map ${mapId}`);
  const s = await RaceSession.create({
    engine: ctx.engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: o.racers,
    gridSeed: o.gridSeed ?? 1,
    dummies: o.dummies ?? false,
    laps: o.laps,
    ...(o.worldSeed !== undefined ? { worldSeed: o.worldSeed } : {}),
  });
  return s;
}

export function ai(name: string, difficulty: BotDifficulty, carClass: CarClassId = "striker"): RacerSpec {
  return { name, control: "ai", carClass, ai: { difficulty } };
}
export function packSpec(difficulty: BotDifficulty, n = 8): RacerSpec[] {
  return Array.from({ length: n }, (_, i) => ai(`${CAR_CLASSES[i % CAR_CLASSES.length]}-${difficulty}-${i}`, difficulty, CAR_CLASSES[i % CAR_CLASSES.length]!));
}

export const f = (x: number, d = 1): string => (Number.isFinite(x) ? x.toFixed(d) : String(x));
export const r1 = (x: number): number => (Number.isFinite(x) ? Math.round(x * 10) / 10 : x);
export const r2 = (x: number): number => (Number.isFinite(x) ? Math.round(x * 100) / 100 : x);
export const mean = (a: number[]): number => (a.length ? a.reduce((p, c) => p + c, 0) / a.length : NaN);
export const wrapHalf = (d: number, L: number): number => ((((d + L / 2) % L) + L) % L) - L / 2;
export const wrap = (d: number, L: number): number => ((d % L) + L) % L;

/** Lap distance (m) of a world point / racer. */
export function arcOf(track: TrackLayout, pos: { x: number; y: number; z: number }): { arc: number; lateral: number; index: number; piece: number } {
  const n = track.nearest(pos as never);
  return { arc: n.progress * track.length, lateral: n.lateral, index: n.index, piece: n.piece ?? 0 };
}
export const posOf = (r: RacerSnapshot): { x: number; y: number; z: number } => ({ x: r.pos[0], y: r.pos[1], z: r.pos[2] });

/** Defensive reads of a bot's internals (undefined when the AI no longer has them). */
export function botRecoveryState(s: RaceSession, i: number): string {
  const b = s.botOf(i) as unknown as { recover?: { state?: string } } | null;
  return b?.recover?.state ?? "?";
}
export function botCounters(s: RaceSession, i: number): { unstuck: number; resets: number; recoveryEntries: Record<string, number> } {
  const b = s.botOf(i) as unknown as { recover?: { machine?: { entries?: Record<string, number>; resets?: number } } } | null;
  const m = b?.recover?.machine;
  return { unstuck: m?.entries?.unstuck ?? 0, resets: m?.resets ?? 0, recoveryEntries: { ...(m?.entries ?? {}) } };
}
export function botLineOffset(s: RaceSession, i: number): number | null {
  const b = s.botOf(i) as unknown as { control?: { lineOffset?: number } } | null;
  return typeof b?.control?.lineOffset === "number" ? b.control.lineOffset : null;
}

/** OBB overlap of two cars' footprints (separating axis). */
export function boxesOverlap(ax: number, az: number, ah: number, aL: number, aW: number, bx: number, bz: number, bh: number, bL: number, bW: number): boolean {
  const axes = [ah, ah + Math.PI / 2, bh, bh + Math.PI / 2];
  for (const h of axes) {
    const ux = Math.sin(h);
    const uz = Math.cos(h);
    const proj = (x: number, z: number): number => x * ux + z * uz;
    const ra = (aL / 2) * Math.abs(Math.sin(ah) * ux + Math.cos(ah) * uz) + (aW / 2) * Math.abs(Math.cos(ah) * ux - Math.sin(ah) * uz);
    const rb = (bL / 2) * Math.abs(Math.sin(bh) * ux + Math.cos(bh) * uz) + (bW / 2) * Math.abs(Math.cos(bh) * ux - Math.sin(bh) * uz);
    if (Math.abs(proj(bx, bz) - proj(ax, az)) > ra + rb) return false;
  }
  return true;
}
export function overlap(s: RaceSession, i: number, j: number, sn: DebugSnapshot): boolean {
  const a = sn.racers[i]!;
  const b = sn.racers[j]!;
  const sa = s.racers[i]!.spec;
  const sb = s.racers[j]!.spec;
  return boxesOverlap(a.pos[0], a.pos[2], a.heading, sa.length, sa.width, b.pos[0], b.pos[2], b.heading, sb.length, sb.width);
}

/** The bot's racing line offset at lap distance `arc` (m, + right of the centre); 0 when the line cannot be had. */
export async function lineOffsetFn(track: TrackLayout): Promise<(arc: number) => number> {
  try {
    const mod = await import("../../src/ai/RacingLine");
    const line = mod.racingLine(track);
    const h = track.length / line.n;
    return (arc: number) => line.offset[Math.round(wrap(arc, track.length) / h) % line.n]!;
  } catch {
    return () => 0;
  }
}
export async function lineCurvatureFn(track: TrackLayout): Promise<(arc: number) => number> {
  try {
    const mod = await import("../../src/ai/RacingLine");
    const line = mod.racingLine(track);
    const h = track.length / line.n;
    return (arc: number) => line.kappa[Math.round(wrap(arc, track.length) / h) % line.n]!;
  } catch {
    return () => 0;
  }
}

/** Places racer `i` on the road at lap distance `arc`, lateral `lat`, heading along the road + `yaw`, speed m/s. */
export function placeRacer(s: RaceSession, i: number, arc: number, lat: number, speedMs: number, yaw = 0): void {
  const L = s.track.length;
  const sp = s.track.spotAt(wrap(arc, L), lat, yaw);
  s.debug.teleportCar(i, sp.position.x, sp.position.z, sp.heading, speedMs);
}

export function simSeconds(sn: DebugSnapshot, t0: number): number {
  return (sn.tick - t0) * DT;
}

/** Runs cases with timing. */
export function now(): number {
  return Number(process.hrtime.bigint()) / 1e9;
}

// ------------------------------------------------------------------------------------------------ spot selection

export interface Spot4 {
  kind: "straight" | "cornerEntry" | "midCorner" | "narrow" | "any";
  arc: number;
  kappa: number;
  halfWidth: number;
  lineOffset: number;
}

/** Lap-distance ranges a parked car must stay out of (ramps, jumps, crossings, rockfall, branches, rollouts), with the pad on each side. */
export function forbiddenRanges(s: RaceSession, mapId: string): [number, number][] {
  const L = s.track.length;
  const out: [number, number][] = [];
  const add = (a: number, b: number): void => {
    out.push([a, b]);
  };
  for (const r of s.track.ramps ?? []) {
    const a = arcOf(s.track, r.lip.position as never).arc;
    add(a - 160, a + 80);
  }
  for (const j of s.track.jumps ?? []) add(j.zone[0] - 100, j.zone[1] + 60);
  const wh = (s as unknown as { worldHazards?: { events?: { crossings: { distance: number }[]; rollout?: { from: number; to: number } | null }[] } }).worldHazards;
  for (const ev of wh?.events ?? []) {
    for (const c of ev.crossings) add(c.distance - 120, c.distance + 60);
    if (ev.rollout) add(ev.rollout.from - 100, ev.rollout.to + 60);
  }
  const map = getMap(mapId)!;
  for (const z of map.rockfall ?? []) add(z.road.from - 120, z.road.to + 60);
  for (const b of s.track.branches ?? []) add(b.from - 200, b.to + 40);
  for (const ph of map.phases ?? []) for (const c of ph.changes as unknown as { from?: number; to?: number }[]) if (c.from !== undefined && c.to !== undefined) add(c.from - 120, c.to + 60);
  void L;
  return out;
}
export function isForbidden(ranges: [number, number][], arc: number, L: number): boolean {
  for (const [a, b] of ranges) {
    // ranges may wrap
    const w = (x: number): number => wrap(x, L);
    const lo = w(a);
    const len = b - a;
    if (len >= L) return true;
    const rel = wrap(arc - lo, L);
    if (rel <= len) return true;
  }
  return false;
}

/** Four deterministic parking spots per map: a straight, a corner entry, a corner apex, the narrowest road. */
export interface SpotSet {
  runUp: number;
  after: number;
  spots: Spot4[];
}
export async function pickSpots(s: RaceSession, mapId: string): Promise<SpotSet> {
  let best: SpotSet = { runUp: 0, after: 0, spots: [] };
  for (const [runUp, after] of [[260, 140], [160, 90], [110, 60]] as const) {
    const spots = await pickSpotsWith(s, mapId, runUp, after);
    if (spots.length > best.spots.length) best = { runUp, after, spots };
    if (spots.length === 4) break;
  }
  return best;
}
async function pickSpotsWith(s: RaceSession, mapId: string, runUp: number, after: number): Promise<Spot4[]> {
  const track = s.track;
  const L = track.length;
  const kap = await lineCurvatureFn(track);
  const off = await lineOffsetFn(track);
  const forb = forbiddenRanges(s, mapId);
  const STEP = 5;
  const n = Math.floor(L / STEP);
  const hwAt = (arc: number): number => track.halfWidthAt(Math.round((wrap(arc, L) / L) * track.waypoints.length) % track.waypoints.length);
  const ok = (arc: number): boolean => {
    // the whole run-up and the window past it must be free of forbidden things
    for (let d = -runUp; d <= after; d += 20) if (isForbidden(forb, arc + d, L)) return false;
    return true;
  };
  const cand: number[] = [];
  for (let k = 0; k < n; k++) {
    const a = k * STEP;
    if (a > runUp / 2 && ok(a)) cand.push(a);
  }
  const closest = (frac: number, pool: number[]): number | null => {
    if (!pool.length) return null;
    const target = frac * L;
    return pool.reduce((best, a) => (Math.abs(wrapHalf(a - target, L)) < Math.abs(wrapHalf(best - target, L)) ? a : best), pool[0]!);
  };
  const out: Spot4[] = [];
  const mk = (kind: Spot4["kind"], arc: number): void => {
    out.push({ kind, arc: Math.round(arc), kappa: kap(arc), halfWidth: hwAt(arc), lineOffset: off(arc) });
  };
  const straightPool = cand.filter((a) => {
    for (let d = -120; d <= 40; d += 10) if (Math.abs(kap(a + d)) > 0.0025) return false;
    return true;
  });
  const sA = closest(0.15, straightPool) ?? closest(0.15, cand);
  if (sA !== null) mk(straightPool.includes(sA) ? "straight" : "any", sA);
  // corners: contiguous runs of |kappa| > 0.01 along the lap
  let maxK = 0;
  for (let k = 0; k < n; k++) maxK = Math.max(maxK, Math.abs(kap(k * STEP)));
  const cornerThr = Math.min(0.01, Math.max(0.003, 0.5 * maxK));
  const corners: { start: number; apex: number; end: number }[] = [];
  let k0 = -1;
  let apex = 0;
  let apexK = 0;
  for (let k = 0; k <= n; k++) {
    const a = (k % n) * STEP;
    const kk = Math.abs(kap(a));
    if (kk > cornerThr && k < n) {
      if (k0 < 0) {
        k0 = k;
        apexK = 0;
      }
      if (kk > apexK) {
        apexK = kk;
        apex = a;
      }
    } else if (k0 >= 0) {
      corners.push({ start: k0 * STEP, apex, end: k * STEP });
      k0 = -1;
    }
  }
  const usable = corners.filter((c) => ok(c.apex) && ok(c.start - 30) && c.end - c.start < 400);
  const ce = closest(0.4, usable.map((c) => wrap(c.start - 30, L)).filter((a) => cand.includes(Math.round(a / STEP) * STEP)));
  if (ce !== null) mk("cornerEntry", ce);
  const used = ce !== null ? usable.filter((c) => Math.abs(wrapHalf(c.start - 30 - ce, L)) > 150) : usable;
  const mc = closest(0.6, used.map((c) => c.apex).filter((a) => cand.includes(Math.round(a / STEP) * STEP)));
  if (mc !== null) mk("midCorner", mc);
  const hws = cand.map((a) => hwAt(a)).sort((a, b) => a - b);
  const narrowCut = hws[Math.floor(hws.length * 0.1)] ?? 0;
  const narrowPool = cand.filter((a) => hwAt(a) <= narrowCut + 1e-6 && Math.abs(kap(a)) < 0.006);
  const nr = closest(0.85, narrowPool.length ? narrowPool : cand);
  if (nr !== null) mk("narrow", nr);
  for (const frac of [0.4, 0.6, 0.25, 0.75, 0.5, 0.33]) {
    if (out.length >= 4) break;
    const pool = cand.filter((a) => out.every((o) => Math.abs(wrapHalf(a - o.arc, L)) > 200));
    const a = closest(frac, pool);
    if (a !== null) mk("any", a);
  }
  return out;
}
