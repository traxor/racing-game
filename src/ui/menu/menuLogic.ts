// Pure (DOM-free) menu helpers: time/length formatting, track preview sampling, graphics override
// bookkeeping, spatial focus navigation and gamepad edge/repeat detection. Probed headless by
// src/debug/unitChecks.ts ("unit: menu logic").
import { GRAPHICS_PRESETS } from "../../app/GraphicsConfig";
import type { GraphicsConfig, GraphicsPreset } from "../../app/GraphicsConfig";
import type { UserSettings } from "../../app/AppState";
import type { ControlPoint } from "../../maps/types";
import { TUNING } from "../../config/tuning";
import { TUTORIAL_VERSION } from "../../tutorial/script";
import { CAR_CLASSES, resolveCarSpec } from "../../vehicle/CarClass";
import type { CarClassId, CarSpec } from "../../vehicle/CarClass";
import type { CarTune } from "../../vehicle/carTune";

// ---------------------------------------------------------------- formatting

/** Seconds -> m:ss.mmm (e.g. 83.4567 -> "1:23.457"). Invalid/negative -> "-:--.---". */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "-:--.---";
  const totalMs = Math.round(seconds * 1000);
  const m = Math.floor(totalMs / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${m}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

/** Signed time difference with millisecond precision: 0.42 -> "+0.420", -1.5 -> "-1.500". */
export function formatDelta(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const ms = Math.round(seconds * 1000);
  return `${ms < 0 ? "-" : "+"}${(Math.abs(ms) / 1000).toFixed(3)}`;
}

export function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** Index of the fastest lap (first on ties), or -1 when there are none. */
export function bestLapIndex(lapTimes: readonly number[]): number {
  let best = -1;
  lapTimes.forEach((t, i) => {
    if (best < 0 || t < lapTimes[best]!) best = i;
  });
  return best;
}

export function formatLength(metres: number): string {
  return metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.round(metres / 10) * 10} m`;
}

export const percent = (v: number): string => `${Math.round(v * 100)}%`;

// ---------------------------------------------------------------- track sampling

/** Closed centripetal-ish (uniform) Catmull-Rom through the control points, `per` samples per span. */
export function sampleLoop(points: readonly ControlPoint[], per = 8): { x: number; y: number; z: number }[] {
  const n = points.length;
  const out: { x: number; y: number; z: number }[] = [];
  if (n < 3) return points.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  const cr = (a: number, b: number, c: number, d: number, t: number): number =>
    0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n]!,
      p1 = points[i]!,
      p2 = points[(i + 1) % n]!,
      p3 = points[(i + 2) % n]!;
    for (let k = 0; k < per; k++) {
      const t = k / per;
      out.push({
        x: cr(p0.x, p1.x, p2.x, p3.x, t),
        y: cr(p0.y, p1.y, p2.y, p3.y, t),
        z: cr(p0.z, p1.z, p2.z, p3.z, t),
      });
    }
  }
  return out;
}

/** Approximate lap length in metres from the control polyline (smoothed, 3D). */
export function trackLength(points: readonly ControlPoint[]): number {
  const s = sampleLoop(points, 8);
  let len = 0;
  for (let i = 0; i < s.length; i++) {
    const a = s[i]!,
      b = s[(i + 1) % s.length]!;
    len += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return len;
}

/** Elevation range of the control points. */
export function elevationRange(points: readonly ControlPoint[]): { min: number; max: number } {
  let min = Infinity,
    max = -Infinity;
  for (const p of points) {
    min = Math.min(min, p.y);
    max = Math.max(max, p.y);
  }
  return { min, max };
}

/** Elevation 0..1 -> colour (low = teal/blue, high = amber/red). */
export function elevationColor(t: number): string {
  const c = Math.max(0, Math.min(1, t));
  return `hsl(${Math.round(200 - c * 175)} 85% ${Math.round(52 + c * 6)}%)`;
}

// ---------------------------------------------------------------- graphics overrides

type OverrideKey = keyof UserSettings["graphicsOverrides"];

/** Sets one override; a value equal to the preset's is dropped (not an override). Returns a new object. */
export function withOverride<K extends OverrideKey>(
  preset: GraphicsPreset,
  overrides: UserSettings["graphicsOverrides"],
  key: K,
  value: GraphicsConfig[K],
  quirk: Partial<GraphicsConfig> = {},
): UserSettings["graphicsOverrides"] {
  const next = { ...overrides } as Record<string, unknown>;
  // an override equal to the base (preset, then the GPU quirk) is no override; one that differs from a quirk is kept
  // even when it equals the preset: the user's explicit choice beats the quirk
  const same = isSame(quirk[key] ?? GRAPHICS_PRESETS[preset][key], value);
  if (same) delete next[key];
  else next[key] = value;
  return next as UserSettings["graphicsOverrides"];
}

function isSame(a: unknown, b: unknown): boolean {
  return typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-6 : a === b;
}

/** True when any stored override actually differs from the preset. */
export function isCustom(settings: Pick<UserSettings, "graphicsPreset" | "graphicsOverrides">): boolean {
  const base = GRAPHICS_PRESETS[settings.graphicsPreset] as unknown as Record<string, unknown>;
  return Object.entries(settings.graphicsOverrides).some(([k, v]) => !isSame(base[k], v));
}

/** Preset merged with overrides (what the controls display). */
export function effectiveGraphics(
  settings: Pick<UserSettings, "graphicsPreset" | "graphicsOverrides">,
  quirk: Partial<GraphicsConfig> = {},
): GraphicsConfig {
  return { ...GRAPHICS_PRESETS[settings.graphicsPreset], ...quirk, ...settings.graphicsOverrides };
}

// ---------------------------------------------------------------- spatial focus navigation

export type Dir = "up" | "down" | "left" | "right";
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Index of the best focus target from `current` in direction `dir`, or -1 when nothing lies that
 * way. Candidates must be mostly in the direction (centre beyond the current's centre); the score
 * is distance along the axis plus twice the cross-axis offset, so aligned neighbours win.
 * With `current < 0` returns the top-left-most item.
 */
export function moveFocus(boxes: readonly Box[], current: number, dir: Dir): number {
  if (boxes.length === 0) return -1;
  const cx = (b: Box): number => b.left + b.width / 2;
  const cy = (b: Box): number => b.top + b.height / 2;
  if (current < 0 || current >= boxes.length) {
    let best = 0;
    boxes.forEach((b, i) => {
      const o = boxes[best]!;
      if (b.top < o.top - 1 || (Math.abs(b.top - o.top) <= 1 && b.left < o.left)) best = i;
    });
    return best;
  }
  const from = boxes[current]!;
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === current) return;
    const dx = cx(b) - cx(from);
    const dy = cy(b) - cy(from);
    const along = dir === "right" ? dx : dir === "left" ? -dx : dir === "down" ? dy : -dy;
    const across = dir === "left" || dir === "right" ? Math.abs(dy) : Math.abs(dx);
    if (along <= 1) return;
    // reject things that are more sideways than forward
    if (across > along * 2 + Math.max(from.width, from.height)) return;
    const score = along + across * 2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

// ---------------------------------------------------------------- gamepad -> menu actions

/** LB / RB (`prev` / `next`) page the track rail or the car class; View (`view`) focuses the lobby chat. */
export type PadAction = Dir | "confirm" | "back" | "prev" | "next" | "view";
export interface PadSnapshot {
  /** Pressed state per standard-mapping button index. */
  buttons: readonly boolean[];
  axes: readonly number[];
}

const PAD = { A: 0, B: 1, LB: 4, RB: 5, VIEW: 8, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 } as const;

/** Edge/auto-repeat detector turning gamepad snapshots into menu actions. Stateful, DOM-free. */
export class PadNav {
  private held = new Map<string, number>(); // action -> time of next repeat
  private blocked = false;
  constructor(
    private readonly initialDelayMs = 380,
    private readonly repeatMs = 120,
    private readonly stick = 0.55,
  ) {}

  reset(): void {
    this.held.clear();
  }

  /** Ignore everything until all inputs have been released once (e.g. a menu just opened under a held button). */
  blockUntilRelease(): void {
    this.blocked = true;
    this.held.clear();
  }

  update(pad: PadSnapshot | null, nowMs: number): PadAction[] {
    const active = new Set<PadAction>();
    if (pad) {
      const b = pad.buttons;
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      if (b[PAD.UP] || ay < -this.stick) active.add("up");
      if (b[PAD.DOWN] || ay > this.stick) active.add("down");
      if (b[PAD.LEFT] || ax < -this.stick) active.add("left");
      if (b[PAD.RIGHT] || ax > this.stick) active.add("right");
      if (b[PAD.A]) active.add("confirm");
      if (b[PAD.B]) active.add("back");
      if (b[PAD.LB]) active.add("prev");
      if (b[PAD.RB]) active.add("next");
      if (b[PAD.VIEW]) active.add("view");
    }
    if (this.blocked) {
      if (active.size === 0) this.blocked = false;
      return [];
    }
    const out: PadAction[] = [];
    for (const a of active) {
      const next = this.held.get(a);
      if (next === undefined) {
        out.push(a);
        // confirm/back never auto-repeat
        this.held.set(a, a === "confirm" || a === "back" || a === "view" ? Infinity : nowMs + this.initialDelayMs);
      } else if (nowMs >= next) {
        out.push(a);
        this.held.set(a, nowMs + this.repeatMs);
      }
    }
    for (const k of [...this.held.keys()]) if (!active.has(k as PadAction)) this.held.delete(k);
    return out;
  }
}

// ---------------------------------------------------------------- garage: car stats

/** The five bars of the garage stat panel. */
export const STAT_KEYS = ["topSpeed", "acceleration", "handling", "offRoad", "durability"] as const;
export type StatKey = (typeof STAT_KEYS)[number];

export interface CarStats {
  /** Raw numbers, derived from the spec. */
  raw: {
    /** km/h: spec.maxSpeedKmh */
    topSpeedKmh: number;
    /** s: the measured 0-100 km/h time (`TUNING.ai.classZeroTo100S`); 28 / (engineForce / mass) for a spec of no class */
    zeroTo100: number;
    /** km/h off the asphalt: offRoad.maxSpeedKmh */
    offRoadKmh: number;
    /** m/s^2: the measured skidpad lateral acceleration (`TUNING.ai.classGrip`); the tyre mu mean for a spec of no class */
    lateralMs2: number;
    /** km/h on grass/dirt: offRoad.maxSpeedKmh x offRoad.gripFactor */
    offRoadScore: number;
    /** hp: damage.maxHealth / damage.armor */
    effectiveHp: number;
    /** ceil(effectiveHp / missile damage) */
    missilesToWreck: number;
  };
  /** 0.2 (worst class) .. 1 (best class), normalised across CAR_CLASSES. */
  rating: Record<StatKey, number>;
}

/** Standard gravity: the cornering figure is shown in g. */
const G = 9.81;
/** The worst class of a stat still gets a visible bar. */
const RATING_FLOOR = 0.2;

/** The value each bar ranks (higher = better) and its raw numbers. */
function rawStats(spec: CarSpec): { raw: CarStats["raw"]; score: Record<StatKey, number> } {
  const effectiveHp = spec.damage.maxHealth / spec.damage.armor;
  const measuredLat = (TUNING.ai.classGrip as Partial<Record<string, number>>)[spec.classId];
  // the measured tables are per class at stock: a tuned spec scales them by what the tune changed (grip, engine force)
  const stock = spec.tune ? resolveCarSpec(spec.classId) : spec;
  const gripScale = (spec.frontMu + spec.rearMu) / (stock.frontMu + stock.rearMu) || 1;
  const engineScale = spec.engineForce / stock.engineForce || 1;
  const lateralMs2 = measuredLat !== undefined ? measuredLat * gripScale : ((spec.frontMu + spec.rearMu) / 2) * G;
  const measuredZero = (TUNING.ai.classZeroTo100S as Partial<Record<string, number>>)[spec.classId];
  const zeroTo100 = measuredZero !== undefined ? measuredZero / engineScale : 28 / (spec.engineForce / spec.mass);
  const raw: CarStats["raw"] = {
    topSpeedKmh: spec.maxSpeedKmh,
    zeroTo100,
    offRoadKmh: spec.offRoad.maxSpeedKmh,
    lateralMs2,
    offRoadScore: spec.offRoad.maxSpeedKmh * spec.offRoad.gripFactor,
    effectiveHp,
    missilesToWreck: Math.ceil(effectiveHp / TUNING.damage.missileDamage),
  };
  return {
    raw,
    score: {
      topSpeed: spec.maxSpeedKmh,
      acceleration: 1 / zeroTo100,
      handling: lateralMs2,
      offRoad: raw.offRoadScore,
      durability: effectiveHp,
    },
  };
}

/** Stats of one car spec: raw values plus 0.2..1 ratings relative to the best and worst of CAR_CLASSES. */
export function carStats(spec: CarSpec): CarStats {
  const own = rawStats(spec);
  const all = CAR_CLASSES.map((id) => rawStats(resolveCarSpec(id)).score);
  const rating = {} as Record<StatKey, number>;
  for (const k of STAT_KEYS) {
    const lo = Math.min(own.score[k], ...all.map((a) => a[k]));
    const hi = Math.max(own.score[k], ...all.map((a) => a[k]));
    rating[k] = hi > lo ? RATING_FLOOR + (1 - RATING_FLOOR) * ((own.score[k] - lo) / (hi - lo)) : 1;
  }
  return { raw: own.raw, rating };
}

export const carClassStats = (id: CarClassId, tune?: CarTune | null): CarStats =>
  carStats(resolveCarSpec(id, undefined, tune));

/** Display data of the garage list. */
export const CAR_CLASS_INFO: Record<CarClassId, { name: string; tagline: string; perk: string }> = {
  striker: { name: "Striker", tagline: "All-rounder", perk: "+20% Boost fuel" },
  bulwark: { name: "Bulwark", tagline: "Heavy brawler", perk: "Rear guard shield takes 80 damage" },
  wasp: { name: "Wasp", tagline: "Light & agile", perk: "+1 Flares, +1 Smoke burst" },
  lance: { name: "Lance", tagline: "Fast & fragile", perk: "3 s spawn protection" },
  hauler: { name: "Hauler", tagline: "Pickup brawler", perk: "+1 charge on Oil, Spikes, Mine, Barrier" },
  torque: { name: "Torque", tagline: "Muscle & drift", perk: "Speed push on a clean drift exit" },
  interceptor: { name: "Interceptor", tagline: "The hunter", perk: "Takedown: +25 health per wreck" },
  courier: { name: "Courier", tagline: "Armoured van", perk: "+30% Gatling rounds, 7 Hornets" },
};

// ---------------------------------------------------------------- tutorial completion screen

export type ChapterMark = "done" | "partial";

/** The completion screen's mark per chapter: a tick when every step of the chapter is in `completed`, else a dot (some
 *  steps were passed anyway or skipped). `steps` is the script (chapter + id per step). */
export function chapterMarks(
  steps: readonly { id: string; chapter: number }[],
  completed: readonly string[],
): Map<number, ChapterMark> {
  const done = new Set(completed);
  const marks = new Map<number, ChapterMark>();
  for (const s of steps) {
    const prev = marks.get(s.chapter) ?? "done";
    marks.set(s.chapter, prev === "done" && done.has(s.id) ? "done" : "partial");
  }
  return marks;
}

/**
 * The main menu's one-time "New items" card (a tutorial update since the player last did or dismissed it): only for a
 * player who finished or skipped the tutorial at some point (a new player gets the whole tutorial from the Single Player
 * card instead) and has not seen the current tutorial version.
 */
export function newItemsDue(tutorialDone: boolean, seenVersion: number, currentVersion = TUTORIAL_VERSION): boolean {
  return tutorialDone && seenVersion < currentVersion;
}

/** What each tutorial version added, for the "New items" card (every version above 1 up to `TUTORIAL_VERSION`). */
export const NEW_ITEM_NAMES: Readonly<Record<number, readonly string[]>> = {
  2: ["Grapple", "Chain shot", "Smoke"],
  3: ["Skyhammer"],
  4: ["World hazards"],
};

/** The items the card lists for a player who has seen `seenVersion`: those added since, as "A, B and C". */
export function newItemNames(seenVersion: number, currentVersion = TUTORIAL_VERSION): string {
  const names: string[] = [];
  for (let v = Math.max(seenVersion, 1) + 1; v <= currentVersion; v++) names.push(...(NEW_ITEM_NAMES[v] ?? []));
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The tutorial version the Settings "New items" button replays from: the seen one, or (up to date) all of them. */
export function newItemsSince(seenVersion: number, currentVersion = TUTORIAL_VERSION): number {
  return seenVersion < currentVersion ? seenVersion : 1;
}

/** What the scroll hints of a list show: cards wholly or partly out of view above / below (pure; `unit:` garage). */
export function listScrollHints(
  scrollTop: number,
  viewHeight: number,
  cards: readonly { top: number; bottom: number }[],
): { above: number; below: number } {
  const SLACK = 4; // px: a card cut by less than this counts as shown
  const viewBottom = scrollTop + viewHeight;
  let above = 0;
  let below = 0;
  for (const c of cards) {
    if (c.top < scrollTop - SLACK) above++;
    else if (c.bottom > viewBottom + SLACK) below++;
  }
  return { above, below };
}
