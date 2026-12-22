// Hud: Babylon GUI overlay (position, lap, race time, map, weapon tiles, health, speed, banners and warnings). The fixed readouts
// are canvas-drawn controls in the slanted "Strike" look: strikeDraw.ts, strikePanels.ts, itemStrip.ts.
//
// Post-processing: AdvancedDynamicTexture.CreateFullscreenUI renders through a scene Layer. By
// default a foreground layer is drawn BEFORE the camera's post-processes (so bloom/tone mapping/
// vignette/MSAA would hit the HUD). We set `layer.applyPostProcess = false`, which makes Babylon
// draw it in the "after camera post-process" stage instead (LayerSceneComponent registers
// _drawCameraForegroundWithoutPostProcessing there). The lead should verify this visually: the HUD
// should be crisp, with true white text and no bloom halo or vignette darkening.
import type { HudSpot } from "../../tutorial/script";
import { fpsVisible } from "./fpsMode";
import type { InputDevice, PadStyle } from "../../input/InputDevice";
import { Scene } from "@babylonjs/core/scene";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture";
import { Control } from "@babylonjs/gui/2D/controls/control";
import { Ellipse } from "@babylonjs/gui/2D/controls/ellipse";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock";
import { TUNING } from "../../config/tuning";
import type { CarPerk } from "../../config/tuning";
import { idleWarningText } from "../../race/idleWarning";
import type { IdleWarning } from "../../race/idleWarning";
import { formatTime } from "../menu/menuLogic";
import { DIAGRAM_WIDTH, DamageDiagram } from "./DamageDiagram";
import {
  HEALTH_BAR_H,
  HEALTH_BAR_W,
  HUD_GAP,
  PANEL_BG,
  PANEL_BORDER,
  PANEL_RADIUS,
  PANEL_THICKNESS,
  SPEED_BOX_H,
  STRIP_BOTTOM,
  STRIP_LEFT,
  TRACK_BG,
} from "./hudStyle";
import { ButtonPrompt, measureText } from "./ButtonPrompt";
import { HUD_DISPLAY_FONT, HUD_FONT } from "./hudFont";
import { COLORS } from "../theme";
import { grappleModeIcon, hudIcon, mountIcon } from "./iconCache";
import type { GrappleMode } from "../../weapons/grappleMath";
import { aimBackPrompt, resetPrompt, uiActionPrompt } from "./itemPrompt";
import type { Mount } from "./itemPrompt";
import { Minimap } from "./Minimap";
import { DamageNumbers } from "./DamageNumbers";
import type { DamageNumberInput } from "./DamageNumbers";
import { Nametags } from "./Nametags";
import type { TagRaceInfo } from "./Nametags";
import { nametagsVisible } from "./nametagMode";
import { touchClockDrop, courseLabelPose, fitSpeedPose, touchPoses } from "./hudLayout";
import { DEFAULT_TOUCH_OPTIONS, sharedTouchControls } from "../../input/TouchControls";
import type { TouchOptions } from "../../input/TouchControls";
import { courseLeftText, showsCourseProgress } from "./courseProgress";
import { effectiveMinimapModeFor, minimapSetting, radarRadiusFor, stepRadarRadius } from "./minimapMode";
import type { Pose, PoseKey } from "./hudLayout";
import { NO_SAFE_AREA, measureSafeAreaHud } from "./safeArea";
import type { SafeArea } from "./safeArea";
import { EMPTY_TILE, ItemStrip, STRIP_H } from "./itemStrip";
import type { TileData } from "./itemStrip";
import {
  BOARD_PAD,
  HealthBar,
  HealthNumber,
  PositionBoard,
  RaceClockText,
  SpeedReadout,
  revBars,
} from "./strikePanels";
import { countText, shieldFrac, slotNum, slotView } from "./slotView";
import type { SlotViewCtx } from "./slotView";
import type { HazardMark } from "./Minimap";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Checkpoint, SolidObstacle } from "../../track/TrackLayout";
import type { ItemId, RacePhase, Spot } from "../../types";
import type { Loadout, MountedItem } from "../../weapons/loadout";
import type { Car } from "../../vehicle/Car";
import type { ArenaHud } from "../../arena/arenaMatch";
import { arenaBoardText } from "./arenaBoard";
import { spectateTitle } from "./spectateText";

export interface HudState {
  /** Last-used input device and the connected pad's style (button prompts). */
  inputDevice: InputDevice;
  padStyle: PadStyle;
  speedKmh: number;
  /** Gearbox of the view car: gear (-1 R, 0 N, 1..n). */
  gear: number;
  /** Increments at every shift (the gear digit flashes) and a shift is in progress. */
  shiftSeq: number;
  shifting: boolean;
  /** Engine speed as a share of the limiter (0..1): the bars over the speed. */
  rev: number;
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
  /** Seconds left of the reset confirmation window (first press made, v28); 0 / absent = not armed. */
  resetArmLeft?: number;
  /** Spawn protection of the view car (v28): seconds left (0 / absent = none) and its full length, for the shield + ring. */
  protectLeft?: number;
  protectTotal?: number;
  /** Look back is held (rear camera; roof weapons aim backward): lights the aim-back strip. */
  lookBack: boolean;
  /** Water depth at the car, metres: past TUNING.damage.water.damageDepth the engine floods ("WATER" warning). */
  waterDepth: number;
  /** What is mounted on the car: the roof item (big slot), the front and rear mounts (small slots). */
  loadout: Loadout;
  /** The viewed car's perk (shield / fuel bars are relative to its full values). */
  perk?: CarPerk | null;
  /** The roof gatling is overheated (its heat bar flashes red until it has cooled). */
  gunLocked: boolean;
  /** What a Front press would do right now (Grapple front slot glyph, v23): harpoon (a car in the cone), anchor (an obstacle in reach), miss. Absent / null: not shown. */
  grappleMode?: GrappleMode | null;
  /** The own car passed an item box in its prediction and the server has not named the item yet (v20 WP4): the roof slot rolls. */
  rolling: boolean;
  boosting: boolean;
  /** completed laps */
  lap: number;
  totalLaps: number;
  position: number;
  totalCars: number;
  /** Grand maps: the sector time line and the gaps, newline separated; absent / empty = nothing shown. */
  grandText?: string;
  /** v40 battle arena: lives, KOs, rank and the clock of the viewed racer (data only; the HUD block comes with WP4). Absent in a race. */
  arena?: ArenaHud;
  /** One-lap grand maps (ui/hud/courseProgress.ts): the view car's share of the race driven (0..1) and the metres left, for
   *  the progress line round the minimap and the km label next to it. Absent / negative: not drawn. */
  courseFraction?: number;
  courseLeftM?: number;
  fps: number;
  /** Race flow (see RacePhase in src/types.ts). */
  phase: RacePhase;
  /** Seconds left in the countdown, sim time (3 -> 0). Drives "3", "2", "1". */
  countdown: number;
  /** Online: the server has not started the race yet (players still loading): WAITING FOR PLAYERS instead of the number. */
  waitingForPlayers?: boolean;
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
  /** The own car's finish time once it has finished and is not spectating (others may still race): shows the FINISH
   *  banner with `ownFinishPosition`. null / absent otherwise. */
  ownFinishTime?: number | null;
  ownFinishPosition?: number;
  /** Gate the player must cross next (minimap marker). */
  nextCheckpoint: number;
  /** The next gate was passed by (the view car drove on past it, `race/missedGateWatch.ts`) or a later gate was crossed
   *  while `nextCheckpoint` is still missing: "MISSED CHECKPOINT". */
  missedCheckpoint: boolean;
  /** While `missedCheckpoint`: straight-line metres to the gate to go back through, and its bearing from the car's heading
   *  (radians, 0 = ahead, positive = right). */
  missedGateDist?: number;
  missedGateAngle?: number;
  /** Driving against the track direction for a while: "WRONG WAY". */
  wrongWay: boolean;
  /** Last in-order gate pass (flash "CHECKPOINT +split" while raceTime - time < ~2 s), or null. `delta`
   *  = lap time at the gate minus the same gate on the best lap (null: no best lap yet). */
  checkpoint: { serial: number; index: number; time: number; delta: number | null } | null;
  /** 0..1: how close the player is to the invisible boundary (0 = more than 5 m away). Edge glow. */
  boundaryGlow: number;
  /** A homing projectile is aimed at the player and close: the side it comes from and its distance (m), else null.
   *  side "above" (v26): a Skyhammer is locked on the player (from launch to impact, at any distance): "INCOMING" with an up
   *  arrow; `safe` true while the own car is under cover (a roof, a tunnel): a green "SAFE" instead. */
  incoming: { side: "front" | "left" | "right" | "rear" | "above"; distance: number; safe?: boolean } | null;
  /** Live road hazards (oil, spikes, barriers, mines) for the minimap marks. */
  hazards: readonly HazardMark[];
  /** Spectator mode is on (v19): the own car is done, the readouts are the watched car's; the item panel and the AIM
   *  BACK strip hide (the session also clears the own-only warnings). Absent = false. */
  spectating?: boolean;
  /** The spectate banner, while a car other than the own one is watched; null / absent hides it. */
  spectate?: SpectateBanner | null;
  /** Online (v19): the idle warning, the client's estimate of the server retiring the own racer ("DRIVE OR YOU WILL BE
   *  RETIRED IN 7"; stalled also shows the reset prompt row). Null / absent hides it. */
  idleWarning?: IdleWarning | null;
}

/** "SPECTATING <name> · P3 · LAP 2/3" (an arena: place, lives, KOs), the next / previous prompts and "N STILL RACING". */
export interface SpectateBanner {
  name: string;
  position: number;
  /** The lap being driven (1-based, clamped to totalLaps). */
  lap: number;
  totalLaps: number;
  /** A battle arena: the watched car's arena state; the title then reads place, lives and KOs instead of the lap. */
  arena?: ArenaHud | null;
  /** Cars still racing other than the own one. */
  stillRacing: number;
  /** Why the own racer is spectating when the server retired it ("RETIRED: NO INPUT"); null / absent: no note. */
  note?: string | null;
  /** v0.48: the own racer is done and only bots race: "end" = this client may end the race (keycap / pad glyph + END
   *  RACE, the touch button), "wait" = "WAITING FOR BOTS · THE HOST CAN END THE RACE"; null / absent: no prompt. */
  endRace?: "end" | "wait" | null;
}

/** Static data for the minimap, given once at construction. Markers are read live every update. */
export type HudLayout = "desktop" | "touch";

export interface HudOptions {
  /** "touch" keeps the thumb zones clear and leaves the item panel to the touch overlay (default "desktop"). */
  layout?: HudLayout;
  /** Safe-area insets in HUD units; measured from env(safe-area-inset-*) (and re-measured on resize) when omitted. */
  safeArea?: SafeArea;
  /** Centreline, x/z used (world +X right, +Z up on the map; north-up, never rotates). */
  waypoints: readonly Vector3[];
  /** Arc-length ranges of bridge decks (map.bridges), in metres from the start line. */
  bridges: readonly { from: number; to: number }[];
  /** Arc-length ranges of tunnels (map.tunnels): drawn as a dashed, darker section of the road. `to` may wrap. */
  tunnels?: readonly { from: number; to: number }[];
  /** Spacing of `waypoints` along the arc, metres (track.length / waypoints.length). */
  waypointStep: number;
  /** Route branches (v31 WP4b): each branch's centreline polyline, drawn beside the main road. */
  branches?: readonly (readonly Vector3[])[];
  /** A grand-scale map (maps/scale.ts): the radar is the default and zooms by speed; sector and gap readout. */
  grand?: boolean;
  /** Grand maps: lap fractions where sectors 2..n start, drawn as ticks on the course progress line round the minimap. */
  courseTicks?: readonly number[];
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
  /** Race position / finished state per car, for the nametags (the RaceManager). Omitted: no nametags. */
  raceInfo?: TagRaceInfo;
  /** City buildings (box colliders) that hide a nametag behind them. */
  buildings?: readonly SolidObstacle[];
  /** Is this car inside smoke (weapons/concealment.ts)? Its minimap dot and nametag are hidden. Omitted: never. */
  concealed?: (car: Car) => boolean;
}

/**
 * The line under WRECKED, or null for no banner. A car out of lives (Last car standing) never respawns: it reads ELIMINATED,
 * and once the match is over the FINISH banner stands alone.
 */
export function wreckBannerSub(s: {
  wrecked: boolean;
  wreckRespawnIn: number;
  phase: string;
  arena?: { out: boolean };
}): string | null {
  if (!s.wrecked) return null;
  if (s.arena?.out) return s.phase === "finished" ? null : "ELIMINATED";
  return `Respawning in ${Math.max(1, Math.ceil(s.wreckRespawnIn))}...`;
}

const H_ALIGN = {
  left: Control.HORIZONTAL_ALIGNMENT_LEFT,
  center: Control.HORIZONTAL_ALIGNMENT_CENTER,
  right: Control.HORIZONTAL_ALIGNMENT_RIGHT,
} as const;
const V_ALIGN = {
  top: Control.VERTICAL_ALIGNMENT_TOP,
  center: Control.VERTICAL_ALIGNMENT_CENTER,
  bottom: Control.VERTICAL_ALIGNMENT_BOTTOM,
} as const;

/** The pose of a control as built (the desktop layout). */
function capturePose(c: Control): Pose {
  const h = c.horizontalAlignment;
  const v = c.verticalAlignment;
  return {
    h: h === H_ALIGN.right ? "right" : h === H_ALIGN.center ? "center" : "left",
    v: v === V_ALIGN.bottom ? "bottom" : v === V_ALIGN.center ? "center" : "top",
    left: c.leftInPixels,
    top: c.topInPixels,
    scale: c.scaleX,
    cx: c.transformCenterX,
    cy: c.transformCenterY,
    width: c.widthInPixels,
  };
}

function applyPose(c: Control, p: Pose): void {
  c.horizontalAlignment = H_ALIGN[p.h];
  c.verticalAlignment = V_ALIGN[p.v];
  c.leftInPixels = p.left;
  c.topInPixels = p.top;
  c.scaleX = p.scale;
  c.scaleY = p.scale;
  c.transformCenterX = p.cx;
  c.transformCenterY = p.cy;
  if (p.width !== undefined) c.widthInPixels = p.width;
}

/** The canvas in css px (it fills the window; the overlay's vmin sizes use the same). */
function viewportSize(): { width: number; height: number } {
  return typeof window === "undefined"
    ? { width: 0, height: 0 }
    : { width: window.innerWidth, height: window.innerHeight };
}

const touchOptions = (): Readonly<TouchOptions> => sharedTouchControls()?.options ?? DEFAULT_TOUCH_OPTIONS;

const FONT = HUD_FONT;
const WHITE = COLORS.ink;
const DIM = COLORS.inkDim;
const ACCENT = COLORS.accent; // boost / highlights
const SHIFT_FLASH_MS = 220;
/** The course progress label next to the minimap (one-lap grand maps): font size, box height, gap to the minimap. */
const COURSE_LABEL_FONT = 26;
const COURSE_LABEL_H = 32;
const COURSE_LABEL_GAP = 4;
/** Desktop: the damage car right of the tiles, then the health number (HUD units from the left edge). */
const DAMAGE_LEFT = 642;
const HEALTH_NUM_LEFT = DAMAGE_LEFT + DIAGRAM_WIDTH + 10;
/** Desktop corners: the race clock's middle line, the position board and the kill feed. */
const CLOCK_TOP = 41;
/** The lap toast, under the clock. */
const TOAST_TOP = 106;
const BOARD_LEFT = 60;
const BOARD_TOP = 44;
const FEED_RIGHT = 56;
const FEED_TOP = 46;
/** Touch: the board hangs in the top right corner. */
const TOUCH_BOARD_TOP = 30;
const MAP_LEFT = 44;
const MAP_BOTTOM = 40;
/** Spectate banner: width and top (1080p units; the touch layout adds the top safe-area inset). */
const SPEC_W = 900;
/** Touch: narrower, and below the radar minimap (top left) so a 4:3 tablet keeps both clear. */
const SPEC_W_TOUCH = 800;
const SPEC_TOP = 232;
/** The "MISSED CHECKPOINT" plate. */
const MISSED_W = 720;
const MISSED_H = 124;
/** Its top (px): desktop, and touch (clear of the idle warning and the spectator plate at SPEC_TOP_TOUCH). */
const MISSED_TOP = 152;
const MISSED_TOP_TOUCH = 190;
const SPEC_TOP_TOUCH = 380;
/** Idle warning (online): desktop just above the stuck hint at the bottom centre (clear of the MISSILE warning above
 *  it); touch where the spectate banner would be (the two never show together: the warning is only for a racing own
 *  car), above the thumb zones. Font size and the widest the line may get (it shrinks to fit). */
const IDLE_BOTTOM = 246;
const IDLE_H = 56;
const IDLE_FONT = 38;
const IDLE_MAX_W = 1500;
const IDLE_H_TOUCH = 68;
const IDLE_FONT_TOUCH = 48;
const IDLE_MAX_W_TOUCH = 1300;

/** The "CHECKPOINT +split" flash stays up this long (sim seconds). */
const CP_FLASH_SECONDS = 2;

const INCOMING_ARROW = { front: "\u25B2", left: "\u25C4", right: "\u25BA", rear: "\u25BC" } as const;

const MOUNTS: readonly Mount[] = ["roof", "front", "rear"];
/** The icons the roof slot flicks through while a box's item is rolled. */
const ROLL_ITEMS: readonly ItemId[] = [
  "missile",
  "mine",
  "darts",
  "oil",
  "hornet",
  "barrier",
  "gatling",
  "flares",
  "tailgunner",
  "spikes",
  "chainshot",
];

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

  private readonly speedo = new SpeedReadout();
  private readonly board = new PositionBoard();
  private readonly clock = new RaceClockText();
  private readonly strip = new ItemStrip();
  /** The repair note's resting top in the current layout (it floats up from here). */
  private repairBaseTop = 0;
  private lastShiftSeq = -1;
  private shiftFlashAt = -1e9;
  private readonly fpsText: TextBlock;
  /** Nametags over the other cars (null without race info). */
  private readonly nametags: Nametags | null;
  /** Floating damage numbers over the struck car / your own (fed by `damageNumber`). */
  private readonly damageNumbers: DamageNumbers;
  /** The Tab scoreboard is open (nametags and damage numbers are hidden meanwhile). */
  private scoreboardOpen = false;
  private tutorial = false;
  private lastTagMs = 0;
  /** False until the item tiles were drawn once: what was mounted by then is no pickup to announce. */
  private itemsPrimed = false;
  private lastCtxDevice = "";
  private lastCtxPad = "";
  private lastCtxLoaded = false;
  private lastCtxInactive = false;
  private lastCtxGun = false;
  /** Per mount: what the slot showed last (id, a number for charges / shield hp / ttl, icons loaded). NaN forces a redraw. */
  private readonly lastSlotId: (string | null)[] = [null, null, null];
  private readonly lastSlotNum: number[] = [NaN, NaN, NaN];
  private readonly mountedBuf: (MountedItem | null)[] = [null, null, null];
  private readonly poseCtl: Partial<Record<PoseKey, Control>> = {};
  private readonly desktopPose: Partial<Record<PoseKey, Pose>> = {};
  private layoutMode: HudLayout = "desktop";
  /** What the touch speed readout was last placed for (null before the first touch layout). */
  private fitted: { width: number; height: number; options: Readonly<TouchOptions> } | null = null;
  private safe: SafeArea = NO_SAFE_AREA;
  private fixedSafe = false;
  private readonly svCtx: SlotViewCtx = {
    device: "kbm",
    padStyle: "generic",
    inactive: false,
    gunLocked: false,
    flashOn: false,
  };
  private readonly stuckParts: { pre: TextBlock; prompt: ButtonPrompt; post: TextBlock; box: Rectangle };
  private lastStuckKey = "";
  private readonly armBox: Rectangle;
  private readonly armFill: Rectangle;
  private readonly armParts: { pre: TextBlock; prompt: ButtonPrompt; post: TextBlock; box: Rectangle };
  private lastArmKey = "";
  /** Spectator mode (v19): the banner (title line, PREV / NEXT prompts, "N STILL RACING") and whether the item panel
   *  is hidden for it. */
  private readonly spec: {
    box: Rectangle;
    title: TextBlock;
    sub: TextBlock;
    prevPrompt: ButtonPrompt;
    prevText: TextBlock;
    nextPrompt: ButtonPrompt;
    nextText: TextBlock;
  };
  /** The END RACE strip under the spectate banner (v0.48). */
  private readonly endStrip: { box: Rectangle; prompt: ButtonPrompt; text: TextBlock };
  private lastEndKey = "";
  private spectatingShown = false;
  /** The idle warning banner (online) and the text it shows ("" = hidden / re-lay). */
  private readonly idleBox: Rectangle;
  private readonly idleText: TextBlock;
  private lastIdleText = "";
  private specW = SPEC_W;
  private lastSpecTitle = "";
  private lastSpecSub = "";
  private lastSpecCtx = "";
  private readonly minimap: Minimap;
  private lastMinimapSetting = minimapSetting();
  /** Grand map (plan v31 WP7): radar by default with a speed zoom, plus the sector / gap readout. */
  private readonly grand: boolean;
  private radarRadius: number = TUNING.longMap.radar.radiusSlow;
  private lastGrandMs = 0;
  /** Round maps over several laps: "5.8 KM LEFT" just outside the minimap (above it on desktop, under the radar on touch). */
  private readonly courseText: TextBlock;
  private lastCourseText = "";

  // countdown / banners
  private readonly lamps: Ellipse[] = [];
  private readonly lampRow: Rectangle;
  private readonly countText: TextBlock;
  /** "WAITING FOR PLAYERS…" in the countdown's place while an online race waits for everybody to load. */
  private readonly waitText: TextBlock;
  private readonly goText: TextBlock;
  private readonly toast: Rectangle;
  private readonly toastText: TextBlock;
  private readonly toastDelta: TextBlock;
  private readonly finishBox: Rectangle;
  private readonly finishSub: TextBlock;
  private lastCountN = -1;
  private lastLamps = "";
  private lastToastKey = "";
  private lastFinishKey = "";

  // checkpoints / warnings
  private readonly glowOuter: Rectangle;
  private readonly glowInner: Rectangle;
  private readonly missedBox: Rectangle;
  private readonly missedArrow: TextBlock;
  private readonly missedDist: TextBlock;
  private readonly missedParts: { pre: TextBlock; prompt: ButtonPrompt; post: TextBlock; box: Rectangle };
  private lastMissedKey = "";
  private lastMissedDist = -1;
  private lastMissedAngle = 99;
  private missedShownAt = 0;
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
  private readonly healthBar = new HealthBar(HEALTH_BAR_W, HEALTH_BAR_H);
  private readonly healthNum = new HealthNumber();
  /** Spawn-protection indicator above the HP bar: shield glyph, label and a draining bar (v28). */
  private readonly shieldBox: Rectangle;
  private readonly shieldFill: Rectangle;
  private lastShieldPct = -1;
  private readonly hitFlash: Rectangle;
  private readonly damageDiagram: DamageDiagram;
  private readonly wreckBox: Rectangle;
  /** "+REPAIR" above the damage diagram (a repair kit was taken). */
  private readonly repairText: TextBlock;
  private repairUntil = 0;
  private readonly wreckSub: TextBlock;
  private readonly stuckBox: Rectangle;
  private readonly waterBox: Rectangle;
  private readonly waterGlow: Rectangle;
  private lastHealth = -1;
  private lastWreckSub = "";
  private flashUntil = 0;

  // change-detection caches: controls are only touched when the displayed value changes
  private lastFps = -1;
  private fpsShown = false;
  constructor(scene: Scene, opts: HudOptions) {
    const adt = AdvancedDynamicTexture.CreateFullscreenUI("hud", true, scene);
    this.adt = adt;
    this.grand = !!opts.grand;
    adt.idealHeight = 1080; // everything below is authored in 1080p pixels and scales with the canvas
    adt.renderAtIdealSize = true; // rasterise at 1080p whatever the canvas size (the GPU scales the texture)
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
        weight?: string;
        /** Display face (stencil): big short readouts only, never player-typed text. */
        display?: boolean;
      } = {},
    ): TextBlock => {
      const t = new TextBlock();
      t.text = txt;
      t.fontFamily = opts.display ? HUD_DISPLAY_FONT : FONT;
      t.fontSize = size;
      t.fontWeight = opts.display ? "400" : (opts.weight ?? "700");
      t.fontStyle = "normal"; // v30: upright everywhere (Saira Condensed has no italic loaded; a faux italic looks off)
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

    /** A glass panel: the one look of the item slots, the minimap and the damage diagram. */
    const panel = (w: number, h: number): Rectangle => {
      const r = box(w, h, PANEL_BG);
      r.cornerRadius = PANEL_RADIUS;
      r.thickness = PANEL_THICKNESS;
      r.color = PANEL_BORDER;
      return r;
    };

    const R = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    const BOT = Control.VERTICAL_ALIGNMENT_BOTTOM;
    const L = Control.HORIZONTAL_ALIGNMENT_LEFT;
    const TOP = Control.VERTICAL_ALIGNMENT_TOP;

    // ---------------- speed (bottom-right) ----------------
    const place = (c: Control, h: number, v: number, left: number, top: number): void => {
      c.horizontalAlignment = h;
      c.verticalAlignment = v;
      c.left = `${left}px`;
      c.top = `${top}px`;
      adt.addControl(c);
    };
    place(this.speedo, R, BOT, -BOARD_LEFT, -STRIP_BOTTOM);
    this.poseCtl.speed = this.speedo;

    // ---------------- health (bottom-left, under the weapon tiles) ----------------
    place(this.healthBar, L, BOT, STRIP_LEFT, -STRIP_BOTTOM);
    this.poseCtl.health = this.healthBar;
    place(this.healthNum, L, BOT, HEALTH_NUM_LEFT, -STRIP_BOTTOM);
    this.poseCtl.healthText = this.healthNum;

    // spawn protection (v28): a shield glyph + label above the speed block, with a draining bar under it
    this.shieldBox = box(190, 40);
    this.shieldBox.horizontalAlignment = R;
    this.shieldBox.verticalAlignment = BOT;
    this.shieldBox.left = `${-BOARD_LEFT}px`;
    this.shieldBox.top = `${-(STRIP_BOTTOM + SPEED_BOX_H + HUD_GAP)}px`;
    this.shieldBox.isVisible = false;
    adt.addControl(this.shieldBox);
    this.shieldBox.addControl(
      text("\u26E8 SHIELD", 24, {
        h: R,
        v: TOP,
        color: COLORS.cyan,
        width: "190px",
        height: "28px",
        weight: "800",
      }),
    );
    const shieldTrack = box(190, 6, TRACK_BG);
    shieldTrack.verticalAlignment = BOT;
    shieldTrack.horizontalAlignment = R;
    shieldTrack.cornerRadius = 3;
    this.shieldBox.addControl(shieldTrack);
    this.shieldFill = box(0, 6, COLORS.cyan);
    this.shieldFill.width = "100%";
    this.shieldFill.horizontalAlignment = R;
    this.shieldFill.cornerRadius = 3;
    shieldTrack.addControl(this.shieldFill);
    this.poseCtl.shield = this.shieldBox;

    // per-part damage car: beside the health it belongs to
    this.damageDiagram = new DamageDiagram();
    place(this.damageDiagram.root, L, BOT, DAMAGE_LEFT, -STRIP_BOTTOM);
    this.repairText = text("+REPAIR", 34, { weight: "800", color: COLORS.ok, width: "320px", height: "44px" });
    place(this.repairText, L, BOT, HEALTH_NUM_LEFT, -(STRIP_BOTTOM + 44));
    this.repairText.isVisible = false;

    // ---------------- weapon tiles (bottom-left, on the health bar) ----------------
    place(this.strip, L, BOT, STRIP_LEFT - 4, -(STRIP_BOTTOM + HEALTH_BAR_H + 6));

    // ---------------- position, lap (top-left; touch: top-right) ----------------
    place(this.board, L, TOP, BOARD_LEFT - BOARD_PAD, BOARD_TOP);
    this.poseCtl.topRight = this.board;

    // ---------------- minimap (bottom-left) ----------------
    this.minimap = new Minimap(TUNING.hud.minimapSizePx, opts);
    place(this.minimap, L, BOT, MAP_LEFT, -MAP_BOTTOM);
    this.courseText = text("", COURSE_LABEL_FONT, {
      width: `${TUNING.hud.minimapSizePx}px`,
      height: `${COURSE_LABEL_H}px`,
      weight: "800",
    });
    this.courseText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.courseText.textVerticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    this.courseText.isVisible = false;
    adt.addControl(this.courseText);

    // ---------------- timer (top centre) ----------------
    const C = Control.HORIZONTAL_ALIGNMENT_CENTER;
    const MID = Control.VERTICAL_ALIGNMENT_CENTER;
    place(this.clock, C, TOP, 0, CLOCK_TOP);

    // lap split toast
    this.toast = box(520, 64);
    this.toast.horizontalAlignment = C;
    this.toast.verticalAlignment = TOP;
    this.toast.top = `${TOAST_TOP}px`;
    this.toast.isVisible = false;
    adt.addControl(this.toast);
    this.toastText = text("", 40, { h: C, top: 8, width: "520px", height: "50px" });
    this.toastText.left = "-70px";
    this.toastText.width = "380px";
    this.toastText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    this.toast.addControl(this.toastText);
    this.toastDelta = text("", 40, { h: C, top: 8, width: "180px", height: "50px" });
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
    this.countText = text("3", 260, {
      h: C,
      v: MID,

      display: true,
      width: "400px",
      height: "300px",
      top: -50,
    });
    this.countText.isVisible = false;
    adt.addControl(this.countText);
    this.waitText = text("WAITING FOR PLAYERS\u2026", 64, {
      h: C,
      v: MID,
      display: true,
      width: "94%",
      height: "200px",
      top: -50,
    });
    this.waitText.textWrapping = true; // a narrow (portrait-ish) window: two lines instead of cut-off edges
    this.waitText.isVisible = false;
    adt.addControl(this.waitText);
    this.goText = text("GO!", 260, {
      h: C,
      v: MID,

      display: true,
      color: ACCENT,
      width: "700px",
      height: "300px",
      top: -50,
    });
    this.goText.isVisible = false;
    adt.addControl(this.goText);

    // ---------------- finish banner (centre) ----------------
    this.finishBox = box(900, 330);
    this.finishBox.verticalAlignment = MID;
    this.finishBox.top = "-60px";
    this.finishBox.isVisible = false;
    adt.addControl(this.finishBox);
    const finishTitle = text("FINISH", 190, {
      h: C,
      top: 0,

      display: true,
      width: "900px",
      height: "230px",
    });
    this.finishBox.addControl(finishTitle);
    this.finishSub = text("", 76, { h: C, top: 220, color: ACCENT, width: "900px", height: "96px" });
    this.finishBox.addControl(this.finishSub);

    // ---------------- checkpoint flash / warnings ----------------
    this.cpBox = box(560, 56);
    this.cpBox.horizontalAlignment = C;
    this.cpBox.verticalAlignment = TOP;
    this.cpBox.top = "232px";
    this.cpBox.isVisible = false;
    adt.addControl(this.cpBox);
    this.cpText = text("", 34, { h: C, top: 6, color: COLORS.cyan, width: "400px", height: "44px" });
    this.cpText.left = "-80px";
    this.cpText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    this.cpBox.addControl(this.cpText);
    this.cpDelta = text("", 34, { h: C, top: 6, width: "160px", height: "44px" });
    this.cpDelta.left = "210px";
    this.cpDelta.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.cpBox.addControl(this.cpDelta);

    // missed checkpoint: a dark plate with a red accent (readable on snow), the title, an arrow to the gate with the
    // distance, and the reset hint with the device's own control ("or tap RESET" on touch)
    this.missedBox = panel(MISSED_W, MISSED_H);
    this.missedBox.color = COLORS.bad;
    this.missedBox.thickness = 3;
    this.missedBox.horizontalAlignment = C;
    this.missedBox.verticalAlignment = TOP;
    this.missedBox.top = "300px";
    this.missedBox.isVisible = false;
    this.missedBox.transformCenterX = 0.5;
    this.missedBox.transformCenterY = 0.5;
    adt.addControl(this.missedBox);
    const missedBar = box(10, MISSED_H - 24, COLORS.bad);
    missedBar.horizontalAlignment = L;
    missedBar.left = "12px";
    missedBar.cornerRadius = 5;
    this.missedBox.addControl(missedBar);
    this.missedBox.addControl(
      text("MISSED CHECKPOINT", 54, {
        h: C,
        top: 4,
        weight: "800",
        color: COLORS.bad,
        width: `${MISSED_W}px`,
        height: "64px",
      }),
    );
    this.missedArrow = text("▲", 38, {
      top: 66,
      left: 48,
      color: WHITE,
      weight: "800",
      width: "60px",
      height: "46px",
    });
    this.missedArrow.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER; // it turns round its own middle
    this.missedBox.addControl(this.missedArrow);
    this.missedDist = text("Go back", 36, {
      top: 68,
      left: 114,
      weight: "800",
      width: "260px",
      height: "46px",
    });
    this.missedDist.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.missedBox.addControl(this.missedDist);
    const missedPre = text("or press", 30, { weight: "700", width: "10px", height: "40px", color: DIM });
    const missedPost = text("to reset", 30, { weight: "700", width: "10px", height: "40px", color: DIM });
    const missedPrompt = new ButtonPrompt("missedPrompt", 30);
    missedPrompt.top = "79px";
    missedPre.top = "72px";
    missedPost.top = "72px";
    this.missedBox.addControl(missedPre);
    this.missedBox.addControl(missedPrompt);
    this.missedBox.addControl(missedPost);
    this.missedParts = { pre: missedPre, prompt: missedPrompt, post: missedPost, box: this.missedBox };

    this.wrongBox = box(800, 100);
    this.wrongBox.horizontalAlignment = C;
    this.wrongBox.verticalAlignment = TOP;
    this.wrongBox.top = "300px";
    this.wrongBox.isVisible = false;
    adt.addControl(this.wrongBox);
    this.wrongBox.addControl(
      text("WRONG WAY", 84, {
        h: C,
        top: 0,
        weight: "800",
        color: ACCENT,
        width: "800px",
        height: "100px",
      }),
    );

    // incoming homing projectile: red "MISSILE <side>" above the bottom centre (drives flare use)
    this.incomingBox = box(700, 90);
    this.incomingBox.horizontalAlignment = C;
    this.incomingBox.verticalAlignment = BOT;
    this.incomingBox.top = "-240px";
    this.incomingBox.isVisible = false;
    adt.addControl(this.incomingBox);
    this.incomingText = text("MISSILE", 72, {
      h: C,
      top: 0,
      weight: "800",
      color: COLORS.bad,
      width: "700px",
      height: "90px",
    });
    this.incomingBox.addControl(this.incomingText);

    // stuck hint: small text above the bottom centre (manual reset; the game never does it by itself)
    this.stuckBox = box(760, 56);
    this.stuckBox.horizontalAlignment = C;
    this.stuckBox.verticalAlignment = BOT;
    this.stuckBox.top = "-186px"; // over the weapon tiles, which reach under it on narrow windows
    this.stuckBox.isVisible = false;
    adt.addControl(this.stuckBox);
    const stuckPre = text("STUCK?  Press", 40, { weight: "800", width: "10px", height: "56px" });
    const stuckPost = text("to reset", 40, { weight: "800", width: "10px", height: "56px" });
    const stuckPrompt = new ButtonPrompt("stuckPrompt", 36);
    stuckPrompt.top = "8px";
    this.stuckBox.addControl(stuckPre);
    this.stuckBox.addControl(stuckPrompt);
    this.stuckBox.addControl(stuckPost);
    this.stuckParts = { pre: stuckPre, prompt: stuckPrompt, post: stuckPost, box: this.stuckBox };

    // reset confirmation (v28): "Press [glyph] again to reset" with a draining bar, centre-low, while the first press is armed
    this.armBox = panel(620, 84);
    this.armBox.horizontalAlignment = C;
    this.armBox.verticalAlignment = BOT;
    this.armBox.top = "-190px";
    this.armBox.isVisible = false;
    adt.addControl(this.armBox);
    const armPre = text("Press", 40, { weight: "800", width: "10px", height: "56px" });
    const armPost = text("again to reset", 40, { weight: "800", width: "10px", height: "56px" });
    armPre.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    armPost.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    const armPrompt = new ButtonPrompt("armPrompt", 36);
    armPrompt.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    armPrompt.top = "8px";
    const armTrack = box(320, 12, "rgba(255,255,255,0.22)");
    armTrack.top = "-8px";
    armTrack.verticalAlignment = BOT;
    armTrack.cornerRadius = 6;
    this.armFill = box(320, 12, COLORS.warn);
    this.armFill.horizontalAlignment = L;
    this.armFill.cornerRadius = 6;
    armTrack.addControl(this.armFill);
    this.armBox.addControl(armPre);
    this.armBox.addControl(armPrompt);
    this.armBox.addControl(armPost);
    this.armBox.addControl(armTrack);
    this.armParts = { pre: armPre, prompt: armPrompt, post: armPost, box: this.armBox };

    // idle warning (online, v19): "DRIVE OR YOU WILL BE RETIRED IN 7" on a dark plate (also readable on snow); placed by
    // setLayout, sized to the text by updateIdleWarning
    this.idleBox = panel(IDLE_MAX_W, IDLE_H);
    this.idleBox.horizontalAlignment = C;
    this.idleBox.verticalAlignment = BOT;
    this.idleBox.top = `${-IDLE_BOTTOM}px`;
    this.idleBox.isVisible = false;
    adt.addControl(this.idleBox);
    this.idleText = text("", IDLE_FONT, {
      h: C,
      v: Control.VERTICAL_ALIGNMENT_CENTER,
      weight: "800",
      color: COLORS.bad,
      width: "100%",
      height: "100%",
    });
    this.idleBox.addControl(this.idleText);

    // spectator banner (top centre, where the checkpoint split and the missed-gate / wrong-way warnings would be: the
    // session clears those while spectating): "SPECTATING <name> · P3 · LAP 2/3", PREV / NEXT prompts, "N STILL RACING"
    const specBox = panel(SPEC_W, 104);
    specBox.horizontalAlignment = C;
    specBox.verticalAlignment = TOP;
    specBox.top = `${SPEC_TOP}px`;
    specBox.isVisible = false;
    adt.addControl(specBox);
    const specTitle = text("", 40, { h: C, top: 6, weight: "800", width: `${SPEC_W}px`, height: "58px" });
    specBox.addControl(specTitle);
    const specSub = text("", 26, { h: C, top: 62, color: DIM, weight: "700", width: "360px", height: "34px" });
    specBox.addControl(specSub);
    const specPrevPrompt = new ButtonPrompt("specPrevPrompt", 30);
    specPrevPrompt.top = "62px";
    specBox.addControl(specPrevPrompt);
    const specPrevText = text("PREV", 24, { top: 64, weight: "800", width: "80px", height: "30px" });
    specBox.addControl(specPrevText);
    const specNextPrompt = new ButtonPrompt("specNextPrompt", 30);
    specNextPrompt.top = "62px";
    specBox.addControl(specNextPrompt);
    const specNextText = text("NEXT", 24, { top: 64, weight: "800", width: "80px", height: "30px" });
    specBox.addControl(specNextText);
    const endBox = panel(SPEC_W, 44);
    endBox.horizontalAlignment = C;
    endBox.verticalAlignment = TOP;
    endBox.top = `${SPEC_TOP + 112}px`;
    endBox.isVisible = false;
    adt.addControl(endBox);
    const endPrompt = new ButtonPrompt("endRacePrompt", 30);
    endPrompt.top = "6px";
    endBox.addControl(endPrompt);
    const endText = text("", 26, { top: 6, weight: "800", width: `${SPEC_W}px`, height: "32px", h: C });
    endBox.addControl(endText);
    this.endStrip = { box: endBox, prompt: endPrompt, text: endText };
    this.spec = {
      box: specBox,
      title: specTitle,
      sub: specSub,
      prevPrompt: specPrevPrompt,
      prevText: specPrevText,
      nextPrompt: specNextPrompt,
      nextText: specNextText,
    };

    // boundary proximity: red edge glow (two nested borders)
    const glow = (thickness: number): Rectangle => {
      const r = new Rectangle();
      r.width = "100%";
      r.height = "100%";
      r.thickness = thickness;
      r.color = COLORS.accent;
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
    this.hitFlash.color = COLORS.bad;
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
    this.waterGlow.color = COLORS.cyan;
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
    this.waterBox.addControl(
      text("WATER  -  ENGINE FLOODING", 56, {
        h: C,
        top: 0,
        weight: "800",
        color: COLORS.cyan,
        width: "900px",
        height: "70px",
      }),
    );

    // wrecked banner (centre). Lowercase text needs a box of ~1.35x its size (Saira Condensed), or "p" and "g" are cut off.
    this.wreckBox = box(1000, 290);
    this.wreckBox.verticalAlignment = MID;
    this.wreckBox.top = "-45px";
    this.wreckBox.isVisible = false;
    adt.addControl(this.wreckBox);
    this.wreckBox.addControl(
      text("WRECKED", 170, {
        h: C,
        top: 0,
        weight: "800",
        color: COLORS.bad,
        width: "1000px",
        height: "200px",
      }),
    );
    this.wreckSub = text("", 64, { h: C, top: 190, color: WHITE, width: "1000px", height: "96px" });
    this.wreckBox.addControl(this.wreckSub);

    // ---------------- fps (top-left, over the position board) ----------------
    this.fpsText = text("", 20, {
      h: L,
      top: 10,
      left: BOARD_LEFT,
      color: DIM,
      width: "160px",
      height: "26px",
      weight: "600",
    });
    this.fpsText.isVisible = false;
    adt.addControl(this.fpsText);

    // ---------------- layouts: capture the desktop pose, apply the requested one ----------------
    this.poseCtl.damage = this.damageDiagram.root;
    this.poseCtl.repair = this.repairText;
    this.poseCtl.minimap = this.minimap;
    for (const k of Object.keys(this.poseCtl) as PoseKey[]) this.desktopPose[k] = capturePose(this.poseCtl[k]!);
    this.safe = opts.safeArea ?? measureSafeAreaHud();
    this.fixedSafe = opts.safeArea !== undefined;
    if (typeof window !== "undefined") window.addEventListener("resize", this.onResize);
    this.nametags = opts.raceInfo
      ? new Nametags(adt, scene, opts.cars, opts.raceInfo, opts.buildings, opts.concealed)
      : null;
    this.damageNumbers = new DamageNumbers(adt, scene, opts.cars);
    this.setLayout(opts.layout ?? "desktop", this.safe);
  }

  /** A floating damage number: `dealt` over the struck car, `taken` over yours (ui/hud/DamageNumbers.ts, the setting filters). */
  damageNumber(input: DamageNumberInput): void {
    this.damageNumbers.spawn(input);
  }

  /**
   * The camera subject moved to car `index` (RaceSession.setViewCar): the nametags skip it instead, the minimap centres
   * on it and draws it as the arrow, and the per-subject flashes (shift light, hit flash) do not fire for the jump. The
   * readouts follow by themselves (the session's HUD state is the view car's). The floating damage numbers stay the own
   * car's (the session decides "taken" / "dealt" by the own racer).
   */
  setViewCar(index: number): void {
    this.nametags?.setView(index);
    this.minimap.setFocus(index);
    this.lastShiftSeq = -1;
    this.lastHealth = -1;
  }

  /** The Tab scoreboard is open: the nametags and floating damage numbers hide (they would show through its translucent panel). */
  setScoreboardOpen(open: boolean): void {
    if (open === this.scoreboardOpen) return;
    this.scoreboardOpen = open;
    if (open) this.nametags?.hide();
    this.damageNumbers.setHidden(open);
  }

  /** Current layout. */
  get layout(): HudLayout {
    return this.layoutMode;
  }

  /**
   * Switches between the desktop and the touch layout by moving the controls that exist (nothing is built here). `safe` is
   * the safe-area inset in HUD units (omit to keep the last one). The touch layout hides the item panel (the overlay
   * buttons show the items), the stuck text (the overlay shows RESET) and the FPS text.
   */
  setLayout(layout: HudLayout, safe?: SafeArea): void {
    if (safe) this.safe = safe;
    const touch = layout === "touch";
    this.layoutMode = layout;
    this.lastMinimapSetting = minimapSetting();
    const mode = effectiveMinimapModeFor(this.lastMinimapSetting, touch, this.grand);
    this.minimap.setMode(mode);
    this.nametags?.setScale(touch ? TUNING.hud.nametags.touchScale : 1);
    this.damageNumbers.setScale(touch ? TUNING.hud.damageNumbers.touchScale : 1);
    this.healthNum.setAtTop(touch);
    this.board.setSide(touch);
    this.repairText.textHorizontalAlignment = touch
      ? Control.HORIZONTAL_ALIGNMENT_CENTER
      : Control.HORIZONTAL_ALIGNMENT_LEFT;
    let clockDrop = 0;
    if (touch) {
      const poses = touchPoses(this.safe, { topRightTop: TOUCH_BOARD_TOP }, mode === "rotating");
      // the speed readout stays clear of the overlay's buttons and stick (they depend on the screen and the settings)
      this.fitted = { ...viewportSize(), options: touchOptions() };
      poses.speed = fitSpeedPose(poses.speed, this.fitted, this.safe, this.fitted.options);
      for (const k of Object.keys(this.poseCtl) as PoseKey[]) applyPose(this.poseCtl[k]!, poses[k]);
      clockDrop = touchClockDrop(this.fitted.width, this.fitted.height, this.safe);
    } else {
      for (const k of Object.keys(this.poseCtl) as PoseKey[]) applyPose(this.poseCtl[k]!, this.desktopPose[k]!);
      // the map is drawn at one size and shown smaller here: the whole track, or the round zoomed-in map
      const shown = TUNING.hud.minimapShownPx[this.minimap.mode] / TUNING.hud.minimapSizePx;
      applyPose(this.minimap, { ...this.desktopPose.minimap!, scale: shown, cx: 0, cy: 1 });
    }
    this.clock.top = `${CLOCK_TOP + clockDrop}px`;
    this.toast.top = `${TOAST_TOP + clockDrop}px`;
    applyPose(this.courseText, courseLabelPose(capturePose(this.minimap), TUNING.hud.minimapSizePx, COURSE_LABEL_GAP));
    this.repairBaseTop = this.repairText.topInPixels;
    this.applyItemPanel();
    this.specW = touch ? SPEC_W_TOUCH : SPEC_W;
    this.spec.box.width = `${this.specW}px`;
    this.spec.title.width = `${this.specW}px`;
    this.spec.box.top = `${touch ? SPEC_TOP_TOUCH + this.safe.top : SPEC_TOP}px`;
    this.endStrip.box.width = `${this.specW}px`;
    this.endStrip.text.width = `${this.specW}px`;
    this.endStrip.box.top = `${(touch ? SPEC_TOP_TOUCH + this.safe.top : SPEC_TOP) + 112}px`;
    this.lastEndKey = "";
    this.lastSpecTitle = "";
    this.lastSpecSub = "";
    this.lastSpecCtx = "";
    if (touch) {
      this.stuckBox.isVisible = false;
      this.armBox.isVisible = false;
    } else {
      this.lastStuckKey = "";
      this.lastArmKey = "";
    }
    this.idleBox.verticalAlignment = touch ? Control.VERTICAL_ALIGNMENT_TOP : Control.VERTICAL_ALIGNMENT_BOTTOM;
    this.idleBox.top = `${touch ? SPEC_TOP_TOUCH + this.safe.top : -IDLE_BOTTOM}px`;
    this.idleBox.height = `${touch ? IDLE_H_TOUCH : IDLE_H}px`;
    this.lastIdleText = ""; // re-measure for the layout's font size
  }

  /** The idle warning banner: shown while `s.idleWarning` is set; the text (and the plate's width) change only when the
   *  count or the reason does, once a second. */
  private updateIdleWarning(s: HudState): void {
    const w = s.idleWarning ?? null;
    if ((w !== null) !== this.idleBox.isVisible) this.idleBox.isVisible = w !== null;
    if (!w) return;
    const line = idleWarningText(w);
    if (line === this.lastIdleText) return;
    this.lastIdleText = line;
    const touch = this.layoutMode === "touch";
    const size = touch ? IDLE_FONT_TOUCH : IDLE_FONT;
    const maxW = touch ? IDLE_MAX_W_TOUCH : IDLE_MAX_W;
    const tw = measureText(line, `800 ${size}px ${FONT}`);
    const fit = Math.max(24, Math.min(size, Math.floor((size * (maxW - 48)) / Math.max(1, tw))));
    this.idleText.fontSize = fit;
    this.idleText.text = line;
    this.idleBox.width = `${Math.min(maxW, Math.ceil((tw * fit) / size) + 48)}px`;
  }

  /** The weapon tiles show in the desktop layout while not spectating; when they come back they
   *  redraw every tile (they were not updated while hidden) and announce nothing. */
  private applyItemPanel(): void {
    const shown = this.layoutMode === "desktop" && !this.spectatingShown;
    this.strip.isVisible = shown;
    if (shown) {
      this.lastSlotNum.fill(NaN);
      this.lastCtxDevice = "";
      this.itemsPrimed = false;
      this.strip.clearLabel();
    }
  }

  /** The spectate banner: title and count text on change, the prompts (keycap / pad glyph, none on touch) laid out when
   *  the device or the layout changes. */
  private updateSpectate(s: HudState): void {
    const b = s.spectate ?? null;
    const sp = this.spec;
    if ((b !== null) !== sp.box.isVisible) sp.box.isVisible = b !== null;
    this.updateEndStrip(s, b?.endRace ?? null);
    if (!b) return;
    const title = spectateTitle(b);
    if (title !== this.lastSpecTitle) {
      this.lastSpecTitle = title;
      sp.title.text = title;
      // a long name shrinks the line to fit the banner (40 -> at least 24)
      const w = measureText(title, `800 40px ${FONT}`);
      sp.title.fontSize = Math.max(24, Math.min(40, Math.floor((40 * (this.specW - 48)) / Math.max(1, w))));
    }
    const sub = b.note ? `${b.note}  ·  ${b.stillRacing} STILL RACING` : `${b.stillRacing} STILL RACING`;
    if (sub !== this.lastSpecSub) {
      this.lastSpecSub = sub;
      sp.sub.text = sub;
      // the note widens the line: it may use the middle of the banner between the PREV / NEXT prompts, shrinking to fit
      const room = this.layoutMode === "desktop" ? this.specW - 340 : this.specW - 40;
      const w = measureText(sub, `700 26px ${FONT}`);
      sp.sub.width = `${room}px`;
      sp.sub.fontSize = Math.max(16, Math.min(26, Math.floor((26 * (room - 8)) / Math.max(1, w))));
    }
    const ctx = `${s.inputDevice}|${s.padStyle}|${this.layoutMode}`;
    if (ctx === this.lastSpecCtx) return;
    this.lastSpecCtx = ctx;
    const prev = uiActionPrompt("spectatePrev", s.inputDevice, s.padStyle);
    const next = uiActionPrompt("spectateNext", s.inputDevice, s.padStyle);
    // touch: the overlay's two arrow buttons are the controls, the banner only names the car
    const prompts = prev !== null && next !== null && this.layoutMode === "desktop";
    sp.prevPrompt.isVisible = prompts;
    sp.prevText.isVisible = prompts;
    sp.nextPrompt.isVisible = prompts;
    sp.nextText.isVisible = prompts;
    if (!prompts || !prev || !next) return;
    const font = `800 24px ${FONT}`;
    const gap = 10;
    const margin = 24;
    sp.prevPrompt.set(prev, false);
    sp.prevPrompt.left = `${margin}px`;
    const pw = Math.ceil(measureText("PREV", font)) + 4;
    sp.prevText.width = `${pw}px`;
    sp.prevText.left = `${margin + sp.prevPrompt.contentWidth + gap}px`;
    sp.nextPrompt.set(next, false);
    const nw = Math.ceil(measureText("NEXT", font)) + 4;
    const nextPromptLeft = this.specW - margin - sp.nextPrompt.contentWidth;
    sp.nextPrompt.left = `${nextPromptLeft}px`;
    sp.nextText.width = `${nw}px`;
    sp.nextText.left = `${nextPromptLeft - gap - nw}px`;
  }

  /** The END RACE strip: keycap / pad glyph + END RACE (none on touch: its own button), or the waiting line. */
  private updateEndStrip(s: HudState, mode: "end" | "wait" | null): void {
    const e = this.endStrip;
    const touchEnd = mode === "end" && (this.layoutMode !== "desktop" || s.inputDevice === "touch");
    const show = mode !== null && !touchEnd;
    if (show !== e.box.isVisible) e.box.isVisible = show;
    if (!show) {
      this.lastEndKey = "";
      return;
    }
    const key = `${mode}|${s.inputDevice}|${s.padStyle}|${this.layoutMode}`;
    if (key === this.lastEndKey) return;
    this.lastEndKey = key;
    const prompt = mode === "end" ? uiActionPrompt("endRace", s.inputDevice, s.padStyle) : null;
    e.prompt.isVisible = prompt !== null;
    const label = mode === "end" ? "END RACE" : "WAITING FOR BOTS  ·  THE HOST CAN END THE RACE";
    const font = `800 26px ${FONT}`;
    const room = this.specW - 40;
    const w = measureText(label, font);
    e.text.text = label;
    e.text.fontSize = Math.max(16, Math.min(26, Math.floor((26 * room) / Math.max(1, w + 60))));
    if (!prompt) {
      e.text.left = "0px";
      return;
    }
    e.prompt.set(prompt, false);
    const gap = 10;
    const tw = Math.ceil(w) + 4;
    const start = (this.specW - (e.prompt.contentWidth + gap + tw)) / 2;
    e.prompt.left = `${start}px`;
    // the text is centred in the box: shift it to sit right of the glyph
    e.text.left = `${start + e.prompt.contentWidth + gap + tw / 2 - this.specW / 2}px`;
  }

  /** The canvas or the touch settings changed since the speed readout was placed. */
  private touchFitStale(): boolean {
    const f = this.fitted;
    if (this.layoutMode !== "touch" || !f) return false;
    const v = viewportSize();
    return v.width !== f.width || v.height !== f.height || touchOptions() !== f.options;
  }

  private readonly onResize = (): void => {
    if (this.fixedSafe) return;
    const next = measureSafeAreaHud();
    const p = this.safe;
    if (next.left === p.left && next.right === p.right && next.top === p.top && next.bottom === p.bottom) return;
    this.setLayout(this.layoutMode, next);
  };

  /** A press of the roof item did nothing (v26 Skyhammer: "NO TARGET" / "NO SKY"): a short red plate over the roof tile. */
  itemRefused(label: string): void {
    this.strip.refuse(label, performance.now());
  }

  /** A repair kit was taken by the view car: the damage diagram flashes green and "+REPAIR" floats up beside it. */
  repairFlash(): void {
    this.repairText.text = "+REPAIR";
    const now = performance.now();
    this.damageDiagram.flashRepair(now, TUNING.repair.flashS * 1000);
    this.repairUntil = now + TUNING.repair.textS * 1000;
  }

  /** A Takedown (the Interceptor's perk): the same green flash as a repair kit with "+25 TAKEDOWN". */
  takedownFlash(hp: number): void {
    this.repairText.text = `+${hp} TAKEDOWN`;
    const now = performance.now();
    this.damageDiagram.flashRepair(now, TUNING.repair.flashS * 1000);
    this.repairUntil = now + TUNING.repair.textS * 1000;
  }

  /** Speed, gear with its shift flash, and the rev bars. */
  private updateSpeed(s: HudState): void {
    const now = performance.now();
    if (s.shiftSeq !== this.lastShiftSeq) {
      if (this.lastShiftSeq >= 0) this.shiftFlashAt = now;
      this.lastShiftSeq = s.shiftSeq;
    }
    const hot = s.shifting || now - this.shiftFlashAt < SHIFT_FLASH_MS;
    const gear = s.gear < 0 ? "R" : s.gear === 0 ? "N" : String(s.gear);
    this.speedo.set(String(Math.max(0, Math.round(s.speedKmh))), gear, hot, s.boosting, revBars(s.rev));
  }

  /** Grand maps: the radar zoom by speed. */
  private updateGrand(s: HudState): void {
    const nowMs = performance.now();
    const dt = Math.min(0.1, (nowMs - this.lastGrandMs) / 1000);
    this.lastGrandMs = nowMs;
    this.radarRadius = stepRadarRadius(this.radarRadius, radarRadiusFor(s.speedKmh / 3.6), dt);
    this.minimap.setRadarRadius(this.radarRadius);
  }

  /** The race progress round the minimap: every round minimap, the square one on a one-lap grand map. The km left stand
   *  in the lap's place on a one-lap race (returned), else in a label at the minimap. */
  private updateCourse(s: HudState): string {
    const raw = s.courseFraction ?? -1;
    const f = raw >= 0 && showsCourseProgress(this.grand, s.totalLaps, this.minimap.mode === "rotating") ? raw : -1;
    this.minimap.setCourse(f);
    const km = f >= 0 ? courseLeftText(s.courseLeftM ?? 0) : "";
    const t = s.totalLaps > 1 ? km : "";
    if (t !== this.lastCourseText) {
      this.lastCourseText = t;
      this.courseText.text = t;
      this.courseText.isVisible = t !== "";
    }
    return s.totalLaps > 1 ? "" : km;
  }

  /** The position board: place, lap (or the km left) and the field; a battle arena shows lives or KOs and the clock. */
  private updateBoard(s: HudState, km: string): void {
    const arena = s.arena ? arenaBoardText(s.arena) : null;
    const lap = `LAP ${Math.min(s.lap + 1, s.totalLaps)}/${s.totalLaps}`;
    this.board.set({
      rank: arena ? arena.rank : String(s.position),
      suffix: (arena ? arena.rankSuffix : ordinal(s.position)).toUpperCase(),
      top: arena ? arena.top : km || lap,
      line: arena ? arena.line : `OF ${s.totalCars}`,
      urgent: arena?.urgent ?? false,
      extra: s.grandText ?? "",
    });
  }

  update(s: HudState): void {
    this.updateSpeed(s);
    const spectating = !!s.spectating;
    if (spectating !== this.spectatingShown) {
      this.spectatingShown = spectating;
      this.applyItemPanel();
    }
    if (this.layoutMode === "desktop" && !spectating) this.updateItems(s);
    this.updateSpectate(s);
    this.updateIdleWarning(s);

    this.updateHealth(s);
    this.updateRaceFlow(s);
    this.updateWarnings(s);
    if (minimapSetting() !== this.lastMinimapSetting || this.touchFitStale()) this.setLayout(this.layoutMode);
    if (this.grand) this.updateGrand(s);
    this.updateBoard(s, this.updateCourse(s));
    const zn = s.arena?.zone;
    this.minimap.setZone(zn && (zn.phase === "closing" || zn.phase === "closed") ? zn : null);
    this.minimap.update(s.nextCheckpoint, s.missedCheckpoint, s.hazards);
    const nowMs = performance.now();
    const tagDt = Math.min(0.1, (nowMs - this.lastTagMs) / 1000);
    this.lastTagMs = nowMs;
    if (this.nametags) {
      if (nametagsVisible() && !this.scoreboardOpen) this.nametags.update(tagDt);
      else this.nametags.hide();
    }
    this.damageNumbers.update(tagDt);

    const fpsOn = fpsVisible() && this.layoutMode === "desktop";
    if (fpsOn !== this.fpsShown) {
      this.fpsShown = fpsOn;
      this.fpsText.isVisible = fpsOn;
      this.lastFps = -1;
    }
    const fps = Math.round(s.fps);
    if (fpsOn && fps !== this.lastFps) {
      this.lastFps = fps;
      this.fpsText.text = `${fps} FPS`;
    }
  }

  private rollShown = false;
  private rollIndex = -1;
  /** What the gatling's heat bar shows (-1 without one). */
  private lastHeat = -1;

  /** The roof tile while an item box's item is rolled (the server has not named it yet): the item icons flick past. */
  private showRoll(): void {
    const n = ROLL_ITEMS.length;
    const idx = Math.floor(performance.now() / (TUNING.net.prediction.fire.rollStepS * 1000)) % n;
    if (this.rollShown && idx === this.rollIndex) return;
    this.rollShown = true;
    this.rollIndex = idx;
    this.strip.setTile(0, { ...EMPTY_TILE, icon: hudIcon(ROLL_ITEMS[idx]!), name: "ROLLING", empty: false });
  }

  /** The weapon tiles: artwork, names, charges, levels, prompts; a new item is announced (pop, name, hint). */
  private updateItems(s: HudState): void {
    const now = performance.now();
    const mounted = this.mountedBuf;
    mounted[0] = s.loadout.roof;
    mounted[1] = s.loadout.front;
    mounted[2] = s.loadout.rear;
    const loaded = hudIcon("missile") !== null;
    const inactive = s.wrecked || s.phase !== "racing";
    const ctx = this.svCtx;
    const ctxChanged =
      s.inputDevice !== this.lastCtxDevice ||
      s.padStyle !== this.lastCtxPad ||
      loaded !== this.lastCtxLoaded ||
      inactive !== this.lastCtxInactive ||
      s.gunLocked !== this.lastCtxGun;
    ctx.device = s.inputDevice;
    ctx.padStyle = s.padStyle;
    ctx.inactive = inactive;
    ctx.gunLocked = s.gunLocked;
    ctx.flashOn = s.gunLocked && Math.floor(now / 150) % 2 === 0;
    ctx.grappleMode = s.grappleMode ?? null;
    ctx.perk = s.perk ?? null;
    if (ctxChanged) {
      this.lastCtxDevice = s.inputDevice;
      this.lastCtxPad = s.padStyle;
      this.lastCtxLoaded = loaded;
      this.lastCtxInactive = inactive;
      this.lastCtxGun = s.gunLocked;
      this.lastSlotNum.fill(NaN);
    }
    if (s.rolling) this.showRoll();
    else if (this.rollShown) {
      this.rollShown = false;
      this.lastSlotNum[0] = NaN; // the roof tile draws itself again
    }
    // the gatling's heat moves without its rounds changing (2% steps; the locked bar blinks)
    const roof = s.loadout.roof;
    const heat =
      roof?.id === "gatling" ? Math.round(roof.heat * 50) + (s.gunLocked ? 100 + (ctx.flashOn ? 100 : 0) : 0) : -1;
    if (heat !== this.lastHeat) {
      this.lastHeat = heat;
      this.lastSlotNum[0] = NaN;
    }
    for (let k = 0; k < 3; k++) {
      if (k === 0 && s.rolling) continue;
      const m = mounted[k]!;
      const id = m === null ? null : m.id;
      const num = slotNum(m, k === 1 ? (s.grappleMode ?? null) : null);
      if (id === this.lastSlotId[k] && num === this.lastSlotNum[k]) continue;
      const prev = this.lastSlotId[k]!;
      this.lastSlotId[k] = id;
      this.lastSlotNum[k] = num;
      this.strip.setTile(k, this.tileOf(MOUNTS[k]!, m));
      if (this.itemsPrimed && id !== null && id !== prev) this.strip.announce(k, id, now);
    }
    this.itemsPrimed = true;
    this.strip.setAim(
      s.lookBack && roof !== null && !inactive ? aimBackPrompt(roof, s.inputDevice, s.padStyle).text : "",
    );
    this.strip.tick(now);
  }

  /** What the tile of `mount` shows for `m`. */
  private tileOf(mount: Mount, m: MountedItem | null): TileData {
    const v = slotView(mount, m, this.svCtx);
    const fuel = v.bar?.kind === "fuel" ? v.bar.fraction : null;
    return {
      icon:
        m === null
          ? mountIcon(mount)
          : ((v.grappleMode !== null ? grappleModeIcon(v.grappleMode) : null) ?? hudIcon(m.id)),
      name: v.locked ? "OVERHEAT" : v.name,
      empty: m === null,
      count: countText(m),
      fuel,
      fuelColor: m?.id === "smoke" ? "rgba(37,131,196,0.4)" : "rgba(138,91,220,0.42)",
      bar: fuel === null ? v.bar : null,
      prompt: v.prompt,
      hot: mount === "roof",
      dim: v.dim,
      alert: v.locked,
    };
  }

  /** "STUCK?  Press [glyph] to reset": text, glyph, text laid out centred (re-laid only when the device changes). */
  private layoutStuck(s: HudState): void {
    const key = `${s.inputDevice}|${s.padStyle}`;
    if (key === this.lastStuckKey) return;
    this.lastStuckKey = key;
    const { pre, prompt, post, box } = this.stuckParts;
    prompt.set(resetPrompt(s.inputDevice, s.padStyle), false);
    const font = `800 40px ${FONT}`;
    const w1 = Math.ceil(measureText(pre.text, font)) + 4;
    const w2 = Math.ceil(measureText(post.text, font)) + 4;
    const gap = 14;
    const pw = prompt.contentWidth;
    const total = w1 + gap + pw + gap + w2;
    const x0 = (parseInt(box.width as string, 10) - total) / 2;
    pre.width = `${w1}px`;
    pre.left = `${x0}px`;
    prompt.left = `${x0 + w1 + gap}px`;
    post.width = `${w2}px`;
    post.left = `${x0 + w1 + gap + pw + gap}px`;
  }

  /** "or press [glyph] to reset" (touch: "or tap RESET"): centred, re-laid only when the device or the layout changes. */
  private layoutMissed(s: HudState): void {
    const touch = this.layoutMode === "touch";
    const key = `${s.inputDevice}|${s.padStyle}|${touch ? 1 : 0}`;
    if (key === this.lastMissedKey) return;
    this.lastMissedKey = key;
    const { pre, prompt, post, box } = this.missedParts;
    const font = `700 30px ${FONT}`;
    const bw = parseInt(box.width as string, 10);
    this.missedBox.top = `${touch ? MISSED_TOP_TOUCH + this.safe.top : MISSED_TOP}px`;
    if (touch) {
      pre.text = "or tap RESET";
      post.text = "";
      prompt.isVisible = false;
      const w1 = Math.ceil(measureText(pre.text, font)) + 4;
      pre.width = `${w1}px`;
      pre.left = `${bw - w1 - 36}px`;
      post.width = "10px";
      return;
    }
    pre.text = "or press";
    post.text = "to reset";
    prompt.isVisible = true;
    prompt.set(resetPrompt(s.inputDevice, s.padStyle), false);
    const w1 = Math.ceil(measureText(pre.text, font)) + 4;
    const w2 = Math.ceil(measureText(post.text, font)) + 4;
    const gap = 12;
    const pw = prompt.contentWidth;
    const x0 = bw - 36 - (w1 + gap + pw + gap + w2); // right end of the row; the arrow and the distance are at its left
    pre.width = `${w1}px`;
    pre.left = `${x0}px`;
    prompt.left = `${x0 + w1 + gap}px`;
    post.width = `${w2}px`;
    post.left = `${x0 + w1 + gap + pw + gap}px`;
  }

  /** "Press [glyph] again to reset": laid out like the stuck hint, re-laid only when the device changes. */
  private layoutArm(s: HudState): void {
    const key = `${s.inputDevice}|${s.padStyle}`;
    if (key === this.lastArmKey) return;
    this.lastArmKey = key;
    const { pre, prompt, post, box } = this.armParts;
    prompt.set(resetPrompt(s.inputDevice, s.padStyle), false);
    const font = `800 40px ${FONT}`;
    const w1 = Math.ceil(measureText(pre.text, font)) + 4;
    const w2 = Math.ceil(measureText(post.text, font)) + 4;
    const gap = 14;
    const pw = prompt.contentWidth;
    const total = w1 + gap + pw + gap + w2;
    const x0 = (parseInt(box.width as string, 10) - total) / 2;
    pre.width = `${w1}px`;
    pre.left = `${x0}px`;
    prompt.left = `${x0 + w1 + gap}px`;
    post.width = `${w2}px`;
    post.left = `${x0 + w1 + gap + pw + gap}px`;
  }

  private updateHealth(s: HudState): void {
    const now = performance.now();
    const frac = Math.min(Math.max(s.health / s.maxHealth, 0), 1);
    if (this.lastHealth >= 0 && s.health < this.lastHealth - 0.5) this.flashUntil = now + 450;
    if (s.health > this.lastHealth + 0.5 || this.lastHealth < 0) this.flashUntil = Math.min(this.flashUntil, now);
    this.lastHealth = s.health;
    this.healthBar.set(s.wrecked ? 0 : frac);
    const prot = s.wrecked ? 0 : (s.protectLeft ?? 0);
    if (prot > 0 !== this.shieldBox.isVisible) this.shieldBox.isVisible = prot > 0;
    if (prot > 0) {
      const sp = Math.round(Math.min(1, prot / (s.protectTotal || 2)) * 100);
      if (sp !== this.lastShieldPct) {
        this.lastShieldPct = sp;
        this.shieldFill.width = `${sp}%`;
      }
      this.shieldBox.alpha = prot < 0.5 ? 0.5 + 0.5 * Math.sin(now * 0.04) : 1;
    }
    const left = this.flashUntil - now;
    const flashing = left > 0;
    if (flashing !== this.hitFlash.isVisible) this.hitFlash.isVisible = flashing;
    if (flashing) this.hitFlash.alpha = 0.45 * Math.min(1, left / 450);
    this.healthNum.set(s.wrecked ? 0 : Math.ceil(s.health), frac, flashing, frac <= 0.25 && !s.wrecked);
    this.damageDiagram.update(s.damage, s.wrecked, now);
    const repairLeft = this.repairUntil - now;
    // the car and the number appear with the first damage (the tutorial explains them: always there)
    const hurt = this.tutorial || s.wrecked || repairLeft > 0 || frac < 1 || s.damage.some((d) => d > 0.5);
    if (hurt !== this.healthNum.isVisible) {
      this.healthNum.isVisible = hurt;
      this.damageDiagram.root.isVisible = hurt;
    }
    if (repairLeft > 0 !== this.repairText.isVisible) this.repairText.isVisible = repairLeft > 0;
    if (repairLeft > 0) {
      this.repairText.alpha = Math.min(1, repairLeft / 400);
      this.repairText.top = `${this.repairBaseTop - Math.round((1 - Math.min(1, repairLeft / (TUNING.repair.textS * 1000))) * 14)}px`;
    }
    this.damageDiagram.setShields(shieldFrac(s.loadout.front, s.perk), shieldFrac(s.loadout.rear, s.perk));

    // wrecked banner + respawn countdown
    const sub = wreckBannerSub(s);
    const wreckShown = sub !== null;
    if (wreckShown !== this.wreckBox.isVisible) this.wreckBox.isVisible = wreckShown;
    if (sub !== null) {
      // a touch screen's spectate bar (SPEC_TOP_TOUCH) sits in the middle of the screen: the banner drops below it (and below the zone plate)
      const wreckTop = this.layoutMode === "touch" ? (s.spectating ? "85px" : "25px") : "-45px";
      if (this.wreckBox.top !== wreckTop) this.wreckBox.top = wreckTop;
      if (sub !== this.lastWreckSub) {
        this.lastWreckSub = sub;
        this.wreckSub.text = sub;
      }
    }

    // the stuck hint, also under the "pass a checkpoint" warning (a reset is the way out of a wedge)
    const stuckShown =
      (s.stuckHint || s.idleWarning?.reason === "stalled") && !s.wrecked && this.layoutMode === "desktop";
    if (stuckShown !== this.stuckBox.isVisible) this.stuckBox.isVisible = stuckShown;
    if (stuckShown) this.layoutStuck(s);

    // reset confirmation window (desktop; on touch the RESET button itself reads CONFIRM)
    const armLeft = s.resetArmLeft ?? 0;
    const armShown = armLeft > 0 && !s.wrecked && !stuckShown && this.layoutMode === "desktop";
    if (armShown !== this.armBox.isVisible) this.armBox.isVisible = armShown;
    if (armShown) {
      this.layoutArm(s);
      this.armFill.width = `${Math.round(Math.min(1, armLeft / TUNING.input.resetConfirmS) * 320)}px`;
    }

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
    if (racing && !this.tutorial && ev && ev.index !== 0 && age >= 0 && age < CP_FLASH_SECONDS) {
      if (ev.serial !== this.lastCpSerial) {
        this.lastCpSerial = ev.serial;
        this.cpText.text = `CHECKPOINT  ${formatTime(ev.time)}`;
        const d = ev.delta;
        if (d === null) {
          this.cpDelta.text = "";
        } else {
          this.cpDelta.text = `${d < 0 ? "-" : "+"}${Math.abs(d).toFixed(3)}`;
          this.cpDelta.color = d < 0 ? COLORS.ok : COLORS.bad;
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
    if (missed !== this.missedBox.isVisible) {
      this.missedBox.isVisible = missed;
      if (missed) this.missedShownAt = performance.now();
    }
    if (missed) {
      this.layoutMissed(s);
      const dist = Math.max(5, Math.round((s.missedGateDist ?? 0) / 5) * 5);
      if (dist !== this.lastMissedDist) {
        this.lastMissedDist = dist;
        this.missedDist.text = s.missedGateDist === undefined ? "Go back" : `Go back ${dist} m`;
      }
      const ang = Math.round((s.missedGateAngle ?? 0) * 20) / 20;
      if (ang !== this.lastMissedAngle) {
        this.lastMissedAngle = ang;
        this.missedArrow.rotation = ang;
      }
      this.missedArrow.isVisible = s.missedGateAngle !== undefined;
      // a quick pop in, then a light pulse that never gets faint (it must read on bright maps)
      const k = Math.min(1, (performance.now() - this.missedShownAt) / 180);
      const ease = 1 - (1 - k) * (1 - k);
      this.missedBox.scaleX = 0.8 + 0.2 * ease;
      this.missedBox.scaleY = 0.8 + 0.2 * ease;
      this.missedBox.alpha = (0.88 + 0.12 * Math.sin(performance.now() / 160)) * ease;
    }
    const inc = racing && !s.wrecked ? s.incoming : null;
    if ((inc !== null) !== this.incomingBox.isVisible) this.incomingBox.isVisible = inc !== null;
    if (inc) {
      const safe = inc.side === "above" && inc.safe === true;
      const label = inc.side === "above" ? (safe ? "SAFE" : "▲ INCOMING") : `MISSILE ${INCOMING_ARROW[inc.side]}`;
      if (label !== this.lastIncoming) {
        this.lastIncoming = label;
        this.incomingText.text = label;
        this.incomingText.color = safe ? COLORS.ok : COLORS.bad;
      }
      this.incomingBox.alpha = safe
        ? 0.9
        : 0.55 + 0.45 * Math.sin(performance.now() / 60 + 0.5 * Math.min(1, inc.distance / 60));
    }
    const wrong = racing && s.wrongWay;
    if (wrong !== this.wrongBox.isVisible) this.wrongBox.isVisible = wrong;
    if (wrong) {
      this.wrongBox.alpha = blink;
      const top = missed ? `${MISSED_TOP + MISSED_H + 10}px` : "300px";
      if (top !== this.lastWrongTop) {
        this.lastWrongTop = top;
        this.wrongBox.top = top;
      }
    }
  }

  private updateRaceFlow(s: HudState): void {
    // online, before the server's loop runs: no frozen "3", a pulsing WAITING FOR PLAYERS instead (no lamps)
    const waiting = s.phase === "countdown" && !!s.waitingForPlayers;
    if (waiting !== this.waitText.isVisible) this.waitText.isVisible = waiting;
    if (waiting) this.waitText.alpha = 0.65 + 0.35 * Math.cos(performance.now() / 320);
    const countdown = s.phase === "countdown" && !waiting;
    // the tutorial has no start: no GO banner / lamps
    const go = !this.tutorial && s.phase === "racing" && s.raceTime < TUNING.race.goBannerSeconds;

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
        if (lampKey === "g") lamp.background = COLORS.ok;
        else lamp.background = i < 4 - n ? COLORS.bad : "rgba(255,255,255,0.15)";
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
    this.clock.set(formatTime(total));
    // lap split toast
    const ll = s.lastLap;
    const age = ll ? s.raceTime - ll.completedAt : Infinity;
    const showToast =
      ll !== null && s.phase !== "finished" && age >= 0 && age < TUNING.hud.lapToastSeconds && s.lap < s.totalLaps;
    if (showToast && ll && !this.tutorial && !s.arena) {
      const key = `${ll.index}|${ll.time}|${ll.deltaToBest}`;
      if (key !== this.lastToastKey) {
        this.lastToastKey = key;
        this.toastText.text = `LAP ${ll.index}  ${formatTime(ll.time)}`;
        const d = ll.deltaToBest;
        if (d === null) {
          this.toastDelta.text = "";
        } else {
          this.toastDelta.text = `${d < 0 ? "-" : "+"}${Math.abs(d).toFixed(3)}`;
          this.toastDelta.color = d < 0 ? COLORS.ok : COLORS.bad;
        }
      }
      this.toast.isVisible = true;
      this.toast.alpha = Math.min(1, (TUNING.hud.lapToastSeconds - age) / 0.4);
    } else if (this.toast.isVisible) {
      this.toast.isVisible = false;
    }

    // finish banner
    const ownDone = s.ownFinishTime !== null && s.ownFinishTime !== undefined;
    if (s.phase === "finished" || ownDone) {
      // the own car's place and time as soon as it crosses the line (others may still be racing), else the view car's
      const pos = ownDone ? (s.ownFinishPosition ?? s.position) : s.position;
      const time = ownDone ? s.ownFinishTime! : s.finishTime;
      const key = `${pos}|${time}`;
      if (key !== this.lastFinishKey) {
        this.lastFinishKey = key;
        this.finishSub.text = `${pos}${ordinal(pos)}   ${time === null ? "" : formatTime(time)}`;
      }
      this.finishBox.isVisible = true;
    } else if (this.finishBox.isVisible) {
      this.finishBox.isVisible = false;
      this.lastFinishKey = "";
    }
  }

  /** Tutorial mode: hides the position, lap counter, race timer and lap toast (speed, items, damage, minimap stay);
   *  nametags show the name only. */
  setTutorial(on: boolean): void {
    if (on === this.tutorial) return;
    this.tutorial = on;
    const topRight = this.poseCtl.topRight;
    if (topRight) topRight.isVisible = !on;
    this.clock.isVisible = !on;
    if (on) this.toast.isVisible = false;
    this.nametags?.setShowPosition(!on);
  }

  /**
   * Screen rectangle (CSS px, viewport coordinates) of a HUD part for the tutorial spotlight; null when it is not shown.
   * "slots": the three item mounts (desktop layout only: on touch the overlay's buttons are the slots, null here);
   * "damage": the damage diagram; "minimap"; "scoreboard": no HUD element (null; touch spotlights its list button).
   * GUI controls are measured in texture pixels (renderAtIdealSize), mapped onto the canvas's client rect, with the
   * control's own scale applied (the touch layout scales the diagram and the minimap).
   */
  screenRect(part: HudSpot): { x: number; y: number; w: number; h: number } | null {
    if (part === "slots" || part === "front") {
      if (this.layoutMode === "touch") return null; // the touch overlay spotlights its own buttons
      const r = this.rectOf([this.strip]);
      if (!r) return null;
      const t = part === "front" ? ItemStrip.tileBox(1, 1) : ItemStrip.tileBox(0, 2);
      const k = r.h / STRIP_H;
      return { x: r.x + t.x * k, y: r.y + t.y * k, w: t.w * k, h: t.h * k };
    }
    if (part === "damage") return this.rectOf([this.damageDiagram.root, this.healthNum]);
    if (part === "minimap") return this.rectOf([this.minimap]);
    return null;
  }

  /** What the kill feed hangs under, CSS pixels: the top right corner on desktop, the position board there on touch. null
   *  before the first layout. */
  killFeedAnchor(): { x: number; y: number; w: number; h: number } | null {
    if (this.layoutMode === "touch") return this.rectOf([this.board]);
    const cr = this.adt.getScene()?.getEngine().getRenderingCanvas()?.getBoundingClientRect();
    if (!cr) return null;
    const k = cr.height / 1080;
    return { x: cr.right - FEED_RIGHT * k, y: cr.top + FEED_TOP * k - 6, w: 0, h: 0 };
  }

  private rectOf(controls: readonly Control[]): { x: number; y: number; w: number; h: number } | null {
    const canvas = this.adt.getScene()?.getEngine().getRenderingCanvas();
    const size = this.adt.getSize();
    if (!canvas || size.width <= 0 || size.height <= 0) return null;
    const cr = canvas.getBoundingClientRect();
    const kx = cr.width / size.width;
    const ky = cr.height / size.height;
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    for (const c of controls) {
      if (!c.isVisible) continue;
      const m = c._currentMeasure;
      if (!m || m.width <= 0 || m.height <= 0) continue;
      const cx = m.left + m.width * c.transformCenterX;
      const cy = m.top + m.height * c.transformCenterY;
      const x0 = cx + (m.left - cx) * c.scaleX;
      const x1 = cx + (m.left + m.width - cx) * c.scaleX;
      const y0 = cy + (m.top - cy) * c.scaleY;
      const y1 = cy + (m.top + m.height - cy) * c.scaleY;
      l = Math.min(l, x0, x1);
      r = Math.max(r, x0, x1);
      t = Math.min(t, y0, y1);
      b = Math.max(b, y0, y1);
    }
    if (!Number.isFinite(l)) return null;
    return { x: cr.left + l * kx, y: cr.top + t * ky, w: (r - l) * kx, h: (b - t) * ky };
  }

  /** Fonts arrived after the first draw (wait timed out): re-measure and redraw every text control once. */
  refreshFonts(): void {
    this.lastIdleText = "";
    this.adt.markAsDirty();
    for (const c of this.adt.getDescendants(false)) c.markAsDirty();
  }

  dispose(): void {
    if (typeof window !== "undefined") window.removeEventListener("resize", this.onResize);
    this.adt.dispose();
  }
}
