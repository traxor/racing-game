// Touch controls overlay (browser only; the sim never imports a live instance): a fixed analog stick on one side, hold
// buttons (and, in the Pedals scheme, an analog BRAKE pedal) on the other. Pointer Events with per-pointerId assignment (touchMath.ts) give reliable multi-touch.
// `sharedTouchControls()` is the single instance (null until the App enables touch mode); Input.poll() merges its sample.
import { TUNING } from "../config/tuning";
import type { InputState } from "../types";
import { sharedInputDevice } from "./InputDevice";
import { TOUCH_CONTROLS_CSS } from "./touchControlsCss";
import { stickCentre } from "./touchLayout";
import {
  combinePedals,
  emptyAssignment,
  held,
  idleInput,
  idlePedalsInput,
  inGrabCircle,
  inReverseCone,
  ownerOf,
  pedalAmount,
  pedalPressKind,
  pedalsStickToInput,
  pointerDown,
  pointerMove,
  PressLatch,
  pointerUp,
  reconcile,
  steerFrom,
  stickOwner,
  stickToInput,
  stickVector,
} from "./touchMath";
import { TouchDebug } from "./touchDebug";
import type {
  PedalDriftMode,
  PedalPress,
  PointerAssignment,
  StickConfig,
  TouchControl,
  TouchTarget,
  Vec2,
} from "./touchMath";

export type TouchScheme = "joystick" | "pedals";

export interface TouchOptions {
  autoAccelerate: boolean;
  /** steering multiplier */
  sensitivity: number;
  /** "joystick": one stick does steer + gas + brake / reverse. "pedals": the stick steers (pull down lifts), a BRAKE pedal brakes. */
  scheme: TouchScheme;
  /** Pedals scheme: "brake" = BRAKE pressed while steering at speed powerslides; "button" = a separate DRIFT button. */
  pedalDrift: PedalDriftMode;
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
  scheme: "joystick",
  pedalDrift: "brake",
  buttonSize: "m",
  opacity: 0.8,
  leftHanded: false,
  haptics: true,
  coachSeen: false,
};

export type SlotName = "roof" | "rear" | "front";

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
  /** Hide the whole button (FRONT while the front mount holds no button-driven item). */
  hidden?: boolean;
}

const BUTTONS: readonly TouchControl[] = [
  "pedal",
  "drift",
  "rear",
  "roof",
  "front",
  "lookBack",
  "reset",
  "resetBtn",
  "pause",
  "scoreboard",
  "specNext",
  "specPrev",
  "endRace",
];
const LABELS: Partial<Record<TouchControl, string>> = {
  pedal: "Brake",
  drift: "Drift",
  roof: "Roof",
  rear: "Rear",
  front: "Front",
  lookBack: "Back",
  reset: "Reset",
  specNext: "Next",
  specPrev: "Prev",
  endRace: "End race",
};
/** Controls that fire InputState.reset (the pulsing RESET pill while stuck, and the small always-on button under PAUSE). */
const isReset = (c: TouchControl): boolean => c === "reset" || c === "resetBtn";

/** The first-race coach legend rows [key, text] per scheme (the item buttons are the same in all). */
const COACH_TAIL: readonly (readonly [string, string])[] = [
  ["ROOF", "TAP / HOLD: USE ITEM"],
  ["REAR", "TAP / HOLD: USE ITEM"],
  ["FRONT", "TAP / HOLD: USE FRONT ITEM"],
  ["BACK", "HOLD: LOOK BACK"],
];

function coachRows(scheme: TouchScheme, pedalDrift: PedalDriftMode): readonly (readonly [string, string])[] {
  if (scheme === "joystick") return [["DRIFT", "HOLD: POWERSLIDE"], ...COACH_TAIL];
  const slide: readonly [string, string] =
    pedalDrift === "button" ? ["DRIFT", "HOLD: POWERSLIDE"] : ["STEER + BRAKE", "POWERSLIDE"];
  return [["BRAKE", "HOLD, HIGHER = HARDER"], slide, ["STICK DOWN", "LIFT OFF"], ...COACH_TAIL];
}

function coachSteerText(scheme: TouchScheme): string {
  return scheme === "joystick"
    ? "STEER + GO · FURTHER = FASTER · PULL DOWN: BRAKE / REVERSE"
    : "STEER · PULL DOWN: LIFT OFF";
}

/** No pointer for this long: the controls fade to half their opacity until the next touch. */
const IDLE_FADE_MS = 3000;

const T = TUNING.input.touch;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export class TouchControls {
  readonly root: HTMLDivElement;
  /** The button elements by control (WP2: fill `.tc-icon` / `.tc-label` / `.tc-badge` / `.tc-ring` inside them). */
  readonly buttons: Record<string, HTMLDivElement> = {};
  /** Hit area of the stick: the grab circle around the fixed centre (the only part of the stick that takes touches). */
  private readonly zone: HTMLDivElement;
  private readonly stickEl: HTMLDivElement;
  private readonly legendEl: HTMLDivElement;
  private readonly coachSteerText: HTMLDivElement;
  private legendKey = "";
  private spotEls: HTMLElement[] = [];
  private readonly knob: HTMLDivElement;
  private opts: TouchOptions = { ...DEFAULT_TOUCH_OPTIONS };
  private visible = false;
  private assignment: PointerAssignment = emptyAssignment();
  private origin: Vec2 = { x: -1, y: -1 };
  /** Press kind of the BRAKE pedal touch (decided at touch-down / slide-on, kept until release); null = not held. */
  private pedalKind: PedalPress | null = null;
  /** Brake amount of the current pedal touch (pedalMin..1). */
  private pedalValue = 0;
  private lastFill = -1;
  /** The thumb is in the Joystick scheme's reverse sector (one haptic tick per change). */
  private inCone = false;
  private vehicleSource: (() => { speedKmh: number; driftMinSpeedKmh: number } | null) | null = null;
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
    useFront: false,
    lookBack: false,
    reset: false,
  };
  /** Called when the pause button is pressed. */
  onPause: (() => void) | null = null;
  /** Called when the scoreboard (list) button is pressed: the App toggles the Tab scoreboard. */
  onScoreboard: (() => void) | null = null;
  /** Called when a spectate arrow is pressed (1 next, -1 previous): the App cycles the watched car. */
  onSpectate: ((dir: 1 | -1) => void) | null = null;
  /** Called when the END RACE button is pressed (v0.48): the App ends the race (only bots are left). */
  onEndRace: (() => void) | null = null;
  private spectating = false;
  /** The FRONT button shows only while the front mount holds a button-driven item (setSlot). */
  private frontHidden = true;
  /** setWatchOnly: no driving controls at all (a pure spectator). */
  private watchOnly = false;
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
    root.style.setProperty("--tc-grab", String(T.grabRadius));
    root.style.setProperty("--tc-pedal-h", String(T.pedalHeight));
    root.style.setProperty("--tc-drift-vmin", String(T.driftSizeVmin));
    root.style.setProperty("--tc-item-vmin", String(T.itemSizeVmin));
    root.style.setProperty("--tc-small-vmin", String(T.smallSizeVmin));
    this.root = root;

    this.zone = document.createElement("div");
    this.zone.className = "tc-stick-zone";
    this.zone.dataset.control = "stick";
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
      if (c === "pedal") {
        const fill = document.createElement("div");
        fill.className = "tc-pedal-fill";
        const pl = document.createElement("div");
        pl.className = "tc-label";
        pl.textContent = LABELS.pedal ?? "";
        b.append(fill, pl);
        this.buttons[c] = b;
        root.appendChild(b);
        continue;
      }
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
      if (c === "reset" || c === "resetBtn" || c === "specNext" || c === "specPrev" || c === "front" || c === "endRace")
        b.hidden = true;
      this.buttons[c] = b;
      root.appendChild(b);
    }

    const coach = document.createElement("div");
    coach.className = "tc-coach";
    const steer = document.createElement("div");
    steer.className = "tc-coach-steer";
    const arrow = document.createElement("div");
    arrow.className = "tc-coach-arrow";
    this.coachSteerText = document.createElement("div");
    steer.append(arrow, this.coachSteerText);
    coach.appendChild(steer);
    this.legendEl = document.createElement("div");
    this.legendEl.className = "tc-coach-legend";
    coach.appendChild(this.legendEl);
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

  /** Lights the scoreboard button while the board is open. */
  setScoreboardOn(on: boolean): void {
    this.buttons.scoreboard?.classList.toggle("tc-active", on);
  }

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

  /** The current options; a new object after every setOptions (the HUD compares it to re-place the speed readout). */
  get options(): Readonly<TouchOptions> {
    return this.opts;
  }

  /** The App gives the view car's speed and its class's drift minimum speed (null: no race / no view car, every pedal
   *  press is then a brake press). Read once per pedal press. */
  setVehicleSource(fn: (() => { speedKmh: number; driftMinSpeedKmh: number } | null) | null): void {
    this.vehicleSource = fn;
  }

  /** Applies the options live (layout, stick mapping, coach legend), also mid-race or paused. `coachSeen: false` shows the
   *  first-race coach again at the next race start (`coachDue`). */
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

  /**
   * Spectator mode (v19): the two arrow buttons (PREV / NEXT, in the REAR and ROOF spots) replace ROOF, REAR and BACK;
   * off restores them. Hiding a held button releases it.
   */
  setSpectating(on: boolean): void {
    if (on === this.spectating) return;
    this.spectating = on;
    for (const c of ["roof", "rear", "lookBack"] as const) this.setControlHidden(c, on);
    this.setControlHidden("front", on || this.frontHidden);
    this.setControlHidden("specNext", !on);
    this.setControlHidden("specPrev", !on);
  }

  /** v0.48: the END RACE button shows while only bots are left racing (RaceSession.endRacePrompt "end"). */
  setEndRace(on: boolean): void {
    this.setControlHidden("endRace", !on);
  }

  /**
   * Watching only (an online spectator with no car of its own): the stick, the BRAKE pedal and DRIFT hide too, so only
   * the spectate arrows, pause and the scoreboard button are left. Off restores the scheme's controls.
   */
  setWatchOnly(on: boolean): void {
    if (on === this.watchOnly) return;
    this.watchOnly = on;
    this.zone.hidden = on;
    this.stickEl.hidden = on;
    if (on) this.releaseControl("stick");
    this.applyOptions();
  }

  /** The small RESET button waits for its second press: `frac` 1..0 = the window left (reads CONFIRM, pulses, ring drains); null = idle. */
  setResetArmed(frac: number | null): void {
    const b = this.buttons.resetBtn;
    if (!b) return;
    const on = frac !== null;
    if (on !== b.classList.contains("tc-armed")) b.classList.toggle("tc-armed", on);
    const ring = b.querySelector<HTMLElement>(".tc-ring");
    if (!ring) return;
    if (on) {
      ring.classList.add("tc-ring-on");
      ring.style.setProperty("--tc-ring", String(clamp(frac, 0, 1)));
      ring.style.setProperty("--tc-ring-color", "#ffb224");
    } else ring.classList.remove("tc-ring-on");
  }

  setResetVisible(v: boolean): void {
    const b = this.buttons.reset!;
    if (b.hidden === !v) return;
    b.hidden = !v;
    if (!v) this.releaseControl("reset");
  }

  /** Item slot view (WP2 may replace the content rendering; this is the simple version). */
  setSlot(slot: SlotName, view: SlotView): void {
    if (slot === "front") {
      this.frontHidden = !!view.hidden;
      this.setControlHidden("front", this.frontHidden || this.spectating);
    }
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
      o.drift = o.useItem = o.useSecondary = o.useFront = o.lookBack = o.reset = false;
      this.resetLatch.clear();
      return o;
    }
    const a = this.assignment;
    this.tickIdleFade(a.size > 0);
    const cfg = this.stickConfig();
    const stickHeld = held(a, "stick");
    const dx = this.thumb.x - this.origin.x;
    const dy = this.thumb.y - this.origin.y;
    if (this.opts.scheme === "pedals") {
      const st = stickHeld ? pedalsStickToInput(dx, dy, cfg) : idlePedalsInput();
      const c = combinePedals(st, this.pedalKind, this.pedalValue, held(a, "drift"));
      o.throttle = c.throttle;
      o.brake = c.brake;
      o.steer = c.steer;
      o.drift = c.drift;
    } else {
      const s = stickHeld ? stickToInput(dx, dy, cfg) : idleInput(this.opts.autoAccelerate);
      o.throttle = s.throttle;
      o.brake = s.brake;
      o.steer = s.steer;
      o.drift = held(a, "drift");
    }
    o.useItem = held(a, "roof");
    o.useSecondary = held(a, "rear");
    o.useFront = held(a, "front");
    o.lookBack = held(a, "lookBack");
    o.reset = this.resetLatch.sample(held(a, "reset") || held(a, "resetBtn"));
    return o;
  }

  /** Tutorial spotlight on one control (see `spotlightAll`); returns its viewport rect (CSS px) or null when it is not shown. */
  spotlight(control: string | null): DOMRect | null {
    return this.spotlightAll(control === null ? [] : [control])[0] ?? null;
  }

  /**
   * Tutorial spotlight: marks these controls ("stick" = the steering stick, else a `buttons` key such as "roof", "rear",
   * "lookBack", "drift", "pedal", "resetBtn", "scoreboard") with `tc-spot` (a pulse ring; the stick also gets the coach's
   * thumb animation) and clears the mark from the previous ones; [] clears. The tutorial dim layer sits above this
   * overlay (this root is its own stacking context), so it cuts a hole around the returned rects instead of raising them.
   * Returns the viewport rects (CSS px) of the controls that are shown, in order; hidden or unknown ones are skipped.
   * Cheap to call every frame (classes change only when the set does).
   */
  spotlightAll(controls: readonly string[]): DOMRect[] {
    const els: HTMLElement[] = [];
    if (!this.root.hidden) {
      for (const c of controls) {
        const el = c === "stick" ? this.stickEl : this.buttons[c];
        if (el && !el.hidden && !els.includes(el)) els.push(el);
      }
    }
    for (const old of this.spotEls) if (!els.includes(old)) old.classList.remove("tc-spot");
    for (const el of els) if (!this.spotEls.includes(el)) el.classList.add("tc-spot");
    this.spotEls = els;
    this.root.classList.toggle("tc-spot-stick", els.includes(this.stickEl));
    return els.map((el) => el.getBoundingClientRect());
  }

  dispose(): void {
    this.spotlightAll([]);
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
      reverseConeDeg: T.reverseConeDeg,
      forwardConeDeg: T.forwardConeDeg,
      pedalBlendDeg: T.pedalBlendDeg,
      pedalDeadzone: T.pedalDeadzone,
      pedalCurve: T.pedalCurve,
      liftFull: T.liftFull,
      pedalMin: T.pedalMin,
      pedalDriftSteer: T.pedalDriftSteer,
      autoAccelerate: this.opts.autoAccelerate,
      sensitivity: this.opts.sensitivity,
    };
  }

  private applyOptions(): void {
    const st = this.root.style;
    st.setProperty("--tc-opacity", String(this.opts.opacity));
    st.setProperty("--tc-scale", String(T.buttonScale[this.opts.buttonSize]));
    this.root.classList.toggle("tc-lh", this.opts.leftHanded);
    const pedals = this.opts.scheme === "pedals";
    const separate = pedals && this.opts.pedalDrift === "button";
    this.root.classList.toggle("tc-pedals", pedals);
    this.root.classList.toggle("tc-pd-button", separate);
    this.setControlHidden("pedal", !pedals || this.watchOnly);
    this.setControlHidden("drift", (pedals && !separate) || this.watchOnly);
    const key = `${this.opts.scheme}/${this.opts.pedalDrift}`;
    if (key !== this.legendKey) {
      this.legendKey = key;
      this.coachSteerText.textContent = coachSteerText(this.opts.scheme);
      this.legendEl.replaceChildren();
      for (const [k, text] of coachRows(this.opts.scheme, this.opts.pedalDrift)) {
        const row = document.createElement("div");
        const b = document.createElement("b");
        b.textContent = k;
        row.append(b, document.createTextNode(` ${text}`));
        this.legendEl.appendChild(row);
      }
    }
  }

  /** Shows / hides a scheme-dependent control; hiding one that is held releases it. */
  private setControlHidden(c: TouchControl, hidden: boolean): void {
    const b = this.buttons[c]!;
    if (b.hidden === hidden) return;
    b.hidden = hidden;
    if (hidden) this.releaseControl(c);
  }

  /** The (fixed) stick centre in viewport px. */
  private defaultOrigin(): Vec2 {
    return stickCentre({ width: window.innerWidth, height: window.innerHeight }, this.opts.leftHanded);
  }

  private layout(): void {
    this.placeStick(held(this.assignment, "stick") ? this.thumb : null, false);
  }

  /** Draws the stick at its fixed spot with the knob at the thumb (pinned to the rim beyond it); null = no thumb. */
  private placeStick(thumb: Vec2 | null, tickOnCone: boolean): void {
    const o = this.defaultOrigin();
    if (o.x !== this.origin.x || o.y !== this.origin.y) {
      this.origin = o;
      const tf = `translate(${o.x}px, ${o.y}px)`;
      this.stickEl.style.transform = tf;
      this.zone.style.transform = tf;
      this.root.style.setProperty("--tc-ox", `${o.x}px`);
      this.root.style.setProperty("--tc-oy", `${o.y}px`);
    }
    let kx = 0;
    let ky = 0;
    let rev = false;
    let cone = false;
    if (thumb) {
      const dx = thumb.x - o.x;
      const dy = thumb.y - o.y;
      const d = Math.hypot(dx, dy);
      const k = d > T.stickRadius ? T.stickRadius / d : 1;
      kx = dx * k;
      ky = dy * k;
      if (this.opts.scheme === "joystick") {
        const cfg = this.stickConfig();
        rev = stickToInput(dx, dy, cfg).brake > 0;
        cone = inReverseCone(stickVector(dx, dy, cfg), cfg);
      }
    }
    if (tickOnCone && cone !== this.inCone) this.buzz();
    this.inCone = cone;
    this.knob.style.transform = `translate(${kx}px, ${ky}px)`;
    this.stickEl.classList.toggle("tc-idle", thumb === null);
    this.stickEl.classList.toggle("tc-reverse", rev);
  }

  /** What is under (x, y): a button, the pedal, the stick's grab circle or nothing. */
  private targetAt(x: number, y: number): TouchTarget {
    for (const c of BUTTONS) {
      const b = this.buttons[c]!;
      if (b.hidden) continue;
      const r = b.getBoundingClientRect();
      if (c === "pedal") {
        if (x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4) return c;
        continue;
      }
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (Math.hypot(x - cx, y - cy) <= r.width / 2 + 4) return c;
    }
    if (inGrabCircle(x, y, this.defaultOrigin(), T.stickRadius, T.grabRadius)) return "stick";
    return null;
  }

  /** Steer the stick currently gives (0 without a thumb): what a BRAKE press at speed compares with pedalDriftSteer. */
  private currentSteer(): number {
    if (!held(this.assignment, "stick")) return 0;
    const cfg = this.stickConfig();
    return steerFrom(stickVector(this.thumb.x - this.origin.x, this.thumb.y - this.origin.y, cfg).nx, cfg);
  }

  /** Keeps the pedal state in step with the assignment: decides the press kind when a thumb arrives, follows its height,
   *  clears everything on release, and paints the pill. */
  private syncPedal(): void {
    const id = ownerOf(this.assignment, "pedal");
    let kind: PedalPress | null = null;
    let value = 0;
    if (id !== null) {
      kind = this.pedalKind;
      if (kind === null) {
        const v = this.vehicleSource?.() ?? null;
        kind = pedalPressKind(
          this.currentSteer(),
          v ? v.speedKmh : 0,
          v ? v.driftMinSpeedKmh : Number.POSITIVE_INFINITY,
          this.opts.pedalDrift,
          this.stickConfig(),
        );
      }
      const p = this.pos.get(id);
      if (p) {
        const r = this.buttons.pedal!.getBoundingClientRect();
        value = pedalAmount(p.y, r.top, r.bottom, this.stickConfig());
      } else value = this.pedalValue;
    }
    const kindChanged = kind !== this.pedalKind;
    this.pedalKind = kind;
    this.pedalValue = value;
    const fill = kind === "drift" ? 1 : kind === "brake" ? value : 0;
    const el = this.buttons.pedal!;
    if (Math.abs(fill - this.lastFill) > 0.005) {
      this.lastFill = fill;
      el.style.setProperty("--tc-fill", fill.toFixed(3));
    }
    if (kindChanged) {
      el.classList.toggle("tc-pedal-drift", kind === "drift");
      const label = el.querySelector<HTMLElement>(".tc-label")!;
      label.textContent = kind === "drift" ? "Drift" : (LABELS.pedal ?? "");
    }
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
      this.placeStick(p, false);
    } else if (isReset(c)) {
      this.resetLatch.press();
      this.buzz();
    } else if (c === "pause") {
      this.buzz();
      this.onPause?.();
    } else if (c === "scoreboard") {
      this.buzz();
      this.onScoreboard?.();
    } else if (c === "endRace") {
      this.buzz();
      this.onEndRace?.();
    } else if (c === "specNext" || c === "specPrev") {
      this.buzz();
      this.onSpectate?.(c === "specNext" ? 1 : -1);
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
      this.placeStick(p, true);
      return;
    }
    const before = this.assignment;
    this.assignment = pointerMove(before, e.pointerId, this.targetAt(p.x, p.y));
    if (this.assignment !== before) {
      this.buzz();
      this.refreshVisual();
    } else if (c === "pedal") this.syncPedal();
  }

  private handleUp(e: PointerEvent): void {
    if (!this.assignment.has(e.pointerId)) return;
    const wasStick = this.assignment.get(e.pointerId) === "stick";
    this.assignment = pointerUp(this.assignment, e.pointerId);
    this.pos.delete(e.pointerId);
    if (wasStick) this.placeStick(null, false);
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
    if (stickOwner(this.assignment) === null) this.placeStick(null, false);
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
    this.syncPedal();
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
