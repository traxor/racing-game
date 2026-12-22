// DamageDiagram: top-down car (Babylon GUI, one canvas-drawn control) showing per-part damage (Damage.ts DAMAGE_PARTS).
// Part colour: 0 neutral, then yellow -> orange (50) -> red (100); a destroyed part (100) blinks at 2 Hz, a part that
// just took damage pulses brighter for PULSE_MS, and a wreck turns the whole diagram red. The control only redraws when a drawn colour / visibility key changes.
import { Control } from "@babylonjs/gui/2D/controls/control";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { DAMAGE_PARTS, PART_MAX } from "../../vehicle/Damage";
import { shieldCss } from "./slotView";
import { INK, softShadow } from "./strikeDraw";

/** The car drawing's size in GUI px; it is drawn on an 80 x 134 box. */
export const DIAGRAM_WIDTH = 64;
export const DIAGRAM_HEIGHT = 106;
const BOX_H = 134;

const PULSE_MS = 400;
const PULSE_STEPS = 6; // pulse fade quantised: 400 ms / 6 = 15 redraws a second at most
const BLINK_HZ = 2;
/** Undamaged: white wheels, see-through body parts. */
const NEUTRAL = "rgba(255,255,255,0.38)";
const WHEEL_NEUTRAL = "#ffffff";
const YELLOW: readonly number[] = [255, 210, 58];
const ORANGE: readonly number[] = [255, 138, 30];
const RED: readonly number[] = [255, 59, 48];

const OUTLINE = "#ffffff";
const OUTLINE_WRECK = "rgba(255,59,48,0.95)";

type Ctx = CanvasRenderingContext2D;

const BODY = "M22 14Q40 4 58 14L62 50V112Q58 128 40 128Q22 128 18 112V50Z";
const NOSE = "M25 17Q40 9 55 17L56 27Q40 21 24 27Z";
const HOOD = "M30 31H50V44Q40 40 30 44Z";
const GLASS = "M26 52Q40 45 54 52L51 64H29Z";
const TAIL = "M23 106H57Q55 122 40 122Q25 122 23 106Z";
/** Top left corners of the wheels (fl, fr, rl, rr), 12 x 28. */
const WHEELS: readonly (readonly [number, number])[] = [
  [3, 22],
  [65, 22],
  [3, 88],
  [65, 88],
];

const FRONT = 4;
const REAR = 5;
const ENGINE = 6;

function lerpRgb(a: readonly number[], b: readonly number[], t: number): number[] {
  return [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t, a[2]! + (b[2]! - a[2]!) * t];
}

/** Base colour of a part at `pct` damage (0..100) as [r, g, b]; null when undamaged. */
function damageRgb(pct: number): number[] | null {
  if (pct <= 0) return null;
  const f = Math.min(pct / PART_MAX, 1);
  return f < 0.5 ? lerpRgb(YELLOW, ORANGE, f / 0.5) : lerpRgb(ORANGE, RED, (f - 0.5) / 0.5);
}

function cssRgb(c: readonly number[], alpha: number): string {
  return `rgba(${Math.round(c[0]!)},${Math.round(c[1]!)},${Math.round(c[2]!)},${alpha})`;
}

/** Everything the canvas control draws; set by DamageDiagram.update(). */
interface DiagramState {
  fills: string[];
  wrecked: boolean;
  engineDead: boolean;
  shieldFront: string | null;
  shieldRear: string | null;
  /** Repair kit flash, 0..1 (green wash over the body). */
  repairGlow: number;
}

class DiagramCanvas extends Control {
  state: DiagramState = {
    fills: DAMAGE_PARTS.map((_, i) => (i < FRONT ? WHEEL_NEUTRAL : NEUTRAL)),
    wrecked: false,
    engineDead: false,
    shieldFront: null,
    shieldRear: null,
    repairGlow: 0,
  };

  constructor() {
    super("damageDiagram");
    this.width = `${DIAGRAM_WIDTH}px`;
    this.height = `${DIAGRAM_HEIGHT}px`;
    this.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    this.isHitTestVisible = false;
  }

  protected override _getTypeName(): string {
    return "DamageDiagramCanvas";
  }

  redraw(): void {
    this._markAsDirty();
  }

  /** The outline shapes, built at the first draw (Path2D is browser only). */
  private paths: { body: Path2D; nose: Path2D; hood: Path2D; glass: Path2D; tail: Path2D } | null = null;

  override _draw(ctx: unknown): void {
    const c = ctx as Ctx;
    const m = this._currentMeasure;
    const s = m.height / BOX_H;
    const st = this.state;
    const p = (this.paths ??= {
      body: new Path2D(BODY),
      nose: new Path2D(NOSE),
      hood: new Path2D(HOOD),
      glass: new Path2D(GLASS),
      tail: new Path2D(TAIL),
    });
    c.save();
    c.translate(m.left, m.top);
    c.scale(s, s);
    c.lineJoin = "round";
    c.lineCap = "round";
    // the body, with the soft shadow that keeps the white outline readable on snow
    c.save();
    softShadow(c);
    c.fillStyle = "rgba(13,15,19,0.6)";
    c.fill(p.body);
    c.restore();
    c.strokeStyle = st.wrecked ? OUTLINE_WRECK : OUTLINE;
    c.lineWidth = 3.5;
    c.stroke(p.body);
    c.fillStyle = NEUTRAL;
    c.fill(p.glass);
    c.fillStyle = st.fills[FRONT]!;
    c.fill(p.nose);
    c.fillStyle = st.fills[ENGINE]!;
    c.fill(p.hood);
    c.fillStyle = st.fills[REAR]!;
    c.fill(p.tail);
    WHEELS.forEach(([x, y], i) => {
      c.beginPath();
      c.rect(x, y, 12, 28);
      c.fillStyle = st.fills[i]!;
      c.fill();
      c.strokeStyle = INK;
      c.lineWidth = 1.5;
      c.stroke();
    });
    if (st.engineDead) {
      // a crack across the hood
      c.strokeStyle = "#ffffff";
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(31, 32);
      c.lineTo(38, 36);
      c.lineTo(36, 39);
      c.lineTo(47, 43);
      c.stroke();
    }
    if (st.shieldFront) this.drawShield(c, st.shieldFront, 12, 4, -4);
    if (st.shieldRear) this.drawShield(c, st.shieldRear, 124, 131, 136);
    if (st.repairGlow > 0) {
      c.fillStyle = `rgba(70,255,120,${(0.42 * st.repairGlow).toFixed(2)})`;
      c.fill(p.body);
      c.strokeStyle = `rgba(120,255,160,${(0.4 + 0.6 * st.repairGlow).toFixed(2)})`;
      c.lineWidth = 4;
      c.stroke(p.body);
    }
    c.restore();
  }

  /** Shield arc round the nose or the tail: from the side at `y0` through the middle. */
  private drawShield(c: Ctx, css: string, y0: number, y1: number, y2: number): void {
    c.strokeStyle = css;
    c.lineWidth = 4;
    c.beginPath();
    c.moveTo(14, y0);
    c.bezierCurveTo(20, y1, 30, (y1 + y2) / 2, 40, (y1 + y2) / 2);
    c.bezierCurveTo(50, (y1 + y2) / 2, 60, y1, 66, y0);
    c.stroke();
  }
}

export class DamageDiagram {
  readonly root: Rectangle;
  private readonly canvas = new DiagramCanvas();
  private readonly last: number[] = DAMAGE_PARTS.map(() => 0);
  private readonly pulseUntil: number[] = DAMAGE_PARTS.map(() => 0);
  private shieldFront: string | null = null;
  private shieldRear: string | null = null;
  private shieldsDirty = false;
  private readonly cur = new Float32Array(DAMAGE_PARTS.length * 3 + 2);
  private readonly shown = new Float32Array(DAMAGE_PARTS.length * 3 + 2).fill(NaN);
  private repairUntil = 0;
  private repairMs = 1;

  /** A repair kit was taken: the diagram flashes green for `ms` (wall-clock, UI feedback). */
  flashRepair(now: number, ms: number): void {
    this.repairUntil = now + ms;
    this.repairMs = ms;
  }

  constructor() {
    const root = new Rectangle();
    root.width = `${DIAGRAM_WIDTH}px`;
    root.height = `${DIAGRAM_HEIGHT}px`;
    root.thickness = 0;
    root.isHitTestVisible = false;
    this.root = root;
    root.addControl(this.canvas);
  }

  /** `front` / `rear`: shield hit points as a fraction of full, or null when no shield is mounted there. */
  setShields(front: number | null, rear: number | null): void {
    const f = front === null ? null : shieldCss(front);
    const r = rear === null ? null : shieldCss(rear);
    if (f !== this.shieldFront || r !== this.shieldRear) {
      this.shieldFront = f;
      this.shieldRear = r;
      this.shieldsDirty = true;
    }
  }

  /** `damage` is Car.damage (0..100 per part); `now` is wall-clock ms (blink and pulse are UI feedback, not sim).
   *  Change detection is on quantised numbers in reused arrays; strings are built only when something changed. */
  update(damage: readonly number[], wrecked: boolean, now: number): void {
    const blinkOn = Math.floor((now / 1000) * BLINK_HZ * 2) % 2 === 0;
    const n = DAMAGE_PARTS.length;
    const cur = this.cur;
    for (let i = 0; i < n; i++) {
      const pct = damage[i] ?? 0;
      if (pct > this.last[i]! + 0.5) this.pulseUntil[i] = now + PULSE_MS;
      this.last[i] = pct;
      const left = this.pulseUntil[i]! - now;
      // pulse in PULSE_STEPS steps (about 15 redraws a second at most), blink only matters at full damage
      const pulse = left > 0 ? Math.ceil(Math.min(1, left / PULSE_MS) * PULSE_STEPS) : 0;
      cur[i * 3] = Math.round(pct * 2) / 2;
      cur[i * 3 + 1] = pulse;
      cur[i * 3 + 2] = pulse === 0 && !wrecked && pct >= PART_MAX && !blinkOn ? 1 : 0;
    }
    const engineDead = (damage[ENGINE] ?? 0) >= PART_MAX;
    const repairGlow = Math.round(Math.max(0, Math.min(1, (this.repairUntil - now) / this.repairMs)) * 10) / 10;
    cur[n * 3] = (wrecked ? 1 : 0) + (engineDead ? 2 : 0);
    cur[n * 3 + 1] = repairGlow;
    let changed = this.shieldsDirty;
    for (let i = 0; i < cur.length && !changed; i++) if (cur[i] !== this.shown[i]) changed = true;
    if (!changed) return;
    this.shown.set(cur);
    this.shieldsDirty = false;
    const fills: string[] = [];
    for (let i = 0; i < n; i++) {
      const pct = cur[i * 3]!;
      let css = i < FRONT ? WHEEL_NEUTRAL : NEUTRAL;
      const rgb = wrecked ? RED : damageRgb(pct);
      if (rgb) {
        let alpha = 0.92;
        let c = rgb;
        const pulse = cur[i * 3 + 1]!;
        if (pulse > 0) c = lerpRgb(rgb, [255, 255, 255], 0.65 * (pulse / PULSE_STEPS));
        else if (cur[i * 3 + 2] === 1) alpha = 0.3;
        css = cssRgb(c, alpha);
      }
      fills.push(css);
    }
    this.canvas.state = {
      fills,
      wrecked,
      engineDead,
      shieldFront: this.shieldFront,
      shieldRear: this.shieldRear,
      repairGlow,
    };
    this.canvas.redraw();
  }
}
