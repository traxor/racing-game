// Minimap: a track map drawn by a custom GUI control (world +X right, +Z up). Two modes: "fixed" (the whole track, north-up,
// the desktop default) and "rotating" (a round radar centred on the player, heading-up, the touch default: the map rotates
// around the car; markers are bigger and clamp to the rim as chevrons when out of range).
// The panel is a Rectangle (background / rounded border come from Rectangle._localDraw); on top of
// that we draw the cached road Path2D, start line, bridges, boost pads, pickups and car markers in
// "panel units" (1080p px), scaled by the control's measured size so it follows the HUD scale.
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { Measure } from "@babylonjs/gui/2D/measure";
import type { ICanvasRenderingContext } from "@babylonjs/core/Engines/ICanvas";
import type { HudOptions } from "./Hud";
import { pulseStepOf, redrawDue } from "./redrawThrottle";
import { TUNING } from "../../config/tuning";
import { HUD_FONT } from "./hudFont";
import { PANEL_BG, PANEL_BORDER, PANEL_RADIUS, PANEL_THICKNESS } from "./hudStyle";
import { clampToRim, northOnRim, radarScale, worldToRadar } from "./minimapMath";
import { ringPoint, roundRectPieces, roundRectPoint } from "./courseProgress";
import type { CoursePt } from "./courseProgress";
import type { RadarPt } from "./minimapMath";

export type MinimapMode = "fixed" | "rotating";
const R = TUNING.hud.minimap;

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
/** Course progress line (one-lap grand maps): its inset from the panel edge (centre of the line), width and the car
 *  dot's radius, in panel units. The dot is centred on the line, so it reaches past the panel's edge: the panel does not
 *  clip, and redraws and hit tests of its rectangle reach `COURSE_OVERFLOW` further. The km left is a HUD text outside. */
const COURSE_INSET = 4;
const COURSE_W = 5;
const COURSE_DOT_R = 7;
/** Panel units the course dot may draw past the panel edge (its radius and outline, less the inset, plus a margin). */
const COURSE_OVERFLOW = COURSE_DOT_R + 1.5 - COURSE_INSET + 1.5;
/** The dot moves at least this far (panel units) before the minimap redraws for it. */
const COURSE_MOVE = 0.5;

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

/** The static drawing of one map layout (the fixed full map, or the world layer of the radar). `u` scales the constants. */
interface Geom {
  boundary: Path2D | null;
  road: Path2D;
  /** v31 WP4b: route branches (open polylines), drawn like the road. */
  branches: Path2D[];
  bridges: Path2D[];
  tunnels: Path2D[];
  outer: number;
  inner: number;
  startA: Pt;
  startB: Pt;
  pads: { x: number; y: number; heading: number }[];
  u: number;
}

function setCap(context: ICanvasRenderingContext, cap: "round" | "butt"): void {
  (context as unknown as CanvasRenderingContext2D).lineCap = cap;
}

export class Minimap extends Rectangle {
  private readonly size: number;
  private readonly opts: HudOptions;
  private readonly fixedGeom: Geom;
  private readonly worldGeom: Geom;
  private readonly gatePx: Pt[];
  private nextGate = 0;
  private gateMissed = false;
  private pulseStep = 0;
  private readonly pickupPx: Pt[];
  private readonly pickupActive: boolean[];
  private readonly carPx: Pt[];
  private readonly carWx: number[];
  private readonly carWz: number[];
  private readonly carHeading: number[];
  /** Per car: 1 = in smoke (HudOptions.concealed), so its dot is not drawn (never the focus / arrow car). */
  private readonly carHidden: Uint8Array;
  private readonly tmp: Pt = { x: 0, y: 0 };
  /** A change is waiting for the next allowed redraw. */
  private pending = false;
  private lastRedraw = -1e9;
  /** The static layer (boundary, road, bridges, tunnels, start line, boost pads), drawn once and re-rendered only if the scale changes. */
  private staticLayer: HTMLCanvasElement | null = null;
  private staticScale = 0;

  /** Hazard marks (map px + world) and a cheap signature of them (a redraw only when it changes). */
  private hazardPx: { x: number; y: number; wx: number; wz: number; k: HazardMark["k"] }[] = [];
  private hazardSig = 0;

  private k = 1;
  private minX = 0;
  private maxZ = 0;
  private ox = 0;
  private oy = 0;

  // ---- rotating mode
  private rotating = false;
  /** World layer canvas (built at construction): world (x, z) -> texel ((x - wMinX + wPad) * tpm, (wMaxZ + wPad - z) * tpm). */
  private readonly worldLayer: HTMLCanvasElement | null = null;
  private wMinX = 0;
  private wMaxZ = 0;
  private wPad = 0;
  private tpm = 1;
  /** Radar units per metre, rim radius, pivot (all in panel units). */
  private kR: number;
  private readonly rimR: number;
  private readonly pivotX: number;
  private readonly pivotY: number;
  private focusIdx = 0;
  /** Course progress (one-lap grand maps): share driven (0..1, negative = not drawn). */
  private courseF = -1;
  /** Last car standing: the safe zone (world centre and radius, m), null = none to draw (before it starts closing, other modes). */
  private zone: { cx: number; cz: number; r: number } | null = null;
  private readonly overflowRect = new Measure(0, 0, 0, 0);
  private readonly coursePt: CoursePt = { x: 0, y: 0, dir: 0 };
  /** The car drawn as the arrow (the camera subject; -1 = none): the `isPlayer` car until setFocus moves it. */
  private arrowIdx = -1;
  private focusX = 0;
  private focusZ = 0;
  private focusH = 0;
  private readonly rp: RadarPt = { x: 0, y: 0 };
  private readonly rp2: RadarPt = { x: 0, y: 0 };

  constructor(size: number, opts: HudOptions) {
    super("minimap");
    this.size = size;
    this.opts = opts;
    this.width = `${size}px`;
    this.height = `${size}px`;
    this.cornerRadius = PANEL_RADIUS;
    this.thickness = PANEL_THICKNESS;
    this.color = PANEL_BORDER;
    this.background = PANEL_BG;
    this.isHitTestVisible = false;
    this.clipContent = false; // the course dot reaches past the edge (the radar clips its own drawing to the rim)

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
    for (const b of opts.branches ?? [])
      for (const p of b) {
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

    const mapWidth = opts.roadHalfWidth * 2 * this.k;
    const fixedInner = Math.min(Math.max(mapWidth, 5), 9);
    this.fixedGeom = this.buildGeom((x, z) => this.toMap(x, z), fixedInner, fixedInner + 4, 1, true);
    this.gatePx = opts.checkpoints.map((g) => this.toMap(g.x, g.z));

    // radar: the world layer is drawn at tpm texels per metre; its constants are in panel units x u (texels per unit)
    this.rimR = size / 2 - 5;
    this.kR = radarScale(this.rimR, R.rotatingRadiusM);
    this.pivotX = size / 2;
    this.pivotY = size / 2 + R.pivotDown * this.rimR;
    const extent = Math.max(spanX, spanZ);
    this.wPad = 40;
    this.tpm = Math.min(R.worldTexelsPerM, R.worldMaxPx / (extent + this.wPad * 2));
    this.wMinX = minX - this.wPad;
    this.wMaxZ = maxZ + this.wPad;
    const u = this.tpm / this.kR;
    const radarInner = Math.min(Math.max(opts.roadHalfWidth * 2 * this.kR, 10), 16);
    this.worldGeom = this.buildGeom(
      (x, z) => ({ x: (x - this.wMinX) * this.tpm, y: (this.wMaxZ - z) * this.tpm }),
      radarInner * u,
      (radarInner + 6) * u,
      u,
      false,
    );
    if (typeof document !== "undefined") {
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.ceil((spanX + this.wPad * 2) * this.tpm));
      cv.height = Math.max(1, Math.ceil((spanZ + this.wPad * 2) * this.tpm));
      const c = cv.getContext("2d");
      if (c) {
        c.clearRect(0, 0, cv.width, cv.height);
        this.drawStatic(c as unknown as ICanvasRenderingContext, this.worldGeom);
        this.worldLayer = cv;
      }
    }

    this.pickupPx = opts.pickups.map((p) => this.toMap(p.position.x, p.position.z));
    this.pickupActive = opts.pickups.map((p) => p.active);
    this.carHidden = new Uint8Array(opts.cars.length);
    this.carPx = opts.cars.map((c) => this.toMap(c.car.position.x, c.car.position.z));
    this.carWx = opts.cars.map((c) => c.car.position.x);
    this.carWz = opts.cars.map((c) => c.car.position.z);
    this.carHeading = opts.cars.map((c) => c.car.heading);
    const pi = opts.cars.findIndex((c) => c.isPlayer);
    this.arrowIdx = pi;
    this.focusIdx = Math.max(pi, 0);
    this.focusX = this.carWx[this.focusIdx] ?? 0;
    this.focusZ = this.carWz[this.focusIdx] ?? 0;
    this.focusH = this.carHeading[this.focusIdx] ?? 0;
  }

  /** Builds the static geometry through `map` (world x, z -> layer point). */
  private buildGeom(
    map: (x: number, z: number) => Pt,
    inner: number,
    outer: number,
    u: number,
    withBoundary: boolean,
  ): Geom {
    const opts = this.opts;
    const wp = opts.waypoints;
    const n = wp.length;
    const pts: Pt[] = wp.map((p) => map(p.x, p.z));
    const closed = (from: number, to: number): Path2D => {
      const path = new Path2D();
      for (let i = from; i <= to; i++) {
        const q = pts[((i % n) + n) % n]!;
        if (i === from) path.moveTo(q.x, q.y);
        else path.lineTo(q.x, q.y);
      }
      return path;
    };
    let road = new Path2D();
    if (n > 0) {
      road = closed(0, n);
      road.closePath();
    }
    const branches: Path2D[] = [];
    for (const b of opts.branches ?? []) {
      const path = new Path2D();
      b.forEach((q, i) => {
        const m = map(q.x, q.z);
        if (i === 0) path.moveTo(m.x, m.y);
        else path.lineTo(m.x, m.y);
      });
      branches.push(path);
    }
    const step = Math.max(opts.waypointStep, 1e-3);
    const bridges: Path2D[] = [];
    for (const b of opts.bridges) {
      if (n === 0) break;
      bridges.push(closed(Math.floor(b.from / step) - 1, Math.ceil(b.to / step) + 1));
    }
    const tunnels: Path2D[] = [];
    for (const t of opts.tunnels ?? []) {
      if (n === 0) break;
      const to = t.to < t.from ? t.to + n * step : t.to;
      tunnels.push(closed(Math.floor(t.from / step), Math.ceil(to / step)));
    }
    let boundary: Path2D | null = null;
    if (withBoundary) {
      boundary = new Path2D();
      for (const loop of opts.boundary) {
        loop.forEach((q, i) => {
          const m = map(q.x, q.z);
          if (i === 0) boundary!.moveTo(m.x, m.y);
          else boundary!.lineTo(m.x, m.y);
        });
        if (loop.length > 0) boundary.closePath();
      }
    }
    const p0 = pts[0] ?? { x: 0, y: 0 };
    const p1 = pts[1] ?? { x: p0.x + 1, y: p0.y };
    let dx = p1.x - p0.x;
    let dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const half = outer / 2 + 1 * u;
    const pads: Geom["pads"] = [];
    for (const sp of opts.boostPads) {
      const q = map(sp.position.x, sp.position.z);
      pads.push({ x: q.x, y: q.y, heading: sp.heading });
    }
    return {
      boundary,
      road,
      branches,
      bridges,
      tunnels,
      outer,
      inner,
      startA: { x: p0.x - dy * half, y: p0.y + dx * half },
      startB: { x: p0.x + dy * half, y: p0.y - dx * half },
      pads,
      u,
    };
  }

  /** Radar zoom by speed (grand maps): the visible radius in metres; redraws are throttled like any other change. */
  setRadarRadius(radiusM: number): void {
    const k = radarScale(this.rimR, radiusM);
    if (Math.abs(k - this.kR) < this.kR * 0.01) return;
    this.kR = k;
    if (this.rotating) this.pending = true;
  }

  /** One-lap grand maps: the view car's share of the race driven (0..1; negative hides the line). */
  setCourse(fraction: number): void {
    const f = fraction >= 0 ? Math.min(1, fraction) : -1;
    const perim = this.rotating ? 2 * Math.PI * (this.size / 2) : 4 * this.size;
    if (f < 0 === this.courseF < 0 && Math.abs(f - this.courseF) * perim < COURSE_MOVE) return;
    this.courseF = f;
    this.pending = true;
  }

  /** Last car standing: the safe circle (null hides it). Everything outside it is tinted red. Redraws only when it moves a pixel or so. */
  setZone(z: { cx: number; cz: number; r: number } | null): void {
    const cur = this.zone;
    if (!z || !cur) {
      if (!z === !cur) return;
    } else if (Math.abs(z.r - cur.r) * this.k < 0.4 && z.cx === cur.cx && z.cz === cur.cz) return;
    this.zone = z ? { cx: z.cx, cz: z.cz, r: z.r } : null;
    this.pending = true;
  }

  /** The red outside of the zone and the ring, in panel units: `x, y` the circle's centre, `r` its radius, clipped to the panel. */
  private paintZone(c: CanvasRenderingContext2D | ICanvasRenderingContext, x: number, y: number, r: number): void {
    const size = this.size;
    const g = c as CanvasRenderingContext2D;
    g.save();
    g.beginPath();
    g.rect(0, 0, size, size);
    g.clip();
    g.beginPath();
    g.rect(-size, -size, size * 3, size * 3);
    g.arc(x, y, Math.max(r, 0), 0, Math.PI * 2, true);
    g.fillStyle = "rgba(255,60,50,0.28)";
    g.fill("evenodd");
    g.beginPath();
    g.arc(x, y, Math.max(r, 0), 0, Math.PI * 2);
    g.strokeStyle = "rgba(255,200,190,0.95)";
    g.lineWidth = 2;
    g.stroke();
    g.restore();
  }

  /** Screen pixels the course dot may draw past the panel edge (0 without it). */
  private overflowPx(): number {
    if (this.courseF < 0) return 0;
    const k = (this._currentMeasure.width / this.size) * Math.max(Math.abs(this.scaleX), Math.abs(this.scaleY));
    return Math.ceil(COURSE_OVERFLOW * k);
  }

  // The GUI clears and redraws only invalidated rectangles: widen this panel's by the overflow, both when it invalidates
  // (the dot moved) and when another control's rectangle is redrawn over the overflow strip.
  protected override _computeAdditionalOffsetX(): number {
    return this.overflowPx();
  }

  protected override _computeAdditionalOffsetY(): number {
    return this.overflowPx();
  }

  override _intersectsRect(rect: Measure, context?: ICanvasRenderingContext): boolean {
    const o = this.overflowPx();
    if (o === 0) return super._intersectsRect(rect, context);
    const r = this.overflowRect;
    r.left = rect.left - o;
    r.top = rect.top - o;
    r.width = rect.width + 2 * o;
    r.height = rect.height + 2 * o;
    return super._intersectsRect(r, context);
  }

  /** Switches between the full north-up map and the rotating radar. */
  setMode(mode: MinimapMode): void {
    const rot = mode === "rotating" && this.worldLayer !== null;
    if (rot === this.rotating) return;
    this.rotating = rot;
    this.cornerRadius = rot ? this.size / 2 : PANEL_RADIUS;
    this.thickness = PANEL_THICKNESS;
    this.color = PANEL_BORDER;
    this.background = PANEL_BG;
    this.pending = true;
    this.lastRedraw = -1e9;
  }

  /** The camera subject moved to car `index` (spectating): the arrow and the radar centre follow it. */
  setFocus(index: number): void {
    if (index < 0 || index >= this.opts.cars.length || (index === this.arrowIdx && index === this.focusIdx)) return;
    this.arrowIdx = index;
    this.focusIdx = index;
    const car = this.opts.cars[index]!.car;
    this.carHeading[index] = car.heading;
    this.pending = true;
    this.lastRedraw = -1e9;
  }

  get mode(): MinimapMode {
    return this.rotating ? "rotating" : "fixed";
  }

  private toMap(x: number, z: number): Pt {
    return { x: this.ox + (x - this.minX) * this.k, y: this.oy + (this.maxZ - z) * this.k };
  }

  /** Re-read live markers; marks the control dirty only when something visibly changed. */
  update(nextCheckpoint = 0, missed = false, hazards: readonly HazardMark[] = NO_HAZARDS): void {
    let dirty = false;
    const rot = this.rotating;
    // the barrier moves when it is hit: its mark follows to about a pixel
    let sig = hazards.length;
    for (const h of hazards)
      sig = (sig * 31 + Math.round(h.x * this.k) * 7 + Math.round(h.z * this.k) * 13 + h.k.length) | 0;
    if (sig !== this.hazardSig) {
      this.hazardSig = sig;
      this.hazardPx = hazards.map((h) => ({ ...this.toMap(h.x, h.z), wx: h.x, wz: h.z, k: h.k }));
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
    // a car counts as moved after about a pixel on the full map, or 0.4 m on the radar
    const epsM = rot ? 0.4 : MOVE_EPS / this.k;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]!.car;
      const wx = car.position.x;
      const wz = car.position.z;
      const moved = Math.hypot(wx - this.carWx[i]!, wz - this.carWz[i]!) >= epsM;
      // the player arrow also redraws when it turns by about half a pixel at arrow radius (the radar rotates: finer)
      const turned =
        (i === this.arrowIdx || (rot && i === this.focusIdx)) &&
        Math.abs(car.heading - this.carHeading[i]!) >= (rot ? 0.008 : 0.04);
      if (moved) {
        this.carWx[i] = wx;
        this.carWz[i] = wz;
        const q = this.toMapTmp(wx, wz);
        const prev = this.carPx[i]!;
        prev.x = q.x;
        prev.y = q.y;
        dirty = true;
      }
      if (turned) {
        this.carHeading[i] = car.heading;
        dirty = true;
      }
      // a car inside smoke leaves the map (the cheap check runs only while a concealment callback is wired)
      const hid = this.opts.concealed && i !== this.arrowIdx && i !== this.focusIdx && this.opts.concealed(car) ? 1 : 0;
      if (hid !== this.carHidden[i]) {
        this.carHidden[i] = hid;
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

  /** Allocation-free toMap into the scratch point. */
  private toMapTmp(x: number, z: number): Pt {
    this.tmp.x = this.ox + (x - this.minX) * this.k;
    this.tmp.y = this.oy + (this.maxZ - z) * this.k;
    return this.tmp;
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
    this.drawStatic(context as unknown as ICanvasRenderingContext, this.fixedGeom);
  }

  protected override _localDraw(context: ICanvasRenderingContext): void {
    super._localDraw(context); // panel background + border
    const m = this._currentMeasure;
    const scale = m.width / this.size;
    if (this.rotating) {
      this.drawRadar(context as unknown as CanvasRenderingContext2D, m.left, m.top, scale);
      this.drawCourse(context as unknown as CanvasRenderingContext2D, m.left, m.top, scale);
      return;
    }
    if (!this.staticLayer || Math.abs(scale - this.staticScale) > 0.01) this.renderStatic(scale);
    (context as unknown as CanvasRenderingContext2D).drawImage(this.staticLayer!, m.left, m.top, m.width, m.height);
    context.save();
    context.translate(m.left, m.top);
    context.scale(scale, scale);
    context.lineJoin = "round";
    setCap(context, "round");
    this.drawDynamic(context);
    context.restore();
    this.drawCourse(context as unknown as CanvasRenderingContext2D, m.left, m.top, scale);
  }

  /** The course progress round the panel: the line on the rim (radar) or the border (square map) from 12 o'clock clockwise,
   *  the part driven in the accent colour, sector ticks, a chequered start / finish and the view car as a dot on the
   *  line. */
  private drawCourse(c: CanvasRenderingContext2D, left: number, top: number, scale: number): void {
    const f = this.courseF;
    if (f < 0) return;
    const size = this.size;
    const half = size / 2;
    const ringR = half - COURSE_INSET;
    const ins = COURSE_INSET;
    const side = size - 2 * ins;
    const cr = Math.max(1, (this.rotating ? half : PANEL_RADIUS) - ins);
    const at = (t: number): CoursePt =>
      this.rotating
        ? ringPoint(t, half, half, ringR, this.coursePt)
        : roundRectPoint(t, ins, ins, side, side, cr, this.coursePt);
    const outline = (): void => {
      c.beginPath();
      if (this.rotating) {
        c.arc(half, half, ringR, -Math.PI / 2, (3 * Math.PI) / 2);
        return;
      }
      // from the top centre, clockwise: the dash below starts there
      c.moveTo(half, ins);
      c.arcTo(size - ins, ins, size - ins, size - ins, cr);
      c.arcTo(size - ins, size - ins, ins, size - ins, cr);
      c.arcTo(ins, size - ins, ins, ins, cr);
      c.arcTo(ins, ins, size - ins, ins, cr);
      c.closePath();
    };
    c.save();
    c.translate(left, top);
    c.scale(scale, scale);
    c.lineCap = "butt";
    c.lineJoin = "round";

    // the line, then the part driven over it
    outline();
    c.strokeStyle = "rgba(255,255,255,0.22)";
    c.lineWidth = COURSE_W;
    c.stroke();
    // the part driven as a path of its own (no dash pattern: a browser that ignores one would stroke the whole outline)
    if (f > 0) {
      c.beginPath();
      if (this.rotating) c.arc(half, half, ringR, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, f));
      else {
        c.moveTo(half, ins);
        for (const pc of roundRectPieces(f, ins, ins, side, side, cr)) {
          if (pc.kind === "line") c.lineTo(pc.x, pc.y);
          else c.arc(pc.cx, pc.cy, pc.r, pc.a0, pc.a1);
        }
      }
      c.strokeStyle = ACCENT;
      c.stroke();
    }

    // sector ticks across the line
    c.strokeStyle = "rgba(255,255,255,0.75)";
    c.lineWidth = 2;
    for (const t of this.opts.courseTicks ?? []) {
      if (!(t > 0 && t < 1)) continue;
      const p = at(t);
      const nx = -Math.sin(p.dir);
      const ny = Math.cos(p.dir);
      c.beginPath();
      c.moveTo(p.x - nx * 5, p.y - ny * 5);
      c.lineTo(p.x + nx * 5, p.y + ny * 5);
      c.stroke();
    }

    // start / finish: a chequered block across the line at 12 o'clock
    const q = 3.5;
    for (let r = 0; r < 3; r++)
      for (let k = 0; k < 2; k++) {
        c.fillStyle = (r + k) % 2 === 0 ? "#ffffff" : "#11161f";
        c.fillRect(half - q + k * q, ins - 1.5 * q + r * q, q, q);
      }

    // the view car: a dot centred on the line (a little past the panel edge: see COURSE_OVERFLOW)
    const p = at(f);
    c.beginPath();
    c.arc(p.x, p.y, COURSE_DOT_R, 0, Math.PI * 2);
    c.strokeStyle = "rgba(10,14,22,0.95)";
    c.lineWidth = 3;
    c.stroke();
    c.fillStyle = this.opts.cars[this.focusIdx]?.color ?? "#ffffff";
    c.fill();
    c.strokeStyle = "#ffffff";
    c.lineWidth = 1.5;
    c.stroke();

    c.restore();
  }

  /** Static layer: boundary, road, bridges, tunnels, start line, boost pads. */
  private drawStatic(context: ICanvasRenderingContext, g: Geom): void {
    const u = g.u;
    context.lineJoin = "round";
    setCap(context, "round");

    // boundary: thin outline of the invisible wall
    if (g.boundary) {
      context.strokeStyle = "rgba(255,110,80,0.45)";
      context.lineWidth = 1.25;
      context.stroke(g.boundary);
    }

    // road: dark outline, then lighter inner stroke
    context.strokeStyle = "rgba(10,14,22,0.95)";
    context.lineWidth = g.outer;
    context.stroke(g.road);
    context.strokeStyle = "#b9c3d1";
    context.lineWidth = g.inner;
    context.stroke(g.road);
    for (const b of g.branches) {
      context.strokeStyle = "rgba(10,14,22,0.95)";
      context.lineWidth = g.outer;
      context.stroke(b);
      context.strokeStyle = "#b9c3d1";
      context.lineWidth = g.inner;
      context.stroke(b);
    }

    // bridges: redrawn last with an extra dark outline so the crossing reads as over/under
    for (const b of g.bridges) {
      context.strokeStyle = "rgba(10,14,22,1)";
      context.lineWidth = g.outer + 3 * u;
      context.stroke(b);
      context.strokeStyle = "#e4eaf2";
      context.lineWidth = g.inner;
      context.stroke(b);
    }

    // tunnels: the road drawn dark with a dashed light centre line (it is under the mountain)
    for (const t of g.tunnels) {
      context.strokeStyle = "rgba(10,14,22,1)";
      context.lineWidth = g.outer;
      context.stroke(t);
      context.strokeStyle = "#5a6574";
      context.lineWidth = g.inner;
      context.stroke(t);
      setCap(context, "butt");
      context.setLineDash([3 * u, 3 * u]);
      context.strokeStyle = "rgba(225,232,242,0.85)";
      context.lineWidth = Math.max(1.5 * u, g.inner * 0.35);
      context.stroke(t);
      context.setLineDash([]);
      setCap(context, "round");
    }

    // start/finish line: white tick with dashed dark overlay = chequered
    setCap(context, "butt");
    context.beginPath();
    context.moveTo(g.startA.x, g.startA.y);
    context.lineTo(g.startB.x, g.startB.y);
    context.strokeStyle = "#ffffff";
    context.lineWidth = 4 * u;
    context.stroke();
    context.setLineDash([2 * u, 2 * u]);
    context.strokeStyle = "#10141c";
    context.lineWidth = 2 * u;
    context.stroke();
    context.setLineDash([]);
    setCap(context, "round");

    // boost pads: orange chevrons along the heading (0 = up, clockwise positive)
    context.strokeStyle = ACCENT;
    context.lineWidth = 2.5 * u * (u > 1 ? 1.4 : 1);
    const cs = u > 1 ? 1.6 : 1;
    for (const p of g.pads) {
      context.save();
      context.translate(p.x, p.y);
      context.rotate(p.heading);
      context.beginPath();
      context.moveTo(-4 * u * cs, 3 * u * cs);
      context.lineTo(0, -2 * u * cs);
      context.lineTo(4 * u * cs, 3 * u * cs);
      context.stroke();
      context.restore();
    }
  }

  /** Rotating radar: the world layer rotated about the player, then the big markers in radar space. */
  private drawRadar(c: CanvasRenderingContext2D, left: number, top: number, scale: number): void {
    const cars = this.opts.cars;
    const fc = cars[this.focusIdx]?.car;
    if (fc) {
      this.focusX = fc.position.x;
      this.focusZ = fc.position.z;
      this.focusH = fc.heading;
    }
    const kR = this.kR;
    const half = this.size / 2;
    const px = this.pivotX;
    const py = this.pivotY;
    const h = this.focusH;
    c.save();
    c.translate(left, top);
    c.scale(scale, scale);
    c.beginPath();
    c.arc(half, half, this.rimR - 1, 0, Math.PI * 2);
    c.clip();

    // world layer: pivot, rotate so the heading is up, then shift the player to the origin
    const layer = this.worldLayer!;
    c.save();
    c.translate(px, py);
    c.rotate(-h);
    c.translate(-this.focusX * kR, this.focusZ * kR);
    c.imageSmoothingEnabled = true;
    c.drawImage(
      layer,
      this.wMinX * kR,
      -this.wMaxZ * kR,
      (layer.width / this.tpm) * kR,
      (layer.height / this.tpm) * kR,
    );
    c.restore();

    c.lineJoin = "round";
    c.lineCap = "round";
    const rp = this.rp;
    const markR = this.rimR - 20;

    if (this.zone) {
      worldToRadar(this.zone.cx - this.focusX, this.zone.cz - this.focusZ, h, kR, px, py, rp);
      this.paintZone(c, rp.x, rp.y, this.zone.r * kR);
    }

    // hazards
    const hs = R.hazardScale;
    for (const hz of this.hazardPx) {
      worldToRadar(hz.wx - this.focusX, hz.wz - this.focusZ, h, kR, px, py, rp);
      if (Math.hypot(rp.x - half, rp.y - half) > this.rimR - 4) continue;
      c.fillStyle = HAZARD_COLORS[hz.k];
      c.strokeStyle = hz.k === "oil" ? "rgba(255,255,255,0.7)" : "rgba(10,14,22,0.95)";
      c.lineWidth = 2;
      c.beginPath();
      if (hz.k === "spikes") c.rect(rp.x - 4 * hs, rp.y - 1.5 * hs, 8 * hs, 3 * hs);
      else if (hz.k === "barrier") c.rect(rp.x - 3 * hs, rp.y - 2 * hs, 6 * hs, 4 * hs);
      else c.arc(rp.x, rp.y, (hz.k === "oil" ? 4 : 2.8) * hs, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    }

    // pickups: diamonds
    const pr = R.pickupR;
    c.fillStyle = PICKUP;
    c.strokeStyle = "rgba(10,14,22,0.95)";
    c.lineWidth = 2.5;
    const pickups = this.opts.pickups;
    for (let i = 0; i < pickups.length; i++) {
      if (!this.pickupActive[i]) continue;
      const p = pickups[i]!.position;
      worldToRadar(p.x - this.focusX, p.z - this.focusZ, h, kR, px, py, rp);
      if (Math.hypot(rp.x - half, rp.y - half) > this.rimR - pr) continue;
      c.beginPath();
      c.moveTo(rp.x, rp.y - pr * 1.25);
      c.lineTo(rp.x + pr, rp.y);
      c.lineTo(rp.x, rp.y + pr * 1.25);
      c.lineTo(rp.x - pr, rp.y);
      c.closePath();
      c.fill();
      c.stroke();
    }

    // next gate: a bold pulsing ring, or a chevron on the rim pointing to it
    const gate = this.opts.checkpoints[this.nextGate];
    if (gate) {
      const red = this.gateMissed;
      const ph = (this.pulseStep % PULSE_STEPS) / PULSE_STEPS;
      worldToRadar(gate.x - this.focusX, gate.z - this.focusZ, h, kR, px, py, rp);
      const clamped = clampToRim(rp.x, rp.y, px, py, half, half, markR, this.rp2);
      const fill = red ? "#ff463c" : "#7fd4ff";
      if (!clamped) {
        c.beginPath();
        c.arc(rp.x, rp.y, R.gateR + ph * 9, 0, Math.PI * 2);
        c.strokeStyle = red ? `rgba(255,70,60,${1 - ph * 0.7})` : `rgba(127,212,255,${1 - ph * 0.7})`;
        c.lineWidth = 3;
        c.stroke();
        c.beginPath();
        c.arc(rp.x, rp.y, R.gateR, 0, Math.PI * 2);
        c.strokeStyle = "rgba(10,14,22,0.95)";
        c.lineWidth = 9;
        c.stroke();
        c.strokeStyle = fill;
        c.lineWidth = 5;
        c.stroke();
      } else {
        this.chevron(c, this.rp2.x, this.rp2.y, Math.atan2(this.rp2.y - py, this.rp2.x - px), 17, fill, 5);
      }
    }

    // other cars: dots with a dark outline, chevrons on the rim when out of range
    for (let i = 0; i < cars.length; i++) {
      if (i === this.arrowIdx || i === this.focusIdx || this.carHidden[i] === 1) continue;
      const cp = cars[i]!.car.position;
      worldToRadar(cp.x - this.focusX, cp.z - this.focusZ, h, kR, px, py, rp);
      const clamped = clampToRim(rp.x, rp.y, px, py, half, half, markR - 2, this.rp2);
      if (clamped) {
        this.chevron(c, this.rp2.x, this.rp2.y, Math.atan2(this.rp2.y - py, this.rp2.x - px), 11, cars[i]!.color, 3.5);
        continue;
      }
      c.beginPath();
      c.arc(rp.x, rp.y, R.carDotR, 0, Math.PI * 2);
      c.fillStyle = cars[i]!.color;
      c.fill();
      c.strokeStyle = "rgba(10,14,22,0.95)";
      c.lineWidth = 4;
      c.stroke();
    }

    // the player: a fixed arrow at the pivot, always pointing up
    const L = R.playerLen;
    c.beginPath();
    c.moveTo(px, py - L);
    c.lineTo(px + L * 0.72, py + L * 0.76);
    c.lineTo(px, py + L * 0.42);
    c.lineTo(px - L * 0.72, py + L * 0.76);
    c.closePath();
    c.fillStyle = cars[this.focusIdx]?.color ?? "#ffffff";
    c.strokeStyle = "rgba(10,14,22,0.95)";
    c.lineWidth = 8;
    c.stroke();
    c.fill();
    c.strokeStyle = "#ffffff";
    c.lineWidth = 3;
    c.stroke();
    c.restore();

    // north marker on the rim (outside the clip so the whole badge shows)
    c.save();
    c.translate(left, top);
    c.scale(scale, scale);
    northOnRim(h, half, half, this.rimR - 15, this.rp2);
    c.beginPath();
    c.arc(this.rp2.x, this.rp2.y, 14, 0, Math.PI * 2);
    c.fillStyle = "rgba(8,12,20,0.9)";
    c.fill();
    c.strokeStyle = "rgba(255,255,255,0.9)";
    c.lineWidth = 2;
    c.stroke();
    c.fillStyle = "#ff5a4a";
    c.font = `800 19px ${HUD_FONT}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("N", this.rp2.x, this.rp2.y + 1);
    c.restore();
  }

  /** A chevron of "radius" r at (x, y), pointing along `angle` (radians, canvas: 0 = right). */
  private chevron(
    c: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    r: number,
    fill: string,
    outline: number,
  ): void {
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    c.beginPath();
    c.moveTo(r, 0);
    c.lineTo(-r * 0.7, r * 0.85);
    c.lineTo(-r * 0.25, 0);
    c.lineTo(-r * 0.7, -r * 0.85);
    c.closePath();
    c.fillStyle = fill;
    c.strokeStyle = "rgba(10,14,22,0.95)";
    c.lineWidth = outline;
    c.stroke();
    c.fill();
    c.restore();
  }

  /** Dynamic layer: gate ring, hazards, pickups, cars. */
  private drawDynamic(context: ICanvasRenderingContext): void {
    if (this.zone) {
      const q = this.toMapTmp(this.zone.cx, this.zone.cz);
      this.paintZone(context, q.x, q.y, this.zone.r * this.k);
    }
    // next gate: pulsing ring (red when missed)
    const gp = this.gatePx[this.nextGate];
    if (gp) {
      const ph = (this.pulseStep % PULSE_STEPS) / PULSE_STEPS;
      const red = this.gateMissed;
      context.beginPath();
      context.arc(gp.x, gp.y, 4 + ph * 6, 0, Math.PI * 2);
      const line = this.nextGate === 0; // the start / finish line is yellow, like its globe
      context.strokeStyle = red
        ? `rgba(255,70,60,${1 - ph * 0.6})`
        : `rgba(${line ? "255,200,50" : "127,212,255"},${1 - ph * 0.7})`;
      context.lineWidth = 2;
      context.stroke();
      context.beginPath();
      context.arc(gp.x, gp.y, 3, 0, Math.PI * 2);
      context.fillStyle = red ? "#ff463c" : line ? "#ffd75a" : "#bfe8ff";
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
      if (i === this.arrowIdx) {
        player = i;
        continue;
      }
      if (this.carHidden[i] === 1) continue;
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
