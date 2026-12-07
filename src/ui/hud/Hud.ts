// Hud: Babylon GUI overlay (speed, boost, item slots, lap, position, FPS).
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
import { DamageDiagram, shieldCss } from "./DamageDiagram";
import { Minimap } from "./Minimap";
import type { HazardMark } from "./Minimap";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Checkpoint } from "../../track/TrackLayout";
import type { ItemId, RacePhase, Spot } from "../../types";
import { isShield, itemMeta } from "../../weapons/loadout";
import type { Loadout, MountedItem } from "../../weapons/loadout";
import type { Car } from "../../vehicle/Car";

export interface HudState {
  speedKmh: number;
  /** Player hit points and the maximum (health bar). */
  health: number;
  maxHealth: number;
  /** Per-part damage 0..100 (DAMAGE_PARTS order), drawn as the damage diagram. */
  damage: readonly number[];
  /** Health reached 0: "WRECKED" banner. */
  wrecked: boolean;
  /** Seconds until the wreck respawns (sim time). */
  wreckRespawnIn: number;
  /** Undrivable and still for a while (flipped, wedged, wheels in the air): "press R to reset" hint. */
  stuckHint: boolean;
  /** Water depth at the car, metres: past TUNING.damage.water.damageDepth the engine floods ("WATER" warning). */
  waterDepth: number;
  /** What is mounted on the car: the roof item (big slot), the front and rear mounts (small slots). */
  loadout: Loadout;
  /** The roof gatling is overheated (its heat bar flashes red until it has cooled). */
  gunLocked: boolean;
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
  /** Gate the player must cross next (minimap marker). */
  nextCheckpoint: number;
  /** A later gate was crossed while `nextCheckpoint` is still missing: "MISSED CHECKPOINT". */
  missedCheckpoint: boolean;
  /** Driving against the track direction for a while: "WRONG WAY". */
  wrongWay: boolean;
  /** Last in-order gate pass (flash "CHECKPOINT +split" while raceTime - time < ~2 s), or null. `delta`
   *  = lap time at the gate minus the same gate on the best lap (null: no best lap yet). */
  checkpoint: { serial: number; index: number; time: number; delta: number | null } | null;
  /** 0..1: how close the player is to the invisible boundary (0 = more than 5 m away). Edge glow. */
  boundaryGlow: number;
  /** A homing projectile is aimed at the player and close: the side it comes from and its distance (m), else null. */
  incoming: { side: "front" | "left" | "right" | "rear"; distance: number } | null;
  /** Live road hazards (oil, spikes, barriers, mines) for the minimap marks. */
  hazards: readonly HazardMark[];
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
  /** Closed boundary contours (x, z): drawn as a thin outline on the minimap. */
  boundary: readonly (readonly { x: number; z: number }[])[];
  /** Gates; the next one is marked on the minimap (pulsing ring, red when missed). */
  checkpoints: readonly Checkpoint[];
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

/** The "CHECKPOINT +split" flash stays up this long (sim seconds). */
const CP_FLASH_SECONDS = 2;

const ITEM_NAMES: Record<ItemId, string> = {
  missile: "SEEKER",
  darts: "DARTS",
  tailgunner: "TAIL-GUN",
  hornet: "HORNET",
  flares: "FLARES",
  gatling: "GATLING",
  ramplate: "RAM PLATE",
  rearguard: "REAR GUARD",
  oil: "OIL",
  spikes: "SPIKES",
  barrier: "BARRIER",
  mine: "MINE",
};
/** Colour and big mark of each roof item in the big slot (the Seeker has its icon instead of a mark). */
const ITEM_STYLE: Record<ItemId, { color: string; mark: string }> = {
  missile: { color: "#ff6a2b", mark: "" },
  darts: { color: "#ffd24a", mark: "III" },
  tailgunner: { color: "#5ad0ff", mark: "<<" },
  hornet: { color: "#ffc83a", mark: "::" },
  flares: { color: "#fff0b0", mark: "*" },
  gatling: { color: "#ff9a3a", mark: "////" },
  ramplate: { color: "#c8ced6", mark: "" },
  rearguard: { color: "#9fb4c8", mark: "" },
  oil: { color: "#8a8fa0", mark: "" },
  spikes: { color: "#b8bcc4", mark: "" },
  barrier: { color: "#f2f2ee", mark: "" },
  mine: { color: "#ff4a3a", mark: "" },
};
const INCOMING_ARROW = { front: "\u25B2", left: "\u25C4", right: "\u25BA", rear: "\u25BC" } as const;

/** One small mount slot of the item panel. */
interface MiniSlot {
  box: Rectangle;
  label: TextBlock;
  name: TextBlock;
  /** Shield hit point bar (shown while a shield is mounted). */
  track: Rectangle;
  fill: Rectangle;
}

const MINI_BAR_W = 104;

/** What a slot displays for `m` (also its change-detection key): the item name, with charges or shield hit points. */
function slotText(m: MountedItem | null): string {
  if (m === null) return "";
  const name = ITEM_NAMES[m.id];
  if (isShield(m)) return `${name}|${Math.ceil(m.hp)}|${Math.ceil(m.ttl)}`;
  return m.charges > 1 ? `${name} x${m.charges}` : name;
}

/** A mounted shield's hit points as a fraction of full, or null (nothing / not a shield). */
function shieldFrac(m: MountedItem | null): number | null {
  return m !== null && isShield(m) ? m.hp / itemMeta(m.id).shield!.hp : null;
}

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
  /** Gatling heat bar in the roof slot (track, fill) and the overheat label. */
  private readonly heatTrack: Rectangle;
  private readonly heatFill: Rectangle;
  private lastHeatPct = -1;
  /** The small FRONT / REAR slots next to the big ROOF slot. */
  private readonly miniSlots: MiniSlot[] = [];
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

  // checkpoints / warnings
  private readonly glowOuter: Rectangle;
  private readonly glowInner: Rectangle;
  private readonly missedBox: Rectangle;
  private readonly wrongBox: Rectangle;
  private readonly incomingBox: Rectangle;
  private readonly incomingText: TextBlock;
  private lastIncoming = "";
  private readonly cpBox: Rectangle;
  private readonly cpText: TextBlock;
  private readonly cpDelta: TextBlock;
  private lastGlow = -1;
  private lastCpSerial = -1;
  private lastWrongTop = "";

  // health / wreck / water
  private readonly healthFill: Rectangle;
  private readonly healthText: TextBlock;
  private readonly hitFlash: Rectangle;
  private readonly damageDiagram: DamageDiagram;
  private readonly wreckBox: Rectangle;
  private readonly wreckSub: TextBlock;
  private readonly stuckBox: Rectangle;
  private readonly waterBox: Rectangle;
  private readonly waterGlow: Rectangle;
  private lastHealth = -1;
  private lastHealthPct = -1;
  private lastWreckSub = "";
  private flashUntil = 0;

  // change-detection caches: controls are only touched when the displayed value changes
  private lastSpeed = -1;
  private lastBarPct = -1;
  private lastBoost: boolean | null = null;
  /** Per mount (roof, front, rear): what the slot shows ("" empty), null before the first update. */
  private readonly lastSlotKeys: (string | null)[] = [null, null, null];
  private lastLap = "";
  private lastPos = -1;
  private lastTotal = -1;
  private lastFps = -1;
  /** Pickup "pop" per mount: when it ends (performance.now ms; 0 = idle). */
  private readonly popUntil = [0, 0, 0];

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

    // ---------------- health (bottom-right, under the speed bar) ----------------
    const healthTrack = box(340, 10, "rgba(255,255,255,0.18)");
    healthTrack.horizontalAlignment = R;
    healthTrack.verticalAlignment = BOT;
    healthTrack.left = "-44px";
    healthTrack.top = "-24px";
    healthTrack.cornerRadius = 5;
    adt.addControl(healthTrack);
    this.healthFill = box(0, 10, "#4ade80");
    this.healthFill.width = "100%";
    this.healthFill.horizontalAlignment = L;
    this.healthFill.cornerRadius = 5;
    healthTrack.addControl(this.healthFill);
    this.healthText = text("HP 100", 24, { h: R, v: BOT, color: DIM, italic: true, width: "70px", height: "30px", weight: "700" });
    this.healthText.left = "-394px";
    this.healthText.top = "-14px";
    this.healthText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    adt.addControl(this.healthText);

    // per-part damage diagram: left of the speed readout, bottom aligned with the HP bar
    this.damageDiagram = new DamageDiagram();
    this.damageDiagram.root.horizontalAlignment = R;
    this.damageDiagram.root.verticalAlignment = BOT;
    this.damageDiagram.root.left = "-490px";
    this.damageDiagram.root.top = "-24px";
    adt.addControl(this.damageDiagram.root);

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

    this.slotLabel = text("ROOF", 22, { h: Control.HORIZONTAL_ALIGNMENT_CENTER, top: 10, color: DIM, width: "168px", height: "28px" });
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

    // gatling heat bar along the bottom of the roof slot (shown only while a gatling is mounted)
    const heatTrack = box(140, 12, "rgba(255,255,255,0.18)");
    heatTrack.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
    heatTrack.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    heatTrack.top = "-14px";
    heatTrack.cornerRadius = 6;
    heatTrack.isVisible = false;
    slot.addControl(heatTrack);
    const heatFill = box(0, 12, "#ffb347");
    heatFill.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    heatFill.cornerRadius = 6;
    heatTrack.addControl(heatFill);
    this.heatTrack = heatTrack;
    this.heatFill = heatFill;

    // FRONT / REAR mounts: two small slots to the right of the roof slot
    [
      ["FRONT", 36],
      ["REAR", 128],
    ].forEach(([title, top]) => {
      const box = new Rectangle();
      box.width = "128px";
      box.height = "76px";
      box.cornerRadius = 14;
      box.thickness = 2;
      box.color = "rgba(255,255,255,0.55)";
      box.background = PANEL_BG;
      box.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
      box.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
      box.left = "218px";
      box.top = `${top as number}px`;
      box.isHitTestVisible = false;
      adt.addControl(box);
      const label = text(title as string, 16, { h: Control.HORIZONTAL_ALIGNMENT_CENTER, top: 6, color: DIM, width: "128px", height: "22px" });
      box.addControl(label);
      const name = text("-", 22, {
        h: Control.HORIZONTAL_ALIGNMENT_CENTER,
        v: Control.VERTICAL_ALIGNMENT_CENTER,
        top: 12,
        color: "rgba(255,255,255,0.25)",
        width: "128px",
        height: "32px",
      });
      box.addControl(name);
      const track = new Rectangle();
      track.width = `${MINI_BAR_W}px`;
      track.height = "9px";
      track.thickness = 0;
      track.cornerRadius = 4;
      track.background = "rgba(255,255,255,0.18)";
      track.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
      track.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
      track.top = "-9px";
      track.isVisible = false;
      track.isHitTestVisible = false;
      box.addControl(track);
      const fill = new Rectangle();
      fill.width = "0px";
      fill.height = "9px";
      fill.thickness = 0;
      fill.cornerRadius = 4;
      fill.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
      fill.isHitTestVisible = false;
      track.addControl(fill);
      this.miniSlots.push({ box, label, name, track, fill });
    });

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

    // ---------------- checkpoint flash / warnings ----------------
    this.cpBox = box(560, 56);
    this.cpBox.horizontalAlignment = C;
    this.cpBox.verticalAlignment = TOP;
    this.cpBox.top = "232px";
    this.cpBox.isVisible = false;
    adt.addControl(this.cpBox);
    this.cpText = text("", 34, { h: C, top: 6, italic: true, color: "#bfe3ff", width: "400px", height: "44px" });
    this.cpText.left = "-80px";
    this.cpText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    this.cpBox.addControl(this.cpText);
    this.cpDelta = text("", 34, { h: C, top: 6, italic: true, width: "160px", height: "44px" });
    this.cpDelta.left = "210px";
    this.cpDelta.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.cpBox.addControl(this.cpDelta);

    this.missedBox = box(1000, 130);
    this.missedBox.horizontalAlignment = C;
    this.missedBox.verticalAlignment = TOP;
    this.missedBox.top = "300px";
    this.missedBox.isVisible = false;
    adt.addControl(this.missedBox);
    this.missedBox.addControl(text("MISSED CHECKPOINT", 72, { h: C, top: 0, italic: true, weight: "800", color: "#ff5a4d", width: "1000px", height: "86px" }));
    this.missedBox.addControl(text("Go back through the gate  -  R resets to the last checkpoint", 30, { h: C, top: 90, italic: true, color: WHITE, width: "1000px", height: "38px", weight: "600" }));

    this.wrongBox = box(800, 100);
    this.wrongBox.horizontalAlignment = C;
    this.wrongBox.verticalAlignment = TOP;
    this.wrongBox.top = "300px";
    this.wrongBox.isVisible = false;
    adt.addControl(this.wrongBox);
    this.wrongBox.addControl(text("WRONG WAY", 84, { h: C, top: 0, italic: true, weight: "800", color: ACCENT, width: "800px", height: "100px" }));

    // incoming homing projectile: red "MISSILE <side>" above the bottom centre (drives flare use)
    this.incomingBox = box(700, 90);
    this.incomingBox.horizontalAlignment = C;
    this.incomingBox.verticalAlignment = BOT;
    this.incomingBox.top = "-230px";
    this.incomingBox.isVisible = false;
    adt.addControl(this.incomingBox);
    this.incomingText = text("MISSILE", 72, { h: C, top: 0, italic: true, weight: "800", color: "#ff3b2e", width: "700px", height: "90px" });
    this.incomingBox.addControl(this.incomingText);

    // stuck hint: small text above the bottom centre (manual reset; the game never does it by itself)
    this.stuckBox = box(760, 56);
    this.stuckBox.horizontalAlignment = C;
    this.stuckBox.verticalAlignment = BOT;
    this.stuckBox.top = "-120px";
    this.stuckBox.isVisible = false;
    adt.addControl(this.stuckBox);
    this.stuckBox.addControl(text("STUCK?  Press R / Y to reset", 40, { h: C, top: 0, italic: true, weight: "800", color: WHITE, width: "760px", height: "56px" }));

    // boundary proximity: red edge glow (two nested borders)
    const glow = (thickness: number): Rectangle => {
      const r = new Rectangle();
      r.width = "100%";
      r.height = "100%";
      r.thickness = thickness;
      r.color = "#ff4a2a";
      r.background = "transparent";
      r.alpha = 0;
      r.isVisible = false;
      r.isHitTestVisible = false;
      adt.addControl(r);
      return r;
    };
    this.glowOuter = glow(34);
    this.glowInner = glow(12);

    // damage taken: short red edge flash
    this.hitFlash = new Rectangle();
    this.hitFlash.width = "100%";
    this.hitFlash.height = "100%";
    this.hitFlash.thickness = 28;
    this.hitFlash.color = "#ff1f1f";
    this.hitFlash.background = "transparent";
    this.hitFlash.alpha = 0;
    this.hitFlash.isVisible = false;
    this.hitFlash.isHitTestVisible = false;
    adt.addControl(this.hitFlash);

    // water: blue edge tint + warning (engine flooding)
    this.waterGlow = new Rectangle();
    this.waterGlow.width = "100%";
    this.waterGlow.height = "100%";
    this.waterGlow.thickness = 40;
    this.waterGlow.color = "#2aa8ff";
    this.waterGlow.background = "transparent";
    this.waterGlow.alpha = 0;
    this.waterGlow.isVisible = false;
    this.waterGlow.isHitTestVisible = false;
    adt.addControl(this.waterGlow);
    this.waterBox = box(900, 100);
    this.waterBox.horizontalAlignment = C;
    this.waterBox.verticalAlignment = MID;
    this.waterBox.top = "-190px";
    this.waterBox.isVisible = false;
    adt.addControl(this.waterBox);
    this.waterBox.addControl(text("WATER  -  ENGINE FLOODING", 56, { h: C, top: 0, italic: true, weight: "800", color: "#6cc8ff", width: "900px", height: "70px" }));

    // wrecked banner (centre)
    this.wreckBox = box(1000, 260);
    this.wreckBox.verticalAlignment = MID;
    this.wreckBox.top = "-60px";
    this.wreckBox.isVisible = false;
    adt.addControl(this.wreckBox);
    this.wreckBox.addControl(text("WRECKED", 170, { h: C, top: 0, italic: true, weight: "800", color: "#ff4a3a", width: "1000px", height: "200px" }));
    this.wreckSub = text("", 64, { h: C, top: 190, italic: true, color: WHITE, width: "1000px", height: "76px" });
    this.wreckBox.addControl(this.wreckSub);

    // ---------------- fps (top-left, under the slot) ----------------
    this.fpsText = text("", 20, { h: L, top: 222, left: 44, color: DIM, width: "160px", height: "26px", weight: "600" });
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

    // item slots: roof (big), front and rear (small); the pickup "pop" plays on the slot that changed
    const mounted = [s.loadout.roof, s.loadout.front, s.loadout.rear];
    const popBoxes: Rectangle[] = [this.slot, this.miniSlots[0]!.box, this.miniSlots[1]!.box];
    for (let k = 0; k < 3; k++) {
      const m = mounted[k]!;
      const key = slotText(m);
      const last = this.lastSlotKeys[k];
      if (key === last) continue;
      const had = last !== null && last !== "";
      this.lastSlotKeys[k] = key;
      const has = m !== null;
      if (k === 0) {
        this.missileIcon.isVisible = m !== null && m.id === "missile";
        const style = m ? ITEM_STYLE[m.id] : null;
        this.slotEmpty.isVisible = !has || (style !== null && style.mark !== "");
        this.slotEmpty.text = style ? style.mark : "-";
        this.slotEmpty.color = style ? style.color : "rgba(255,255,255,0.25)";
        this.slotLabel.text = has ? key : "ROOF";
        this.slotLabel.color = has ? WHITE : DIM;
        this.slot.color = style ? style.color : "rgba(255,255,255,0.75)";
      } else {
        const mini = this.miniSlots[k - 1]!;
        const shield = m !== null && isShield(m);
        const title = k === 1 ? "FRONT" : "REAR";
        // a shield shows its name small, an HP bar and its seconds left; other items just their name and charges
        mini.name.text = has ? (shield ? ITEM_NAMES[m!.id] : key) : "-";
        mini.name.fontSize = shield ? 17 : 22;
        mini.name.top = shield ? "4px" : "12px";
        mini.label.text = shield ? `${title} ${Math.ceil(m!.ttl)}s` : title;
        mini.name.color = has ? WHITE : "rgba(255,255,255,0.25)";
        const color = m ? ITEM_STYLE[m.id].color : ACCENT;
        mini.label.color = has ? color : DIM;
        mini.box.color = has ? color : "rgba(255,255,255,0.55)";
        mini.track.isVisible = shield;
        if (shield) {
          const frac = Math.max(0, Math.min(1, m!.hp / itemMeta(m!.id).shield!.hp));
          mini.fill.width = `${Math.round(frac * MINI_BAR_W)}px`;
          mini.fill.background = shieldCss(frac);
        }
      }
      if (has && !had) this.popUntil[k] = performance.now() + 260; // little "pop" when an item is picked up
    }
    // gatling heat bar: fill by heat, red and flashing while overheated
    const gun = s.loadout.roof !== null && s.loadout.roof.id === "gatling" ? s.loadout.roof : null;
    if (this.heatTrack.isVisible !== (gun !== null)) this.heatTrack.isVisible = gun !== null;
    if (gun) {
      const pct = Math.round(Math.min(1, Math.max(0, gun.heat)) * 100);
      if (pct !== this.lastHeatPct) {
        this.lastHeatPct = pct;
        this.heatFill.width = `${Math.round(pct * 1.4)}px`;
      }
      const flashOn = s.gunLocked && Math.floor(performance.now() / 150) % 2 === 0;
      this.heatFill.background = s.gunLocked ? (flashOn ? "#ff2b1f" : "#7a1510") : pct > 70 ? "#ff6a2b" : "#ffb347";
      if (s.gunLocked) this.slotLabel.text = "OVERHEAT";
      else this.slotLabel.text = slotText(gun);
    } else this.lastHeatPct = -1;
    for (let k = 0; k < 3; k++) {
      if (this.popUntil[k]! === 0) continue;
      const left = this.popUntil[k]! - performance.now();
      const b = popBoxes[k]!;
      if (left <= 0) {
        this.popUntil[k] = 0;
        b.scaleX = 1;
        b.scaleY = 1;
      } else {
        const p = 1 + 0.18 * Math.sin((left / 260) * Math.PI);
        b.scaleX = p;
        b.scaleY = p;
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

    this.updateHealth(s);
    this.updateRaceFlow(s);
    this.updateWarnings(s);
    this.minimap.update(s.nextCheckpoint, s.missedCheckpoint, s.hazards);

    const fps = Math.round(s.fps);
    if (fps !== this.lastFps) {
      this.lastFps = fps;
      this.fpsText.text = `${fps} FPS`;
    }
  }

  private updateHealth(s: HudState): void {
    const now = performance.now();
    const frac = Math.min(Math.max(s.health / s.maxHealth, 0), 1);
    const pct = Math.round(frac * 200) / 2;
    if (this.lastHealth >= 0 && s.health < this.lastHealth - 0.5) this.flashUntil = now + 450;
    if (s.health > this.lastHealth + 0.5 || this.lastHealth < 0) this.flashUntil = Math.min(this.flashUntil, now);
    this.lastHealth = s.health;
    const hpLabel = `HP ${s.wrecked ? 0 : Math.ceil(s.health)}`;
    if (hpLabel !== this.healthText.text) this.healthText.text = hpLabel;
    if (pct !== this.lastHealthPct) {
      this.lastHealthPct = pct;
      this.healthFill.width = `${pct}%`;
      this.healthFill.background = frac > 0.5 ? "#4ade80" : frac > 0.25 ? "#ffb02e" : "#ff4a3a";
    }
    const left = this.flashUntil - now;
    const flashing = left > 0;
    if (flashing !== this.hitFlash.isVisible) this.hitFlash.isVisible = flashing;
    if (flashing) this.hitFlash.alpha = 0.45 * Math.min(1, left / 450);
    this.healthText.color = flashing ? "#ff8a7a" : DIM;
    this.damageDiagram.update(s.damage, s.wrecked, now);
    this.damageDiagram.setShields(shieldFrac(s.loadout.front), shieldFrac(s.loadout.rear));

    // wrecked banner + respawn countdown
    if (s.wrecked !== this.wreckBox.isVisible) this.wreckBox.isVisible = s.wrecked;
    if (s.wrecked) {
      const sub = `Respawning in ${Math.max(1, Math.ceil(s.wreckRespawnIn))}...`;
      if (sub !== this.lastWreckSub) {
        this.lastWreckSub = sub;
        this.wreckSub.text = sub;
      }
    }

    const stuckShown = s.stuckHint && !s.wrecked;
    if (stuckShown !== this.stuckBox.isVisible) this.stuckBox.isVisible = stuckShown;

    // water warning
    const flooding = !s.wrecked && s.waterDepth > TUNING.damage.water.damageDepth;
    if (flooding !== this.waterBox.isVisible) {
      this.waterBox.isVisible = flooding;
      this.waterGlow.isVisible = flooding;
    }
    if (flooding) {
      const blink = 0.7 + 0.3 * Math.sin(now / 150);
      this.waterBox.alpha = blink;
      this.waterGlow.alpha = 0.16 * blink;
    }
  }

  private updateWarnings(s: HudState): void {
    const racing = s.phase === "racing";

    // boundary glow
    const g = racing ? Math.round(Math.min(Math.max(s.boundaryGlow, 0), 1) * 20) / 20 : 0;
    if (g !== this.lastGlow) {
      this.lastGlow = g;
      this.glowOuter.isVisible = g > 0;
      this.glowInner.isVisible = g > 0;
      this.glowOuter.alpha = g * 0.22;
      this.glowInner.alpha = g * 0.5;
    }

    // checkpoint flash
    const ev = s.checkpoint;
    const age = ev ? s.raceTime - ev.time : Infinity;
    if (racing && ev && ev.index !== 0 && age >= 0 && age < CP_FLASH_SECONDS) {
      if (ev.serial !== this.lastCpSerial) {
        this.lastCpSerial = ev.serial;
        this.cpText.text = `CHECKPOINT  ${formatTime(ev.time)}`;
        const d = ev.delta;
        if (d === null) {
          this.cpDelta.text = "";
        } else {
          this.cpDelta.text = `${d < 0 ? "-" : "+"}${Math.abs(d).toFixed(3)}`;
          this.cpDelta.color = d < 0 ? "#4ade80" : "#ff5a4d";
        }
      }
      this.cpBox.isVisible = true;
      this.cpBox.alpha = Math.min(1, (CP_FLASH_SECONDS - age) / 0.4);
    } else if (this.cpBox.isVisible) {
      this.cpBox.isVisible = false;
    }

    // missed checkpoint / wrong way (blinking)
    const blink = 0.65 + 0.35 * Math.sin(performance.now() / 120);
    const missed = racing && s.missedCheckpoint;
    if (missed !== this.missedBox.isVisible) this.missedBox.isVisible = missed;
    if (missed) this.missedBox.alpha = blink;
    const inc = racing && !s.wrecked ? s.incoming : null;
    if ((inc !== null) !== this.incomingBox.isVisible) this.incomingBox.isVisible = inc !== null;
    if (inc) {
      const label = `MISSILE ${INCOMING_ARROW[inc.side]}`;
      if (label !== this.lastIncoming) {
        this.lastIncoming = label;
        this.incomingText.text = label;
      }
      this.incomingBox.alpha = 0.55 + 0.45 * Math.sin(performance.now() / 60 + 0.5 * Math.min(1, inc.distance / 60));
    }
    const wrong = racing && s.wrongWay;
    if (wrong !== this.wrongBox.isVisible) this.wrongBox.isVisible = wrong;
    if (wrong) {
      this.wrongBox.alpha = blink;
      const top = missed ? "450px" : "300px";
      if (top !== this.lastWrongTop) {
        this.lastWrongTop = top;
        this.wrongBox.top = top;
      }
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
