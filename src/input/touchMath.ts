// Touch control maths (pure, DOM-free): the fixed analog stick (thumb offset -> steer, plus either the Joystick scheme's
// gas / brake-reverse sectors or the Pedals scheme's lift-off), the BRAKE pedal (press kind: brake or powerslide, and the
// analog amount), and the pointer assignment reducer (which pointerId owns the stick, the pedal and each button, with
// slide-on / slide-off between the buttons and the pedal of the right cluster).

export interface StickConfig {
  /** css px of thumb travel for full deflection */
  radius: number;
  /** fraction of the radius ignored on X */
  deadzone: number;
  /** exponent >= 1 on the rescaled X */
  steerCurve: number;
  /** half-angle (degrees) around straight down within which the stick is full reverse / brake (Joystick scheme) */
  reverseConeDeg: number;
  /** half-angle (degrees) around straight up within which the stick is full gas (Joystick scheme) */
  forwardConeDeg: number;
  /** degrees over which each pedal fades out at the edge of its sector (no step between the sectors) */
  pedalBlendDeg: number;
  /** fraction of the radius ignored for the pedals (Joystick) / the lift (Pedals) */
  pedalDeadzone: number;
  /** exponent >= 1 on the rescaled distance (Joystick pedal amount) */
  pedalCurve: number;
  /** Pedals scheme: pulling down to this fraction of the radius lifts the throttle fully */
  liftFull: number;
  /** Pedals scheme: brake amount at the bottom of the BRAKE pedal (the top is 1) */
  pedalMin: number;
  /** Pedals scheme: |steer| at which a BRAKE press at speed becomes a powerslide press */
  pedalDriftSteer: number;
  /** Joystick scheme: gas on unless the thumb is in the reverse sector */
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
const clamp01 = (v: number): number => clamp(v, 0, 1);

export interface StickVector {
  /** thumb offset / radius, scaled to the rim when outside it (direction kept); +y is down */
  nx: number;
  ny: number;
  /** distance from the centre, 0..1 */
  r: number;
  /** degrees from straight down: 0 = down, 90 = sideways, 180 = up */
  fromDownDeg: number;
}

/** dx, dy: thumb offset from the (fixed) stick centre in css px, dy positive = down. Outside the rim the vector is the
 *  rim point in the thumb's direction (a thumb far out at 45 degrees gives about 0.71 on each axis). */
export function stickVector(dx: number, dy: number, cfg: StickConfig): StickVector {
  let nx = dx / cfg.radius;
  let ny = dy / cfg.radius;
  const d = Math.hypot(nx, ny);
  if (d > 1) {
    nx /= d;
    ny /= d;
  }
  return { nx, ny, r: Math.min(1, d), fromDownDeg: (Math.atan2(Math.abs(nx), ny) * 180) / Math.PI };
}

/** Normalised stick X -> steer (-1..1): deadzone, curve and sensitivity. */
export function steerFrom(nx: number, cfg: StickConfig): number {
  const ax = Math.abs(clamp(nx, -1, 1));
  let steer = 0;
  if (ax > cfg.deadzone) {
    const rescaled = (ax - cfg.deadzone) / (1 - cfg.deadzone);
    steer = Math.sign(nx) * Math.pow(rescaled, Math.max(1, cfg.steerCurve));
  }
  return clamp(steer * cfg.sensitivity, -1, 1);
}

/** Joystick scheme pedal weights for a thumb angle: `reverse` is 1 within reverseConeDeg of straight down and fades
 *  to 0 over pedalBlendDeg; `forward` is 1 within forwardConeDeg of straight up and fades the same way. */
export function pedalSectors(fromDownDeg: number, cfg: StickConfig): { forward: number; reverse: number } {
  const blend = Math.max(1e-6, cfg.pedalBlendDeg);
  const reverse = clamp01(1 - (fromDownDeg - cfg.reverseConeDeg) / blend);
  const forward = clamp01(1 - (180 - cfg.forwardConeDeg - fromDownDeg) / blend);
  return { forward, reverse };
}

/** True when the thumb is far enough out and inside the reverse sector (the knob shows "R", the haptic tick fires). */
export function inReverseCone(v: StickVector, cfg: StickConfig): boolean {
  return v.r > cfg.pedalDeadzone && v.fromDownDeg <= cfg.reverseConeDeg;
}

/** Joystick scheme. dx, dy: thumb offset from the fixed centre in css px. X steers; the distance from the centre is the
 *  pedal amount (deadzone, curve) and the direction picks the pedal: up / sideways = throttle, down = brake (brakes
 *  while moving, reverses once stopped), blended linearly in between. Auto-accelerate: throttle 1 except in the
 *  reverse sector. */
export function stickToInput(dx: number, dy: number, cfg: StickConfig): StickOutput {
  const v = stickVector(dx, dy, cfg);
  const steer = steerFrom(v.nx, cfg);
  const p =
    v.r > cfg.pedalDeadzone
      ? Math.pow((v.r - cfg.pedalDeadzone) / (1 - cfg.pedalDeadzone), Math.max(1, cfg.pedalCurve))
      : 0;
  const w = pedalSectors(v.fromDownDeg, cfg);
  if (cfg.autoAccelerate) {
    const rev = p > 0 ? w.reverse : 0;
    return { steer, throttle: 1 - rev, brake: p * rev };
  }
  return { steer, throttle: p * w.forward, brake: p * w.reverse };
}

/** Pedals scheme stick: X steers, pulling down past the deadzone lifts the throttle linearly to 0 at `liftFull`;
 *  pushing up does nothing (the car accelerates by itself). */
export function pedalsStickToInput(dx: number, dy: number, cfg: StickConfig): StickOutput {
  const v = stickVector(dx, dy, cfg);
  const lift = clamp01((v.ny - cfg.pedalDeadzone) / Math.max(1e-6, cfg.liftFull - cfg.pedalDeadzone));
  return { steer: steerFrom(v.nx, cfg), throttle: 1 - lift, brake: 0 };
}

/** No thumb on the stick (Joystick scheme). */
export function idleInput(autoAccelerate: boolean): StickOutput {
  return { steer: 0, throttle: autoAccelerate ? 1 : 0, brake: 0 };
}

/** No thumb on the stick (Pedals scheme): automatic gas. */
export function idlePedalsInput(): StickOutput {
  return { steer: 0, throttle: 1, brake: 0 };
}

export type PedalDriftMode = "brake" | "button";
export type PedalPress = "brake" | "drift";

/** What a press on the BRAKE pedal is, decided once at touch-down: a powerslide press when steering (|steer| >=
 *  pedalDriftSteer) faster than the class's drift minimum speed, in "brake" drift mode only; otherwise a brake press. */
export function pedalPressKind(
  steer: number,
  speedKmh: number,
  driftMinKmh: number,
  driftMode: PedalDriftMode,
  cfg: StickConfig,
): PedalPress {
  if (driftMode !== "brake") return "brake";
  return Math.abs(steer) >= cfg.pedalDriftSteer && speedKmh > driftMinKmh ? "drift" : "brake";
}

/** Brake amount from the thumb height on the pedal: the bottom is pedalMin, the top 1, clamped beyond the ends.
 *  thumbY, pedalTop, pedalBottom in the same (viewport) px, top < bottom. */
export function pedalAmount(thumbY: number, pedalTop: number, pedalBottom: number, cfg: StickConfig): number {
  const h = pedalBottom - pedalTop;
  const t = h > 0 ? clamp01((pedalBottom - thumbY) / h) : 0;
  return cfg.pedalMin + t * (1 - cfg.pedalMin);
}

export interface PedalsOutput {
  steer: number;
  throttle: number;
  brake: number;
  drift: boolean;
}

/** Final Pedals-scheme input. `press` is null while no thumb is on the pedal. While the pedal is held the throttle is 0
 *  (the vehicle only reverses with the throttle at 0); a drift press has drift on and no brake. `driftButton` is the
 *  separate DRIFT button (Drift setting "Separate button"). */
export function combinePedals(
  stick: StickOutput,
  press: PedalPress | null,
  amount: number,
  driftButton = false,
): PedalsOutput {
  if (press === "brake") return { steer: stick.steer, throttle: 0, brake: amount, drift: driftButton };
  if (press === "drift") return { steer: stick.steer, throttle: 0, brake: 0, drift: true };
  return { steer: stick.steer, throttle: stick.throttle, brake: 0, drift: driftButton };
}

export interface Vec2 {
  x: number;
  y: number;
}

// ---------------------------------------------------------------- pointer assignment

/** The stick's grab circle: a touch lands on the (fixed) stick only within `grabRadius` stick radii of its centre. */
export function inGrabCircle(x: number, y: number, origin: Vec2, radius: number, grabRadius: number): boolean {
  return Math.hypot(x - origin.x, y - origin.y) <= radius * grabRadius;
}

export type TouchControl =
  | "stick"
  | "pedal"
  | "drift"
  | "roof"
  | "rear"
  | "front"
  | "lookBack"
  | "reset"
  | "resetBtn"
  | "pause"
  | "scoreboard"
  | "specNext"
  | "specPrev"
  | "endRace";
/** What a pointer can land on: a control (the stick = its grab circle) or nothing. */
export type TouchTarget = TouchControl | null;

/** Controls of the right cluster a held thumb can slide between (the BRAKE pedal and the buttons). */
const SLIDE_GROUP: ReadonlySet<TouchControl> = new Set<TouchControl>(["pedal", "drift", "rear", "roof", "front"]);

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
  const control: TouchControl = target;
  const next = new Map(state);
  next.delete(id);
  for (const [other, c] of state) if (c === control) next.delete(other);
  next.set(id, control);
  return next;
}

/** A pointer moved over `target`. Only a pointer holding a slide-group button re-targets, onto another slide-group
 *  button (sliding off onto empty space keeps the current button). The BRAKE pedal only lets go onto DRIFT: pressing
 *  harder moves the thumb up the pedal, and overshooting onto ROOF / REAR must neither drop the brake nor fire an item. */
export function pointerMove(state: PointerAssignment, id: number, target: TouchTarget): PointerAssignment {
  const cur = state.get(id);
  if (cur === undefined || !SLIDE_GROUP.has(cur)) return state;
  if (target === null || target === cur || target === "stick") return state;
  if (!SLIDE_GROUP.has(target)) return state;
  if (cur === "pedal" && target !== "drift") return state;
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

export function ownerOf(state: PointerAssignment, control: TouchControl): number | null {
  for (const [id, c] of state) if (c === control) return id;
  return null;
}

export function stickOwner(state: PointerAssignment): number | null {
  return ownerOf(state, "stick");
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
