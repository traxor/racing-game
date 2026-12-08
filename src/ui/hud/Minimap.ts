// Minimap: a static, north-up track map drawn by a custom GUI control (world +X right, +Z up).
// The panel is a Rectangle (background / rounded border come from Rectangle._localDraw); on top of
// that we draw the cached road Path2D, start line, bridges, boost pads, pickups and car markers in
// "panel units" (1080p px), scaled by the control's measured size so it follows the HUD scale.
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import type { ICanvasRenderingContext } from "@babylonjs/core/Engines/ICanvas";
import type { HudOptions } from "./Hud";
import { pulseStepOf, redrawDue } from "./redrawThrottle";

const PAD = 14;
const ACCENT = "#ff9a1f";
const PICKUP = "#7fd4ff";
const MOVE_EPS = 0.5;
/** Dynamic layer (cars, gate ring) redraws at most this often. */
const REDRAW_MS = 1000 / 30;
/** The gate ring pulse steps 15 times a second, 15 steps per cycle. */
const PULSE_MS = 1000 / 15;
const PULSE_STEPS = 15;
const NO_HAZARDS: readonly HazardMark[] = [];

/** A road hazard to mark on the map: oil black, spikes grey, barrier white, mine red. */
export interface HazardMark {
  x: number;
  z: number;
  k: "oil" | "spikes" | "barrier" | "mine";
}

const HAZARD_COLORS: Record<HazardMark["k"], string> = {
  oil: "#05060a",
  spikes: "#a0a6ae",
  barrier: "#ffffff",
  mine: "#ff3b30",
};

interface Pt {
  x: number;
  y: number;
}

function setCap(context: ICanvasRenderingContext, cap: "round" | "butt"): void {
  (context as unknown as CanvasRenderingContext2D).lineCap = cap;
}

export class Minimap extends Rectangle {
  private readonly size: number;
  private readonly opts: HudOptions;
  private readonly road: Path2D;
  private readonly boundaryPath = new Path2D();
  private readonly gatePx: Pt[];
  private nextGate = 0;
  private gateMissed = false;
  private pulseStep = 0;
  private readonly bridgePaths: Path2D[] = [];
  private readonly tunnelPaths: Path2D[] = [];
  private readonly roadOuter: number;
  private readonly roadInner: number;
  private readonly startA: Pt;
  private readonly startB: Pt;
  private readonly padPts: { x: number; y: number; heading: number }[] = [];
  private readonly pickupPx: Pt[];
  private readonly pickupActive: boolean[];
  private readonly carPx: Pt[];
  private readonly carHeading: number[];
  private readonly tmp: Pt = { x: 0, y: 0 };
  /** A change is waiting for the next allowed redraw. */
  private pending = false;
  private lastRedraw = -1e9;
  /** The static layer (boundary, road, bridges, tunnels, start line, boost pads), drawn once and re-rendered only if the scale changes. */
  private staticLayer: HTMLCanvasElement | null = null;
  private staticScale = 0;

  /** Hazard marks (map px) and a cheap signature of them (a redraw only when it changes). */
  private hazardPx: { x: number; y: number; k: HazardMark["k"] }[] = [];
  private hazardSig = 0;

  private k = 1;
  private minX = 0;
  private maxZ = 0;
  private ox = 0;
  private oy = 0;

  constructor(size: number, opts: HudOptions) {
    super("minimap");
    this.size = size;
    this.opts = opts;
    this.width = `${size}px`;
    this.height = `${size}px`;
    this.cornerRadius = 20;
    this.thickness = 3;
    this.color = "rgba(255,255,255,0.75)";
    this.background = "rgba(8, 12, 20, 0.55)";
    this.isHitTestVisible = false;

    // fit the waypoint bounding box (x, z) into the panel
    const wp = opts.waypoints;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of wp) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    if (!Number.isFinite(minX)) {
      minX = maxX = minZ = maxZ = 0;
    }
    const inner = size - PAD * 2;
    const spanX = Math.max(maxX - minX, 1);
    const spanZ = Math.max(maxZ - minZ, 1);
    this.k = Math.min(inner / spanX, inner / spanZ);
    this.minX = minX;
    this.maxZ = maxZ;
    this.ox = PAD + (inner - spanX * this.k) / 2;
    this.oy = PAD + (inner - spanZ * this.k) / 2;

    const n = wp.length;
    const pts: Pt[] = wp.map((p) => this.toMap(p.x, p.z));

    const closed = (from: number, to: number): Path2D => {
      const path = new Path2D();
      for (let i = from; i <= to; i++) {
        const q = pts[((i % n) + n) % n]!;
        if (i === from) path.moveTo(q.x, q.y);
        else path.lineTo(q.x, q.y);
      }
      return path;
    };
    this.road = new Path2D();
    if (n > 0) {
      this.road = closed(0, n);
      this.road.closePath();
    }
    const step = Math.max(opts.waypointStep, 1e-3);
    for (const b of opts.bridges) {
      if (n === 0) break;
      const i0 = Math.floor(b.from / step) - 1;
      const i1 = Math.ceil(b.to / step) + 1;
      this.bridgePaths.push(closed(i0, i1));
    }

    for (const t of opts.tunnels ?? []) {
      if (n === 0) break;
      const to = t.to < t.from ? t.to + n * step : t.to;
      this.tunnelPaths.push(closed(Math.floor(t.from / step), Math.ceil(to / step)));
    }

    for (const loop of opts.boundary) {
      loop.forEach((q, i) => {
        const m = this.toMap(q.x, q.z);
        if (i === 0) this.boundaryPath.moveTo(m.x, m.y);
        else this.boundaryPath.lineTo(m.x, m.y);
      });
      if (loop.length > 0) this.boundaryPath.closePath();
    }
    this.gatePx = opts.checkpoints.map((g) => this.toMap(g.x, g.z));

    const mapWidth = opts.roadHalfWidth * 2 * this.k;
    this.roadInner = Math.min(Math.max(mapWidth, 5), 9);
    this.roadOuter = this.roadInner + 4;

    const p0 = pts[0] ?? { x: 0, y: 0 };
    const p1 = pts[1] ?? { x: p0.x + 1, y: p0.y };
    let dx = p1.x - p0.x;
    let dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const half = this.roadOuter / 2 + 1;
    this.startA = { x: p0.x - dy * half, y: p0.y + dx * half };
    this.startB = { x: p0.x + dy * half, y: p0.y - dx * half };

    for (const s of opts.boostPads) {
      const q = this.toMap(s.position.x, s.position.z);
      this.padPts.push({ x: q.x, y: q.y, heading: s.heading });
    }
    this.pickupPx = opts.pickups.map((p) => this.toMap(p.position.x, p.position.z));
    this.pickupActive = opts.pickups.map((p) => p.active);
    this.carPx = opts.cars.map((c) => this.toMap(c.car.position.x, c.car.position.z));
    this.carHeading = opts.cars.map((c) => c.car.heading);
  }

  private toMap(x: number, z: number): Pt {
    return { x: this.ox + (x - this.minX) * this.k, y: this.oy + (this.maxZ - z) * this.k };
  }

  /** Allocation-free toMap into the scratch point. */
  private toMapTmp(x: number, z: number): Pt {
    this.tmp.x = this.ox + (x - this.minX) * this.k;
    this.tmp.y = this.oy + (this.maxZ - z) * this.k;
    return this.tmp;
  }

  /** Re-read live markers; marks the control dirty only when something visibly changed. */
  update(nextCheckpoint = 0, missed = false, hazards: readonly HazardMark[] = NO_HAZARDS): void {
    let dirty = false;
    // the barrier moves when it is hit: its mark follows to about a pixel
    let sig = hazards.length;
    for (const h of hazards)
      sig = (sig * 31 + Math.round(h.x * this.k) * 7 + Math.round(h.z * this.k) * 13 + h.k.length) | 0;
    if (sig !== this.hazardSig) {
      this.hazardSig = sig;
      this.hazardPx = hazards.map((h) => ({ ...this.toMap(h.x, h.z), k: h.k }));
      dirty = true;
    }
    if (nextCheckpoint !== this.nextGate || missed !== this.gateMissed) {
      this.nextGate = nextCheckpoint;
      this.gateMissed = missed;
      dirty = true;
    }
    // the pulsing ring of the next gate redraws 15 times a second
    const nowMs = performance.now();
    const step = pulseStepOf(nowMs, PULSE_MS);
    if (step !== this.pulseStep && this.gatePx.length > 0) {
      this.pulseStep = step;
      dirty = true;
    }
    const { pickups, cars } = this.opts;
    for (let i = 0; i < pickups.length; i++) {
      const a = pickups[i]!.active;
      if (a !== this.pickupActive[i]) {
        this.pickupActive[i] = a;
        dirty = true;
      }
    }
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]!.car;
      const q = this.toMapTmp(car.position.x, car.position.z);
      const prev = this.carPx[i]!;
      const moved = Math.hypot(q.x - prev.x, q.y - prev.y) >= MOVE_EPS;
      // the player arrow also redraws when it turns by about half a pixel at arrow radius
      const turned = cars[i]!.isPlayer && Math.abs(car.heading - this.carHeading[i]!) >= 0.04;
      if (moved) {
        prev.x = q.x;
        prev.y = q.y;
        dirty = true;
      }
      if (turned) {
        this.carHeading[i] = car.heading;
        dirty = true;
      }
    }
    if (dirty) this.pending = true;
    // the dynamic layer redraws at most 30 times a second
    if (redrawDue(this.pending, nowMs, this.lastRedraw, REDRAW_MS)) {
      this.pending = false;
      this.lastRedraw = nowMs;
      this.markAsDirty();
    }
  }

  /** Renders the parts that never change into an offscreen canvas at `scale` x panel units. */
  private renderStatic(scale: number): void {
    const px = Math.max(1, Math.round(this.size * scale));
    let cv = this.staticLayer;
    if (!cv) {
      cv = document.createElement("canvas");
      this.staticLayer = cv;
    }
    cv.width = px;
    cv.height = px;
    this.staticScale = scale;
    const context = cv.getContext("2d")!;
    context.clearRect(0, 0, px, px);
    context.scale(px / this.size, px / this.size);
    this.drawStatic(context as unknown as ICanvasRenderingContext);
  }

  protected override _localDraw(context: ICanvasRenderingContext): void {
    super._localDraw(context); // panel background + border
    const m = this._currentMeasure;
    const scale = m.width / this.size;
    if (!this.staticLayer || Math.abs(scale - this.staticScale) > 0.01) this.renderStatic(scale);
    (context as unknown as CanvasRenderingContext2D).drawImage(this.staticLayer!, m.left, m.top, m.width, m.height);
    context.save();
    context.translate(m.left, m.top);
    context.scale(scale, scale);
    context.lineJoin = "round";
    setCap(context, "round");
    this.drawDynamic(context);
    context.restore();
  }

  /** Static layer: boundary, road, bridges, tunnels, start line, boost pads. */
  private drawStatic(context: ICanvasRenderingContext): void {
    context.lineJoin = "round";
    setCap(context, "round");

    // boundary: thin outline of the invisible wall
    context.strokeStyle = "rgba(255,110,80,0.45)";
    context.lineWidth = 1.25;
    context.stroke(this.boundaryPath);

    // road: dark outline, then lighter inner stroke
    context.strokeStyle = "rgba(10,14,22,0.95)";
    context.lineWidth = this.roadOuter;
    context.stroke(this.road);
    context.strokeStyle = "#b9c3d1";
    context.lineWidth = this.roadInner;
    context.stroke(this.road);

    // bridges: redrawn last with an extra dark outline so the crossing reads as over/under
    for (const b of this.bridgePaths) {
      context.strokeStyle = "rgba(10,14,22,1)";
      context.lineWidth = this.roadOuter + 3;
      context.stroke(b);
      context.strokeStyle = "#e4eaf2";
      context.lineWidth = this.roadInner;
      context.stroke(b);
    }

    // tunnels: the road drawn dark with a dashed light centre line (it is under the mountain)
    for (const t of this.tunnelPaths) {
      context.strokeStyle = "rgba(10,14,22,1)";
      context.lineWidth = this.roadOuter;
      context.stroke(t);
      context.strokeStyle = "#5a6574";
      context.lineWidth = this.roadInner;
      context.stroke(t);
      setCap(context, "butt");
      context.setLineDash([3, 3]);
      context.strokeStyle = "rgba(225,232,242,0.85)";
      context.lineWidth = Math.max(1.5, this.roadInner * 0.35);
      context.stroke(t);
      context.setLineDash([]);
      setCap(context, "round");
    }

    // start/finish line: white tick with dashed dark overlay = chequered
    setCap(context, "butt");
    context.beginPath();
    context.moveTo(this.startA.x, this.startA.y);
    context.lineTo(this.startB.x, this.startB.y);
    context.strokeStyle = "#ffffff";
    context.lineWidth = 4;
    context.stroke();
    context.setLineDash([2, 2]);
    context.strokeStyle = "#10141c";
    context.lineWidth = 2;
    context.stroke();
    context.setLineDash([]);
    setCap(context, "round");

    // boost pads: orange chevrons along the heading (0 = up, clockwise positive)
    context.strokeStyle = ACCENT;
    context.lineWidth = 2.5;
    for (const p of this.padPts) {
      context.save();
      context.translate(p.x, p.y);
      context.rotate(p.heading);
      context.beginPath();
      context.moveTo(-4, 3);
      context.lineTo(0, -2);
      context.lineTo(4, 3);
      context.stroke();
      context.restore();
    }
  }

  /** Dynamic layer: gate ring, hazards, pickups, cars. */
  private drawDynamic(context: ICanvasRenderingContext): void {
    // next gate: pulsing ring (red when missed)
    const gp = this.gatePx[this.nextGate];
    if (gp) {
      const ph = (this.pulseStep % PULSE_STEPS) / PULSE_STEPS;
      const red = this.gateMissed;
      context.beginPath();
      context.arc(gp.x, gp.y, 4 + ph * 6, 0, Math.PI * 2);
      context.strokeStyle = red ? `rgba(255,70,60,${1 - ph * 0.6})` : `rgba(127,212,255,${1 - ph * 0.7})`;
      context.lineWidth = 2;
      context.stroke();
      context.beginPath();
      context.arc(gp.x, gp.y, 3, 0, Math.PI * 2);
      context.fillStyle = red ? "#ff463c" : "#bfe8ff";
      context.fill();
    }

    // hazards: small marks (oil a black blot, spikes a grey bar, barrier a white block, a mine a red dot)
    for (const h of this.hazardPx) {
      context.fillStyle = HAZARD_COLORS[h.k];
      context.strokeStyle = h.k === "oil" ? "rgba(255,255,255,0.6)" : "rgba(10,14,22,0.9)";
      context.lineWidth = 1.2;
      context.beginPath();
      if (h.k === "spikes") context.rect(h.x - 4, h.y - 1.5, 8, 3);
      else if (h.k === "barrier") context.rect(h.x - 3, h.y - 2, 6, 4);
      else context.arc(h.x, h.y, h.k === "oil" ? 4 : 2.8, 0, Math.PI * 2);
      context.fill();
      context.stroke();
    }

    // pickups
    context.fillStyle = PICKUP;
    context.strokeStyle = "rgba(10,14,22,0.9)";
    context.lineWidth = 1.5;
    for (let i = 0; i < this.pickupPx.length; i++) {
      if (!this.pickupActive[i]) continue;
      const q = this.pickupPx[i]!;
      context.beginPath();
      context.arc(q.x, q.y, 3.5, 0, Math.PI * 2);
      context.fill();
      context.stroke();
    }

    // cars: others as dots, player last as an arrow
    const cars = this.opts.cars;
    let player = -1;
    for (let i = 0; i < cars.length; i++) {
      if (cars[i]!.isPlayer) {
        player = i;
        continue;
      }
      const q = this.carPx[i]!;
      context.beginPath();
      context.arc(q.x, q.y, 3.5, 0, Math.PI * 2);
      context.fillStyle = cars[i]!.color;
      context.fill();
      context.strokeStyle = "rgba(10,14,22,0.95)";
      context.lineWidth = 1.5;
      context.stroke();
    }
    if (player >= 0) {
      const q = this.carPx[player]!;
      context.save();
      context.translate(q.x, q.y);
      context.rotate(this.carHeading[player]!);
      context.beginPath();
      context.moveTo(0, -9);
      context.lineTo(6.5, 7);
      context.lineTo(0, 3.5);
      context.lineTo(-6.5, 7);
      context.closePath();
      context.fillStyle = cars[player]!.color;
      context.fill();
      context.strokeStyle = "#ffffff";
      context.lineWidth = 2;
      context.stroke();
      context.restore();
    }
  }
}
