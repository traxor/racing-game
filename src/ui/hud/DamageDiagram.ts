// DamageDiagram: top-down car (Babylon GUI, one canvas-drawn control) showing per-part damage (Damage.ts DAMAGE_PARTS).
// Part colour: 0 neutral, then yellow -> orange (50) -> red (100); a destroyed part (100) blinks at 2 Hz, a part that
// just took damage pulses brighter for PULSE_MS, and a wreck turns the whole diagram red. The control only redraws when a drawn colour / visibility key changes.
import { Control } from "@babylonjs/gui/2D/controls/control";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { DAMAGE_PARTS, PART_MAX } from "../../vehicle/Damage";

/** The car drawing's size in GUI px. */
export const DIAGRAM_WIDTH = 100;
export const DIAGRAM_HEIGHT = 176;

const PULSE_MS = 400;
const PULSE_STEPS = 6; // pulse fade quantised: 400 ms / 6 = 15 redraws a second at most
const BLINK_HZ = 2;
const NEUTRAL = "rgba(255,255,255,0.22)";
const ENGINE_NEUTRAL = "rgba(255,255,255,0.4)";
const YELLOW: readonly number[] = [255, 210, 58];
const ORANGE: readonly number[] = [255, 138, 30];
const RED: readonly number[] = [255, 59, 48];

const CX = 50; // car centre line, car-local x
const OY = 3; // car-local y offset inside the control
const OUTLINE = "rgba(255,255,255,0.5)";
const OUTLINE_WRECK = "rgba(255,59,48,0.9)";

type Ctx = CanvasRenderingContext2D;
type Node = readonly [number, number];
/** One half-outline segment: control points c1, c2 and end node, as offsets from the centre line (right side). */
type Seg = readonly [c1: Node, c2: Node, end: Node];

/** Right half of the body silhouette from the nose tip to the tail centre, as bezier segments (dx, y). */
const BODY_START: Node = [0, 10];
const BODY_SEGS: readonly Seg[] = [
  [
    [12, 9],
    [21, 12],
    [24, 19],
  ], // nose corner
  [
    [26, 25],
    [27, 31],
    [27, 38],
  ], // front fender
  [
    [27, 43],
    [30, 46],
    [30, 52],
  ], // front arch bulge
  [
    [30, 58],
    [30, 62],
    [29, 66],
  ],
  [
    [28, 73],
    [26, 78],
    [25, 84],
  ], // door waist
  [
    [25, 89],
    [25, 94],
    [25, 100],
  ],
  [
    [25, 106],
    [30, 107],
    [30, 114],
  ], // rear haunch
  [
    [31, 122],
    [31, 130],
    [30, 138],
  ],
  [
    [30, 148],
    [28, 155],
    [23, 159],
  ], // tail corner
  [
    [17, 163],
    [8, 164.5],
    [0, 164],
  ], // tail
];

/** Wheel rects {dx0, dx1, y0, y1} for fl, fr, rl, rr: mirrored in dx for the right side (tucked under the arches). */
const WHEEL_Y: readonly (readonly [number, number])[] = [
  [30, 60],
  [30, 60],
  [108, 142],
  [108, 142],
];
const FRONT_WHEEL_DX: Node = [27, 42];
const REAR_WHEEL_DX: Node = [28, 44];

const RL = 2;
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

/** Outline colour of a bumper shield at `frac` of its hit points: cyan, yellow below half, red below a quarter. */
export function shieldCss(frac: number): string {
  const f = Math.max(0, Math.min(1, frac));
  const c = f > 0.5 ? [90, 208, 255] : f > 0.25 ? [255, 210, 58] : [255, 59, 48];
  return `rgba(${c[0]},${c[1]},${c[2]},0.95)`;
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
    fills: DAMAGE_PARTS.map((_, i) => (i === ENGINE ? ENGINE_NEUTRAL : NEUTRAL)),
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

  override _draw(ctx: unknown): void {
    const c = ctx as Ctx;
    const m = this._currentMeasure;
    const s = m.height / DIAGRAM_HEIGHT;
    const st = this.state;
    c.save();
    c.translate(m.left, m.top + OY * s);
    c.scale(s, s);
    c.translate(CX, 0);
    c.lineJoin = "round";
    c.lineCap = "round";
    const line = st.wrecked ? OUTLINE_WRECK : OUTLINE;

    this.drawWheels(c, st);
    this.drawMirrors(c, line);
    this.drawBody(c, line);
    this.drawTrunk(c);
    this.drawEngine(c, st);
    this.drawHood(c);
    this.drawGlass(c);
    this.bodyPath(c);
    c.strokeStyle = line;
    c.lineWidth = 1.8;
    c.stroke();
    this.drawBumpers(c, st);
    if (st.shieldFront) this.drawShield(c, st.shieldFront, true);
    if (st.shieldRear) this.drawShield(c, st.shieldRear, false);
    if (st.engineDead) this.drawSmoke(c);
    if (st.repairGlow > 0) {
      this.bodyPath(c);
      c.fillStyle = `rgba(70,255,120,${(0.42 * st.repairGlow).toFixed(2)})`;
      c.fill();
      c.strokeStyle = `rgba(120,255,160,${(0.4 + 0.6 * st.repairGlow).toFixed(2)})`;
      c.lineWidth = 3;
      c.stroke();
    }
    c.restore();
  }

  /** Closed silhouette path (mirror of the right half). */
  private bodyPath(c: Ctx): void {
    c.beginPath();
    c.moveTo(BODY_START[0], BODY_START[1]);
    for (const [c1, c2, e] of BODY_SEGS) c.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], e[0], e[1]);
    for (let i = BODY_SEGS.length - 1; i >= 0; i--) {
      const [c1, c2] = BODY_SEGS[i]!;
      const start = i === 0 ? BODY_START : BODY_SEGS[i - 1]![2];
      c.bezierCurveTo(-c2[0], c2[1], -c1[0], c1[1], -start[0], start[1]);
    }
    c.closePath();
  }

  private drawBody(c: Ctx, line: string): void {
    this.bodyPath(c);
    const g = c.createLinearGradient(-30, 0, 30, 0);
    g.addColorStop(0, "rgba(34,42,56,0.86)");
    g.addColorStop(0.5, "rgba(18,23,32,0.86)");
    g.addColorStop(1, "rgba(34,42,56,0.86)");
    c.fillStyle = g;
    c.fill();
    // door shut lines
    c.strokeStyle = line === OUTLINE ? "rgba(255,255,255,0.14)" : "rgba(255,59,48,0.3)";
    c.lineWidth = 1;
    c.beginPath();
    for (const sx of [-1, 1]) {
      c.moveTo(sx * 23, 84);
      c.lineTo(sx * 23, 100);
    }
    c.stroke();
  }

  private drawMirrors(c: Ctx, line: string): void {
    c.fillStyle = "rgba(24,30,42,0.95)";
    c.strokeStyle = line;
    c.lineWidth = 1.3;
    for (const sx of [-1, 1]) {
      c.beginPath();
      c.moveTo(sx * 25, 68);
      c.quadraticCurveTo(sx * 31, 64.5, sx * 37, 66.5);
      c.quadraticCurveTo(sx * 38.5, 70, sx * 35, 72.5);
      c.quadraticCurveTo(sx * 30, 73.5, sx * 25, 72);
      c.closePath();
      c.fill();
      c.stroke();
    }
  }

  private drawWheels(c: Ctx, st: DiagramState): void {
    for (let i = 0; i < 4; i++) {
      const left = i % 2 === 0;
      const [d0, d1] = i < RL ? FRONT_WHEEL_DX : REAR_WHEEL_DX;
      const [y0, y1] = WHEEL_Y[i]!;
      const x0 = left ? -d1 : d0;
      const w = d1 - d0;
      const h = y1 - y0;
      rr(c, x0, y0, w, h, 4);
      c.fillStyle = st.fills[i]!;
      c.fill();
      // tread lines
      c.strokeStyle = "rgba(0,0,0,0.55)";
      c.lineWidth = 1;
      c.beginPath();
      const n = i < RL ? 5 : 6;
      for (let k = 1; k <= n; k++) {
        const y = y0 + (h * k) / (n + 1);
        c.moveTo(x0 + 1.5, y);
        c.lineTo(x0 + w - 1.5, y);
      }
      c.stroke();
      // rim stripe
      c.strokeStyle = "rgba(255,255,255,0.6)";
      c.lineWidth = 1.6;
      const sx = left ? x0 + w * 0.3 : x0 + w * 0.7;
      c.beginPath();
      c.moveTo(sx, y0 + h * 0.2);
      c.lineTo(sx, y0 + h * 0.8);
      c.stroke();
      rr(c, x0, y0, w, h, 4);
      c.strokeStyle = "rgba(255,255,255,0.55)";
      c.lineWidth = 1.4;
      c.stroke();
    }
  }

  /** Trunk lid and exhaust-side detail (rear deck). */
  private drawTrunk(c: Ctx): void {
    rr(c, -17, 124, 34, 26, 7);
    c.strokeStyle = "rgba(255,255,255,0.2)";
    c.lineWidth = 1;
    c.stroke();
  }

  private drawEngine(c: Ctx, st: DiagramState): void {
    const fill = st.fills[ENGINE]!;
    const dark = "rgba(0,0,0,0.6)";
    const light = "rgba(255,255,255,0.65)";
    // belt from the pulley to the block
    c.strokeStyle = dark;
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(0, 33);
    c.lineTo(0, 37);
    c.stroke();
    // block
    rr(c, -12, 36, 24, 24, 4);
    c.fillStyle = fill;
    c.fill();
    c.strokeStyle = light;
    c.lineWidth = 1.4;
    c.stroke();
    // four cylinder heads (valve cover ribs)
    for (let k = 0; k < 4; k++) {
      const y = 38.2 + k * 5.4;
      rr(c, -9, y, 10, 4.4, 1.4);
      c.fillStyle = fill;
      c.fill();
      c.strokeStyle = dark;
      c.lineWidth = 1;
      c.stroke();
      c.strokeStyle = "rgba(255,255,255,0.45)";
      c.beginPath();
      c.moveTo(-8, y + 0.9);
      c.lineTo(0, y + 0.9);
      c.stroke();
      // spark plug dot
      c.fillStyle = dark;
      c.beginPath();
      c.arc(-4, y + 2.2, 0.9, 0, Math.PI * 2);
      c.fill();
    }
    // intake manifold ribs below the air filter
    c.strokeStyle = dark;
    c.lineWidth = 1.4;
    c.beginPath();
    for (let k = 0; k < 3; k++) {
      c.moveTo(3.5, 51.5 + k * 2.6);
      c.lineTo(10, 51.5 + k * 2.6);
    }
    c.stroke();
    // air filter: ring over the intake
    c.beginPath();
    c.arc(7, 43.5, 4.3, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
    c.strokeStyle = light;
    c.lineWidth = 1.3;
    c.stroke();
    c.beginPath();
    c.arc(7, 43.5, 2, 0, Math.PI * 2);
    c.strokeStyle = dark;
    c.lineWidth = 1.1;
    c.stroke();
    // fan / pulley at the front
    c.beginPath();
    c.arc(0, 30.5, 3.9, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
    c.strokeStyle = light;
    c.lineWidth = 1.3;
    c.stroke();
    c.strokeStyle = dark;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(-2.4, 30.5);
    c.lineTo(2.4, 30.5);
    c.moveTo(0, 28.1);
    c.lineTo(0, 32.9);
    c.stroke();
    if (st.engineDead) {
      // crack across the block
      c.strokeStyle = "rgba(255,255,255,0.9)";
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(-11, 40);
      c.lineTo(-5, 46);
      c.lineTo(-8, 50);
      c.lineTo(0, 55);
      c.lineTo(-2, 59);
      c.stroke();
    }
  }

  /** Translucent hood over the engine, with two crease lines. */
  private drawHood(c: Ctx): void {
    c.beginPath();
    c.moveTo(-19, 25);
    c.bezierCurveTo(-21, 40, -21, 52, -19, 64);
    c.lineTo(19, 64);
    c.bezierCurveTo(21, 52, 21, 40, 19, 25);
    c.bezierCurveTo(11, 22, -11, 22, -19, 25);
    c.closePath();
    c.fillStyle = "rgba(255,255,255,0.06)";
    c.fill();
    c.strokeStyle = "rgba(255,255,255,0.42)";
    c.lineWidth = 1.2;
    c.stroke();
    c.strokeStyle = "rgba(255,255,255,0.2)";
    c.lineWidth = 1;
    c.beginPath();
    for (const sx of [-1, 1]) {
      c.moveTo(sx * 7, 23.5);
      c.lineTo(sx * 9.5, 63);
    }
    c.stroke();
  }

  private drawGlass(c: Ctx): void {
    const glass = "rgba(60,96,132,0.78)";
    const edge = "rgba(255,255,255,0.3)";
    // windshield
    c.beginPath();
    c.moveTo(-19, 65);
    c.quadraticCurveTo(0, 61.5, 19, 65);
    c.lineTo(15, 81);
    c.quadraticCurveTo(0, 79, -15, 81);
    c.closePath();
    c.fillStyle = glass;
    c.fill();
    c.strokeStyle = edge;
    c.lineWidth = 1;
    c.stroke();
    // rear window
    c.beginPath();
    c.moveTo(-15, 104);
    c.quadraticCurveTo(0, 106, 15, 104);
    c.lineTo(19, 119);
    c.quadraticCurveTo(0, 122.5, -19, 119);
    c.closePath();
    c.fillStyle = glass;
    c.fill();
    c.stroke();
    // roof panel
    rr(c, -16, 82, 32, 21, 4);
    c.fillStyle = "rgba(255,255,255,0.1)";
    c.fill();
    c.strokeStyle = "rgba(255,255,255,0.32)";
    c.stroke();
    // glass highlights
    c.strokeStyle = "rgba(255,255,255,0.4)";
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(-12, 77);
    c.lineTo(-4, 67.5);
    c.moveTo(-7, 77.5);
    c.lineTo(-3, 72.5);
    c.moveTo(8, 117);
    c.lineTo(14, 109);
    c.stroke();
  }

  private drawBumpers(c: Ctx, st: DiagramState): void {
    // front bumper strip
    c.beginPath();
    c.moveTo(-24, 19);
    c.bezierCurveTo(-19, 8, -9, 4.5, 0, 4.5);
    c.bezierCurveTo(9, 4.5, 19, 8, 24, 19);
    c.lineTo(20, 22);
    c.bezierCurveTo(14, 14.5, 6, 12, 0, 12);
    c.bezierCurveTo(-6, 12, -14, 14.5, -20, 22);
    c.closePath();
    c.fillStyle = st.fills[FRONT]!;
    c.fill();
    c.strokeStyle = "rgba(255,255,255,0.6)";
    c.lineWidth = 1.4;
    c.stroke();
    // headlights
    for (const sx of [-1, 1]) {
      c.beginPath();
      c.moveTo(sx * 21, 24);
      c.quadraticCurveTo(sx * 15, 21.5, sx * 9.5, 26.5);
      c.quadraticCurveTo(sx * 14, 30, sx * 21, 28.5);
      c.closePath();
      c.fillStyle = "rgba(255,246,196,0.95)";
      c.fill();
      c.strokeStyle = "rgba(0,0,0,0.45)";
      c.lineWidth = 0.9;
      c.stroke();
    }
    // tail lights
    for (const sx of [-1, 1]) {
      rr(c, sx > 0 ? 9.5 : -21.5, 146, 12, 4.6, 2);
      c.fillStyle = "rgba(255,70,60,0.8)";
      c.fill();
      c.strokeStyle = "rgba(0,0,0,0.45)";
      c.lineWidth = 0.9;
      c.stroke();
    }
    // rear bumper strip
    c.beginPath();
    c.moveTo(-24, 152.5);
    c.bezierCurveTo(-14, 156.5, -7, 157.5, 0, 157.5);
    c.bezierCurveTo(7, 157.5, 14, 156.5, 24, 152.5);
    c.lineTo(23, 160);
    c.bezierCurveTo(19, 167, 8, 168.5, 0, 168.5);
    c.bezierCurveTo(-8, 168.5, -19, 167, -23, 160);
    c.closePath();
    c.fillStyle = st.fills[REAR]!;
    c.fill();
    c.strokeStyle = "rgba(255,255,255,0.6)";
    c.lineWidth = 1.4;
    c.stroke();
    // exhaust tip
    c.beginPath();
    c.arc(11, 162, 2.7, 0, Math.PI * 2);
    c.fillStyle = "rgba(0,0,0,0.7)";
    c.fill();
    c.strokeStyle = "rgba(200,205,215,0.95)";
    c.lineWidth = 1.2;
    c.stroke();
  }

  /** Shield arc around the nose (front) or tail (rear). */
  private drawShield(c: Ctx, css: string, front: boolean): void {
    c.strokeStyle = css;
    c.lineWidth = 3;
    c.beginPath();
    if (front) {
      c.moveTo(-29, 22);
      c.bezierCurveTo(-25, 3, -10, -0.5, 0, -0.5);
      c.bezierCurveTo(10, -0.5, 25, 3, 29, 22);
    } else {
      c.moveTo(-28, 154);
      c.bezierCurveTo(-26, 168, -10, 172, 0, 172);
      c.bezierCurveTo(10, 172, 26, 168, 28, 154);
    }
    c.stroke();
  }

  /** Smoke puffs above a destroyed engine. */
  private drawSmoke(c: Ctx): void {
    const puffs: readonly (readonly [number, number, number, number])[] = [
      [-5, 22, 4.5, 0.5],
      [3, 17, 5.5, 0.42],
      [-2, 11, 4.2, 0.34],
    ];
    for (const [x, y, r, a] of puffs) {
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fillStyle = `rgba(210,214,222,${a})`;
      c.fill();
    }
  }
}

/** Rounded-rectangle path. */
function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + w - r, y);
  c.arcTo(x + w, y, x + w, y + r, r);
  c.lineTo(x + w, y + h - r);
  c.arcTo(x + w, y + h, x + w - r, y + h, r);
  c.lineTo(x + r, y + h);
  c.arcTo(x, y + h, x, y + h - r, r);
  c.lineTo(x, y + r);
  c.arcTo(x, y, x + r, y, r);
  c.closePath();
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
      let css = i === ENGINE ? ENGINE_NEUTRAL : NEUTRAL;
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
