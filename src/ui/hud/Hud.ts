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
import { formatTime } from "../menu/menuLogic";
import { Minimap } from "./Minimap";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { ItemId, RacePhase, Spot } from "../../types";
import type { Car } from "../../vehicle/Car";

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
  /** Race flow (see RacePhase in src/types.ts). */
  phase: RacePhase;
  /** Seconds left in the countdown, sim time (3 -> 0). Drives "3", "2", "1". */
  countdown: number;
  /** Seconds since GO (sim time); shows "GO!" while < TUNING.race.goBannerSeconds and phase is racing. */
  raceTime: number;
  /** Time on the lap being driven, seconds. */
  lapTime: number;
  /** Fastest completed lap this race, or null. */
  bestLap: number | null;
  /** The most recently completed lap, for the split toast (show while raceTime - completedAt < TUNING.hud.lapToastSeconds). */
  lastLap: { index: number; time: number; completedAt: number; deltaToBest: number | null } | null;
  /** Player's finish time once phase is "finished", else null. */
  finishTime: number | null;
}

/** Static data for the minimap, given once at construction. Markers are read live every update. */
export interface HudOptions {
  /** Centreline, x/z used (world +X right, +Z up on the map; north-up, never rotates). */
  waypoints: readonly Vector3[];
  /** Arc-length ranges of bridge decks (map.bridges), in metres from the start line. */
  bridges: readonly { from: number; to: number }[];
  /** Spacing of `waypoints` along the arc, metres (track.length / waypoints.length). */
  waypointStep: number;
  roadHalfWidth: number;
  boostPads: readonly Spot[];
  /** Live pickups: hidden on the map while inactive. */
  pickups: readonly { readonly position: Vector3; readonly active: boolean }[];
  /** Live cars; the player is drawn as a heading arrow, the rest as dots in `color` (CSS colour). */
  cars: readonly { readonly car: Car; readonly color: string; readonly isPlayer: boolean }[];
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
  private readonly minimap: Minimap;

  // countdown / banners
  private readonly lamps: Ellipse[] = [];
  private readonly lampRow: Rectangle;
  private readonly countText: TextBlock;
  private readonly goText: TextBlock;
  private readonly timerText: TextBlock;
  private readonly subTimerText: TextBlock;
  private readonly toast: Rectangle;
  private readonly toastText: TextBlock;
  private readonly toastDelta: TextBlock;
  private readonly finishBox: Rectangle;
  private readonly finishSub: TextBlock;
  private lastCountN = -1;
  private lastLamps = "";
  private lastTimer = "";
  private lastSubTimer = "";
  private lastToastKey = "";
  private lastFinishKey = "";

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

  constructor(scene: Scene, opts: HudOptions) {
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

    // ---------------- minimap (bottom-left) ----------------
    this.minimap = new Minimap(TUNING.hud.minimapSizePx, opts);
    this.minimap.horizontalAlignment = L;
    this.minimap.verticalAlignment = BOT;
    this.minimap.left = "40px";
    this.minimap.top = "-40px";
    adt.addControl(this.minimap);

    // ---------------- timer (top centre) ----------------
    const C = Control.HORIZONTAL_ALIGNMENT_CENTER;
    const MID = Control.VERTICAL_ALIGNMENT_CENTER;
    this.timerText = text("0:00.000", 72, { h: C, top: 28, italic: true, weight: "800", width: "520px", height: "86px" });
    adt.addControl(this.timerText);
    this.subTimerText = text("LAP 0:00.000   BEST -:--.---", 32, { h: C, top: 110, color: DIM, italic: true, width: "640px", height: "40px" });
    adt.addControl(this.subTimerText);

    // lap split toast
    this.toast = box(520, 64);
    this.toast.horizontalAlignment = C;
    this.toast.verticalAlignment = TOP;
    this.toast.top = "158px";
    this.toast.isVisible = false;
    adt.addControl(this.toast);
    this.toastText = text("", 40, { h: C, top: 8, italic: true, width: "520px", height: "50px" });
    this.toastText.left = "-70px";
    this.toastText.width = "380px";
    this.toastText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    this.toast.addControl(this.toastText);
    this.toastDelta = text("", 40, { h: C, top: 8, italic: true, width: "180px", height: "50px" });
    this.toastDelta.left = "230px";
    this.toastDelta.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.toast.addControl(this.toastDelta);

    // ---------------- countdown (centre) ----------------
    this.lampRow = box(260, 60);
    this.lampRow.verticalAlignment = MID;
    this.lampRow.top = "-250px";
    this.lampRow.isVisible = false;
    adt.addControl(this.lampRow);
    for (let i = 0; i < 3; i++) {
      const lamp = new Ellipse();
      lamp.width = "56px";
      lamp.height = "56px";
      lamp.thickness = 4;
      lamp.color = "rgba(0,0,0,0.6)";
      lamp.background = "rgba(255,255,255,0.15)";
      lamp.left = `${(i - 1) * 88}px`;
      lamp.isHitTestVisible = false;
      this.lampRow.addControl(lamp);
      this.lamps.push(lamp);
    }
    this.countText = text("3", 260, { h: C, v: MID, italic: true, weight: "800", width: "400px", height: "300px", top: -50 });
    this.countText.isVisible = false;
    adt.addControl(this.countText);
    this.goText = text("GO!", 260, { h: C, v: MID, italic: true, weight: "800", color: ACCENT, width: "700px", height: "300px", top: -50 });
    this.goText.isVisible = false;
    adt.addControl(this.goText);

    // ---------------- finish banner (centre) ----------------
    this.finishBox = box(900, 330);
    this.finishBox.verticalAlignment = MID;
    this.finishBox.top = "-60px";
    this.finishBox.isVisible = false;
    adt.addControl(this.finishBox);
    const finishTitle = text("FINISH", 190, { h: C, top: 0, italic: true, weight: "800", width: "900px", height: "230px" });
    this.finishBox.addControl(finishTitle);
    this.finishSub = text("", 76, { h: C, top: 220, italic: true, color: ACCENT, width: "900px", height: "96px" });
    this.finishBox.addControl(this.finishSub);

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

    this.updateRaceFlow(s);
    this.minimap.update();

    const fps = Math.round(s.fps);
    if (fps !== this.lastFps) {
      this.lastFps = fps;
      this.fpsText.text = `${fps} FPS`;
    }
  }

  private updateRaceFlow(s: HudState): void {
    const countdown = s.phase === "countdown";
    const go = s.phase === "racing" && s.raceTime < TUNING.race.goBannerSeconds;

    // countdown number + lamps
    const n = countdown ? Math.max(1, Math.ceil(s.countdown)) : 0;
    if (countdown) {
      if (n !== this.lastCountN) {
        this.lastCountN = n;
        this.countText.text = String(n);
        this.countText.isVisible = true;
      }
      const f = Math.min(Math.max(n - s.countdown, 0), 1); // progress through this second
      const sc = 1.4 - 0.4 * f;
      this.countText.scaleX = sc;
      this.countText.scaleY = sc;
      this.countText.alpha = 1 - f * f;
    } else if (this.lastCountN !== 0) {
      this.lastCountN = 0;
      this.countText.isVisible = false;
    }
    const lampKey = countdown ? `r${4 - n}` : go ? "g" : "";
    if (lampKey !== this.lastLamps) {
      this.lastLamps = lampKey;
      this.lampRow.isVisible = lampKey !== "";
      for (let i = 0; i < 3; i++) {
        const lamp = this.lamps[i]!;
        if (lampKey === "g") lamp.background = "#4ade80";
        else lamp.background = i < 4 - n ? "#ff3b30" : "rgba(255,255,255,0.15)";
      }
    }
    if (go) {
      const f = s.raceTime / TUNING.race.goBannerSeconds;
      this.goText.isVisible = true;
      this.goText.alpha = Math.min(1, (1 - f) * 3);
      const sc = 1 + 0.25 * f;
      this.goText.scaleX = sc;
      this.goText.scaleY = sc;
      this.lampRow.alpha = this.goText.alpha;
    } else if (this.goText.isVisible) {
      this.goText.isVisible = false;
      this.lampRow.alpha = 1;
    }

    // timers
    const total = s.phase === "finished" && s.finishTime !== null ? s.finishTime : countdown ? 0 : s.raceTime;
    const timer = formatTime(total);
    if (timer !== this.lastTimer) {
      this.lastTimer = timer;
      this.timerText.text = timer;
    }
    const lapT = countdown ? 0 : s.lapTime;
    const sub = `LAP ${formatTime(lapT)}   BEST ${s.bestLap === null ? "-:--.---" : formatTime(s.bestLap)}`;
    if (sub !== this.lastSubTimer) {
      this.lastSubTimer = sub;
      this.subTimerText.text = sub;
    }

    // lap split toast
    const ll = s.lastLap;
    const age = ll ? s.raceTime - ll.completedAt : Infinity;
    const showToast =
      ll !== null && s.phase !== "finished" && age >= 0 && age < TUNING.hud.lapToastSeconds && s.lap < s.totalLaps;
    if (showToast && ll) {
      const key = `${ll.index}|${ll.time}|${ll.deltaToBest}`;
      if (key !== this.lastToastKey) {
        this.lastToastKey = key;
        this.toastText.text = `LAP ${ll.index}  ${formatTime(ll.time)}`;
        const d = ll.deltaToBest;
        if (d === null) {
          this.toastDelta.text = "";
        } else {
          this.toastDelta.text = `${d < 0 ? "-" : "+"}${Math.abs(d).toFixed(3)}`;
          this.toastDelta.color = d < 0 ? "#4ade80" : "#ff5a4d";
        }
      }
      this.toast.isVisible = true;
      this.toast.alpha = Math.min(1, (TUNING.hud.lapToastSeconds - age) / 0.4);
    } else if (this.toast.isVisible) {
      this.toast.isVisible = false;
    }

    // finish banner
    if (s.phase === "finished") {
      const key = `${s.position}|${s.finishTime}`;
      if (key !== this.lastFinishKey) {
        this.lastFinishKey = key;
        this.finishSub.text = `${s.position}${ordinal(s.position)}   ${s.finishTime === null ? "" : formatTime(s.finishTime)}`;
      }
      this.finishBox.isVisible = true;
    } else if (this.finishBox.isVisible) {
      this.finishBox.isVisible = false;
      this.lastFinishKey = "";
    }
  }

  dispose(): void {
    this.adt.dispose();
  }
}
