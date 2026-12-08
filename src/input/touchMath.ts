// Touch control maths (pure, DOM-free): the floating stick -> steer / pedals, the floating origin and the pointer
// assignment reducer (which pointerId owns the stick and each button, with slide-on / slide-off between buttons).

export interface StickConfig {
  /** css px of thumb travel for full deflection */
  radius: number;
  /** fraction of the radius ignored on X */
  deadzone: number;
  /** exponent >= 1 on the rescaled X */
  steerCurve: number;
  /** fraction of the radius pulled down before the throttle stops and the brake starts */
  brakeThreshold: number;
  /** fraction of the radius at which the brake is full */
  brakeFull: number;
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

/** dx, dy: thumb offset from the stick origin in css px (dy positive = down). "Touch to go": a thumb on the stick
 *  throttles unless it is pulled down past the brake threshold. */
export function stickToInput(dx: number, dy: number, cfg: StickConfig): StickOutput {
  const nx = clamp(dx / cfg.radius, -1, 1);
  const ny = clamp(dy / cfg.radius, -1, 1);
  const ax = Math.abs(nx);
  let steer = 0;
  if (ax > cfg.deadzone) {
    const rescaled = (ax - cfg.deadzone) / (1 - cfg.deadzone);
    steer = Math.sign(nx) * Math.pow(rescaled, Math.max(1, cfg.steerCurve));
  }
  steer = clamp(steer * cfg.sensitivity, -1, 1);
  if (ny > cfg.brakeThreshold) {
    const span = Math.max(1e-6, cfg.brakeFull - cfg.brakeThreshold);
    return { steer, throttle: 0, brake: clamp((ny - cfg.brakeThreshold) / span, 0, 1) };
  }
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

/** A pointer went down on `target`. A stick zone / stick press takes the stick when it is free, else it is ignored. */
export function pointerDown(state: PointerAssignment, id: number, target: TouchTarget): PointerAssignment {
  if (state.has(id) || target === null) return state;
  let control: TouchControl;
  if (target === "stickZone" || target === "stick") {
    if (held(state, "stick")) return state;
    control = "stick";
  } else control = target;
  const next = new Map(state);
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
