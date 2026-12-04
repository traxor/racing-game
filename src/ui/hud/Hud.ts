// Hud: Babylon GUI overlay (speed, boost, item slot, lap, position, FPS).
//
// Post-processing: AdvancedDynamicTexture.CreateFullscreenUI renders through a scene Layer. By
// default a foreground layer is drawn BEFORE the camera's post-processes (so bloom/tone mapping/
// vignette/MSAA would hit the HUD). We set `layer.applyPostProcess = false`, which makes Babylon
// draw it in the "after camera post-process" stage instead (LayerSceneComponent registers
// _drawCameraForegroundWithoutPostProcessing there). The lead should verify this visually: the HUD
// should be crisp, with true white text and no bloom halo or vignette darkening.
import { Scene } from "@babylonjs/core/scene";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture";
import { Control } from "@babylonjs/gui/2D/controls/control";
import { Ellipse } from "@babylonjs/gui/2D/controls/ellipse";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock";
import { TUNING } from "../../config/tuning";
import type { ItemId } from "../../types";

export interface HudState {
  speedKmh: number;
  item: ItemId | null;
  boosting: boolean;
  /** completed laps */
  lap: number;
  totalLaps: number;
  position: number;
  totalCars: number;
  fps: number;
}

const FONT = '"Rajdhani", "Segoe UI", "Helvetica Neue", Arial, sans-serif';
const WHITE = "#f4f7fb";
const DIM = "#8fa0b8";
const ACCENT = "#ff9a1f"; // boost / highlights
const PANEL_BG = "rgba(8, 12, 20, 0.55)";

const ITEM_NAMES: Record<ItemId, string> = { missile: "MISSILE" };

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return "th";
  switch (n % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

export class Hud {
  private readonly adt: AdvancedDynamicTexture;

  private readonly speedText: TextBlock;
  private readonly boostLabel: TextBlock;
  private readonly speedBarFill: Rectangle;
  private readonly lapText: TextBlock;
  private readonly posText: TextBlock;
  private readonly posSuffix: TextBlock;
  private readonly posOf: TextBlock;
  private readonly fpsText: TextBlock;
  private readonly slot: Rectangle;
  private readonly slotLabel: TextBlock;
  private readonly slotEmpty: TextBlock;
  private readonly missileIcon: Rectangle;

  // change-detection caches: controls are only touched when the displayed value changes
  private lastSpeed = -1;
  private lastBarPct = -1;
  private lastBoost: boolean | null = null;
  private lastItem: ItemId | null | undefined = undefined;
  private lastLap = "";
  private lastPos = -1;
  private lastTotal = -1;
  private lastFps = -1;
  private popUntil = 0;
  private popping = false;

  constructor(scene: Scene) {
    const adt = AdvancedDynamicTexture.CreateFullscreenUI("hud", true, scene);
    this.adt = adt;
    adt.idealHeight = 1080; // everything below is authored in 1080p pixels and scales with the canvas
    if (adt.layer) adt.layer.applyPostProcess = false; // keep the HUD out of bloom/tone mapping

    const text = (
      txt: string,
      size: number,
      opts: {
        color?: string;
        h?: number;
        v?: number;
        top?: number;
        left?: number;
        width?: string;
        height?: string;
        italic?: boolean;
        weight?: string;
      } = {},
    ): TextBlock => {
      const t = new TextBlock();
      t.text = txt;
      t.fontFamily = FONT;
      t.fontSize = size;
      t.fontWeight = opts.weight ?? "700";
      t.fontStyle = opts.italic ? "italic" : "normal";
      t.color = opts.color ?? WHITE;
      t.horizontalAlignment = opts.h ?? Control.HORIZONTAL_ALIGNMENT_LEFT;
      t.verticalAlignment = opts.v ?? Control.VERTICAL_ALIGNMENT_TOP;
      t.textHorizontalAlignment = opts.h ?? Control.HORIZONTAL_ALIGNMENT_LEFT;
      t.textVerticalAlignment = opts.v ?? Control.VERTICAL_ALIGNMENT_TOP;
      t.top = `${opts.top ?? 0}px`;
      t.left = `${opts.left ?? 0}px`;
      t.width = opts.width ?? "400px";
      t.height = opts.height ?? `${Math.ceil(size * 1.25)}px`;
      t.shadowColor = "rgba(0,0,0,0.75)";
      t.shadowBlur = 6;
      t.shadowOffsetX = 0;
      t.shadowOffsetY = 2;
      t.isHitTestVisible = false;
      return t;
    };
    const box = (w: number, h: number, bg = "transparent"): Rectangle => {
      const r = new Rectangle();
      r.width = `${w}px`;
      r.height = `${h}px`;
      r.thickness = 0;
      r.background = bg;
      r.isHitTestVisible = false;
      return r;
    };

    const R = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    const BOT = Control.VERTICAL_ALIGNMENT_BOTTOM;
    const L = Control.HORIZONTAL_ALIGNMENT_LEFT;
    const TOP = Control.VERTICAL_ALIGNMENT_TOP;

    // ---------------- speed (bottom-right) ----------------
    const speedBox = box(420, 220);
    speedBox.horizontalAlignment = R;
    speedBox.verticalAlignment = BOT;
    speedBox.left = "-44px";
    speedBox.top = "-40px";
    adt.addControl(speedBox);

    this.speedText = text("0", 150, { h: R, top: 0, italic: true, weight: "800", width: "300px", height: "160px" });
    this.speedText.left = "-110px"; // leave room for the unit label
    speedBox.addControl(this.speedText);

    const unit = text("KM/H", 34, { h: R, v: TOP, top: 96, color: DIM, italic: true, width: "110px", height: "44px" });
    speedBox.addControl(unit);

    this.boostLabel = text("BOOST", 30, { h: R, v: TOP, top: 54, color: ACCENT, italic: true, width: "110px", height: "40px" });
    this.boostLabel.alpha = 0;
    speedBox.addControl(this.boostLabel);

    const barTrack = box(400, 10, "rgba(255,255,255,0.18)");
    barTrack.horizontalAlignment = R;
    barTrack.verticalAlignment = BOT;
    barTrack.top = "-14px";
    barTrack.cornerRadius = 5;
    speedBox.addControl(barTrack);

    this.speedBarFill = box(0, 10, WHITE);
    this.speedBarFill.width = "0%";
    this.speedBarFill.horizontalAlignment = L;
    this.speedBarFill.cornerRadius = 5;
    barTrack.addControl(this.speedBarFill);

    // ---------------- item slot (top-left) ----------------
    const slot = new Rectangle();
    slot.width = "168px";
    slot.height = "168px";
    slot.cornerRadius = 20;
    slot.thickness = 3;
    slot.color = "rgba(255,255,255,0.75)";
    slot.background = PANEL_BG;
    slot.horizontalAlignment = L;
    slot.verticalAlignment = TOP;
    slot.left = "40px";
    slot.top = "36px";
    slot.isHitTestVisible = false;
    adt.addControl(slot);
    this.slot = slot;

    this.slotLabel = text("ITEM", 22, { h: Control.HORIZONTAL_ALIGNMENT_CENTER, top: 10, color: DIM, width: "168px", height: "28px" });
    slot.addControl(this.slotLabel);

    this.slotEmpty = text("-", 72, {
      h: Control.HORIZONTAL_ALIGNMENT_CENTER,
      v: Control.VERTICAL_ALIGNMENT_CENTER,
      color: "rgba(255,255,255,0.25)",
      width: "168px",
      height: "90px",
      top: 8,
    });
    slot.addControl(this.slotEmpty);

    // missile icon: a rotated group of simple shapes
    const icon = box(110, 40);
    icon.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    icon.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    icon.top = "6px";
    icon.rotation = -0.55;
    const body = box(76, 16, "#d9dee6");
    body.cornerRadius = 6;
    body.left = "0px";
    icon.addControl(body);
    const nose = new Ellipse();
    nose.width = "30px";
    nose.height = "16px";
    nose.thickness = 0;
    nose.background = "#e8412f";
    nose.left = "44px";
    nose.isHitTestVisible = false;
    icon.addControl(nose);
    const stripe = box(10, 16, "#e8412f");
    stripe.left = "16px";
    icon.addControl(stripe);
    for (const dy of [-13, 13]) {
      const fin = box(18, 8, "#9aa4b4");
      fin.left = "-30px";
      fin.top = `${dy}px`;
      icon.addControl(fin);
    }
    const flame = new Ellipse();
    flame.width = "26px";
    flame.height = "11px";
    flame.thickness = 0;
    flame.background = ACCENT;
    flame.left = "-52px";
    flame.isHitTestVisible = false;
    icon.addControl(flame);
    icon.isVisible = false;
    slot.addControl(icon);
    this.missileIcon = icon;

    // ---------------- lap + position (top-right) ----------------
    const topRight = box(360, 200);
    topRight.horizontalAlignment = R;
    topRight.verticalAlignment = TOP;
    topRight.left = "-44px";
    topRight.top = "30px";
    adt.addControl(topRight);

    this.lapText = text("LAP 1/3", 46, { h: R, top: 0, italic: true, width: "320px", height: "56px" });
    topRight.addControl(this.lapText);

    this.posText = text("1", 128, { h: R, top: 40, italic: true, weight: "800", width: "170px", height: "150px" });
    this.posText.left = "-120px";
    topRight.addControl(this.posText);

    this.posSuffix = text("st", 46, { h: R, top: 70, italic: true, color: WHITE, width: "70px", height: "56px" });
    this.posSuffix.left = "-52px";
    topRight.addControl(this.posSuffix);

    this.posOf = text("/ 4", 36, { h: R, top: 118, color: DIM, italic: true, width: "110px", height: "46px" });
    topRight.addControl(this.posOf);

    // ---------------- fps (top-left, under the slot) ----------------
    this.fpsText = text("", 20, { h: L, top: 214, left: 44, color: DIM, width: "160px", height: "26px", weight: "600" });
    adt.addControl(this.fpsText);
  }

  update(s: HudState): void {
    // speed number + bar
    const speed = Math.max(0, Math.round(s.speedKmh));
    if (speed !== this.lastSpeed) {
      this.lastSpeed = speed;
      this.speedText.text = String(speed);
      const pct = Math.min(speed / TUNING.hud.speedBarMaxKmh, 1);
      const pct2 = Math.round(pct * 200) / 2; // 0.5% steps
      if (pct2 !== this.lastBarPct) {
        this.lastBarPct = pct2;
        this.speedBarFill.width = `${pct2}%`;
      }
    }

    if (s.boosting !== this.lastBoost) {
      this.lastBoost = s.boosting;
      this.boostLabel.alpha = s.boosting ? 1 : 0;
      this.speedText.color = s.boosting ? "#ffd9a0" : WHITE;
      this.speedBarFill.background = s.boosting ? ACCENT : WHITE;
    }

    // item slot
    if (s.item !== this.lastItem) {
      const had = this.lastItem !== undefined && this.lastItem !== null;
      this.lastItem = s.item;
      const has = s.item !== null;
      this.missileIcon.isVisible = s.item === "missile";
      this.slotEmpty.isVisible = !has;
      this.slotLabel.text = has ? ITEM_NAMES[s.item as ItemId] : "ITEM";
      this.slotLabel.color = has ? WHITE : DIM;
      this.slot.color = has ? ACCENT : "rgba(255,255,255,0.75)";
      if (has && !had) {
        this.popUntil = performance.now() + 260; // little "pop" when an item is picked up
        this.popping = true;
      }
    }
    if (this.popping) {
      const left = this.popUntil - performance.now();
      if (left <= 0) {
        this.popping = false;
        this.slot.scaleX = 1;
        this.slot.scaleY = 1;
      } else {
        const k = 1 + 0.18 * Math.sin((left / 260) * Math.PI);
        this.slot.scaleX = k;
        this.slot.scaleY = k;
      }
    }

    // lap: show the lap being driven (completed + 1), clamped
    const lapStr = `LAP ${Math.min(s.lap + 1, s.totalLaps)}/${s.totalLaps}`;
    if (lapStr !== this.lastLap) {
      this.lastLap = lapStr;
      this.lapText.text = lapStr;
    }

    if (s.position !== this.lastPos) {
      this.lastPos = s.position;
      this.posText.text = String(s.position);
      this.posSuffix.text = ordinal(s.position);
    }
    if (s.totalCars !== this.lastTotal) {
      this.lastTotal = s.totalCars;
      this.posOf.text = `/ ${s.totalCars}`;
    }

    const fps = Math.round(s.fps);
    if (fps !== this.lastFps) {
      this.lastFps = fps;
      this.fpsText.text = `${fps} FPS`;
    }
  }

  dispose(): void {
    this.adt.dispose();
  }
}
