// Hud: Babylon GUI overlay (speed, boost, item slots, lap, position, FPS).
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
import { Image } from "@babylonjs/gui/2D/controls/image";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock";
import { TUNING } from "../../config/tuning";
import type { CarPerk } from "../../config/tuning";
import { idleWarningText } from "../../race/idleWarning";
import type { IdleWarning } from "../../race/idleWarning";
import { formatTime } from "../menu/menuLogic";
import { TimeCells } from "./TimeCells";
import { DIAGRAM_HEIGHT, DIAGRAM_WIDTH, DamageDiagram } from "./DamageDiagram";
import {
  HP_BAR_H,
  HP_BAR_W,
  HUD_GAP,
  HUD_MARGIN,
  PANEL_BG,
  PANEL_BORDER,
  PANEL_RADIUS,
  PANEL_THICKNESS,
  SPEED_BOX_H,
  SPEED_BOX_W,
  TRACK_BG,
} from "./hudStyle";
import { ButtonPrompt, measureText } from "./ButtonPrompt";
import { HUD_DISPLAY_FONT, HUD_FONT } from "./hudFont";
import { COLORS } from "../theme";
import { grappleModeIcon, hudIcon, mountIcon } from "./iconCache";
import type { GrappleMode } from "../../weapons/grappleMath";
import { aimBackPrompt, promptFor, resetPrompt, uiActionPrompt } from "./itemPrompt";
import type { Mount, Prompt } from "./itemPrompt";
import { Minimap } from "./Minimap";
import { DamageNumbers } from "./DamageNumbers";
import type { DamageNumberInput } from "./DamageNumbers";
import { Nametags } from "./Nametags";
import type { TagRaceInfo } from "./Nametags";
import { nametagsVisible } from "./nametagMode";
import { TOUCH, courseLabelPose, fitSpeedPose, touchPoses } from "./hudLayout";
import { DEFAULT_TOUCH_OPTIONS, sharedTouchControls } from "../../input/TouchControls";
import type { TouchOptions } from "../../input/TouchControls";
import { courseLeftText, showsCourseProgress } from "./courseProgress";
import { effectiveMinimapModeFor, minimapSetting, radarRadiusFor, stepRadarRadius } from "./minimapMode";
import type { Pose, PoseKey } from "./hudLayout";
import { NO_SAFE_AREA, measureSafeAreaHud } from "./safeArea";
import type { SafeArea } from "./safeArea";
import { ITEM_COLOR, ITEM_NAMES, heatColor, shieldFrac, slotNum, slotView } from "./slotView";
import type { SlotViewCtx } from "./slotView";
import type { HazardMark } from "./Minimap";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Checkpoint, SolidObstacle } from "../../track/TrackLayout";
import type { ItemId, RacePhase, Spot } from "../../types";
import { isShield, itemMetaFor } from "../../weapons/loadout";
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
const SLOT_SIZE = 168;
/** Top of the lap / best line under the race clock. */
const LAP_ROW_TOP = HUD_MARGIN + 56;
const SPEED_FONT = 124;
/** The course progress label next to the minimap (one-lap grand maps): font size, box height, gap to the minimap. */
const COURSE_LABEL_FONT = 26;
const COURSE_LABEL_H = 32;
const COURSE_LABEL_GAP = 4;
/** Width of the unit column (gear digit over KM/H) right of the digits. */
const SPEED_UNIT_W = 112;
/** The stencil digits sit this far (px, +down) below the UI-face unit's baseline: tuned so both share one baseline. */
const SPEED_DIGIT_DROP = 34;
const DAMAGE_PANEL_W = DIAGRAM_WIDTH + 28;
const DAMAGE_PANEL_H = DIAGRAM_HEIGHT + 28;
/** Right edge of the damage panel from the screen edge: margin + HP bar + HP text + gap. */
const DAMAGE_PANEL_RIGHT = HUD_MARGIN + HP_BAR_W + 12 + 70 + HUD_GAP;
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
const IDLE_BOTTOM = 178;
const IDLE_H = 56;
const IDLE_FONT = 38;
const IDLE_MAX_W = 1500;
const IDLE_H_TOUCH = 68;
const IDLE_FONT_TOUCH = 48;
const IDLE_MAX_W_TOUCH = 1300;

/** The "CHECKPOINT +split" flash stays up this long (sim seconds). */
const CP_FLASH_SECONDS = 2;

function hexAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

const INCOMING_ARROW = { front: "\u25B2", left: "\u25C4", right: "\u25BA", rear: "\u25BC" } as const;

/** One small mount slot of the item panel. */
interface MiniSlot {
  box: Rectangle;
  label: TextBlock;
  name: TextBlock;
  charges: TextBlock;
  image: Image;
  flash: Rectangle;
  prompt: ButtonPrompt;
  /** Shield hit point bar (shown while a shield is mounted). */
  track: Rectangle;
  fill: Rectangle;
  /** Bar width in px (set with the layout). */
  barW: number;
}

const MINI_W = 150;
const MINI_H = 76;
const MINI_ICON = 52;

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

  private readonly speedText: TextBlock;
  private readonly unitText: TextBlock;
  private readonly damagePanel: Rectangle;
  /** The repair note's resting top in the current layout (it floats up from here). */
  private repairBaseTop = 0;
  private readonly gearText: TextBlock;
  private lastGear = -99;
  private lastShiftSeq = -1;
  private shiftFlashAt = -1e9;
  private readonly lapText: TextBlock;
  private readonly posText: TextBlock;
  private readonly posSuffix: TextBlock;
  private readonly posOf: TextBlock;
  private readonly fpsText: TextBlock;
  /** Nametags over the other cars (null without race info). */
  private readonly nametags: Nametags | null;
  /** Floating damage numbers over the struck car / your own (fed by `damageNumber`). */
  private readonly damageNumbers: DamageNumbers;
  /** The Tab scoreboard is open (nametags and damage numbers are hidden meanwhile). */
  private scoreboardOpen = false;
  private tutorial = false;
  private lapLineShown = true;
  private lastOfText = "";
  private lastTagMs = 0;
  private readonly slot: Rectangle;
  private readonly slotLabel: TextBlock;
  private readonly roofImage: Image;
  private readonly roofFlash: Rectangle;
  private readonly roofBadge: TextBlock;
  private readonly roofBadgeBox: Rectangle;
  private readonly roofPrompt: ButtonPrompt;
  private readonly aimBox: Rectangle;
  private readonly aimPrompt: ButtonPrompt;
  private readonly aimText: TextBlock;
  private lastAimRoofId: string | null = "\0";
  private lastAimLit = false;
  private lastAimTail = false;
  private lastCtxDevice = "";
  private lastCtxPad = "";
  private lastCtxLoaded = false;
  private lastCtxInactive = false;
  private lastCtxGun = false;
  /** Per mount: what the slot showed last (id, a number for charges / shield hp / ttl, icons loaded). NaN forces a redraw. */
  private readonly lastSlotId: (string | null)[] = [null, null, null];
  private readonly lastSlotNum: number[] = [NaN, NaN, NaN];
  private readonly lastSlotLoaded: boolean[] = [false, false, false];
  private readonly mountedBuf: (MountedItem | null)[] = [null, null, null];
  private readonly poseCtl: Partial<Record<PoseKey, Control>> = {};
  private readonly desktopPose: Partial<Record<PoseKey, Pose>> = {};
  private hideInTouch: Control[] = [];
  private layoutMode: HudLayout = "desktop";
  /** What the touch speed readout was last placed for (null before the first touch layout). */
  private fitted: { width: number; height: number; options: Readonly<TouchOptions> } | null = null;
  private safe: SafeArea = NO_SAFE_AREA;
  private fixedSafe = false;
  private perk: CarPerk | null = null;
  private readonly svCtx: SlotViewCtx = {
    device: "kbm",
    padStyle: "generic",
    inactive: false,
    gunLocked: false,
    flashOn: false,
  };
  private popBoxes: Rectangle[] | null = null;
  private flashBoxes: Rectangle[] | null = null;
  private lastGearColor = "";
  private readonly lastHas: boolean[] = [false, false, false];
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
  /** Gatling heat bar in the roof slot (track, fill) and the overheat label. */
  private readonly heatTrack: Rectangle;
  private readonly heatFill: Rectangle;
  private lastHeatPct = -1;
  /** The small FRONT / REAR slots next to the big ROOF slot. */
  private readonly miniSlots: MiniSlot[] = [];
  private readonly minimap: Minimap;
  private lastMinimapSetting = minimapSetting();
  /** Grand map (plan v31 WP7): radar by default with a speed zoom, plus the sector / gap readout. */
  private readonly grand: boolean;
  private radarRadius: number = TUNING.longMap.radar.radiusSlow;
  private grandBox: TextBlock | null = null;
  private lastGrandText = "";
  private lastGrandMs = 0;
  /** One-lap grand maps: "5.8 KM LEFT" just outside the minimap (above it on desktop, under the radar on touch). */
  private readonly courseText: TextBlock;
  private lastCourseText = "";

  // countdown / banners
  private readonly lamps: Ellipse[] = [];
  private readonly lampRow: Rectangle;
  private readonly countText: TextBlock;
  /** "WAITING FOR PLAYERS…" in the countdown's place while an online race waits for everybody to load. */
  private readonly waitText: TextBlock;
  private readonly goText: TextBlock;
  private readonly timerCells: TimeCells;
  private readonly lapCells: TimeCells;
  private readonly lapLabel: TextBlock;
  private lapCellBase: number[] = [];
  private readonly bestText: TextBlock;
  private readonly toast: Rectangle;
  private readonly toastText: TextBlock;
  private readonly toastDelta: TextBlock;
  private readonly finishBox: Rectangle;
  private readonly finishSub: TextBlock;
  private lastCountN = -1;
  private lastLamps = "";
  private lastSubTimer = "";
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
  private readonly healthFill: Rectangle;
  /** Spawn-protection indicator above the HP bar: shield glyph, label and a draining bar (v28). */
  private readonly shieldBox: Rectangle;
  private readonly shieldFill: Rectangle;
  private lastShieldPct = -1;
  private readonly healthText: TextBlock;
  private readonly hitFlash: Rectangle;
  private readonly damageDiagram: DamageDiagram;
  private readonly wreckBox: Rectangle;
  /** "+REPAIR" above the damage diagram (a repair kit was taken). */
  private readonly repairText: TextBlock;
  private repairUntil = 0;
  /** "NO TARGET" / "NO SKY" over the item slot (a refused Skyhammer press). */
  private readonly refuseText: TextBlock;
  private refuseUntil = 0;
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
  private lastBoost: boolean | null = null;
  /** Per mount (roof, front, rear): what the slot shows ("" empty), null before the first update. */
  private lastLap = "";
  private lastPos = -1;
  private lastFps = -1;
  private fpsShown = false;
  /** Pickup "pop" per mount: when it ends (performance.now ms; 0 = idle). */
  private readonly popUntil = [0, 0, 0];
  /** Per mount: the item id shown last (to spot a swap: a box replaced one item with another) and when the SWAPPED tag ends. */
  private readonly lastItemId: (string | null)[] = [null, null, null];
  private readonly swapUntil = [0, 0, 0];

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

    // ---------------- speed (bottom-right, above the HP bar) ----------------
    // One outer margin (HUD_MARGIN) for all four corner groups. Bottom-right, from the bottom up: HP bar, gap, the speed
    // block (digits + a unit column: gear digit over KM/H, all sharing the digits' baseline), then the spawn shield.
    const M = HUD_MARGIN;
    const speedBox = box(SPEED_BOX_W, SPEED_BOX_H);
    speedBox.horizontalAlignment = R;
    speedBox.verticalAlignment = BOT;
    speedBox.left = `${-M}px`;
    speedBox.top = `${-(M + HP_BAR_H + HUD_GAP)}px`;
    adt.addControl(speedBox);
    this.poseCtl.speed = speedBox;

    this.speedText = text("0", SPEED_FONT, {
      h: R,
      v: BOT,
      display: true,
      width: "320px",
      height: `${SPEED_BOX_H}px`,
    });
    this.speedText.left = `${-SPEED_UNIT_W}px`; // leave room for the unit column
    this.speedText.top = `${SPEED_DIGIT_DROP}px`;
    speedBox.addControl(this.speedText);

    this.unitText = text("KM/H", 34, { h: R, v: BOT, color: DIM, width: `${SPEED_UNIT_W}px`, height: "44px" });
    speedBox.addControl(this.unitText);

    // the gear digit sits in the unit column above KM/H (the stencil face, like the speed)
    this.gearText = text("N", 54, { h: R, v: BOT, display: true, width: `${SPEED_UNIT_W}px`, height: "66px" });
    this.gearText.top = "-52px";
    speedBox.addControl(this.gearText);

    // ---------------- health (bottom-right, under the speed) ----------------
    const healthTrack = box(HP_BAR_W, HP_BAR_H, TRACK_BG);
    healthTrack.horizontalAlignment = R;
    healthTrack.verticalAlignment = BOT;
    healthTrack.left = `${-M}px`;
    healthTrack.top = `${-M}px`;
    healthTrack.cornerRadius = HP_BAR_H / 2;
    adt.addControl(healthTrack);
    this.poseCtl.health = healthTrack;
    this.healthFill = box(0, HP_BAR_H, COLORS.ok);
    this.healthFill.width = "100%";
    this.healthFill.horizontalAlignment = L;
    this.healthFill.cornerRadius = HP_BAR_H / 2;
    healthTrack.addControl(this.healthFill);
    this.healthText = text("HP 100", 24, {
      h: R,
      v: BOT,
      color: DIM,
      width: "70px",
      height: "30px",
      weight: "700",
    });
    this.healthText.left = `${-(M + HP_BAR_W + 12)}px`;
    this.healthText.top = `${-(M - 10)}px`; // the text's centre on the bar's centre
    this.healthText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    adt.addControl(this.healthText);

    // spawn protection (v28): a shield glyph + label above the speed block, with a draining bar under it
    this.shieldBox = box(190, 40);
    this.shieldBox.horizontalAlignment = R;
    this.shieldBox.verticalAlignment = BOT;
    this.shieldBox.left = `${-M}px`;
    this.shieldBox.top = `${-(M + HP_BAR_H + HUD_GAP + SPEED_BOX_H)}px`;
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

    // per-part damage diagram on a glass panel: left of the HP text, its bottom on the HP bar's bottom
    this.damageDiagram = new DamageDiagram();
    this.damageDiagram.root.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.damageDiagram.root.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    this.damagePanel = panel(DAMAGE_PANEL_W, DAMAGE_PANEL_H);
    this.damagePanel.horizontalAlignment = R;
    this.damagePanel.verticalAlignment = BOT;
    this.damagePanel.left = `${-DAMAGE_PANEL_RIGHT}px`;
    this.damagePanel.top = `${-M}px`;
    this.damagePanel.addControl(this.damageDiagram.root);
    adt.addControl(this.damagePanel);
    this.repairText = text("+REPAIR", 34, {
      h: R,
      v: BOT,
      weight: "800",
      color: COLORS.ok,
      width: "320px",
      height: "44px",
    });
    this.repairText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.repairText.left = `${-(DAMAGE_PANEL_RIGHT + DAMAGE_PANEL_W / 2 - 160)}px`; // centred over the panel
    this.repairText.top = `${-(M + DAMAGE_PANEL_H + 6)}px`;
    this.repairText.isVisible = false;
    adt.addControl(this.repairText);

    // ---------------- item slot (top-left) ----------------
    const slot = panel(SLOT_SIZE, SLOT_SIZE);
    slot.horizontalAlignment = L;
    slot.verticalAlignment = TOP;
    slot.left = `${M}px`;
    slot.top = `${M}px`;
    adt.addControl(slot);
    this.slot = slot;

    this.slotLabel = text("ROOF", 22, {
      h: Control.HORIZONTAL_ALIGNMENT_CENTER,
      top: 10,
      color: DIM,
      width: "168px",
      height: "28px",
    });
    slot.addControl(this.slotLabel);

    // refused press note (v26 Skyhammer): across the artwork, hidden unless flashed (itemRefused)
    this.refuseText = text("NO TARGET", 24, {
      h: Control.HORIZONTAL_ALIGNMENT_CENTER,
      v: Control.VERTICAL_ALIGNMENT_CENTER,
      weight: "800",
      color: COLORS.bad,
      width: "168px",
      height: "40px",
    });
    this.refuseText.isVisible = false;
    slot.addControl(this.refuseText);

    // item artwork: one Image whose element is swapped when the item changes
    const img = (size: number): Image => {
      const i = new Image();
      i.width = `${size}px`;
      i.height = `${size}px`;
      i.stretch = Image.STRETCH_UNIFORM;
      i.horizontalAlignment = L;
      i.verticalAlignment = TOP;
      i.isHitTestVisible = false;
      i.isVisible = false;
      return i;
    };
    const flash = (size: number, radius: number): Rectangle => {
      const r = box(size, size, "#ffffff");
      r.cornerRadius = radius;
      r.horizontalAlignment = L;
      r.verticalAlignment = TOP;
      r.alpha = 0;
      r.isVisible = false;
      return r;
    };
    this.roofImage = img(104);
    this.roofImage.left = "50px";
    this.roofImage.top = "32px";
    slot.addControl(this.roofImage);
    this.roofFlash = flash(104, 18);
    this.roofFlash.left = "50px";
    this.roofFlash.top = "32px";
    slot.addControl(this.roofFlash);

    // charges badge (bottom right; gatling: rounds, above its heat bar)
    this.roofBadgeBox = box(30, 26, "rgba(8, 12, 20, 0.8)");
    this.roofBadgeBox.cornerRadius = 13;
    this.roofBadgeBox.horizontalAlignment = R;
    this.roofBadgeBox.verticalAlignment = BOT;
    this.roofBadgeBox.left = "-10px";
    this.roofBadgeBox.top = "-10px";
    this.roofBadgeBox.isVisible = false;
    slot.addControl(this.roofBadgeBox);
    this.roofBadge = text("", 22, {
      h: Control.HORIZONTAL_ALIGNMENT_CENTER,
      v: Control.VERTICAL_ALIGNMENT_CENTER,
      width: "80px",
      height: "26px",
    });
    this.roofBadge.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.roofBadge.textVerticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    this.roofBadgeBox.addControl(this.roofBadge);

    // gatling heat bar along the bottom of the roof slot, right of the fire prompt (shown only while a gatling is mounted)
    const heatTrack = box(64, 12, "rgba(255,255,255,0.18)");
    heatTrack.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
    heatTrack.horizontalAlignment = L;
    heatTrack.left = "88px";
    heatTrack.top = "-19px";
    heatTrack.cornerRadius = 6;
    heatTrack.isVisible = false;
    slot.addControl(heatTrack);
    const heatFill = box(0, 12, COLORS.accent2);
    heatFill.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    heatFill.cornerRadius = 6;
    heatTrack.addControl(heatFill);
    this.heatTrack = heatTrack;
    this.heatFill = heatFill;

    // fire prompt: inside the roof slot, bottom-left
    this.roofPrompt = new ButtonPrompt("roofPrompt", 30, true);
    this.roofPrompt.left = "10px";
    this.roofPrompt.verticalAlignment = BOT;
    this.roofPrompt.top = "-10px";
    slot.addControl(this.roofPrompt);

    // aim-back strip under the roof slot
    this.aimBox = box(168, 30);
    this.aimBox.cornerRadius = PANEL_RADIUS / 2;
    this.aimBox.horizontalAlignment = L;
    this.aimBox.verticalAlignment = TOP;
    this.aimBox.left = `${M}px`;
    this.aimBox.top = `${M + SLOT_SIZE + HUD_GAP}px`;
    adt.addControl(this.aimBox);
    this.aimPrompt = new ButtonPrompt("aimPrompt", 24);
    this.aimPrompt.left = "6px";
    this.aimPrompt.top = "3px";
    this.aimBox.addControl(this.aimPrompt);
    this.aimText = text("AIM BACK", 22, {
      v: Control.VERTICAL_ALIGNMENT_CENTER,
      color: DIM,
      width: "110px",
      height: "28px",
    });
    this.aimText.textVerticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    this.aimBox.addControl(this.aimText);

    // FRONT / REAR mounts: two slots to the right of the roof slot
    [
      ["FRONT", M],
      ["REAR", M + SLOT_SIZE - MINI_H],
    ].forEach(([title, top]) => {
      const box = panel(MINI_W, MINI_H);
      box.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
      box.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
      box.left = `${M + SLOT_SIZE + 10}px`;
      box.top = `${top as number}px`;
      box.isHitTestVisible = false;
      adt.addControl(box);
      const label = text(title as string, 16, {
        h: L,
        top: 4,
        left: 10,
        color: DIM,
        width: `${MINI_W - 14}px`,
        height: "22px",
      });
      box.addControl(label);
      const image = img(MINI_ICON);
      image.top = "17px";
      image.left = "6px";
      box.addControl(image);
      const mflash = flash(MINI_ICON, 10);
      mflash.top = "17px";
      mflash.left = "6px";
      box.addControl(mflash);
      const name = text("", 16, { h: L, top: 24, left: 66, color: WHITE, width: "80px", height: "22px" });
      box.addControl(name);
      const charges = text("", 16, { h: L, top: 44, left: 66, color: DIM, width: "80px", height: "22px" });
      box.addControl(charges);
      const prompt = new ButtonPrompt(`${title as string}Prompt`, 24);
      prompt.left = "6px";
      prompt.top = "31px";
      box.addControl(prompt);
      const track = new Rectangle();
      track.width = "70px";
      track.height = "9px";
      track.thickness = 0;
      track.cornerRadius = 4;
      track.background = "rgba(255,255,255,0.18)";
      track.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
      track.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
      track.left = "66px";
      track.top = "-6px";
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
      this.miniSlots.push({ box, label, name, charges, image, flash: mflash, prompt, track, fill, barW: 70 });
    });

    // ---------------- lap + position (top-right) ----------------
    const topRight = box(360, 200);
    topRight.horizontalAlignment = R;
    topRight.verticalAlignment = TOP;
    topRight.left = `${-M}px`;
    topRight.top = `${M - 16}px`;
    adt.addControl(topRight);
    this.poseCtl.topRight = topRight;

    this.lapText = text("LAP 1/3", 46, { h: R, top: 0, width: "320px", height: "56px" });
    topRight.addControl(this.lapText);

    this.posText = text("1", 112, { h: R, top: 40, display: true, width: "170px", height: "150px" });
    this.posText.left = "-120px";
    topRight.addControl(this.posText);

    this.posSuffix = text("st", 46, { h: R, top: 70, color: WHITE, width: "70px", height: "56px" });
    this.posSuffix.left = "-52px";
    topRight.addControl(this.posSuffix);

    this.posOf = text("/ 4", 36, { h: R, top: 118, color: DIM, width: "110px", height: "46px" });
    topRight.addControl(this.posOf);
    if (this.grand) {
      this.grandBox = text("", 26, { h: R, top: 170, color: DIM, width: "320px", height: "70px" });
      this.grandBox.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
      topRight.addControl(this.grandBox);
    }

    // ---------------- minimap (bottom-left) ----------------
    this.minimap = new Minimap(TUNING.hud.minimapSizePx, opts);
    this.minimap.horizontalAlignment = L;
    this.minimap.verticalAlignment = BOT;
    this.minimap.left = `${M}px`;
    this.minimap.top = `${-M}px`;
    adt.addControl(this.minimap);
    this.courseText = text("", COURSE_LABEL_FONT, {
      width: `${TUNING.hud.minimapSizePx}px`,
      height: `${COURSE_LABEL_H}px`,
    });
    this.courseText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
    this.courseText.textVerticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
    this.courseText.isVisible = false;
    adt.addControl(this.courseText);

    // ---------------- timer (top centre) ----------------
    const C = Control.HORIZONTAL_ALIGNMENT_CENTER;
    const MID = Control.VERTICAL_ALIGNMENT_CENTER;
    // the running clock: milliseconds counting, in fixed-width cells so no digit moves
    const cell =
      (size: number, color: string, weight: string) =>
      (txt: string, w: number): TextBlock => {
        const t = text(txt, size, {
          h: C,
          top: 0,
          color,
          weight,
          width: `${w}px`,
          height: `${Math.ceil(size * 1.25)}px`,
        });
        t.textHorizontalAlignment = C;
        return t;
      };
    this.timerCells = new TimeCells(cell(72, WHITE, "800"), `800 72px ${FONT}`);
    this.timerCells.attach(adt, 0);
    for (const t of this.timerCells.cells) t.topInPixels = HUD_MARGIN - 28;
    // lap line: "LAP" + running lap cells + "BEST x" (laid out from the best string when it changes)
    this.lapCells = new TimeCells(cell(32, DIM, "700"), `700 32px ${FONT}`);
    this.lapCells.attach(adt, 0);
    this.lapCellBase = this.lapCells.cells.map((t) => t.leftInPixels);
    for (const t of this.lapCells.cells) t.topInPixels = LAP_ROW_TOP;
    this.lapLabel = text("LAP", 32, {
      h: C,
      top: LAP_ROW_TOP,
      color: DIM,
      weight: "700",
      width: "60px",
      height: "40px",
    });
    this.lapLabel.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    adt.addControl(this.lapLabel);
    this.bestText = text("BEST -:--.---", 32, {
      h: C,
      top: LAP_ROW_TOP,
      color: DIM,
      weight: "700",
      width: "300px",
      height: "40px",
    });
    this.bestText.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    adt.addControl(this.bestText);
    this.layoutLapLine("BEST -:--.---");

    // lap split toast
    this.toast = box(520, 64);
    this.toast.horizontalAlignment = C;
    this.toast.verticalAlignment = TOP;
    this.toast.top = "158px";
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
    this.incomingBox.top = "-230px";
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
    this.stuckBox.top = "-120px";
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

    // ---------------- fps (top-left, under the slot) ----------------
    this.fpsText = text("", 20, {
      h: L,
      top: M + SLOT_SIZE + HUD_GAP + 30 + 12,
      left: M,
      color: DIM,
      width: "160px",
      height: "26px",
      weight: "600",
    });
    this.fpsText.isVisible = false;
    adt.addControl(this.fpsText);

    // ---------------- layouts: capture the desktop pose, apply the requested one ----------------
    this.poseCtl.healthText = this.healthText;
    this.poseCtl.damage = this.damagePanel;
    this.poseCtl.repair = this.repairText;
    this.poseCtl.minimap = this.minimap;
    for (const k of Object.keys(this.poseCtl) as PoseKey[]) this.desktopPose[k] = capturePose(this.poseCtl[k]!);
    this.hideInTouch = [this.slot, this.aimBox, this.miniSlots[0]!.box, this.miniSlots[1]!.box];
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
    this.healthText.fontSize = touch ? TOUCH.healthTextSize : 24;
    this.healthText.heightInPixels = touch ? Math.ceil(TOUCH.healthTextSize * 1.25) : 30;
    if (touch) {
      const poses = touchPoses(this.safe, { topRightTop: this.desktopPose.topRight!.top }, mode === "rotating");
      // the speed readout stays clear of the overlay's buttons and stick (they depend on the screen and the settings)
      this.fitted = { ...viewportSize(), options: touchOptions() };
      poses.speed = fitSpeedPose(poses.speed, this.fitted, this.safe, this.fitted.options);
      for (const k of Object.keys(this.poseCtl) as PoseKey[]) applyPose(this.poseCtl[k]!, poses[k]);
    } else {
      for (const k of Object.keys(this.poseCtl) as PoseKey[]) applyPose(this.poseCtl[k]!, this.desktopPose[k]!);
    }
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

  /** Places "LAP" + the lap cells + the best-lap text as one centred line; the lap cells keep their x while it runs
   *  (the line only re-lays out when the best lap changes). */
  private layoutLapLine(best: string): void {
    const gap = 22;
    const labelW = 56;
    const bestW = Math.ceil(measureText(best, `700 32px ${FONT}`)) + 2;
    const total = labelW + 6 + this.lapCells.width + gap + bestW;
    let x = -total / 2;
    this.lapLabel.leftInPixels = x + labelW / 2;
    x += labelW + 6;
    // the lap cells were attached centred on 0: move them as a block to start at x
    const shift = x + this.lapCells.width / 2;
    const base = this.lapCellBase;
    for (let i = 0; i < this.lapCells.cells.length; i++) this.lapCells.cells[i]!.leftInPixels = base[i]! + shift;
    x += this.lapCells.width + gap;
    this.bestText.widthInPixels = bestW;
    this.bestText.leftInPixels = x + bestW / 2;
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

  /** The item panel and the AIM BACK strip show in the desktop layout while not spectating; when they come back they
   *  redraw every slot and prompt (they were not updated while hidden). */
  private applyItemPanel(): void {
    const shown = this.layoutMode === "desktop" && !this.spectatingShown;
    for (const c of this.hideInTouch) c.isVisible = shown;
    if (shown) {
      this.lastSlotNum.fill(NaN);
      this.lastCtxDevice = "";
      this.lastAimRoofId = "\0";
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

  /** A press of the roof item did nothing (v26 Skyhammer: "NO TARGET" / "NO SKY"): a short red note over the item slot. */
  itemRefused(label: string): void {
    this.refuseText.text = label;
    this.refuseUntil = performance.now() + 1100;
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

  /** The gear digit and its shift highlight. */
  private updateGearbox(s: HudState): void {
    const g = s.gear;
    if (g !== this.lastGear) {
      this.lastGear = g;
      this.gearText.text = g < 0 ? "R" : g === 0 ? "N" : String(g);
    }
    if (s.shiftSeq !== this.lastShiftSeq) {
      if (this.lastShiftSeq >= 0) this.shiftFlashAt = performance.now();
      this.lastShiftSeq = s.shiftSeq;
    }
    const hot = s.shifting || performance.now() - this.shiftFlashAt < SHIFT_FLASH_MS;
    const gearColor = hot ? ACCENT : g === 0 ? DIM : WHITE;
    if (gearColor !== this.lastGearColor) {
      this.lastGearColor = gearColor;
      this.gearText.color = gearColor;
    }
  }

  /** Grand maps: the sector / gap text and the radar zoom by speed. */
  private updateGrand(s: HudState): void {
    const t = s.grandText ?? "";
    if (this.grandBox && t !== this.lastGrandText) {
      this.lastGrandText = t;
      this.grandBox.text = t;
    }
    const nowMs = performance.now();
    const dt = Math.min(0.1, (nowMs - this.lastGrandMs) / 1000);
    this.lastGrandMs = nowMs;
    this.radarRadius = stepRadarRadius(this.radarRadius, radarRadiusFor(s.speedKmh / 3.6), dt);
    this.minimap.setRadarRadius(this.radarRadius);
  }

  /** The race progress round the minimap and the km label: every round minimap, the square one on a one-lap grand map. */
  private updateCourse(s: HudState): void {
    const raw = s.courseFraction ?? -1;
    const f = raw >= 0 && showsCourseProgress(this.grand, s.totalLaps, this.minimap.mode === "rotating") ? raw : -1;
    this.minimap.setCourse(f);
    const t = f >= 0 ? courseLeftText(s.courseLeftM ?? 0) : "";
    if (t !== this.lastCourseText) {
      this.lastCourseText = t;
      this.courseText.text = t;
      this.courseText.isVisible = t !== "";
    }
  }

  update(s: HudState): void {
    // speed number; boosting turns the digits and the unit to the accent colour
    const speed = Math.max(0, Math.round(s.speedKmh));
    if (speed !== this.lastSpeed) {
      this.lastSpeed = speed;
      this.speedText.text = String(speed);
    }

    if (s.boosting !== this.lastBoost) {
      this.lastBoost = s.boosting;
      this.speedText.color = s.boosting ? ACCENT : WHITE;
      this.unitText.color = s.boosting ? ACCENT : DIM;
    }

    this.updateGearbox(s);
    const spectating = !!s.spectating;
    if (spectating !== this.spectatingShown) {
      this.spectatingShown = spectating;
      this.applyItemPanel();
    }
    if (this.layoutMode === "desktop" && !spectating) this.updateItems(s);
    this.updateSpectate(s);
    this.updateIdleWarning(s);

    // lap: show the lap being driven (completed + 1), clamped; a battle arena has no laps: the arena block takes the place
    const board = s.arena ? arenaBoardText(s.arena) : null;
    const lapStr = board ? board.top : `LAP ${Math.min(s.lap + 1, s.totalLaps)}/${s.totalLaps}`;
    if (lapStr !== this.lastLap) {
      this.lastLap = lapStr;
      this.lapText.text = lapStr;
    }

    const rankNow = board ? (s.arena!.rank > 0 ? s.arena!.rank : 0) : s.position;
    if (rankNow !== this.lastPos) {
      this.lastPos = rankNow;
      this.posText.text = board && rankNow === 0 ? "-" : String(rankNow);
      this.posSuffix.text = rankNow === 0 ? "" : ordinal(rankNow);
    }
    const ofText = board ? board.line : `/ ${s.totalCars}`;
    if (ofText !== this.lastOfText) {
      this.lastOfText = ofText;
      this.posOf.text = ofText;
      this.posOf.width = board ? "320px" : "110px";
      this.posOf.color = board?.urgent ? ACCENT : DIM;
    }

    this.updateHealth(s);
    this.updateRaceFlow(s);
    this.updateWarnings(s);
    if (minimapSetting() !== this.lastMinimapSetting || this.touchFitStale()) this.setLayout(this.layoutMode);
    if (this.grand) this.updateGrand(s);
    this.updateCourse(s);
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

  /** The roof slot while an item box's item is rolled (the server has not named it yet): the item icons flick past. */
  private showRoll(): void {
    const n = ROLL_ITEMS.length;
    const idx = Math.floor(performance.now() / (TUNING.net.prediction.fire.rollStepS * 1000)) % n;
    if (this.rollShown && idx === this.rollIndex) return;
    this.rollShown = true;
    this.rollIndex = idx;
    const id = ROLL_ITEMS[idx]!;
    const icon = hudIcon(id);
    if (icon) this.roofImage.domImage = icon;
    this.roofImage.isVisible = icon !== null;
    this.slotLabel.text = "ROLLING";
    this.slotLabel.color = WHITE;
    this.slot.color = ITEM_COLOR[id];
    this.roofBadgeBox.isVisible = false;
  }

  /** Item panel: artwork, names, charges, shields, button prompts, aim-back strip, pickup pop and flash. */
  private updateItems(s: HudState): void {
    const mounted = this.mountedBuf;
    mounted[0] = s.loadout.roof;
    mounted[1] = s.loadout.front;
    mounted[2] = s.loadout.rear;
    const popBoxes = (this.popBoxes ??= [this.slot, this.miniSlots[0]!.box, this.miniSlots[1]!.box]);
    const loaded = hudIcon("missile") !== null;
    const inactive = s.wrecked || s.phase !== "racing";
    const ctxChanged =
      s.inputDevice !== this.lastCtxDevice ||
      s.padStyle !== this.lastCtxPad ||
      loaded !== this.lastCtxLoaded ||
      inactive !== this.lastCtxInactive ||
      s.gunLocked !== this.lastCtxGun;
    const ctx = this.svCtx;
    ctx.device = s.inputDevice;
    ctx.padStyle = s.padStyle;
    ctx.inactive = inactive;
    ctx.gunLocked = s.gunLocked;
    ctx.grappleMode = s.grappleMode ?? null;
    ctx.perk = s.perk ?? null;
    this.perk = s.perk ?? null;
    let promptsDirty = ctxChanged;
    if (ctxChanged) {
      this.lastCtxDevice = s.inputDevice;
      this.lastCtxPad = s.padStyle;
      this.lastCtxLoaded = loaded;
      this.lastCtxInactive = inactive;
      this.lastCtxGun = s.gunLocked;
    }
    const mounts = MOUNTS;
    if (s.rolling) this.showRoll();
    else if (this.rollShown) {
      this.rollShown = false;
      this.lastSlotNum[0] = NaN; // the roof slot draws itself again
    }
    for (let k = 0; k < 3; k++) {
      if (k === 0 && s.rolling) continue;
      const m = mounted[k]!;
      const id = m === null ? null : m.id;
      const num = slotNum(m, k === 1 ? (s.grappleMode ?? null) : null);
      if (id === this.lastSlotId[k] && num === this.lastSlotNum[k] && loaded === this.lastSlotLoaded[k]) continue;
      const had = this.lastHas[k]!;
      this.lastSlotId[k] = id;
      this.lastSlotNum[k] = num;
      this.lastSlotLoaded[k] = loaded;
      const has = m !== null;
      this.lastHas[k] = has;
      const prevId = this.lastItemId[k]!;
      this.lastItemId[k] = m ? m.id : null;
      if (m !== null && prevId !== null && prevId !== m.id) {
        this.swapUntil[k] = performance.now() + 900;
        this.popUntil[k] = performance.now() + 260;
      }
      promptsDirty = true;
      const v = slotView(mounts[k]!, m, this.svCtx);
      const icon =
        v.grappleMode !== null
          ? (grappleModeIcon(v.grappleMode) ?? hudIcon(m!.id))
          : m
            ? hudIcon(m.id)
            : mountIcon(mounts[k]!);
      if (k === 0) {
        if (icon) this.roofImage.domImage = icon;
        this.roofImage.isVisible = icon !== null;
        this.slotLabel.text = v.title;
        this.slotLabel.color = has ? WHITE : DIM;
        this.slot.color = v.color;
        const badge = v.badge;
        this.roofBadge.text = badge;
        this.roofBadgeBox.isVisible = badge !== "";
        this.roofBadgeBox.width = `${Math.ceil(measureText(badge, `700 22px ${FONT}`)) + 18}px`;
        this.roofBadgeBox.top = m?.id === "gatling" ? "-34px" : "-10px";
      } else {
        const mini = this.miniSlots[k - 1]!;
        const shield = m !== null && isShield(m);
        if (icon) mini.image.domImage = icon;
        mini.image.isVisible = icon !== null;
        mini.name.text = v.name;
        mini.charges.text = v.badge;
        // a shield shows an HP bar under its name and its seconds left in the label
        mini.charges.isVisible = !shield;
        mini.label.text = v.title;
        const color = m ? v.color : ACCENT;
        mini.label.color = has ? color : DIM;
        mini.charges.color = has ? color : DIM;
        mini.box.color = v.color;
        mini.track.isVisible = v.bar !== null;
        if (v.bar !== null) {
          mini.fill.width = `${Math.round(v.bar.fraction * mini.barW)}px`;
          mini.fill.background = v.bar.color;
        }
      }
      if (has && !had) this.popUntil[k] = performance.now() + 260; // little "pop" when an item is picked up
    }

    if (promptsDirty) {
      const gunOff = s.loadout.roof?.id === "gatling" && s.gunLocked;
      for (let k = 0; k < 3; k++) {
        const pr = promptFor(mounts[k]!, mounted[k]!, s.inputDevice, s.padStyle);
        const dim = inactive || (k === 0 && gunOff);
        if (k === 0) {
          if (pr) this.roofPrompt.set(pr, dim);
          this.roofPrompt.isVisible = pr !== null;
        } else this.layoutMini(this.miniSlots[k - 1]!, pr, dim, mounted[k]!);
      }
    }

    // aim-back strip: lit in the item's colour while Look back is held
    const roof = s.loadout.roof;
    const lit = s.lookBack && roof !== null;
    const roofId = roof === null ? null : roof.id;
    const tail = roofId === "tailgunner";
    if (ctxChanged || lit !== this.lastAimLit || roofId !== this.lastAimRoofId || tail !== this.lastAimTail) {
      this.lastAimLit = lit;
      this.lastAimRoofId = roofId;
      this.lastAimTail = tail;
      const aim = aimBackPrompt(roof, s.inputDevice, s.padStyle);
      this.aimPrompt.set(aim.prompt, inactive);
      this.aimText.text = aim.text;
      const textLeft = 6 + this.aimPrompt.contentWidth + 8;
      const tw = Math.ceil(measureText(aim.text, `700 22px ${FONT}`));
      this.aimText.left = `${textLeft}px`;
      this.aimText.width = `${tw + 4}px`;
      this.aimText.fontSize = 22;
      this.aimBox.width = `${textLeft + tw + 12}px`;
      const color = roof ? ITEM_COLOR[roof.id] : ACCENT;
      this.aimText.color = lit ? WHITE : roof ? WHITE : DIM;
      this.aimBox.background = lit ? hexAlpha(color, 0.55) : "rgba(8, 12, 20, 0.4)";
      this.aimBox.thickness = lit ? 2 : 0;
      this.aimBox.color = color;
      this.aimBox.alpha = inactive ? 0.5 : 1;
    }

    // gatling heat bar: fill by heat, red and flashing while overheated
    const gun = roof !== null && roof.id === "gatling" ? roof : null;
    if (this.heatTrack.isVisible !== (gun !== null)) this.heatTrack.isVisible = gun !== null;
    if (gun) {
      const pct = Math.round(Math.min(1, Math.max(0, gun.heat)) * 100);
      if (pct !== this.lastHeatPct) {
        this.lastHeatPct = pct;
        this.heatFill.width = `${Math.round(pct * 0.8)}px`;
      }
      const flashOn = s.gunLocked && Math.floor(performance.now() / 150) % 2 === 0;
      this.heatFill.background = heatColor(pct, s.gunLocked, flashOn);
      const label = s.gunLocked ? "OVERHEAT" : ITEM_NAMES.gatling;
      if (label !== this.slotLabel.text) this.slotLabel.text = label;
    } else this.lastHeatPct = -1;

    // SWAPPED tag: a box replaced the item on this mount; the label says so for a moment, then the slot redraws itself
    for (let k = 0; k < 3; k++) {
      if (this.swapUntil[k]! === 0) continue;
      if (performance.now() >= this.swapUntil[k]!) {
        this.swapUntil[k] = 0;
        this.lastSlotNum[k] = NaN; // forces the slot to redraw itself
        continue;
      }
      const label = k === 0 ? this.slotLabel : this.miniSlots[k - 1]!.label;
      if (label.text !== "SWAPPED") label.text = "SWAPPED";
    }

    const flashes = (this.flashBoxes ??= [this.roofFlash, this.miniSlots[0]!.flash, this.miniSlots[1]!.flash]);
    for (let k = 0; k < 3; k++) {
      if (this.popUntil[k]! === 0) continue;
      const left = this.popUntil[k]! - performance.now();
      const b = popBoxes[k]!;
      const f = flashes[k]!;
      if (left <= 0) {
        this.popUntil[k] = 0;
        b.scaleX = 1;
        b.scaleY = 1;
        f.isVisible = false;
      } else {
        const p = 1 + 0.18 * Math.sin((left / 260) * Math.PI);
        b.scaleX = p;
        b.scaleY = p;
        f.isVisible = true;
        f.alpha = 0.6 * (left / 260);
      }
    }
  }

  /** Places a FRONT / REAR slot's prompt, icon and text. A passive tag goes in the label row, a button before the icon. */
  private layoutMini(mini: MiniSlot, pr: Prompt | null, dim: boolean, m: MountedItem | null): void {
    const passive = pr !== null && pr.kind === "passive";
    const shield = m !== null && isShield(m);
    // a mini slot is too narrow for the HOLD tag next to the glyph: the slot's title line says HOLD instead
    if (pr) mini.prompt.set(pr.hold ? { ...pr, hold: false } : pr, dim);
    mini.prompt.isVisible = pr !== null && !(passive && m === null);
    let iconLeft = 6;
    if (pr && !passive) {
      mini.prompt.left = "6px";
      mini.prompt.top = "31px";
      iconLeft = 6 + Math.max(24, mini.prompt.contentWidth) + 3;
    }
    const textLeft = iconLeft + MINI_ICON + 4;
    if (passive) {
      // the PASSIVE tag sits under the name, above the shield bar
      mini.prompt.left = `${textLeft}px`;
      mini.prompt.top = shield ? "36px" : "40px";
    }
    mini.name.top = shield ? "19px" : "24px";
    mini.image.left = `${iconLeft}px`;
    mini.flash.left = `${iconLeft}px`;
    mini.name.left = `${textLeft}px`;
    mini.charges.left = `${textLeft}px`;
    mini.track.left = `${textLeft}px`;
    mini.barW = Math.max(30, MINI_W - 10 - textLeft);
    mini.track.width = `${mini.barW}px`;
    const w = MINI_W - 4 - textLeft;
    mini.name.width = `${w}px`;
    // shrink long names to fit whatever font the browser ends up with
    const nameW = mini.name.text ? measureText(mini.name.text, `700 16px ${FONT}`) : 0;
    mini.name.fontSize = nameW > w ? Math.max(11, Math.floor((16 * w) / nameW)) : 16;
    mini.charges.width = `${w}px`;
    if (shield) {
      const frac = Math.max(0, Math.min(1, m.hp / itemMetaFor(m.id, this.perk).shield!.hp));
      mini.fill.width = `${Math.round(frac * mini.barW)}px`;
    }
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
    const pct = Math.round(frac * 200) / 2;
    if (this.lastHealth >= 0 && s.health < this.lastHealth - 0.5) this.flashUntil = now + 450;
    if (s.health > this.lastHealth + 0.5 || this.lastHealth < 0) this.flashUntil = Math.min(this.flashUntil, now);
    this.lastHealth = s.health;
    const hpLabel = `HP ${s.wrecked ? 0 : Math.ceil(s.health)}`;
    if (hpLabel !== this.healthText.text) this.healthText.text = hpLabel;
    if (pct !== this.lastHealthPct) {
      this.lastHealthPct = pct;
      this.healthFill.width = `${pct}%`;
      this.healthFill.background = frac > 0.5 ? COLORS.ok : frac > 0.25 ? COLORS.warn : COLORS.bad;
    }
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
    this.healthText.color = flashing ? COLORS.bad : DIM;
    this.damageDiagram.update(s.damage, s.wrecked, now);
    const refuseLeft = this.refuseUntil - now;
    if (refuseLeft > 0 !== this.refuseText.isVisible) this.refuseText.isVisible = refuseLeft > 0;
    if (refuseLeft > 0) this.refuseText.alpha = Math.min(1, refuseLeft / 300);
    const repairLeft = this.repairUntil - now;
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
    this.timerCells.set(formatTime(total));
    // an arena has no laps: the lap time, best lap and lap toast hide
    const lapLine = !s.arena && !this.tutorial;
    if (lapLine !== this.lapLineShown) {
      this.lapLineShown = lapLine;
      this.lapCells.setVisible(lapLine);
      this.lapLabel.isVisible = lapLine;
      this.bestText.isVisible = lapLine;
    }
    const lapT = countdown ? 0 : s.lapTime;
    this.lapCells.set(formatTime(lapT));
    const best = `BEST ${s.bestLap === null ? "-:--.---" : formatTime(s.bestLap)}`;
    if (best !== this.lastSubTimer) {
      this.lastSubTimer = best;
      this.bestText.text = best;
      this.layoutLapLine(best);
    }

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
    this.timerCells.setVisible(!on);
    this.lapCells.setVisible(!on);
    this.lapLabel.isVisible = !on;
    this.bestText.isVisible = !on;
    this.lapLineShown = !on;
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
    let controls: Control[];
    if (part === "slots") {
      if (this.layoutMode === "touch") return null;
      controls = [this.slot, this.miniSlots[0]!.box, this.miniSlots[1]!.box];
    } else if (part === "front") {
      if (this.layoutMode === "touch") return null; // the FRONT touch button is spotlit by the touch overlay
      controls = [this.miniSlots[0]!.box]; // mounts: roof (the big slot), front (mini 0), rear (mini 1)
    } else if (part === "damage") controls = [this.damagePanel];
    else if (part === "minimap") controls = [this.minimap];
    else return null;
    return this.rectOf(controls);
  }

  /** The lap / position block (top right) on screen, CSS pixels: the kill feed sits under it. null before the first layout. */
  topRightRect(): { x: number; y: number; w: number; h: number } | null {
    const c = this.poseCtl.topRight;
    return c ? this.rectOf([c]) : null;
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
