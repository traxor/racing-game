// Touch control maths (pure, DOM-free): the floating stick -> steer and a latched gear (pending / forward / reverse,
// which sets the pedals: forward = throttle, reverse = brake-then-reverse), the floating origin and the pointer
// assignment reducer (which pointerId owns the stick and each button, with slide-on / slide-off between buttons).

export interface StickConfig {
  /** css px of thumb travel for full deflection */
  radius: number;
  /** fraction of the radius ignored on X */
  deadzone: number;
  /** exponent >= 1 on the rescaled X */
  steerCurve: number;
  /** fraction of the radius the thumb must travel from the origin to pick the first gear after touch-down */
  gearSelect: number;
  /** half-angle (degrees) around straight down within which the first pick is reverse (otherwise forward) */
  reverseConeDeg: number;
  /** fraction of the radius the thumb must reach to flip an already latched gear */
  gearFlip: number;
  /** half-angle (degrees) around straight down (to reverse) or straight up (to forward) within which a flip counts */
  flipConeDeg: number;
  autoAccelerate: boolean;
  /** steering multiplier, 0.5..1.5 */
  sensitivity: number;
}

export interface StickOutput {
  steer: number;
  throttle: number;
  brake: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Gear latch of one stick touch: "pending" until the thumb first travels `gearSelect`, then forward or reverse until
 *  release; a full pull down / full push up flips it. */
export type StickGear = "pending" | "forward" | "reverse";

/** Thumb direction as an angle in degrees from straight down (0 = down, 180 = up) and its capped distance. */
function polar(dx: number, dy: number, cfg: StickConfig): { r: number; fromDown: number } {
  const nx = clamp(dx / cfg.radius, -1, 1);
  const ny = clamp(dy / cfg.radius, -1, 1);
  const r = Math.min(1, Math.hypot(nx, ny));
  return { r, fromDown: (Math.atan2(Math.abs(nx), ny) * 180) / Math.PI };
}

/** dx, dy: thumb offset from the stick origin in css px (dy positive = down). */
export function nextGear(gear: StickGear, dx: number, dy: number, cfg: StickConfig): StickGear {
  const { r, fromDown } = polar(dx, dy, cfg);
  if (gear === "pending") {
    if (r < cfg.gearSelect) return "pending";
    return fromDown <= cfg.reverseConeDeg ? "reverse" : "forward";
  }
  if (r < cfg.gearFlip) return gear;
  if (gear === "forward") return fromDown <= cfg.flipConeDeg ? "reverse" : gear;
  return 180 - fromDown <= cfg.flipConeDeg ? "forward" : gear;
}

/** dx, dy: thumb offset from the stick origin in css px. X is the steer; the pedals follow the latched gear (Y does not
 *  modulate them): "touch to go" throttles, reverse brakes (which reverses once the car has stopped). */
export function stickToInput(dx: number, dy: number, gear: StickGear, cfg: StickConfig): StickOutput {
  void dy;
  const nx = clamp(dx / cfg.radius, -1, 1);
  const ax = Math.abs(nx);
  let steer = 0;
  if (ax > cfg.deadzone) {
    const rescaled = (ax - cfg.deadzone) / (1 - cfg.deadzone);
    steer = Math.sign(nx) * Math.pow(rescaled, Math.max(1, cfg.steerCurve));
  }
  steer = clamp(steer * cfg.sensitivity, -1, 1);
  if (gear === "reverse") return { steer, throttle: 0, brake: 1 };
  return { steer, throttle: 1, brake: 0 };
}

/** No thumb on the stick. */
export function idleInput(autoAccelerate: boolean): StickOutput {
  return { steer: 0, throttle: autoAccelerate ? 1 : 0, brake: 0 };
}

export interface Vec2 {
  x: number;
  y: number;
}

/** Drags the stick origin so the thumb is never further than maxDist from it. */
export function floatingOrigin(origin: Vec2, thumb: Vec2, maxDist: number): Vec2 {
  const dx = thumb.x - origin.x;
  const dy = thumb.y - origin.y;
  const d = Math.hypot(dx, dy);
  if (d <= maxDist || d === 0) return { x: origin.x, y: origin.y };
  const k = (d - maxDist) / d;
  return { x: origin.x + dx * k, y: origin.y + dy * k };
}

// ---------------------------------------------------------------- pointer assignment

export type TouchControl = "stick" | "drift" | "roof" | "rear" | "lookBack" | "reset" | "resetBtn" | "pause";
/** What a pointer can land on: a control, the stick zone (floating stick) or nothing. */
export type TouchTarget = TouchControl | "stickZone" | null;

/** Button-type controls of the right cluster a held thumb can slide between. */
const SLIDE_GROUP: ReadonlySet<TouchControl> = new Set<TouchControl>(["drift", "rear", "roof"]);

export type PointerAssignment = ReadonlyMap<number, TouchControl>;

export function emptyAssignment(): PointerAssignment {
  return new Map();
}

/**
 * A pointer went down on `target`. A new press always wins: a second owner of the stick or of a button, or a repeated
 * pointerId, means the earlier entry is stale (its pointerup was lost: iOS system gestures, lost capture), and
 * keeping it would leave the control stuck for good. Entries of other controls are untouched.
 */
export function pointerDown(state: PointerAssignment, id: number, target: TouchTarget): PointerAssignment {
  if (target === null) return state;
  const control: TouchControl = target === "stickZone" ? "stick" : target;
  const next = new Map(state);
  next.delete(id);
  for (const [other, c] of state) if (c === control) next.delete(other);
  next.set(id, control);
  return next;
}

/** A pointer moved over `target`. Only a pointer holding a slide-group button re-targets, onto another slide-group
 *  button (sliding off onto empty space keeps the current button). */
export function pointerMove(state: PointerAssignment, id: number, target: TouchTarget): PointerAssignment {
  const cur = state.get(id);
  if (cur === undefined || !SLIDE_GROUP.has(cur)) return state;
  if (target === null || target === cur || target === "stickZone" || target === "stick") return state;
  if (!SLIDE_GROUP.has(target)) return state;
  const next = new Map(state);
  next.set(id, target);
  return next;
}

/** up / cancel */
export function pointerUp(state: PointerAssignment, id: number): PointerAssignment {
  if (!state.has(id)) return state;
  const next = new Map(state);
  next.delete(id);
  return next;
}

/**
 * Compares the tracked pointers with the touches the platform says are still down (TouchEvent.touches positions; the
 * ids of the two APIs do not match in WebKit, so it is by position). When more pointers are assigned than touches are
 * active, drops the pointers whose last position is not within `radius` of an unmatched active touch (greedy nearest
 * matching, one pointer per touch). Never adds a pointer.
 */
export function reconcile(
  state: PointerAssignment,
  positions: ReadonlyMap<number, Vec2>,
  activeTouches: readonly Vec2[],
  radius: number,
): PointerAssignment {
  if (state.size === 0) return state;
  if (activeTouches.length === 0) return emptyAssignment();
  if (state.size <= activeTouches.length) return state;
  const pairs: { id: number; t: number; d: number }[] = [];
  for (const id of state.keys()) {
    const p = positions.get(id);
    if (!p) continue;
    for (let t = 0; t < activeTouches.length; t++) {
      const d = Math.hypot(p.x - activeTouches[t]!.x, p.y - activeTouches[t]!.y);
      if (d <= radius) pairs.push({ id, t, d });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  const keep = new Set<number>();
  const used = new Set<number>();
  for (const m of pairs) {
    if (keep.has(m.id) || used.has(m.t)) continue;
    keep.add(m.id);
    used.add(m.t);
  }
  let next: Map<number, TouchControl> | null = null;
  for (const id of state.keys()) {
    if (keep.has(id)) continue;
    next ??= new Map(state);
    next.delete(id);
  }
  return next ?? state;
}

/** blur / hidden: release everything */
export const clearPointers = emptyAssignment;

export function held(state: PointerAssignment, control: TouchControl): boolean {
  for (const c of state.values()) if (c === control) return true;
  return false;
}

export function stickOwner(state: PointerAssignment): number | null {
  for (const [id, c] of state) if (c === "stick") return id;
  return null;
}

/**
 * A momentary press that must reach the next sample even when the finger lifts before it (a quick tap is shorter than a
 * sim tick): `press()` latches, `sample(held)` returns held || latched and clears the latch.
 */
export class PressLatch {
  private latched = false;
  press(): void {
    this.latched = true;
  }
  sample(heldNow: boolean): boolean {
    const out = heldNow || this.latched;
    this.latched = false;
    return out;
  }
  clear(): void {
    this.latched = false;
  }
}
