// Course phases (v31 WP4a, docs/PLAN-v31-maps.md "Changing course"): a map's scripted changes to the course during a
// race. Pure and deterministic (no scene, no clock): `update(leaderLap, raceTime)` activates the phases whose trigger has
// come, `fire(id)` activates an event phase, and `effects()` is the resulting state of the course: the closed lane
// spans, the surface ranges and the closed branches, with every change applied in activation order. The scene side
// (blockade colliders, surface overrides) is `race/PhaseRuntime.ts`; bots read the same effects (ai/routes.ts, RacingLine).
import type { CoursePhaseSpec, RoadSurfaceKind } from "../maps/types";
import { MAIN_ROUTE_ID } from "../track/branches";
import type { LaneClosure as LayoutClosure } from "../track/TrackLayout";

/** A lateral span of an arc range that is closed (a blockade stands in it). `piece` 0 = the main road, 1.. = a branch piece. */
export interface LaneClosure extends LayoutClosure {
  /** The id of the phase that closed it (`openLane` refers to it). */
  ref: string;
  prop: "cones" | "barrier" | "debris";
  /** The blockade's inner edge (the bound nearer the centreline) at `from` and at `to`: equal unless the spec tapers it
   *  (`innerEnd`). `lateralFrom` / `lateralTo` cover the whole span (the bots' rectangle). */
  innerAt: [number, number];
}

/** The closure a `closeLane` change of phase `ref` stands for (bots, blockades and keys all use this one). */
export function closureOf(
  ref: string,
  c: Extract<CoursePhaseSpec["changes"][number], { kind: "closeLane" }>,
  pieceOf: PieceOf,
): LaneClosure {
  const lo = Math.min(c.lateralFrom, c.lateralTo);
  const hi = Math.max(c.lateralFrom, c.lateralTo);
  // the inner edge: the bound nearer the centreline (a right-hand closure's lower bound, a left-hand one's upper)
  const innerLow = Math.abs(lo) <= Math.abs(hi);
  const start = innerLow ? lo : hi;
  const end = c.innerEnd ?? start;
  return {
    ref,
    from: c.from,
    to: c.to,
    lateralFrom: innerLow ? Math.min(lo, end) : lo,
    lateralTo: innerLow ? hi : Math.max(hi, end),
    piece: pieceOf(c.branch),
    prop: c.prop ?? "cones",
    innerAt: [start, end],
  };
}

export interface SurfaceChange {
  from: number;
  to: number;
  surface: RoadSurfaceKind;
  piece: number;
}

/** The state of the course after the active phases. */
export interface PhaseEffects {
  readonly closures: readonly LaneClosure[];
  readonly surfaces: readonly SurfaceChange[];
  /** Ids of the branches a phase has closed. */
  readonly closedBranches: readonly string[];
}

export const NO_PHASE_EFFECTS: PhaseEffects = { closures: [], surfaces: [], closedBranches: [] };

/** The piece number of a branch id (1-based, in the map's branch order), 0 for undefined; -1 for an unknown id. */
export type PieceOf = (branch: string | undefined) => number;

/** Applies the changes of the `active` phases (ids, in activation order) to an empty course. */
export function effectsOf(
  specs: readonly CoursePhaseSpec[],
  active: readonly string[],
  pieceOf: PieceOf,
): PhaseEffects {
  let closures: LaneClosure[] = [];
  const surfaces: SurfaceChange[] = [];
  const closed = new Set<string>();
  for (const id of active) {
    const spec = specs.find((s) => s.id === id);
    if (!spec) continue;
    for (const c of spec.changes) {
      if (c.kind === "closeLane") {
        closures.push(closureOf(spec.id, c, pieceOf));
      } else if (c.kind === "openLane") closures = closures.filter((l) => l.ref !== c.ref);
      else if (c.kind === "surface")
        surfaces.push({ from: c.from, to: c.to, surface: c.surface, piece: pieceOf(c.branch) });
      else if (c.closed) closed.add(c.branch);
      else closed.delete(c.branch);
    }
  }
  return { closures, surfaces, closedBranches: [...closed] };
}

/** Stable text key of a closure set (the cache key of the AI's phase views). */
export function closureKey(closures: readonly LayoutClosure[]): string {
  return closures
    .map((c) => `${c.piece}:${c.from}:${c.to}:${c.lateralFrom}:${c.lateralTo}`)
    .sort()
    .join("|");
}

/** Problems of a map's phase list (unit check and Track validation): empty = fine. */
export function phaseProblems(specs: readonly CoursePhaseSpec[], branchIds: readonly string[]): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const s of specs) {
    if (ids.has(s.id)) out.push(`duplicate phase id ${s.id}`);
    ids.add(s.id);
    if (s.trigger.kind === "lap" && !(s.trigger.lap >= 1)) out.push(`${s.id}: lap trigger below 1`);
    if (s.trigger.kind === "time" && !(s.trigger.t >= 0)) out.push(`${s.id}: negative time trigger`);
    for (const c of s.changes) {
      if (c.kind === "closeLane" && !(c.to > c.from)) out.push(`${s.id}: closeLane range ${c.from}..${c.to}`);
      if (c.kind === "openLane" && !specs.some((o) => o.id === c.ref))
        out.push(`${s.id}: openLane of unknown ${c.ref}`);
      if (c.kind === "branch" && c.branch !== MAIN_ROUTE_ID && !branchIds.includes(c.branch))
        out.push(`${s.id}: unknown branch ${c.branch}`);
      if ((c.kind === "closeLane" || c.kind === "surface") && c.branch !== undefined && !branchIds.includes(c.branch))
        out.push(`${s.id}: unknown branch ${c.branch}`);
    }
  }
  return out;
}

/** The set of phases of a race and which of them have started. */
export class CoursePhases {
  private readonly started: string[] = [];

  constructor(
    readonly specs: readonly CoursePhaseSpec[],
    private readonly pieceOf: PieceOf,
  ) {}

  /** Ids of the started phases, in activation order. */
  get active(): readonly string[] {
    return this.started;
  }

  isActive(id: string): boolean {
    return this.started.includes(id);
  }

  /** Activates `id` (idempotent; an unknown id does nothing). True when it started now. */
  activate(id: string): boolean {
    if (this.started.includes(id) || !this.specs.some((s) => s.id === id)) return false;
    this.started.push(id);
    return true;
  }

  /**
   * Starts every phase whose lap / time trigger has come: `leaderLap` is the lap the race leader is on (1-based),
   * `raceTime` seconds since GO. Returns the ids that started now, in spec order.
   */
  update(leaderLap: number, raceTime: number): string[] {
    const out: string[] = [];
    for (const s of this.specs) {
      if (this.started.includes(s.id)) continue;
      const t = s.trigger;
      if ((t.kind === "lap" && leaderLap >= t.lap) || (t.kind === "time" && raceTime >= t.t)) {
        this.started.push(s.id);
        out.push(s.id);
      }
    }
    return out;
  }

  /** An external event: starts the phases with an `event` trigger of this id. Returns the phase ids started. */
  fire(eventId: string): string[] {
    const out: string[] = [];
    for (const s of this.specs)
      if (s.trigger.kind === "event" && s.trigger.id === eventId && this.activate(s.id)) out.push(s.id);
    // a phase id can also be fired directly (the debug hook)
    if (out.length === 0 && this.activate(eventId)) out.push(eventId);
    return out;
  }

  /** The reverse of `fire` for a repeating event (a bascule bridge that closes and reopens the road): ends the phases an `event` trigger of
   *  this id started. Returns the phase ids ended. Idempotent. */
  release(eventId: string): string[] {
    const out: string[] = [];
    for (const s of this.specs) {
      if (s.trigger.kind !== "event" || s.trigger.id !== eventId) continue;
      const i = this.started.indexOf(s.id);
      if (i >= 0) {
        this.started.splice(i, 1);
        out.push(s.id);
      }
    }
    return out;
  }

  effects(): PhaseEffects {
    return this.started.length === 0 ? NO_PHASE_EFFECTS : effectsOf(this.specs, this.started, this.pieceOf);
  }

  reset(): void {
    this.started.length = 0;
  }
}

/**
 * Every distinct closure set the phases reach when they start in spec order (without the empty one): the AI primes a
 * racing line per set at load. (An event phase that fires out of order builds its set on first use.)
 */
export function closureVariants(specs: readonly CoursePhaseSpec[], pieceOf: PieceOf): LaneClosure[][] {
  const out: LaneClosure[][] = [];
  const seen = new Set<string>();
  const active: string[] = [];
  for (const s of specs) {
    active.push(s.id);
    const c = [...effectsOf(specs, active, pieceOf).closures];
    const k = closureKey(c);
    if (c.length > 0 && !seen.has(k)) {
      seen.add(k);
      out.push(c);
    }
  }
  return out;
}
