// Touch controls overlay (browser only; the sim never imports a live instance): a floating joystick on one side, hold
// buttons on the other. Pointer Events with per-pointerId assignment (touchMath.ts) give reliable multi-touch.
// `sharedTouchControls()` is the single instance (null until the App enables touch mode); Input.poll() merges its sample.
import { TUNING } from "../config/tuning";
import type { InputState } from "../types";
import { sharedInputDevice } from "./InputDevice";
import { TOUCH_CONTROLS_CSS } from "./touchControlsCss";
import {
  emptyAssignment,
  floatingOrigin,
  held,
  idleInput,
  pointerDown,
  pointerMove,
  PressLatch,
  pointerUp,
  reconcile,
  nextGear,
  stickOwner,
  stickToInput,
} from "./touchMath";
import { TouchDebug } from "./touchDebug";
import type { PointerAssignment, StickConfig, StickGear, TouchControl, TouchTarget, Vec2 } from "./touchMath";

export interface TouchOptions {
  autoAccelerate: boolean;
  /** steering multiplier */
  sensitivity: number;
  joystick: "floating" | "fixed";
  buttonSize: "s" | "m" | "l";
  opacity: number;
  leftHanded: boolean;
  haptics: boolean;
  /** The first-race coach labels were shown (stored in settings). */
  coachSeen: boolean;
}

export const DEFAULT_TOUCH_OPTIONS: TouchOptions = {
  autoAccelerate: false,
  sensitivity: 1,
  joystick: "floating",
  buttonSize: "m",
  opacity: 0.8,
  leftHanded: false,
  haptics: true,
  coachSeen: false,
};

export type SlotName = "roof" | "rear";

export interface SlotView {
  iconUrl?: string | null;
  label: string;
  badge: string;
  /** 0..1 fraction shown as a ring around the button; null hides it */
  ring: number | null;
  ringColor?: string;
  dim: boolean;
  flash?: boolean;
  /** Small chip on the button corner (the front mount's passive item on the ROOF button); null / absent hides it. */
  chip?: string | null;
}

const BUTTONS: readonly TouchControl[] = ["drift", "rear", "roof", "lookBack", "reset", "resetBtn", "pause"];
const LABELS: Partial<Record<TouchControl, string>> = {
  drift: "Drift",
  roof: "Roof",
  rear: "Rear",
  lookBack: "Back",
  reset: "Reset",
};
/** Controls that fire InputState.reset (the pulsing RESET pill while stuck, and the small always-on button under PAUSE). */
const isReset = (c: TouchControl): boolean => c === "reset" || c === "resetBtn";

/** The first-race coach: [class suffix, key, text]. The legend sits on the side away from the buttons. */
const COACH_LEGEND: readonly (readonly [string, string, string])[] = [
  ["drift", "DRIFT", "HOLD: POWERSLIDE"],
  ["roof", "ROOF", "TAP / HOLD: USE ITEM"],
  ["rear", "REAR", "TAP / HOLD: USE ITEM"],
  ["back", "BACK", "HOLD: LOOK BACK"],
];

/** No pointer for this long: the controls fade to half their opacity until the next touch. */
const IDLE_FADE_MS = 3000;

const T = TUNING.input.touch;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export class TouchControls {
  readonly root: HTMLDivElement;
  /** The button elements by control (WP2: fill `.tc-icon` / `.tc-label` / `.tc-badge` / `.tc-ring` inside them). */
  readonly buttons: Record<string, HTMLDivElement> = {};
  private readonly zone: HTMLDivElement;
  private readonly stickEl: HTMLDivElement;
  /** Gear latch of the current stick touch (pending until the first pull; reset whenever the stick loses its owner). */
  private gear: StickGear = "pending";
  private readonly knob: HTMLDivElement;
  private opts: TouchOptions = { ...DEFAULT_TOUCH_OPTIONS };
  private visible = false;
  private assignment: PointerAssignment = emptyAssignment();
  private origin: Vec2 = { x: 0, y: 0 };
  private thumb: Vec2 = { x: 0, y: 0 };
  /** Last known position of each tracked pointer (for slide hit-testing and the stick). */
  private readonly pos = new Map<number, Vec2>();
  private lastHeld = new Set<TouchControl>();
  private readonly out: InputState = {
    throttle: 0,
    brake: 0,
    steer: 0,
    drift: false,
    useItem: false,
    useSecondary: false,
    lookBack: false,
    reset: false,
  };
  /** Called when the pause button is pressed. */
  onPause: (() => void) | null = null;
  /** Called once when the first-race coach was shown and then hidden (App stores `coachSeen`). */
  onCoachSeen: (() => void) | null = null;
  private readonly resetLatch = new PressLatch();
  private coaching = false;
  private lastActiveAt = 0;
  private faded = false;

  private readonly onResize = (): void => this.layout();
  private readonly onBlur = (): void => {
    this.dbg?.note("blur");
    this.releaseAll();
  };
  private readonly onHidden = (): void => {
    this.dbg?.note(document.hidden ? "visibilitychange hidden" : "visibilitychange visible");
    if (document.hidden) this.releaseAll();
  };
  private readonly onPageHide = (): void => {
    this.dbg?.note("pagehide");
    this.releaseAll();
  };
  /** A release that lands anywhere (capture phase on window): the root never sees it when capture is lost. */
  private readonly onWindowUp = (e: PointerEvent): void => {
    this.dbg?.pointer(e);
    this.handleUp(e);
  };
  private readonly onLostCapture = (e: PointerEvent): void => {
    this.dbg?.pointer(e);
    this.handleUp(e);
  };
  private readonly onTouchStart = (e: TouchEvent): void => this.dbg?.touch(e);
  private readonly onTouchEnd = (e: TouchEvent): void => {
    this.dbg?.touch(e);
    const active: Vec2[] = [];
    for (let i = 0; i < e.touches.length; i++) active.push({ x: e.touches[i]!.clientX, y: e.touches[i]!.clientY });
    this.applyAssignment(reconcile(this.assignment, this.pos, active, T.reconcileRadius));
  };
  private readonly dbg: TouchDebug | null =
    typeof location !== "undefined" && new URLSearchParams(location.search).has("touchdebug") ? new TouchDebug() : null;

  constructor() {
    if (!document.getElementById("touch-controls-css")) {
      const style = document.createElement("style");
      style.id = "touch-controls-css";
      style.textContent = TOUCH_CONTROLS_CSS;
      document.head.appendChild(style);
    }
    const root = document.createElement("div");
    root.id = "touch-controls";
    root.hidden = true;
    root.style.setProperty("--tc-radius", String(T.stickRadius));
    root.style.setProperty("--tc-edge", `${T.edgeMargin}px`);
    root.style.setProperty("--tc-zone-w", String(T.stickZoneWidth));
    root.style.setProperty("--tc-top-band", String(T.stickZoneTopBand));
    root.style.setProperty("--tc-drift-vmin", String(T.driftSizeVmin));
    root.style.setProperty("--tc-item-vmin", String(T.itemSizeVmin));
    root.style.setProperty("--tc-small-vmin", String(T.smallSizeVmin));
    this.root = root;

    this.zone = document.createElement("div");
    this.zone.className = "tc-stick-zone";
    this.zone.dataset.control = "stickZone";
    root.appendChild(this.zone);
    this.stickEl = document.createElement("div");
    this.stickEl.className = "tc-stick tc-idle";
    this.knob = document.createElement("div");
    this.knob.className = "tc-knob";
    this.stickEl.appendChild(this.knob);
    root.appendChild(this.stickEl);

    for (const c of BUTTONS) {
      const b = document.createElement("div");
      b.className = `tc-btn tc-${c}`;
      b.dataset.control = c;
      const ring = document.createElement("div");
      ring.className = "tc-ring";
      const icon = document.createElement("div");
      icon.className = "tc-icon";
      const label = document.createElement("div");
      label.className = "tc-label";
      label.textContent = LABELS[c] ?? "";
      const badge = document.createElement("div");
      badge.className = "tc-badge";
      const chip = document.createElement("div");
      chip.className = "tc-chip";
      b.append(ring, icon, label, badge, chip);
      if (c === "reset" || c === "resetBtn") b.hidden = true;
      this.buttons[c] = b;
      root.appendChild(b);
    }

    const coach = document.createElement("div");
    coach.className = "tc-coach";
    const steer = document.createElement("div");
    steer.className = "tc-coach-steer";
    steer.innerHTML = '<div class="tc-coach-arrow"></div><div>STEER + GO · PULL DOWN: REVERSE</div>';
    coach.appendChild(steer);
    const legend = document.createElement("div");
    legend.className = "tc-coach-legend";
    for (const [, key, text] of COACH_LEGEND) {
      const row = document.createElement("div");
      const k = document.createElement("b");
      k.textContent = key;
      row.append(k, document.createTextNode(` ${text}`));
      legend.appendChild(row);
    }
    coach.appendChild(legend);
    root.appendChild(coach);

    root.addEventListener("pointerdown", (e) => this.handleDown(e));
    root.addEventListener("pointermove", (e) => this.handleMove(e));
    root.addEventListener("pointerup", (e) => this.handleUp(e));
    root.addEventListener("pointercancel", (e) => this.handleUp(e));
    root.addEventListener("lostpointercapture", this.onLostCapture);
    root.addEventListener("contextmenu", (e) => e.preventDefault());
    // handleUp is idempotent for unknown ids, so the root and window copies of one event are harmless.
    window.addEventListener("pointerup", this.onWindowUp, true);
    window.addEventListener("pointercancel", this.onWindowUp, true);
    window.addEventListener("blur", this.onBlur);
    window.addEventListener("pagehide", this.onPageHide);
    document.addEventListener("visibilitychange", this.onHidden);
    // The TouchEvent list is the ground truth iOS keeps even when a pointerup is lost.
    const passive = { passive: true, capture: true } as const;
    document.addEventListener("touchstart", this.onTouchStart, passive);
    document.addEventListener("touchend", this.onTouchEnd, passive);
    document.addEventListener("touchcancel", this.onTouchEnd, passive);
    window.addEventListener("resize", this.onResize);
    document.body.appendChild(root);
    this.applyOptions();
    this.layout();
  }

  // ------------------------------------------------------------------ public API

  setVisible(v: boolean): void {
    if (v === this.visible) return;
    this.visible = v;
    this.root.hidden = !v;
    if (v) {
      this.lastActiveAt = performance.now();
      this.layout();
    } else {
      this.releaseAll();
      this.showCoachSilently();
    }
  }

  /** Hidden while the coach shows (leaving the race): clear it without counting it as seen. */
  private showCoachSilently(): void {
    if (!this.coaching) return;
    this.coaching = false;
    this.root.classList.remove("tc-coaching");
  }

  get isVisible(): boolean {
    return this.visible;
  }

  setOptions(opts: Partial<TouchOptions>): void {
    this.opts = { ...this.opts, ...opts };
    this.opts.sensitivity = clamp(this.opts.sensitivity, T.sensitivityRange[0]!, T.sensitivityRange[1]!);
    this.opts.opacity = clamp(this.opts.opacity, T.opacityRange[0]!, T.opacityRange[1]!);
    this.applyOptions();
    this.layout();
  }

  /** The small round RESET button under PAUSE: shown while the race is running and the view car is not wrecked. */
  setResetButtonVisible(v: boolean): void {
    const b = this.buttons.resetBtn!;
    if (b.hidden === !v) return;
    b.hidden = !v;
    if (!v) this.releaseControl("resetBtn");
  }

  setResetVisible(v: boolean): void {
    const b = this.buttons.reset!;
    if (b.hidden === !v) return;
    b.hidden = !v;
    if (!v) this.releaseControl("reset");
  }

  /** Item slot view (WP2 may replace the content rendering; this is the simple version). */
  setSlot(slot: SlotName, view: SlotView): void {
    const b = this.buttons[slot]!;
    const icon = b.querySelector<HTMLElement>(".tc-icon")!;
    const label = b.querySelector<HTMLElement>(".tc-label")!;
    const badge = b.querySelector<HTMLElement>(".tc-badge")!;
    const ring = b.querySelector<HTMLElement>(".tc-ring")!;
    icon.style.backgroundImage = view.iconUrl ? `url("${view.iconUrl}")` : "";
    if (label.textContent !== view.label) label.textContent = view.label;
    if (badge.textContent !== view.badge) badge.textContent = view.badge;
    if (view.ring === null) ring.classList.remove("tc-ring-on");
    else {
      ring.classList.add("tc-ring-on");
      ring.style.setProperty("--tc-ring", String(clamp(view.ring, 0, 1)));
      ring.style.setProperty("--tc-ring-color", view.ringColor ?? "#ffb224");
    }
    const chip = b.querySelector<HTMLElement>(".tc-chip")!;
    const chipText = view.chip ?? "";
    if (chip.textContent !== chipText) chip.textContent = chipText;
    b.classList.toggle("tc-dim", view.dim);
    b.classList.toggle("tc-has-icon", !!view.iconUrl);
    b.classList.toggle("tc-warn", view.label === "OVERHEAT");
    if (view.flash) {
      b.classList.remove("tc-flash");
      void b.offsetWidth; // restart the animation
      b.classList.add("tc-flash");
    }
  }

  /** The first-race coach should show: the overlay is visible and the coach was not seen yet. */
  get coachDue(): boolean {
    return this.visible && !this.opts.coachSeen;
  }

  /** Shows / hides the translucent coach labels over the zones. Hiding after showing reports `onCoachSeen` once. */
  showCoach(on: boolean): void {
    if (on === this.coaching) return;
    this.coaching = on;
    this.root.classList.toggle("tc-coaching", on);
    if (!on) {
      this.opts.coachSeen = true;
      this.onCoachSeen?.();
    }
  }

  /** The merged touch input for this tick (all neutral while hidden or untouched). The returned object is reused. */
  sample(): Partial<InputState> {
    const o = this.out;
    if (!this.visible) {
      o.throttle = 0;
      o.brake = 0;
      o.steer = 0;
      o.drift = o.useItem = o.useSecondary = o.lookBack = o.reset = false;
      this.resetLatch.clear();
      this.setGear("pending");
      return o;
    }
    const a = this.assignment;
    this.tickIdleFade(a.size > 0);
    const s = held(a, "stick")
      ? stickToInput(this.thumb.x - this.origin.x, this.thumb.y - this.origin.y, this.gear, this.stickConfig())
      : idleInput(this.opts.autoAccelerate);
    o.throttle = s.throttle;
    o.brake = s.brake;
    o.steer = s.steer;
    o.drift = held(a, "drift");
    o.useItem = held(a, "roof");
    o.useSecondary = held(a, "rear");
    o.lookBack = held(a, "lookBack");
    o.reset = this.resetLatch.sample(held(a, "reset") || held(a, "resetBtn"));
    return o;
  }

  dispose(): void {
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("pointerup", this.onWindowUp, true);
    window.removeEventListener("pointercancel", this.onWindowUp, true);
    window.removeEventListener("pagehide", this.onPageHide);
    document.removeEventListener("visibilitychange", this.onHidden);
    document.removeEventListener("touchstart", this.onTouchStart, true);
    document.removeEventListener("touchend", this.onTouchEnd, true);
    document.removeEventListener("touchcancel", this.onTouchEnd, true);
    this.root.removeEventListener("lostpointercapture", this.onLostCapture);
    this.dbg?.dispose();
    this.root.remove();
    if (shared === this) shared = null;
  }

  // ------------------------------------------------------------------ internals

  /** Cheap per-tick check: fade after IDLE_FADE_MS without a pointer, restore at the next one (one class toggle). */
  private tickIdleFade(active: boolean): void {
    const now = performance.now();
    if (active) this.lastActiveAt = now;
    const want = !active && now - this.lastActiveAt > IDLE_FADE_MS && !this.coaching;
    if (want !== this.faded) {
      this.faded = want;
      this.root.classList.toggle("tc-idle-fade", want);
    }
  }

  private stickConfig(): StickConfig {
    return {
      radius: T.stickRadius,
      deadzone: T.deadzone,
      steerCurve: T.steerCurve,
      gearSelect: T.gearSelect,
      reverseConeDeg: T.reverseConeDeg,
      gearFlip: T.gearFlip,
      flipConeDeg: T.flipConeDeg,
      autoAccelerate: this.opts.autoAccelerate,
      sensitivity: this.opts.sensitivity,
    };
  }

  private applyOptions(): void {
    const st = this.root.style;
    st.setProperty("--tc-opacity", String(this.opts.opacity));
    st.setProperty("--tc-scale", String(T.buttonScale[this.opts.buttonSize]));
    this.root.classList.toggle("tc-lh", this.opts.leftHanded);
  }

  /** Default (idle / fixed) stick centre in viewport px. */
  private defaultOrigin(): Vec2 {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const x = this.opts.leftHanded ? w * (1 - T.defaultStickX) : w * T.defaultStickX;
    return { x: clamp(x, T.edgeMargin + T.stickRadius, w - T.edgeMargin - T.stickRadius), y: h * T.defaultStickY };
  }

  private layout(): void {
    if (!held(this.assignment, "stick")) this.placeStick(this.defaultOrigin(), null);
  }

  private placeStick(origin: Vec2, thumb: Vec2 | null): void {
    this.origin = origin;
    if (thumb === null) this.setGear("pending"); // every path that leaves the stick without an owner ends here
    this.stickEl.style.transform = `translate(${origin.x}px, ${origin.y}px)`;
    let kx = 0;
    let ky = 0;
    if (thumb) {
      const dx = thumb.x - origin.x;
      const dy = thumb.y - origin.y;
      const d = Math.hypot(dx, dy);
      const k = d > T.stickRadius ? T.stickRadius / d : 1;
      kx = dx * k;
      ky = dy * k;
    }
    this.knob.style.transform = `translate(${kx}px, ${ky}px)`;
    this.stickEl.classList.toggle("tc-idle", thumb === null && this.opts.joystick === "floating");
  }

  private setGear(g: StickGear): void {
    if (g === this.gear) return;
    this.gear = g;
    this.stickEl.classList.toggle("tc-reverse", g === "reverse");
  }

  /** What is under (x, y): a button, the stick zone or nothing. */
  private targetAt(x: number, y: number): TouchTarget {
    for (const c of BUTTONS) {
      const b = this.buttons[c]!;
      if (b.hidden) continue;
      const r = b.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (Math.hypot(x - cx, y - cy) <= r.width / 2 + 4) return c;
    }
    const z = this.zone.getBoundingClientRect();
    if (x >= z.left && x <= z.right && y >= z.top && y <= z.bottom) return "stickZone";
    return null;
  }

  private handleDown(e: PointerEvent): void {
    this.dbg?.pointer(e);
    if (!this.visible) return;
    e.preventDefault();
    this.lastActiveAt = performance.now();
    if (this.faded) {
      this.faded = false;
      this.root.classList.remove("tc-idle-fade");
    }
    if (e.pointerType !== "mouse") sharedInputDevice().noteTouch();
    const p = { x: e.clientX, y: e.clientY };
    const before = this.assignment;
    this.assignment = pointerDown(before, e.pointerId, this.targetAt(p.x, p.y));
    if (this.assignment === before) return;
    // Entries pointerDown dropped (a stale owner taken over) lose their position too.
    for (const id of before.keys()) if (!this.assignment.has(id)) this.pos.delete(id);
    this.pos.set(e.pointerId, p);
    try {
      (e.target as Element).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic or already released pointers cannot be captured */
    }
    const c = this.assignment.get(e.pointerId)!;
    if (c === "stick") {
      this.thumb = p;
      this.setGear("pending");
      const o = this.opts.joystick === "fixed" ? this.defaultOrigin() : p;
      this.placeStick(o, p);
      this.setGear(nextGear(this.gear, p.x - o.x, p.y - o.y, this.stickConfig()));
    } else if (isReset(c)) {
      this.resetLatch.press();
      this.buzz();
    } else if (c === "pause") {
      this.buzz();
      this.onPause?.();
    } else this.buzz();
    this.refreshVisual();
  }

  private handleMove(e: PointerEvent): void {
    this.dbg?.pointer(e);
    if (!this.visible || !this.assignment.has(e.pointerId)) return;
    e.preventDefault();
    const p = { x: e.clientX, y: e.clientY };
    this.pos.set(e.pointerId, p);
    const c = this.assignment.get(e.pointerId)!;
    if (c === "stick") {
      this.thumb = p;
      const origin =
        this.opts.joystick === "floating"
          ? floatingOrigin(this.origin, p, T.maxDriftFromCentre * T.stickRadius)
          : this.origin;
      this.placeStick(origin, p);
      const g = nextGear(this.gear, p.x - origin.x, p.y - origin.y, this.stickConfig());
      if (g !== this.gear) {
        if (this.gear !== "pending") this.buzz();
        this.setGear(g);
      }
      return;
    }
    const before = this.assignment;
    this.assignment = pointerMove(before, e.pointerId, this.targetAt(p.x, p.y));
    if (this.assignment !== before) {
      this.buzz();
      this.refreshVisual();
    }
  }

  private handleUp(e: PointerEvent): void {
    if (!this.assignment.has(e.pointerId)) return;
    const wasStick = this.assignment.get(e.pointerId) === "stick";
    this.assignment = pointerUp(this.assignment, e.pointerId);
    this.pos.delete(e.pointerId);
    if (wasStick) this.placeStick(this.defaultOrigin(), null);
    this.refreshVisual();
  }

  /** Applies a reduced assignment (reconcile): forgets dropped pointers and re-places the stick if it lost its owner. */
  private applyAssignment(next: PointerAssignment): void {
    if (next === this.assignment) return;
    this.assignment = next;
    for (const id of [...this.pos.keys()]) if (!next.has(id)) this.pos.delete(id);
    this.afterRelease();
  }

  private releaseControl(c: TouchControl): void {
    let a = this.assignment;
    for (const [id, ctl] of this.assignment) if (ctl === c) a = pointerUp(a, id);
    if (a !== this.assignment) {
      this.assignment = a;
      this.afterRelease();
    }
  }

  /** Blur / hidden / pointercancel storms: let go of everything. */
  releaseAll(): void {
    if (this.assignment.size === 0) return;
    this.assignment = emptyAssignment();
    this.pos.clear();
    this.afterRelease();
  }

  private afterRelease(): void {
    if (stickOwner(this.assignment) === null) this.placeStick(this.defaultOrigin(), null);
    this.refreshVisual();
  }

  private refreshVisual(): void {
    if (this.dbg) this.dbg.setStatus([...this.assignment].map(([id, c]) => `${id}:${c}`).join(" "));
    const now = new Set<TouchControl>();
    for (const c of BUTTONS) if (held(this.assignment, c)) now.add(c);
    for (const c of BUTTONS) {
      if (now.has(c) !== this.lastHeld.has(c)) this.buttons[c]!.classList.toggle("tc-on", now.has(c));
    }
    this.lastHeld = now;
  }

  private buzz(): void {
    // vibrate() logs an error before the first real tap (user activation); synthetic test events never activate
    if (
      this.opts.haptics &&
      typeof navigator !== "undefined" &&
      typeof navigator.vibrate === "function" &&
      navigator.userActivation?.hasBeenActive !== false
    ) {
      navigator.vibrate(T.hapticMs);
    }
  }
}

let shared: TouchControls | null = null;

/** The one overlay, or null until enableTouchControls() ran (touch mode off, Node). */
export function sharedTouchControls(): TouchControls | null {
  return shared;
}

/** Creates the overlay (browser only; idempotent). */
export function enableTouchControls(): TouchControls | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  if (!shared) shared = new TouchControls();
  return shared;
}
