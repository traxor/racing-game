// Pure model of the floating damage numbers (ui/hud/DamageNumbers.ts is the Babylon GUI view): tiers, merging of rapid
// hits into one rolling number, the fixed-size pool with its animation, and the screen-edge clamp. No Babylon imports and
// no randomness (sideways jitter comes from a counter hash), so the sim's unit checks cover it.
import { TUNING } from "../../config/tuning";

export type DamageSide = "dealt" | "taken";
export type DamageKind = "missile" | "rocket" | "crash" | "bullet" | "spikes" | "water" | "fall" | "world";
export type DamageTier = "small" | "normal" | "big" | "wreck" | "blocked" | "immune";

/** One damage event as the pool takes it: `target` identifies the car (the HUD uses its index in the race's car list). */
export interface DamageSpawn {
  side: DamageSide;
  target: number;
  lost: number;
  absorbed: number;
  kind: DamageKind;
  wrecked: boolean;
  /** A hit a spawn-protected car ignored (v28): shows IMMUNE, no HP figures. */
  immune?: boolean;
}

/** Glyph in front of the shield's share (U+26E8 BLACK CROSS ON SHIELD). */
export const SHIELD_GLYPH = "⛨";

export interface DamageNumberTuning {
  lifeS: number;
  riseM: number;
  popScale: number;
  popS: number;
  fadeS: number;
  mergeWindowS: number;
  waterGapS: number;
  bigAt: number;
  smallBelow: number;
  minShowHp: number;
}

/** A live number. `slot` is the entry's fixed index in the pool (the view keeps one label per slot). */
export interface DamageEntry {
  readonly slot: number;
  active: boolean;
  side: DamageSide;
  target: number;
  kind: DamageKind;
  lost: number;
  absorbed: number;
  wrecked: boolean;
  tier: DamageTier;
  /** Seconds since the number first spawned. */
  ageS: number;
  /** Seconds since its last hit (a merge restarts it). */
  sinceHitS: number;
  /** Seconds since its last pop (spawn or merge). */
  popAgeS: number;
  /** Sideways spread, -1..1 (counter hash). */
  jitter: number;
  /** Bumped whenever the text or tier changes: the view rewrites its label only then. */
  rev: number;
  // animation, valid after step()
  /** World-space rise in metres. */
  riseM: number;
  scale: number;
  alpha: number;
}

/** Deterministic value in [-1, 1) from a counter (integer hash). */
export function jitterOf(n: number): number {
  let h = Math.imul((n | 0) + 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 0x100000000) * 2 - 1;
}

/**
 * Colour / size tier. `wreck` only on the dealt side (the hit that wrecked the target: a taken wreck gets no number at
 * all, the pool drops it). `blocked`: a shield took everything (the loss rounds to 0). Otherwise by size: below
 * `smallBelow` small, from `bigAt` big. `kind` is part of the contract for views that style by weapon; sizes decide here.
 */
export function tierOf(
  side: DamageSide,
  lost: number,
  absorbed: number,
  wrecked: boolean,
  _kind: DamageKind,
  t: Pick<DamageNumberTuning, "bigAt" | "smallBelow"> = TUNING.hud.damageNumbers,
): DamageTier {
  if (wrecked && side === "dealt") return "wreck";
  if (Math.round(lost) <= 0 && absorbed > 0) return "blocked";
  if (lost >= t.bigAt) return "big";
  if (lost < t.smallBelow) return "small";
  return "normal";
}

/** Main label of an entry: `-42`, `-42  WRECKED` or `BLOCKED`. */
export function numberText(e: Pick<DamageEntry, "tier" | "lost">): string {
  if (e.tier === "blocked") return "BLOCKED";
  if (e.tier === "immune") return "IMMUNE";
  const n = `-${Math.max(1, Math.round(e.lost))}`;
  return e.tier === "wreck" ? `${n}  WRECKED` : n;
}

/** The shield's share beside the number (`⛨25`), "" when a shield took none or took everything (BLOCKED says so). */
export function shieldText(e: Pick<DamageEntry, "tier" | "absorbed">): string {
  if (e.tier === "blocked" || e.tier === "immune" || Math.round(e.absorbed) <= 0) return "";
  return `${SHIELD_GLYPH}${Math.round(e.absorbed)}`;
}

/** Kinds whose rapid hits merge, and the window (seconds between hits) that keeps merging going. */
export function mergeWindow(
  kind: DamageKind,
  t: Pick<DamageNumberTuning, "mergeWindowS" | "waterGapS">,
  crashWindowS: number,
): number {
  switch (kind) {
    case "bullet":
    case "rocket":
      return t.mergeWindowS;
    case "crash":
      return crashWindowS;
    case "water":
      return t.waterGapS;
    default:
      return 0;
  }
}

/** Pending sub-threshold losses of mergeable kinds, so a stream of tiny ticks eventually shows. */
interface Pending {
  used: boolean;
  side: DamageSide;
  target: number;
  kind: DamageKind;
  lost: number;
  absorbed: number;
  /** Pool time of the last tick. */
  lastS: number;
}

const PENDING_SLOTS = 8;
/** Seconds between hits that still count as one IMMUNE number. */
export const IMMUNE_MERGE_S = 0.5;

/** Fixed-capacity pool of floating numbers; a full pool recycles the oldest. */
export class DamageNumberPool {
  readonly entries: DamageEntry[] = [];
  private readonly liveList: DamageEntry[] = [];
  private readonly pending: Pending[] = [];
  private readonly t: DamageNumberTuning;
  private readonly crashWindowS: number;
  private clock = 0;
  private counter = 0;

  constructor(
    capacity: number = TUNING.hud.damageNumbers.pool,
    t: DamageNumberTuning = TUNING.hud.damageNumbers,
    crashWindowS: number = TUNING.damage.crash.windowS,
  ) {
    this.t = t;
    this.crashWindowS = crashWindowS;
    for (let i = 0; i < capacity; i++) {
      this.entries.push({
        slot: i,
        active: false,
        side: "dealt",
        target: -1,
        kind: "missile",
        lost: 0,
        absorbed: 0,
        wrecked: false,
        tier: "normal",
        ageS: 0,
        sinceHitS: 0,
        popAgeS: 0,
        jitter: 0,
        rev: 0,
        riseM: 0,
        scale: 1,
        alpha: 1,
      });
    }
    for (let i = 0; i < PENDING_SLOTS; i++) {
      this.pending.push({ used: false, side: "dealt", target: -1, kind: "water", lost: 0, absorbed: 0, lastS: 0 });
    }
  }

  /** Pool time in seconds (the sum of the `step` dts). */
  get timeS(): number {
    return this.clock;
  }

  /** Number of live entries. */
  get liveCount(): number {
    let n = 0;
    for (const e of this.entries) if (e.active) n++;
    return n;
  }

  /**
   * Adds a hit: merges into a live number of the same target, side and kind when the kind merges and its window is open,
   * else starts a new number (recycling the oldest when the pool is full). Returns the entry shown, or null when nothing
   * showed (a taken wreck, or a loss under `minShowHp` that has not built up yet).
   */
  spawn(ev: DamageSpawn): DamageEntry | null {
    const t = this.t;
    // the hit that wrecks you shows no number: the wreck screen says it
    if (ev.side === "taken" && ev.wrecked) return null;
    if (ev.immune) return this.spawnImmune(ev);
    const win = mergeWindow(ev.kind, t, this.crashWindowS);
    let into: DamageEntry | null = null;
    if (win > 0) {
      for (const e of this.entries) {
        if (e.active && e.target === ev.target && e.side === ev.side && e.kind === ev.kind && e.sinceHitS <= win) {
          into = e;
          break;
        }
      }
    }
    let lost = ev.lost;
    let absorbed = ev.absorbed;
    if (!into) {
      if (win > 0) {
        // fold in pending small ticks of the same stream
        const p = this.takePending(ev, win);
        lost += p.lost;
        absorbed += p.absorbed;
      }
      if (lost < t.minShowHp && absorbed < t.minShowHp && !ev.wrecked) {
        if (win > 0) this.addPending(ev, lost, absorbed);
        return null;
      }
      const e = this.freeSlot();
      e.active = true;
      e.side = ev.side;
      e.target = ev.target;
      e.kind = ev.kind;
      e.lost = lost;
      e.absorbed = absorbed;
      e.wrecked = ev.wrecked;
      e.ageS = 0;
      e.sinceHitS = 0;
      e.popAgeS = 0;
      e.jitter = jitterOf(this.counter++);
      e.rev++;
      e.tier = tierOf(e.side, e.lost, e.absorbed, e.wrecked, e.kind, t);
      this.animate(e);
      return e;
    }
    into.lost += lost;
    into.absorbed += absorbed;
    into.wrecked = into.wrecked || ev.wrecked;
    into.sinceHitS = 0;
    into.popAgeS = 0;
    into.tier = tierOf(into.side, into.lost, into.absorbed, into.wrecked, into.kind, t);
    into.rev++;
    this.animate(into);
    return into;
  }

  /**
   * An IMMUNE number: one per target and side while hits keep coming within `IMMUNE_MERGE_S` (a gatling stream or a
   * missile salvo does not spam; a merge only keeps the number alive, it does not pop again).
   */
  private spawnImmune(ev: DamageSpawn): DamageEntry {
    for (const e of this.entries) {
      if (
        e.active &&
        e.tier === "immune" &&
        e.target === ev.target &&
        e.side === ev.side &&
        e.sinceHitS <= IMMUNE_MERGE_S
      ) {
        e.sinceHitS = 0;
        return e;
      }
    }
    const e = this.freeSlot();
    e.active = true;
    e.side = ev.side;
    e.target = ev.target;
    e.kind = ev.kind;
    e.lost = 0;
    e.absorbed = 0;
    e.wrecked = false;
    e.ageS = 0;
    e.sinceHitS = 0;
    e.popAgeS = 0;
    e.jitter = jitterOf(this.counter++);
    e.rev++;
    e.tier = "immune";
    this.animate(e);
    return e;
  }

  /** Advances every live number by `dt` seconds; returns the live ones (a reused list, valid until the next call). */
  step(dt: number): readonly DamageEntry[] {
    this.clock += dt;
    const live = this.liveList;
    live.length = 0;
    for (const e of this.entries) {
      if (!e.active) continue;
      e.ageS += dt;
      e.sinceHitS += dt;
      e.popAgeS += dt;
      if (e.sinceHitS >= this.t.lifeS) {
        e.active = false;
        continue;
      }
      this.animate(e);
      live.push(e);
    }
    for (const p of this.pending) if (p.used && this.clock - p.lastS > 1) p.used = false;
    return live;
  }

  /** Drops every number (the HUD hides, a setting turns them off). */
  clear(): void {
    for (const e of this.entries) e.active = false;
    for (const p of this.pending) p.used = false;
  }

  /** Drops the numbers of one side. */
  clearSide(side: DamageSide): void {
    for (const e of this.entries) if (e.side === side) e.active = false;
  }

  private animate(e: DamageEntry): void {
    const t = this.t;
    const life = t.lifeS;
    const rise = life > 0 ? Math.min(1, e.ageS / life) : 1;
    // ease out: fast at first, settling
    e.riseM = t.riseM * (1 - (1 - rise) * (1 - rise));
    const pop = t.popS > 0 ? Math.max(0, 1 - e.popAgeS / t.popS) : 0;
    e.scale = 1 + (t.popScale - 1) * pop;
    const left = life - e.sinceHitS;
    e.alpha = t.fadeS > 0 ? Math.max(0, Math.min(1, left / t.fadeS)) : 1;
  }

  /** The oldest entry when none is free (a number that has been showing the longest). */
  private freeSlot(): DamageEntry {
    let oldest = this.entries[0]!;
    for (const e of this.entries) {
      if (!e.active) return e;
      if (e.ageS > oldest.ageS) oldest = e;
    }
    return oldest;
  }

  private findPending(ev: DamageSpawn): Pending | null {
    for (const p of this.pending)
      if (p.used && p.target === ev.target && p.side === ev.side && p.kind === ev.kind) return p;
    return null;
  }

  /** Removes and returns what had built up for this stream (zeros when nothing, or when the stream went quiet). */
  private takePending(ev: DamageSpawn, win: number): { lost: number; absorbed: number } {
    const p = this.findPending(ev);
    if (!p) return { lost: 0, absorbed: 0 };
    p.used = false;
    if (this.clock - p.lastS > win) return { lost: 0, absorbed: 0 };
    return { lost: p.lost, absorbed: p.absorbed };
  }

  private addPending(ev: DamageSpawn, lost: number, absorbed: number): void {
    let p = this.findPending(ev);
    if (!p) {
      p = this.pending.find((q) => !q.used) ?? this.pending.reduce((a, b) => (a.lastS < b.lastS ? a : b));
      p.used = true;
      p.side = ev.side;
      p.target = ev.target;
      p.kind = ev.kind;
      p.lost = 0;
      p.absorbed = 0;
    }
    p.lost = lost;
    p.absorbed = absorbed;
    p.lastS = this.clock;
  }
}

export interface Viewport {
  w: number;
  h: number;
}

export interface EdgeClamp {
  x: number;
  y: number;
  /** Radians, 0 = pointing right, clockwise positive (screen y is down). Null: the point is on screen, no chevron. */
  angle: number | null;
}

/**
 * Where a number for a point at screen position (x, y) is drawn: unchanged when the point is on screen (inside the
 * viewport inset by `margin`, `angle` null); otherwise pushed to the rectangle inset by `margin` along the line from the
 * screen centre, with the chevron angle pointing at it. For a point `behind` the camera pass the direction the camera
 * would turn (`projectSigned`): x / y relative to the centre; a point dead behind points down.
 */
export function edgeClamp(x: number, y: number, behind: boolean, vp: Viewport, margin: number): EdgeClamp {
  const cx = vp.w / 2;
  const cy = vp.h / 2;
  const hx = Math.max(1, cx - margin);
  const hy = Math.max(1, cy - margin);
  let dx = x - cx;
  let dy = y - cy;
  if (!behind && Math.abs(dx) <= hx && Math.abs(dy) <= hy) return { x, y, angle: null };
  if (behind && Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) dy = 1;
  if (behind && Math.abs(dx) <= hx && Math.abs(dy) <= hy) {
    // behind but projecting near the centre: push out along its own direction
    const m = Math.max(Math.abs(dx) / hx, Math.abs(dy) / hy);
    dx /= m;
    dy /= m;
  }
  const k = Math.min(
    Math.abs(dx) > 1e-9 ? hx / Math.abs(dx) : Infinity,
    Math.abs(dy) > 1e-9 ? hy / Math.abs(dy) : Infinity,
  );
  return { x: cx + dx * k, y: cy + dy * k, angle: Math.atan2(dy, dx) };
}

/**
 * Like `projectAnchor` but a point behind the camera still gets a direction: x / y are divided by |w|, so they point
 * where the camera would turn to face it. `m` is view * projection (16 numbers). Returns `behind` for w <= 0.
 */
export function projectSigned(
  x: number,
  y: number,
  z: number,
  m: ArrayLike<number>,
  width: number,
  height: number,
  out: { x: number; y: number; behind: boolean },
): { x: number; y: number; behind: boolean } {
  const w = x * m[3]! + y * m[7]! + z * m[11]! + m[15]!;
  const aw = Math.max(Math.abs(w), 1e-6);
  const cxv = (x * m[0]! + y * m[4]! + z * m[8]! + m[12]!) / aw;
  const cyv = (x * m[1]! + y * m[5]! + z * m[9]! + m[13]!) / aw;
  out.behind = w <= 1e-6;
  out.x = (cxv * 0.5 + 0.5) * width;
  out.y = (0.5 - cyv * 0.5) * height;
  return out;
}
