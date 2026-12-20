// RaceSession: one race = one Scene. Wires all systems together and implements GameContext.
// Fixed-timestep sim (see docs/PLAN.md "Sim architecture"); presentation is browser-only.
// The App owns the render loop and calls frame(dt); headless callers drive debug.advance().
import { devLog } from "../app/devLog";
import { resolvedWreckItem, resolvedWreckLost } from "./wreckHook";
import { detonate } from "../weapons/blast";
import { lookFromWire } from "../vehicle/carLook";
import type { HudSpot } from "../tutorial/script";
import { TUTORIAL_TUNING } from "../tutorial/script";
import type { TutorialControl } from "../tutorial/types";
import { TutorialDirector } from "../tutorial/TutorialDirector";
import type { TutorialHost } from "../tutorial/TutorialDirector";
import { tutorialStepsFor } from "../tutorial/script";
import type { TutorialRun } from "../tutorial/script";
import { lapDistance, zoneTable } from "../tutorial/zones";
import { PARKED_POOL_SIZE, ParkedPool, parkedShown } from "../tutorial/parkedPool";
import { FUEL_PER_S } from "../weapons/boostItem";
import { partIndex } from "../vehicle/Damage";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Observable } from "@babylonjs/core/Misc/observable";
import { Scene } from "@babylonjs/core/scene";
import { mulberry32 } from "../core/rng";
import { gridOrder } from "./grid";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Effect } from "@babylonjs/core/Materials/effect";
import type { Material } from "@babylonjs/core/Materials/material";
import type { LoadSink } from "../app/LoadProfiler";
import type { AppAudio } from "../audio/AppAudio";
import type { RaceAudio, RaceAudioHost } from "../audio/RaceAudio";
import { RumbleFeed } from "./rumbleFeed";
import type { RumbleSink } from "../input/rumbleDriver";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { CAR_PROBE_SETTINGS, GRAPHICS_RANGES } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { RaceResult, Standing } from "../app/AppState";
import { DamageLedger, roundedStats } from "./DamageLedger";
import type { RacerDamageStats } from "./DamageLedger";
import { TUNING } from "../config/tuning";
import { initPhysics, stepPhysics } from "../core/Physics";
import { LOAD_SLICE_MS, MENU_SLICE_MS, SliceCancelled, Slicer, runSliced, runSync, yieldToMain } from "../core/slicing";
import type { BuildPacing } from "../core/slicing";
import { createEnvironment } from "../effects/Environment";
import { CarReflectionProbe } from "../effects/CarReflectionProbe";
import type { Environment } from "../effects/Environment";
import { Particles } from "../effects/Particles";
import { HazardFx, buildBarrierMesh, prefillBarrierPool } from "../effects/HazardFx";
import { WEAPON_PREFILL, prefillWeaponModel } from "../vehicle/carBody/weaponMounts";
import { nextFar } from "../weapons/models/detailSwitch";
import type { HazardView } from "../effects/HazardFx";
import { SkidMarks } from "../effects/SkidMarks";
import { PostProcessing } from "../effects/PostProcessing";
import { applyRenderScale } from "../effects/RenderScale";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { classifyFrame, downsampleRgba } from "../effects/frameSanity";
import type { FrameSanity } from "../effects/frameSanity";
import { effectiveRenderScale } from "../app/dynamicResolution";
import { getDeviceFormFactor, grandPhoneGraphics, grandPhoneProfile, grandPhoneRain } from "../app/mobilePerf";
import { isGrand, mapScale, sectorCount, sectorFractions } from "../maps/scale";
import { courseFraction, courseLeftM, courseTickFractions } from "../ui/hud/courseProgress";
import { ArenaMatch } from "../arena/arenaMatch";
import { resolveGameMode, sanitizeArenaOptions } from "../arena/arenaSetup";
import type { ArenaOptions, GameMode } from "../arena/arenaSetup";
import { nightLevelAt } from "../effects/nightBlend";
import { Input } from "../input/Input";
import { sharedTouchControls } from "../input/TouchControls";
import { sharedResetConfirm } from "../input/resetConfirm";
import type { MapDefinition } from "../maps/types";
import { BoostPad } from "../pickups/BoostPad";
import { routeItemInput, tickItems } from "../pickups/ItemTypes";
import { PickupBox, PickupBoxSet, mayTakeBox } from "../pickups/PickupBox";
import { RepairKit, RepairKitSet } from "../pickups/RepairKit";
import type { Scenery } from "../scenery/Scenery";
import { setWaterDepthWarm, waterMirrorWarm } from "../scenery/Water";
import type { Snowfall } from "../effects/Snowfall";
import type { RainWorld } from "../effects/RainWorld";
import { sunAt } from "../effects/timeOfDay";
import { rainIntensity, roadWetness } from "../effects/rainMath";
import type { SmokeVeil } from "../effects/SmokeVeil";
import { passesAfter } from "../effects/passOrder";
import type { TailPass } from "../effects/passOrder";
import { Track } from "../track/Track";
import { anchorSample, flightZonesOf, gateWindow, respawnSpot } from "../track/roadAnchor";
import type { AnchorContext, Blockers, BlockerDisc, RoadAnchor } from "../track/roadAnchor";
import { TunnelShape } from "../track/Tunnel";
import { ITEM_IDS, NEUTRAL_INPUT } from "../types";
import { DEFAULT_RACERS } from "../types";
import type {
  DebugApi,
  DeployKind,
  GameContext,
  InputState,
  ItemId,
  RacePhase,
  RacerSpec,
  ResetOptions,
  Spot,
} from "../types";
import { Hud } from "../ui/hud/Hud";
import { loadHudFonts, onHudFontsLate } from "../ui/hud/hudFontReady";
import { buildScoreboardRows } from "../ui/hud/scoreboardModel";
import { SectorTimer, sectorText } from "../ui/hud/sectorModel";
import { gaps, gapText } from "../ui/hud/gapModel";
import { fitOverview, overviewPoint } from "../ui/hud/overviewModel";
import type { OverviewDot, OverviewFit, OverviewFrame } from "../ui/hud/overviewModel";
import type { GapRacer } from "../ui/hud/gapModel";
import type { ScoreboardRow } from "../ui/hud/scoreboardModel";
import { loadHudIcons } from "../ui/hud/iconCache";
import { TouchSlotFeeder } from "../ui/hud/touchSlots";
import type { HudOptions, SpectateBanner } from "../ui/hud/Hud";
import { Car } from "../vehicle/Car";
import { packLevels } from "../vehicle/bodyDamage";
import { DAMAGE_NEAR_M, DAMAGE_STEP_MS, damageModeOf, newCandidate, pickDamageUpdate } from "../vehicle/damageSchedule";
import type { DamageCandidate } from "../vehicle/damageSchedule";
import type { ShieldEvent } from "../vehicle/Car";
import { CarCamera } from "../vehicle/CarCamera";
import type { CarEnvironment, DamageEvent } from "../vehicle/Damage";
import type { Weapon } from "../weapons/Weapon";
import { CheckpointGates } from "./CheckpointGates";
import { autopilotInput } from "./Autopilot";
import { BotDriver } from "../ai/BotDriver";
import { botAssist } from "../ai/skill";
import { primeBotCaches } from "../ai/prime";
import { scheduledJumpOn } from "../ai/jumpState";
import { PhaseRuntime } from "./PhaseRuntime";
import {
  HOLE_HAZARD_ID,
  HZ_BARRIER,
  HZ_HOLE,
  HZ_MINE,
  HZ_OIL,
  HZ_SKY,
  HZ_SPIKES,
  SKY_HAZARD_ID,
  Traffic,
} from "../ai/Perception";
import type { HazardInput } from "../ai/Perception";
import { SkyMissile } from "../weapons/SkyMissile";
import { GroundHazards } from "./GroundHazards";
import { TetherSystem } from "./Tethers";
import type { TetherEvent } from "./Tethers";
import { PHASE_LATCHED, grappleState, probeFor } from "../weapons/grappleItem";
import type { GrappleMode } from "../weapons/grappleMath";
import { TetherFx } from "../effects/TetherFx";
import { ChainWrapFx } from "../effects/ChainWrapFx";
import { ChainWeights } from "../weapons/ChainWeights";
import { chainThreatened } from "../weapons/chainshot";
import { IceHoles, holeAge, holeLive, holePhase, isIce } from "./IceHoles";
import { WorldHazards } from "./WorldHazards";
import type { WorldAwareness } from "../ai/worldHazards";
import type { WorldOutEvent } from "./WorldHazards";
import { crossingState, debugRow, deriveWorldSeed, newCrossingState } from "./worldEventMath";
import type { WorldEventDebug } from "../types";
import { pickWarning, warningText } from "./hazardWarnings";
import { HazardWarning } from "../ui/hud/HazardWarning";
import { KillFeed } from "../ui/hud/KillFeed";
import {
  ENV_KILL_CAUSES,
  KillFeedModel,
  killCauseCode,
  killCauseFromCode,
  resolveKill,
  worldHitCause,
} from "./killFeed";
import type { EnvKillCause, KillCause, KillEvent } from "./killFeed";
import { ReplayRecorder } from "../replay/ReplayRecorder";
import { GhostCars } from "../replay/GhostCars";
import { KillCam } from "../replay/KillCam";
import { killCamOn } from "../replay/killCamSetting";
import { ReplayOverlay } from "../ui/hud/ReplayOverlay";
import { sharedInputDevice } from "../input/InputDevice";
import { ViewCulling } from "../effects/viewCulling";
import { WorldEventFx } from "../effects/WorldEventFx";
import { RockfallFx } from "../effects/RockfallFx";
import { ForceZones, accelAt, buildForceZones } from "./ForceZones";
import { Jumps } from "./Jumps";
import type { IceBlastKind, IceHole, IceHolePhase } from "./IceHoles";
import { IceHoleFx } from "../effects/IceHoleFx";
import { WorldFx } from "../effects/WorldFx";
import { oilSummary } from "./GroundHazards";
import type { HazardCar, HazardEvent } from "./GroundHazards";
import { oilRadiusAt } from "./GroundHazards";
import { Barrier } from "../weapons/Barrier";
import { ACTION_BIT } from "../tutorial/gates";
import { dropPoint, mineBlast } from "../weapons/deploy";
import type { BotRaceView } from "../ai/types";
import { DEFAULT_CAR_CLASS } from "../vehicle/CarClass";
import { createDebugApi } from "./DebugApi";
import type { DebugHost } from "./DebugApi";
import { driverName } from "./drivers";
import { avatarForName } from "./avatars";
import { InputQueue } from "./InputQueue";
import { ActivityTracker, isNeutral } from "./activity";
import type { Activity, IdleRetireLimits } from "./activity";
import { IdleEstimate, retiredNote } from "./idleWarning";
import { humansDone, onlyBotsLeft, raceDone } from "./raceEnd";
import type { EndRacer } from "./raceEnd";
import type { IdleWarnLimits, IdleWarning } from "./idleWarning";
import { RaceClock } from "./RaceClock";
import { RaceManager } from "./RaceManager";
import { SimLoop } from "./SimLoop";
import type { RaceCarState } from "./RaceManager";
import type { CarState } from "../vehicle/CarState";
import type { NetCar, NetDmgKind, NetEvent, NetHazard, NetHole, NetProjectile, NetSnapshot } from "../net/protocol";
import { decodeTethers, encodeTethers, tetherKindCode, tetherCauseCode } from "../net/tetherNet";
import { decodeSmoke, encodeSmoke } from "../net/smokeNet";
import { decodeChains, encodeChains, encodeWrap } from "../net/chainNet";
import type { LyingChainNet, ReplicaChain } from "../net/chainNet";
import { LyingChainViews } from "../weapons/LyingChainViews";
import { LyingChain } from "../weapons/ChainWeights";
import { smokeTrailing } from "../weapons/smokeItem";
import type { ReplicaSource, SampledInput } from "../net/replica";
import { Prediction, aheadJumpSnaps } from "../net/Prediction";
import {
  clockAtTick,
  hazardsAtTick,
  incomingMissileAdvance,
  newProxyPose,
  phaseAtTick,
  remotePoseAt,
} from "../net/predictionWorld";
import {
  carStateFromNet,
  jumped,
  nearContactRisk,
  nearFlagsDiffer,
  nearInput,
  NearHistory,
  NearTierClock,
  newNearDelta,
  NEAR_FLAG_BOOSTING,
  NEAR_FLAG_DRIFTING,
  POSE_VEL,
  selectNear,
  steerNear,
} from "../net/nearCars";
import type { NearCandidate } from "../net/nearCars";
import { correctionBetween, isClear } from "../net/correctionSmoothing";
import type { GroundHazard } from "./GroundHazards";
import {
  TELEPORT_DISTANCE,
  blendCar,
  blendClock,
  blendHazards,
  blendProjectiles,
  bracketSnapshots,
} from "../net/Interpolator";
import { homingOn, incomingSide, isHoming } from "../weapons/flares";
import { HomingMissile } from "../weapons/HomingMissile";
import { skyhammerSolution } from "../weapons/Skyhammer";
import { carCovered } from "../weapons/cover";
import { MissedGateWatch } from "./missedGateWatch";
import { SkyReticle } from "../effects/SkyReticle";
import type { ReticleInput } from "../effects/SkyReticle";
import { Projectile } from "../weapons/Projectile";
import { NightLights } from "../effects/NightLights";
import { nearTunnel, tunnelLightMapForGen } from "../track/tunnelLightMap";
import { newEye, stepEye } from "../effects/eyeAdaptation";
import {
  MissileVisual,
  acquireMissileMeshes,
  prefillMissilePool,
  releaseMissileMeshes,
} from "../weapons/MissileVisual";
import {
  CAR_FLAG_AIMBACK,
  CAR_FLAG_BOOSTING,
  CAR_FLAG_BRAKING,
  CAR_FLAG_DRIFTING,
  CAR_FLAG_FIRING,
  CAR_FLAG_OVERHEAT,
  CAR_FLAG_SMOKING,
  CAR_FLAG_STUCK,
  CAR_FLAG_PROTECTED,
  CAR_FLAG_THROTTLE,
  CAR_FLAG_WRECKED,
  NET_GRAPPLE_MODES,
  TICK_RATE,
  dmgKindCode,
  dmgItemFromCode,
  dmgKindFromCode,
  encodeApplied,
  encodeLoadout,
  encodeShieldLeft,
  fromNetInput,
  round,
} from "../net/protocol";
import { emptyLoadout, itemMeta, mountItem, pickupFactor } from "../weapons/loadout";
import { carsSeeEachOther, resetGun, slewAngle } from "../weapons/gatling";
import { gatlingTarget } from "../weapons/locks";
import { Concealment } from "../weapons/concealment";
import type { SmokeVolume } from "../weapons/concealment";
import { fanOffset } from "../weapons/HornetSwarm";
import {
  PendingFx,
  PredictedShots,
  PresentOnce,
  advanceAlong,
  fadeOffset,
  grantedItem,
  launchDelays,
  launchSpec,
  resolvePickup,
  shotPosition,
} from "../net/predictedFire";
import type { Shot, ShotKind } from "../net/predictedFire";
import { Debris } from "../effects/Debris";
import { PartDebris } from "../effects/PartDebris";
import type { PartDebrisStats } from "../effects/PartDebris";
import type { BodyBuffers } from "../vehicle/CarModel";
import type { DamageGeometry } from "../vehicle/carBody/damageBuild";
import { GunFx } from "../effects/GunFx";
import { Spectator, shouldSpectate } from "./spectate";
import type { SpectateRacer } from "./spectate";

export type { AssetLibrary };

/** What one replay was built from (debug, `setPredictionDiag`). */
export interface ReplayDiag {
  jump: number;
  s: number;
  from: number;
  to: number;
  reason: string;
  /** The own car's predicted state at S against the server's (position m, velocity m/s). */
  ownDiff: number;
  ownDv: number;
  near: {
    j: number;
    enteredAgo: number;
    predAtS: number[] | undefined;
    built: CarState;
    wire: NetCar;
    later: { tick: number; car: NetCar | undefined }[];
    dist: number;
  }[];
}

/** One resolved wreck (roadmap 3.3): handed to `RaceSession.onWreckResolved` listeners once, right after `resolveKill`. */
export interface ResolvedWreck {
  tick: number;
  victim: number;
  /** -1 = nobody credited. */
  killer: number;
  cause: KillCause;
  item?: ItemId;
}

export interface RaceSessionOptions {
  engine: AbstractEngine;
  map: MapDefinition;
  /** HEADLESS_GRAPHICS in the sim. */
  graphics: GraphicsConfig;
  /** Default map.defaultLaps. */
  laps?: number;
  headless?: boolean;
  /** Headless only, opt-in (the online server passes it; the sim and scenarios never do, so they stay synchronous):
   *  build the race time-sliced, yielding to the event loop about every `yieldMs` ms (track prep, colliders, cars,
   *  bot caches), so a slow host keeps answering pings during the build. Same generators in the same order as the
   *  synchronous build, so the result is identical. */
  yieldMs?: number;
  wasmBinary?: ArrayBuffer;
  /** Browser: shared asset cache across races (created per session when absent). */
  assets?: AssetLibrary;
  /** Who races, in grid order (default DEFAULT_RACERS: one local racer). Fixed for the session's lifetime. */
  racers?: readonly RacerSpec[];
  /** false: no parked dummy cars (online and normal offline races; the app passes false). Default true (sim scenarios). */
  dummies?: boolean;
  /** Browser: the racer the camera/HUD follow (default: the local racer, else racer 0). */
  viewRacer?: number;
  /** Online client: no gameplay sim; cars/race state come from server snapshots (src/net/replica.ts). Racers are
   *  all "external", dummies off, viewRacer = source.myIndex. */
  replica?: ReplicaSource;
  /** Seed of the item-roll rng (default TUNING.sim.rngSeed: the sim, scenarios and netsim stay deterministic). The
   *  browser App and the online server pass a fresh one per race. */
  rngSeed?: number;
  /** v31: seed of the world events' schedules and rockfalls (default: derived from the rng seed; a replica reads `replica.worldSeed`). */
  worldSeed?: number;
  /** Seed of the start-grid order (races with 2+ racers). Absent: racer i starts in slot i. */
  gridSeed?: number;
  /** Optional wall clock (ms, e.g. performance.now) used only to total the time spent in the bots' brains
   *  (`botMsTotal`). The sim never reads time itself: without it nothing is measured. */
  botTimer?: () => number;
  /** Browser: true once this load is superseded (the player cancelled it, or started another race): the build stops at its next
   *  slice or stage boundary, disposes everything it made and `create` rejects with SliceCancelled (core/slicing.ts). */
  cancelled?: () => boolean;
  /** Browser: records the load phases (progress bar, long tasks); also makes `create` yield to the browser between the
   *  big phases so the loading screen can paint. Never passed headless (the sim stays synchronous). */
  profiler?: LoadSink;
  /** Browser: the App's audio. The session builds its per-race audio view (audio/RaceAudio) from it; absent headless,
   *  in the server and with ?off=audio (every audio call below is optional-chained). Never passed to a headless session. */
  audio?: AppAudio;
  /** Tutorial race (docs/PLAN-v16-tutorial.md): the map must define `tutorialZones`; racer 0 is the local player, racer 1
   *  the Rookie (sparring car). The session runs a TutorialDirector (`session.tutorial`), skips the countdown and puts
   *  the HUD in tutorial mode. */
  tutorial?: boolean;
  /** Tutorial race: begin at the first step of this chapter (the "New items" entry point): the player is put on the road
   *  just before that step's zone, the earlier chapters are not played. Default 1 (the whole tutorial). */
  tutorialRun?: TutorialRun;
  /** "newItems" run: the tutorial version the player has seen (script.ts `newItemSteps`). */
  tutorialSince?: number;
  /** Online server only (ServerRace passes TUNING.race.idle; src/race/activity.ts): a human racer who has not finished
   *  is retired (DNF, as a leaver) once idle (no fresh non-neutral input for `idleS`) or stalled (no new gate for
   *  `noProgressS`), never before `graceAfterGoS`. Bots are never retired. Sim time only (deterministic). Absent
   *  (offline, sim, tutorial, replica): the race waits for every human. */
  idleRetire?: IdleRetireLimits;
  /** v0.48 (src/race/raceEnd.ts): the race ends when every racer, bots included, is done (the finished humans spectate),
   *  or `TUNING.race.botWaitS` after the last human was done; `endRace()` ends it once only bots are left. Default
   *  false: the old rule (the race ends with the last human), kept by the sim scenarios. Spectating then defaults to "auto". */
  waitForBots?: boolean;
  /** v40 battle arena (src/arena/): the game mode and its options. An arena mode runs only on a map with `arena` (else a normal
   *  race); an arena map with no mode set is a KO race. Offline and the server's race; a replica takes the numbers from snapshots (WP5). */
  gameMode?: GameMode;
  arena?: Partial<ArenaOptions>;
  /** Online client only (with `replica`; the App passes TUNING.race.idle for a multiplayer race, never for the online
   *  sandbox, whose server runs without the rule): the idle warning, the client's own estimate of the server's activity
   *  clocks for the own racer (src/race/idleWarning.ts). Feed it with `noteNetInput`. Absent: no warning. */
  idleWarn?: IdleWarnLimits;
  /**
   * Online client only: predict the own car (v20, docs/PLAN-v20-netcode-prediction.md): it is simulated here from the inputs
   * the client sent, reconciled with the `me` field of the snapshots, and drawn with the correction offset. Default: the
   * replica source's `predict` (the App passes it unless `?predict=0`; a headless replica only with it set explicitly).
   */
  predict?: boolean;
  /** Online client with prediction: how many of the nearest remote cars are simulated forward (default TUNING.net.prediction.near.count; phones pass fewer, app/mobilePerf.ts). 0 = none. */
  nearCars?: number;
}

/** Every racer's input during the countdown: both pedals (the vehicle's hold state). Shared, never mutated. */
const COUNTDOWN_HOLD_INPUT: Readonly<InputState> = Object.freeze({ ...NEUTRAL_INPUT, throttle: 1, brake: 1 });

/** Replica: in the first batch of snapshots applied, only the events of the last this many ticks play (a spectator
 *  who joined a running race has seconds of them buffered). */
const CATCH_UP_EVENT_TICKS = 12;

/** Replica: a predicted Smoke burst is the server's volume when their ages differ by less than this (s), and it fizzles when a
 *  snapshot this many ticks past its key still lacks the volume. */
const SMOKE_MATCH_S = 0.15;
const EMPTY_WATCH: readonly number[] = [];
const NOOP_TETHER_EVENT = (): void => {};

/** A car's chain wrap as the snapshot's `wr` field (absent while it is not wrapped). */
function wrapField(car: Car): { wr?: [number, number, number] } {
  const w = encodeWrap(car.hp.wrapLeft, car.hp.wrapSteer, car.hp.wrapGrip);
  return w ? { wr: w } : {};
}
const SMOKE_GRACE_TICKS = 18;

/** The authoritative world state for a network snapshot (src/net/protocol.ts); the server adds ack/race/type. */
export type NetWorld = Omit<NetSnapshot, "type" | "ack" | "race" | "me"> & {
  raceStates: RaceCarState[];
  /** The full state of every car at the snapshot tick (the server builds each racer's `me` from it). */
  states: CarState[];
  /** The input each racer's car ran the last tick with (before the countdown hold; a reused object per call: copy it). */
  applied: InputState[];
};

/** One racer's input state: its spec, queued external inputs, per-car edge state and debug autopilot override. */
interface RacerSlot {
  readonly spec: RacerSpec;
  readonly queue: InputQueue;
  /** Held state of Primary / Secondary fire on the previous tick (edge detection). */
  prevUse: boolean;
  prevSecondary: boolean;
  prevFront: boolean;
  prevReset: boolean;
  /** Debug: drive this racer with the autopilot at this speed (km/h) whatever its control; null = off. */
  autopilotOverride: number | null;
  /** Debug: held input replacing this racer's driver (not the countdown hold or the retired state); null = off. */
  inputOverride: Partial<InputState> | null;
  /** Debug: press Primary / Secondary fire for one tick (a rising edge); cleared once applied. */
  pulseUse: boolean;
  pulseSecondary: boolean;
  pulseFront: boolean;
  /** Left the race (disconnected): neutral input, not waited for at the finish, ranked DNF. */
  retired: boolean;
  /** control "ai" only: this racer's bot brain. */
  bot: BotDriver | null;
  /** The input driverInput returned this tick was newly received (external: a queued tick, not a repeat; local and
   *  debug overrides always). */
  fresh: boolean;
  /** Fresh and not neutral this tick (filled only with RaceSessionOptions.idleRetire). */
  drove: boolean;
  /** Idle rule clocks (RaceSessionOptions.idleRetire). */
  readonly activity: ActivityTracker;
  /** RaceManager gate event serial last seen (a new one = progress). */
  gateSerial: number;
  /** Why the idle rule retired this racer (null: it did not). */
  retiredFor: Exclude<Activity, "active"> | null;
  /** The input the tick runs with (racerInput fills it every tick). */
  readonly held: InputState;
}

/** Playground mode: a parked dummy this far from its spot (metres) for this long (seconds) is put back. */
const STRAY_DUMMY_M = 30;
const STRAY_DUMMY_S = 10;
/** The tutorial's Rookie (sparring car) is racer 1; the local player is racer 0. */
const TUTORIAL_ROOKIE = 1;

/** The HUD edge glow starts this far from the boundary, metres. */
const BOUNDARY_GLOW_M = 5;
/** Explosions of at least this fx scale (the Skyhammer's 1.6) also throw a ring of dust over the ground. */
const SKY_DUST_FX_MIN = 1.5;
/** Explosion camera shake: none beyond this distance from the view car (WP5). */
const EXPLOSION_SHAKE_RANGE_M = 60;
/** `PresentOnce` code of the refused-Skyhammer note (item ids use 0..16, the pickup roll 62). */
const REFUSE_PRESENT_CODE = 61;
/** Most gatling hits one snapshot carries (the rest of a long burst is simply not drawn on replicas). */
const MAX_BULLET_HITS = 24;

// Paint albedo is linear: these are deep, saturated colours (the HDR reflection and the sun lift them a lot).
const PLAYER_COLOR = new Color3(0.012, 0.08, 0.55);
const RACER_COLORS = [
  new Color3(0.75, 0.75, 0.72),
  new Color3(0.35, 0.04, 0.45),
  new Color3(0.02, 0.35, 0.38),
  new Color3(0.8, 0.6, 0.02),
  new Color3(0.5, 0.12, 0.02),
];
const DUMMY_COLORS = [new Color3(0.6, 0.06, 0.04), new Color3(0.75, 0.45, 0.02), new Color3(0.05, 0.4, 0.12)];

/** `{ a: [x, y, z] }` the aim point of a Skyhammer in flight (NetProjectile.a, protocol v11), or nothing for every other weapon. */
function aimField(w: Weapon): { a?: [number, number, number] } {
  if ((w as { kind?: string }).kind !== "skyhammer") return {};
  const p = (w as { aimPoint?: { x: number; y: number; z: number } }).aimPoint;
  return p ? { a: [round(p.x, 3), round(p.y, 3), round(p.z, 3)] } : {};
}

/** `{ o: racer index }` of the car that fired a projectile (NetProjectile.o), or nothing when the weapon has no owner car. */
function ownerField(w: Weapon, racers: readonly Car[]): { o?: number } {
  const owner = (w as { ownerCar?: Car }).ownerCar;
  if (!owner) return {};
  const idx = racers.indexOf(owner);
  return idx >= 0 ? { o: idx } : {};
}

/** Brake discs and calipers of a car farther than this (m) from the camera are not drawn (8 draws a car, a few pixels each). */
const WHEEL_DETAIL_M = 60;

/** Everything that changes a mesh's shader variants (material, instancing, vertex streams, lights, shadows, skinning);
 *  null = never dedupe (no material). Warm-up readiness is checked once per key. */
function warmVariantKey(m: AbstractMesh, casters: ReadonlySet<AbstractMesh>): string | null {
  const mat = m.material;
  if (!mat) return null;
  const kinds = m instanceof Mesh ? m.getVerticesDataKinds().join(",") : "";
  return [
    mat.uniqueId,
    m.hasThinInstances ? 1 : 0,
    m.hasInstances ? 1 : 0,
    m.nonUniformScaling ? 1 : 0,
    m.useVertexColors ? 1 : 0,
    m.hasVertexAlpha ? 1 : 0,
    m.lightSources.length,
    m.receiveShadows ? 1 : 0,
    casters.has(m) ? 1 : 0,
    m.skeleton ? 1 : 0,
    m instanceof Mesh && m.morphTargetManager ? 1 : 0,
    m.billboardMode,
    m.infiniteDistance ? 1 : 0,
    m.isEnabled() ? 1 : 0,
    kinds,
  ].join(":");
}

/** Warm-up: first draws per render (each may build a GPU pipeline). */
const WARM_DRAWS_PER_RENDER = 12;

/** Levels the warm-up draws on every deformable body (a mixed and a heavy one, so the hanging, gone and dented paths all run once). */
const WARM_LEVELS_A: readonly number[] = [3, 5, 2, 0, 4, 6, 1, 0, 3, 0];
const WARM_LEVELS_B: readonly number[] = [7, 7, 7, 7, 7, 7, 7, 7, 7, 7];

export class RaceSession implements GameContext {
  static async create(opts: RaceSessionOptions): Promise<RaceSession> {
    // Babylon unregisters observers on dispose through setTimeout(0) (Observable._deferUnregister), and those pending
    // callbacks keep every disposed scene alive until the event loop gets a turn. A headless run (npm run sim) creates
    // sessions back to back without ever yielding, so the dead scenes piled up to an out-of-memory crash. Yield once
    // here so the previous sessions' deferred removals run first (wall clock only; the sim stays deterministic).
    if (opts.headless) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (opts.cancelled?.()) throw new SliceCancelled(); // superseded before it began: nothing is built
    const session = new RaceSession(opts);
    try {
      await session.init(opts.wasmBinary);
    } catch (e) {
      // a cancelled or failed build frees what it made (Havok bodies and shapes, the scene, observers, audio): nobody else holds it
      try {
        session.dispose();
      } catch (err) {
        console.warn("[RaceSession] disposing a half-built session failed", err);
      }
      throw e;
    }
    return session;
  }

  readonly scene: Scene;
  readonly debug: DebugApi;
  /** Fired once when the player completes the configured lap count. */
  readonly onFinished = new Observable<RaceResult>();
  readonly map: MapDefinition;
  readonly laps: number;

  // GameContext (assigned in init)
  track!: Track;
  cars: Car[] = [];
  /** Racer cars in grid order (a prefix of `cars`). */
  racers: Car[] = [];
  /**
   * The camera subject: what the chase camera, the audio listener and engine voice priority, the reflection probe, the
   * night headlights, the HUD subject readouts, the nametag exclusion and the minimap centre follow. Starts as `ownCar`
   * and only changes through `setViewCar` (spectating). null headless until `setViewCar` names a racer.
   */
  viewCar: Car | null = null;
  /**
   * "My car", fixed for the session: the local racer (online: this client's replica racer), else `viewRacer` / racer 0
   * in the browser; null headless. Results, records, the ledger's "taken" numbers, the repair flash, input, Look back,
   * reset and the touch reset / stuck hint belong to it, whichever car is watched.
   */
  ownCar: Car | null = null;
  /** setViewCar ran: the chase camera snaps again on the next frame, after the render poses are applied. */
  private viewSnapPending = false;
  particles: Particles | null = null;
  /** Browser only (null headless / without audio): this race's sounds, fed by the same calls as `particles`. */
  audio: RaceAudio | null = null;
  skidMarks: SkidMarks | null = null;
  time = 0;

  private readonly engine: AbstractEngine;
  private readonly headless: boolean;
  /** v38: the replay recorder (browser only: null headless, in the tutorial, with the kill cam off for good). */
  private recorder: ReplayRecorder | null = null;
  /** v38 WP3: the offline kill cam (null headless, in the tutorial, online, and with the setting off at the start). */
  private killCam: KillCam | null = null;
  private ghosts: GhostCars | null = null;
  private replayOverlay: ReplayOverlay | null = null;
  private readonly yieldMs: number;
  private graphics: GraphicsConfig;
  private readonly sim: SimLoop;
  private tickCount = 0;
  private rngSeed: number;
  private rngFn: () => number;
  private weapons: Weapon[] = [];
  /** Rear deployables on the road: oil, spikes and mines as pure data; barriers as physics bodies (see race/GroundHazards.ts). */
  readonly hazards = new GroundHazards();
  /** Smoke clouds as pure data (weapons/concealment.ts): the one query for locks, bots, the screen veil, minimap and nametags. */
  readonly concealment = new Concealment();
  private barriers: Barrier[] = [];
  /** Tethers (v23, race/Tethers.ts): the pool of cables between cars and anchors, stepped after the car update (GameContext.tethers). */
  tethers!: TetherSystem;
  /** Browser: the cables' look (effects/TetherFx.ts). */
  private tetherFx: TetherFx | null = null;
  /** Browser: the chain loops round the wheels of wrapped cars (effects/ChainWrapFx.ts). */
  private chainWrapFx: ChainWrapFx | null = null;
  /** Replica: the chains lying on the road (the snapshot's `chains`), drawn in the browser (weapons/LyingChainViews.ts). */
  private lyingViews: LyingChainViews | null = null;
  /** Replica: the newest snapshot's lying chains. */
  replicaChains: readonly ReplicaChain[] = [];
  /** Breakable ice (frozen-lake maps only, else null): the holes as pure data (race/IceHoles.ts). Replicas mirror the snapshot's. */
  readonly iceHoles: IceHoles | null;
  /** v31: scheduled world events and rockfalls (null on maps without them). */
  worldHazards: WorldHazards | null = null;
  /** The seed of the world events (every client computes the same schedule from it). */
  worldSeed: number;
  private readonly worldOut: WorldOutEvent[] = [];
  private hazardWarning: HazardWarning | null = null;
  /** Kill feed (race/killFeed.ts): the lines (browser only shows them) and the DOM view, built on the first wreck. */
  private readonly killModel = new KillFeedModel(TUNING.hud.killFeed);
  private killFeedView: KillFeed | null = null;
  /** Every wreck of this race as the authoritative session (or the server's `kill` events) decided it: tests, debug. */
  readonly kills: KillEvent[] = [];
  /** Per car: the world event that hit it this tick (cleared by the damage drain): which hazard a world wreck was. */
  private worldKillCause: (EnvKillCause | null)[] = [];
  /** Per car: the damage event that took it to a wreck, held until the car counts as wrecked (`wreckingHeld`). */
  private readonly wreckingEv: (DamageEvent | undefined)[] = [];
  private readonly wreckingHeld: boolean[] = [];
  private eventFx: WorldEventFx | null = null;
  private rockFx: RockfallFx | null = null;
  private lastBellTick = -1000;
  /** v31 WP4a: the map's course phases and their blockades (null on a map without `phases`). */
  phaseRt: PhaseRuntime | null = null;
  /** Mandatory jumps of the map (race/Jumps.ts: launch assist, fall zone, enable switch; empty on most maps). Set up with the track. */
  jumps!: Jumps;
  /** Force zones of the map (race/ForceZones.ts: jet blast, steam vents, gusts; empty on most maps). Set up with the track. */
  forces!: ForceZones;
  /** Holes whose `iceOpen` event is still to come (offline / server). */
  private iceOpening: IceHole[] = [];
  /** Last seen phase per hole id: the "refreeze" cue fires once when a hole starts to freeze (offline and replica). */
  private icePhases = new Map<number, IceHolePhase>();
  /** Replica: the tick (fractional) the holes are displayed at. */
  private iceDisplayTick = 0;
  /** Cars sunk by each player's holes (index = car index), a kill-credit counter for the stats. */
  readonly iceKills: number[] = [];
  /** Browser: the ice holes' look (rims, chunks, spray, the shader data). */
  private iceFx: IceHoleFx | null = null;
  /** v31: run-up chevrons and force-zone wind / steam streaks (browser only). */
  private worldFx: WorldFx | null = null;
  private hazardCars: HazardCar[] = [];
  private readonly hazardEvents: HazardEvent[] = [];
  private hazardFx: HazardFx | null = null;
  /** The red ground rings under falling Skyhammers (v26; null headless). */
  private skyReticle: SkyReticle | null = null;
  private readonly reticleBuf: ReticleInput[] = [];
  /** The SAFE state of the view car, cast at most once per tick (incomingThreat). */
  private skySafeTick = -1;
  private skySafeVal = false;
  /** Browser: the hazards the minimap draws (offline: the live ones; replica: the displayed snapshot's). */
  private hazardMarks: { x: number; z: number; k: NetHazard["k"] }[] = [];
  /** offlineHazards: the views handed to HazardFx, reused every frame. */
  private readonly hazardViews: HazardView[] = [];
  private pickups: PickupBox[] = [];
  private boostPads: BoostPad[] = [];
  private repairKits: RepairKit[] = [];
  private raceManager!: RaceManager;
  private ledger!: DamageLedger;
  /** Per car: was it wrecked after the last tick (a new wreck of any cause feeds the ledger once). */
  private wreckSeen: boolean[] = [];
  private bodyToCar = new Map<PhysicsBody, Car>();
  private readonly clock = new RaceClock();
  private result: RaceResult | null = null;
  private totalLaps: number;

  // input state
  private readonly specs: readonly RacerSpec[];
  /** Start grid slot of each racer (gridOrder). */
  private readonly gridSlots: number[];
  private controls: RacerSlot[] = [];
  private carColors: Color3[] = [];
  /** Spectator mode (v19 WP3, race/spectate.ts): who a finished / retired player watches. See `setSpectate`. */
  private readonly spectator = new Spectator(TUNING.hud.spectate);
  /** v40: the arena match (rules, spawns, HUD numbers) of an arena mode, else null. */
  private arena: ArenaMatch | null = null;
  private readonly modeOpts: { gameMode?: GameMode; arena?: Partial<ArenaOptions> };
  /** "auto": spectator mode starts by itself once the own racer is done (online default); "off" (offline default):
   *  only `setSpectate(true)` starts it (an offline race ends when the player finishes). */
  private spectateMode: "auto" | "off" = "off";
  private readonly spectateBuf: SpectateRacer[] = [];
  /** Replica: each racer's `retired` flag from the last processed snapshot (offline: the slot's own flag). */
  private readonly netRetired: boolean[] = [];
  /** Online client (RaceSessionOptions.idleWarn): the estimate of the server's activity clocks for the own racer. */
  private readonly idleEst: IdleEstimate | null;
  /** The idle warning as of the last `updateIdleWarning` (null: none due). */
  private idleWarn: IdleWarning | null = null;
  /** Debug override of racer 0's input (any control). */
  private inputOverride: Partial<InputState> | null = null;
  private paused = false;
  /** Tutorial race: the director (null otherwise), the freeze flag (no sim ticks; separate from `paused`: both stop ticks and
   *  resuming from a pause leaves a freeze in place) and how far the world has eased toward a stop (0 running .. 1 stopped). */
  private tut: TutorialDirector | null = null;
  /** Playground mode: seconds each parked dummy has been far from its spot. */
  private readonly strayDummyS: number[] = [];
  /** Tutorial race: the window that assigns the pooled parked cars to spots (null: one car per spot). */
  private dummyPool: ParkedPool | null = null;
  /** Far parked cars are hidden and far cars are left out of the motion mask: on once the warm-up has compiled everything. */
  private parkedCull = false;
  private viewCulling: ViewCulling | null = null;
  private readonly tutorialOpt: boolean;
  private readonly tutorialRun: TutorialRun | undefined;
  private readonly tutorialSince: number;
  private frozen = false;
  /** Buttons of the gate press that ended the last freeze, ORed into the local racer's next tick once. */
  private gateLatch: { useItem: boolean; useSecondary: boolean; useFront: boolean; reset: boolean } | null = null;
  private freezeLevel = 0;
  /** A homing missile was aimed at the player when this tick's items stage began (so a flare press can tell it was a decoy). */
  private tutThreat = false;
  /** Tutorial: the item a box gives the local car instead of rolling (GameContext.itemRollOverride). */
  itemRollOverride: ((car: Car) => ItemId | null) | null = null;
  private readonly botTimer: (() => number) | null;
  /** RaceSessionOptions.idleRetire (null = off: wait for every human). */
  private readonly idleRetire: IdleRetireLimits | null;
  /** v0.48: wait for the bots (RaceSessionOptions.waitForBots). */
  private readonly waitForBots: boolean;
  /** Race time at which every human was first done while bots raced (the botWaitS cap's start), or null. */
  private humansDoneAt: number | null = null;
  /** Who may end the race once only bots are left (set by the App: offline "self"; online "host" / "guest"). */
  private endRaceRole: "self" | "host" | "guest" | null = null;
  private readonly endRows: EndRacer[] = [];
  /** Replica: which racers are server-side bot seats (NetRacer.bot). */
  private readonly replicaBots: boolean[] = [];
  /** What the bots see of the other cars (null without bots): one frame per tick, shared. */
  private traffic: Traffic | null = null;
  /** Scratch race view handed to a bot each tick (the bot only reads it). */
  private readonly botView: BotRaceView = {
    racing: false,
    countdown: false,
    nextCheckpoint: 0,
    missed: false,
    wrongWay: false,
  };
  /** The bots' question "is this conditional mandatory jump on `aheadS` seconds from now?" (BotRaceView.jumpOn): the live switch, then the bascule's pure schedule. */
  private readonly jumpOnAt = (index: number, aheadS: number): boolean => {
    if (this.jumps.isEnabled(index)) return true;
    const wh = this.worldHazards;
    if (aheadS <= 0 || !wh) return false;
    return (
      scheduledJumpOn(
        wh.events,
        wh.worldSeed,
        this.tickCount * TUNING.sim.fixedDt + aheadS,
        wh.forcedOf(),
        this.jumps.plans[index]!.id,
      ) === true
    );
  };

  /** The bots' question "will this route be blocked by a crane's container when I get there?" (BotRaceView.routeClosedAt). */
  private readonly routeClosedAt = (piece: number, aheadS: number, from: number, to: number): boolean =>
    this.worldHazards?.routeClosedAt(piece, this.tickCount, aheadS, TUNING.ai.route.closePadS, from, to) ?? false;
  private readonly botWorld: WorldAwareness = { events: [], seed: 0, t: 0, forced: () => null, lapLength: 1, carS: 0 };
  /** Total ms spent in bot brains and how many bot inputs that was (only with `botTimer`). */
  botMsTotal = 0;
  botInputs = 0;
  private readonly withDummies: boolean;
  private readonly viewRacer: number | null;
  /**
   * Online client with no own racer (a late joiner watching the race, `ReplicaSource.myIndex` -1): `ownCar` stays null,
   * spectator mode is on from the first frame (first target: the leader), and when nobody is left racing the view
   * stays on the last car watched until the result.
   */
  readonly pureSpectator: boolean;
  /** Net: events since the last captureNet(), weapon ids, the inputs the last tick ran with. */
  private netEvents: NetEvent[] = [];
  private readonly shieldTmp: ShieldEvent[] = [];
  private readonly damageTmp: DamageEvent[] = [];
  /**
   * Presentation hook, called for every health loss of every car after the ledger has it (browser HUD numbers and the
   * online `dmg` events attach here in later work packages). `target` is the car index; `ev` is a shared entry: read it
   * at once. Never feeds back into the sim.
   */
  onDamageEvent: ((target: number, ev: Readonly<DamageEvent>) => void) | null = null;
  private weaponIds = new Map<Weapon, number>();
  /** Gatling rounds that struck something since the last snapshot (batched into one `bulletHit` event, capped). */
  private bulletHits: [number, number, number, 0 | 1][] = [];
  /** Browser only: tracers, sparks and dust of the gatling. */
  private gunFx: GunFx | null = null;
  /** WP5 (v27): explosion debris + shock shell, browser only. */
  private debris: Debris | null = null;
  /** v35 WP5: the parts that come off a damaged car and the wheels of a wreck, browser only (effects/PartDebris.ts). */
  private partDebris: PartDebris | null = null;
  /** A snapshot was applied (a replica: the damage of the first one is old news, nothing is thrown for it). */
  private snapshotSeen = false;
  /** Night maps (theme.night), browser only: headlight spots, the effect light pool and the fake light pools. */
  private nightLights: NightLights | null = null;
  /** Day maps with tunnels, browser only: the headlights are the same pool in "tunnel mode" (enabled only near a tunnel). */
  private tunnelLights = false;
  /** `updateTunnel`'s per-car and camera `track.nearest` hints (waypoint indices). */
  private readonly tunnelHints: (number | undefined)[] = [];
  private tunnelCamHint: number | undefined;
  /** Eye adaptation to the camera's tunnel depth (effects/eyeAdaptation.ts). */
  private readonly eye = newEye();
  /** Snow maps (theme.weather.snow), browser only: the snow overlay post-process (null when the setting is off). */
  private snowfall: Snowfall | null = null;
  /** Rain maps (v31 WP5): the render side (overlay, wet road, spray; null in the sim / on the server). */
  private rainWorld: RainWorld | null = null;
  /** Debug (`__game.setRain`): a rain intensity that replaces the map's curve in the sim and the render (null = the map's). */
  private rainOverride: number | null = null;
  /** Browser: the grey veil when the camera is in / looks through smoke (effects/SmokeVeil.ts). */
  private smokeVeil: SmokeVeil | null = null;
  /** Replica: seconds until the next drawn tracer of each firing car (the gun fires 20 rounds a second). */
  private replicaGunClock: number[] = [];
  private nextWeaponId = 1;
  private lastInputs: InputState[] = [];
  /** The inputs the last tick fed to the edge stage (what the racers pressed, before the countdown hold replaces them). */
  private rawInputs: InputState[] = [];
  private readonly engineThrottleBuf: number[] = [];
  private readonly weaponSnap: Weapon[] = [];
  private readonly homingBuf: ReturnType<typeof homingOn> = [];
  private disposed = false;
  /** Live graphics: the config waiting to be applied, and the running apply loop (see applyGraphics). */
  private pendingGraphics: GraphicsConfig | null = null;
  private applyLoop: Promise<void> | null = null;
  private cameraSnapped = false;

  // replica mode (online client)
  private readonly replica: ReplicaSource | null;
  // own-car prediction (online client, v20 WP2)
  private readonly predictOpt: boolean;
  private pred: Prediction | null = null;
  private predOn = false;
  private predLastMeTick = -1;
  private predMaxKey = -1;
  private predRm: RaceCarState | null = null;
  private predReplaying = false;
  private predTeleported = false;
  private predStepTick = -1;
  private readonly predSamples: SampledInput[] = [];
  private readonly predPose = newProxyPose();
  private readonly predNear: boolean[] = [];
  // near cars (v20 WP3): the nearest remote cars simulated with the own car (net/nearCars.ts)
  private readonly nearMax: number;
  /** The selected near cars (every mode: the measurement reads it) and the ones simulated here (forwardSim only). */
  private nearSel: number[] = [];
  private nearSim: number[] = [];
  private readonly nearCand: NearCandidate[] = [];
  /** The input each near car repeats (its last applied one, from the snapshot it was reset to). */
  private readonly nearIn: InputState[] = [];
  /** Cars that just entered the tier (waiting for their first reset) and the pose they were drawn at. */
  private readonly nearEntered: number[] = [];
  private readonly nearDrawnBefore = new Map<number, { pos: number[]; rot: number[] }>();
  /** Cars that just left the tier: the pose they were drawn at (the blend towards the interpolated pose starts from it). */
  private readonly nearLeft = new Map<number, { pos: number[]; rot: number[] }>();
  /** Seconds of the fast tier blend left, per racer. */
  private readonly nearFast: number[] = [];
  private predLastMeSnap: NetSnapshot | null = null;
  // instant feedback for weapons and pickups (v20 WP4, net/predictedFire.ts)
  private readonly presented = new PresentOnce();
  private readonly shots = new PredictedShots();
  /** Server projectile id -> the predicted shot whose visual shows it (the generic snapshot path skips these). */
  private readonly shotByServerId = new Map<number, Shot>();
  private shotSnapTick = -1;
  private readonly pendingFx = new PendingFx();
  private readonly rolls: { box: number; key: number; atMs: number }[] = [];
  private readonly boxInside = new Set<number>();
  private predPickLockKey = -1;
  private readonly tmpV3: [number, number, number] = [0, 0, 0];
  private readonly tmpVel: [number, number, number] = [0, 0, 0];
  private readonly tmpQuat = new Quaternion();
  private readonly fireCtr = {
    presses: 0,
    visuals: 0,
    matched: 0,
    fizzled: 0,
    dupFrames: 0,
    boxHides: 0,
    granted: 0,
    lost: 0,
    refused: 0,
    swallowed: 0,
    visualLog: [] as { kind: string; key: number; atMs: number }[],
    matchLog: [] as { kind: string; key: number; atMs: number; snapTick: number }[],
    fizzleLog: [] as { kind: string; key: number; atMs: number }[],
    pressLog: [] as { item: string; key: number; atMs: number }[],
    boxLog: [] as { box: number; key: number; atMs: number; verdict: string; verdictMs: number; item: string }[],
  };
  private readonly nearSimFlag: boolean[] = [];
  private readonly stepIdx: number[] = [];
  private readonly stepIn: Readonly<InputState>[] = [];
  private readonly nearCounters = {
    replays: 0,
    replayMs: 0,
    enters: 0,
    leaves: 0,
    corrections: [] as number[],
    /** Continuous mode: history deltas applied (per car per snapshot), re-seeds asked for, and the time the deltas took (ms). */
    deltas: 0,
    reseeds: 0,
    reseedPos: 0,
    reseedFlags: 0,
    deltaMs: 0,
  };
  /** Continuous mode: the simulated state of each near car per tick (history-delta steering), and the snapshots in a row its flags disagreed. */
  private readonly nearRing: (NearHistory | undefined)[] = [];
  private readonly nearFlagBad: number[] = [];
  private readonly nearPv = new Float64Array(POSE_VEL);
  private readonly nearPv2 = new Float64Array(POSE_VEL);
  private readonly nearDelta = newNearDelta();
  private readonly predDamageTmp: DamageEvent[] = [];
  private readonly predShieldTmp: ShieldEvent[] = [];
  private readonly predOil: GroundHazard[] = [];
  /** Prediction counters for the debug API and netsim (see predictionStats). */
  /** Debug (netsim `nearContacts`): called after every replay with what it was built from (see `ReplayDiag`). */
  private predDiag: ((r: ReplayDiag) => void) | null = null;
  private readonly nearBuilt = new Map<number, CarState>();
  /** Diagnostics: where the simulated near cars were after each predicted tick (tick -> car -> px py pz vx vy vz). */
  private readonly nearTrace = new Map<number, Map<number, number[]>>();
  private readonly nearEnterKey = new Map<number, number>();
  /** When each car last entered or left the near tier (the contact swap's dwell, net/nearCars.ts). */
  private readonly nearClock = new NearTierClock();
  private readonly predCounters = {
    frames: 0,
    steps: 0,
    replays: 0,
    hardReplays: 0,
    matches: 0,
    replayTicks: 0,
    replayMs: 0,
    lastReplayMs: 0,
    correctionCount: 0,
    lastCorrection: 0,
    aheadSnaps: 0,
    corrections: [] as number[],
    offsets: [] as number[],
    reasons: {} as Record<string, number>,
    samples: [] as string[],
  };
  private lastProcessedTick = -1;
  private replicaPosed = false;
  private readonly missileVisuals = new Map<number, MissileVisual>();
  private readonly blended: NetCar[] = [];

  // browser-only
  private input: Input | null = null;
  /** Look back is held on the view car (offline: read from its input each tick; online: App sets it): rear camera. */
  private lookBackHeld = false;
  private env: Environment | null = null;
  private chase: CarCamera | null = null;
  /** The chase camera (null headless or without a view car). The post-processing chain is bound to it, so the
   *  sandbox retargets / freezes it instead of rendering through another camera. */
  get chaseCamera(): CarCamera | null {
    return this.chase;
  }
  private hud: Hud | null = null;
  private gates: CheckpointGates | null = null;
  /** The view car's early "missed checkpoint" detection (presentation only, see race/missedGateWatch.ts). */
  private readonly missedWatch = new MissedGateWatch();
  private missedWatchHint: number | undefined;
  private post: PostProcessing | null = null;
  private scenery: Scenery | null = null;
  /** The night level last given to the scenery (a night map with `NightTheme.blend`; -1 = none yet). */
  private nightLevelApplied = -1;
  private carProbe: CarReflectionProbe | null = null;
  private trackDressing: { dispose(): void } | null = null;
  private ownedAssets: AssetLibrary | null = null;
  private readonly assetsOpt: AssetLibrary | undefined;
  /** Only while `init` runs: the owner's token also moves on an in-place restart, which must not stop a live graphics rebuild. */
  private cancelledOpt: (() => boolean) | undefined;
  private readonly audioApp: AppAudio | null;
  /** Only while `init` runs (a later live graphics rebuild must not touch the load phases). */
  private loadProfiler: LoadSink | null = null;
  private boostSmooth = 0;
  private readonly fadeFocus = new Vector3();

  private constructor(opts: RaceSessionOptions) {
    this.engine = opts.engine;
    this.rngSeed = opts.rngSeed ?? TUNING.sim.rngSeed;
    this.rngFn = mulberry32(this.rngSeed);
    this.headless = !!opts.headless;
    this.yieldMs = opts.headless && opts.yieldMs && opts.yieldMs > 0 ? opts.yieldMs : 0;
    this.graphics = grandPhoneRain(
      opts.graphics,
      opts.headless ? null : grandPhoneProfile(getDeviceFormFactor(), mapScale(opts.map)),
    );
    this.map = opts.map;
    this.assetsOpt = opts.assets;
    this.cancelledOpt = opts.cancelled;
    this.audioApp = opts.headless ? null : (opts.audio ?? null);
    this.loadProfiler = opts.headless ? null : (opts.profiler ?? null);
    this.replica = opts.replica ?? null;
    this.predictOpt = !!opts.replica && (opts.predict ?? opts.replica.predict === true) && opts.replica.myIndex >= 0;
    this.nearMax = Math.max(0, Math.floor(opts.nearCars ?? TUNING.net.prediction.near.count));
    this.waitForBots = !!opts.waitForBots && !opts.tutorial;
    this.modeOpts = { gameMode: opts.tutorial ? "race" : opts.gameMode, arena: opts.arena };
    this.spectateMode = opts.replica || this.waitForBots ? "auto" : "off";
    this.tutorialOpt = !!opts.tutorial && !opts.replica;
    if (!this.headless && !this.tutorialOpt) {
      this.recorder = new ReplayRecorder();
      this.onWreckResolved((w) => this.recordWreck(w));
    }
    this.tutorialRun = opts.tutorialRun;
    this.tutorialSince = opts.tutorialSince ?? 0;
    if (this.tutorialOpt && !opts.map.tutorialZones)
      throw new Error(`tutorial race on map "${opts.map.id}" without tutorialZones`);
    this.iceHoles = opts.map.terrain.frozen ? new IceHoles(() => this.rngFn()) : null;
    this.worldSeed = opts.worldSeed ?? opts.replica?.worldSeed ?? deriveWorldSeed(this.rngSeed);
    if (opts.replica) {
      const seats = [...opts.replica.racers].sort((a, b) => a.index - b.index);
      for (const r of seats) this.replicaBots.push(!!r.bot);
      this.specs = seats.map((r) => ({
        name: r.name,
        control: "external" as const,
        color: r.color,
        look: lookFromWire(r.color, r.look),
        ...(r.av ? { avatar: r.av } : {}),
        carClass: r.carClass,
        // a server-side bot's seat: its difficulty gives the car the same performance bonus as on the server
        ...(r.bot ? { assist: botAssist(r.bot) } : {}),
      }));
    } else {
      this.specs = opts.racers && opts.racers.length > 0 ? opts.racers : DEFAULT_RACERS;
    }
    this.gridSlots = gridOrder(this.specs.length, opts.gridSeed);
    this.controls = this.specs.map((spec, i) => ({
      spec,
      queue: new InputQueue(),
      prevUse: false,
      prevSecondary: false,
      prevFront: false,
      prevReset: false,
      autopilotOverride: null,
      inputOverride: null,
      pulseUse: false,
      pulseSecondary: false,
      pulseFront: false,
      retired: false,
      fresh: false,
      drove: false,
      activity: new ActivityTracker(),
      gateSerial: 0,
      retiredFor: null,
      held: { ...NEUTRAL_INPUT },
      bot:
        spec.control === "ai"
          ? new BotDriver(i, spec.ai?.difficulty ?? "medium", spec.carClass ?? DEFAULT_CAR_CLASS)
          : null,
    }));
    this.botTimer = opts.botTimer ?? null;
    this.idleRetire = !opts.replica && !opts.tutorial && opts.idleRetire ? { ...opts.idleRetire } : null;
    this.idleEst =
      opts.replica && opts.idleWarn
        ? new IdleEstimate({ ...opts.idleWarn }, TUNING.race.idle, TUNING.sim.fixedDt)
        : null;
    this.withDummies = opts.replica ? false : (opts.dummies ?? true);
    this.pureSpectator = !!opts.replica && opts.replica.myIndex < 0;
    this.viewRacer = opts.replica ? (this.pureSpectator ? null : opts.replica.myIndex) : (opts.viewRacer ?? null);
    if (this.pureSpectator) this.spectator.holdLast = true;
    this.laps = opts.replica?.laps ?? opts.laps ?? opts.map.defaultLaps;
    this.totalLaps = this.laps;
    this.scene = new Scene(opts.engine);
    // nothing in a race picks meshes (the sandbox uses its own pointer maths): no per-event ray casts against the scene
    this.scene.skipPointerMovePicking = true;
    this.scene.skipPointerDownPicking = true;
    this.scene.skipPointerUpPicking = true;
    this.scene.constantlyUpdateMeshUnderPointer = false;
    this.sim = new SimLoop(() => this.tick());
    this.debug = createDebugApi(this.makeDebugHost());
  }

  private async init(wasmBinary?: ArrayBuffer): Promise<void> {
    const scene = this.scene;
    const g = this.graphics;
    const P = this.loadProfiler;
    // the tether pool (pure data): reads the track and cars lazily, so it can exist before either is built
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the host getters need the session
    const self = this;
    this.tethers = new TetherSystem({
      scene,
      get track() {
        return self.track;
      },
      get cars() {
        return self.cars;
      },
    });
    P?.begin("physics");
    await initPhysics(scene, wasmBinary);
    this.checkCancelled();
    P?.end("physics");
    await this.stage();

    // Browser presentation that must exist before other materials render.
    P?.begin("environment");
    if (!this.headless) {
      applyRenderScale(this.engine, g.renderScale);
      this.env = createEnvironment(scene, g, this.map.theme);
      this.particles = new Particles(scene, g, {
        snow: this.map.terrain.surface === "alpine",
        rain: !!this.map.theme?.weather?.rain,
      });
      this.gunFx = new GunFx(scene);
      this.tetherFx = new TetherFx(scene, !!this.map.theme?.night);
      this.chainWrapFx = new ChainWrapFx(scene, this.cars.length, !!this.map.theme?.night);
      if (this.replica) this.lyingViews = new LyingChainViews(scene);
    }
    P?.end("environment");
    await this.stage();

    // Headless skips render-only track meshes; the physics (colliders) is identical.
    P?.begin("track");
    if (this.headless) {
      const opts = { lite: true, dummies: this.withDummies };
      this.track =
        this.yieldMs > 0
          ? await Track.createAsync(scene, this.map, opts, this.pacing("track"))
          : new Track(scene, this.map, opts);
    } else {
      // browser: the heavy pure part of the track is time-sliced and its terrain heights are shared with the menu
      // backdrop's track of the same map (AssetLibrary memo)
      const assets = await this.libraryForLoad();
      const dataCache = await assets.memo("trackData", () => Promise.resolve(new Map<string, unknown>()));
      this.trackDataCache = dataCache;
      this.track = await Track.createAsync(
        scene,
        this.map,
        { dummies: this.withDummies, dataCache, terrainMinLod: this.grandPhone()?.terrainMinLod },
        this.pacing("track"),
      );
    }
    this.checkCancelled();
    const track = this.track;
    if (this.map.phases && this.map.phases.length > 0)
      this.phaseRt = new PhaseRuntime(scene, this.track, this.map, { rubble: !this.headless });
    P?.end("track");
    if (WorldHazards.wanted(this.map) && !(this.replica && this.replica.worldSeed === undefined))
      this.worldHazards = new WorldHazards({ scene, track, map: this.map, worldSeed: this.worldSeed });
    if (this.worldHazards && !this.headless) {
      this.eventFx = new WorldEventFx(scene, this.worldHazards, track);
      if (this.worldHazards.rocks) this.rockFx = new RockfallFx(scene, this.worldHazards, track);
    }
    if (this.particles) {
      // WP5: the debris + shock shell ride on every explosion (the local blasts and the replica's events alike)
      this.debris = new Debris(scene, (x, z, y) => track.heightAt(x, z, y), this.particles.smokeTexture);
      this.particles.setBlastHook((at, sc, carry) => this.debris?.blast(at, sc, carry));
      this.syncBlastQuality(g);
    }
    await this.stage();
    P?.begin("cars");
    if (!this.headless && this.iceHoles)
      this.iceFx = new IceHoleFx(
        scene,
        track,
        this.particles,
        (this.map.terrain.waterLevel ?? 0) - TUNING.track.build.iceSheetWaterDrop,
      );
    if (!this.headless)
      this.hazardFx = new HazardFx(scene, (x, z, nearY) => track.heightAt(x, z, nearY), !!this.map.theme?.night);
    this.jumps = new Jumps(track.jumps);
    if (this.worldHazards)
      this.worldHazards.onBasculeJump = (id, on) => {
        this.jumps.setEnabled(id, on);
        const plan = this.jumps.plans.find((p) => p.id === id);
        if (plan) track.setRampActive(plan.rampIndex, on); // a `whileJump` kicker rides the jump
      };
    if (this.worldHazards)
      this.worldHazards.onBasculeUp = (id, up) => {
        if (up) this.phaseRt?.fire(id);
        else this.phaseRt?.release(id);
      };
    this.forces = new ForceZones(buildForceZones(this.map.forceZones, track.spline));
    if (!this.headless && (this.jumps.plans.length > 0 || this.forces.count > 0))
      this.worldFx = new WorldFx(scene, track, this.jumps.plans, this.forces);
    if (!this.headless) this.skyReticle = new SkyReticle(scene, (x, z, nearY) => track.heightAt(x, z, nearY)); // built here, compiled in warmUp
    const env: CarEnvironment = {
      waterLevel: this.map.terrain.waterLevel,
      surface: this.map.terrain.surface,
      groundHeight: (x, z, nearY) => track.heightAt(x, z, nearY),
    };
    // rain maps: the road's wetness is a pure function of the map and the sim time (every client and the server agree on it); 0 on
    // a dry map unless the debug override (`setRain`) says otherwise
    env.wetness = () => roadWetness(this.rainNow(this.iceTickNow()));
    if (this.map.phases?.some((p) => p.changes.some((c) => c.kind === "surface")))
      env.phaseSurface = (x, z) => track.phaseSurfaceAt(x, z); // course phases that change a surface reach the wheels' grip

    const holes = this.iceHoles;
    if (holes) {
      // a predicted step reads the holes at its own tick, everything else the (lagging) displayed one
      const now = (): number =>
        this.replica ? (this.predStepTick >= 0 ? this.predStepTick : this.iceDisplayTick) : this.tickCount;
      env.ice = {
        holes,
        tick: now,
        query: { active: () => holes.anyLive(now()), open: (x, z) => holes.inOpenHole(x, z, now()) },
      };
    }
    // browser: one car per task (each is ~20 ms of mesh + body building), so the progress bar keeps painting
    for (let i = 0; i < this.specs.length; i++) {
      const spec = this.specs[i]!;
      if (this.yieldMs > 0 && i > 0) await yieldToMain();
      this.checkCancelled();
      if (!this.headless && i > 0) {
        await yieldToMain();
        P?.within("cars", i / this.specs.length);
      }
      const c = spec.color
        ? new Color3(...spec.color)
        : i === 0
          ? PLAYER_COLOR
          : RACER_COLORS[(i - 1) % RACER_COLORS.length]!;
      const assist = spec.assist ?? (spec.control === "ai" ? botAssist(spec.ai?.difficulty ?? "medium") : undefined);
      const car = new Car(scene, {
        name: spec.name,
        spot: track.gridSpot(this.gridSlots[i]!, this.specs.length),
        color: c,
        ...(spec.look ? { look: { ...spec.look, paint: [c.r, c.g, c.b] as [number, number, number] } } : {}),
        role: "racer",
        env,
        carClass: spec.carClass,
        // expert AI bots (here, or on the server for a replica) drive the assisted spec; nobody else does
        ...(assist ? { assist } : {}),
        ...(spec.tune ? { tune: spec.tune } : {}),
        ...(this.tutorialOpt ? { noPerk: true } : {}), // the tutorial teaches the base item numbers
        damage: this.carDamageMode(),
      });
      if (spec.noPickups) car.noPickups = true;
      this.racers.push(car);
      this.cars.push(car);
      this.carColors.push(c);
    }
    if (this.withDummies) {
      const spots = this.track.dummySpots;
      // a tutorial race pools its parked cars (src/tutorial/parkedPool.ts): PARKED_POOL_SIZE cars follow a window over the spots
      if (this.tutorialOpt && spots.length > PARKED_POOL_SIZE)
        this.dummyPool = new ParkedPool(
          this.map.dummies.map((d) => d.distance),
          PARKED_POOL_SIZE,
        );
      const count = this.dummyPool ? this.dummyPool.size : spots.length;
      for (let i = 0; i < count; i++) {
        const spot = spots[this.dummyPool ? this.dummyPool.spotOf[i]! : i]!;
        const c = DUMMY_COLORS[i % DUMMY_COLORS.length]!;
        this.cars.push(
          new Car(scene, { name: `dummy${i + 1}`, spot, color: c, role: "dummy", env, damage: this.carDamageMode() }),
        );
        this.carColors.push(c);
      }
    }
    for (const c of this.cars) this.bodyToCar.set(c.body, c);
    this.cars.forEach((c, i) => {
      c.index = i;
      if (i < this.racers.length !== (c.role === "racer"))
        throw new Error("racers must come first in cars (damage ledger)");
    });
    this.ledger = new DamageLedger(this.racers.length, (i) => this.raceManager.finishTime(this.racers[i]!) !== null);
    this.wreckSeen = this.cars.map(() => false);
    this.wreckBlasts.length = 0;
    if (!this.headless && this.carDamageMode() !== "off") {
      this.partDebris = new PartDebris(
        scene,
        (x, z, y) => track.heightAt(x, z, y),
        this.particles ?? null,
        (car, glass) => this.audio?.partOff(car, glass),
        !!this.map.theme?.night,
      );
      this.partDebris.prepare(this.cars, this.graphics.carDamage);
    }
    this.hazardCars = this.cars.map((c, i) => ({
      index: i,
      wrecked: false,
      x: 0,
      y: 0,
      z: 0,
      grounded: [false, false, false, false],
      wx: [0, 0, 0, 0],
      wy: [0, 0, 0, 0],
      wz: [0, 0, 0, 0],
      oil: c.oil,
    }));
    if (this.controls.some((c) => c.bot)) this.traffic = new Traffic(this.cars.length);
    // bots: build their lazily computed caches now (racing line, speed profiles, hazard grid ...), not on the first ticks
    const aiBots = this.controls.flatMap((c) => (c.bot ? [c.bot] : []));
    if (aiBots.length > 0) {
      // headless runs synchronously unless the server asked for a sliced build (yieldMs)
      if (this.headless && this.yieldMs <= 0)
        runSync(primeBotCaches(this.track, aiBots, this.trackDataCache, this.phaseRt?.variants(this.map)));
      else
        await runSliced(
          primeBotCaches(this.track, aiBots, this.trackDataCache, this.phaseRt?.variants(this.map)),
          this.pacing("cars")!.slicer,
          {
            isCancelled: () => this.isCancelled(),
          },
        );
    }
    if (this.replica) {
      for (const c of this.cars) {
        c.makeReplicaProxy();
        this.blended.push({
          p: [0, 0, 0],
          q: [0, 0, 0, 1],
          v: [0, 0, 0],
          w: [0, 0, 0],
          st: 0,
          f: 0,
          hp: 0,
          dm: [0, 0, 0, 0, 0, 0, 0],
          ld: [null, 0, null, 0, null, 0],
        });
      }
    }
    if (this.env) for (const c of this.cars) c.setPaintEnvScale(this.env.paintEnvScale);
    // the sky as a real reflection map once it is loaded (cars without the probe, and every non-probe material)
    const skyEnv = this.env;
    if (skyEnv && !this.headless)
      void skyEnv.ready.then(() => {
        if (this.disposed) return;
        const tex = skyEnv.reflectionEnv();
        for (const c of this.cars) c.setEnvironmentTexture(tex);
      });

    const boxSet = new PickupBoxSet(scene, !this.headless);
    const racing = (): boolean => this.clock.phase === "racing";
    this.track.pickupSpots.forEach((p, i) =>
      this.pickups.push(new PickupBox(this, p, boxSet, this.track.pickupHeights[i] ?? 0, racing)),
    );
    for (const s of this.track.boostPadSpots) this.boostPads.push(new BoostPad(this, s));
    this.cars.forEach((c, i) => {
      c.stateExtras = {
        capture: (out) => {
          const hz = this.hazards.memoryOf(i);
          if (hz) out.hz = hz;
          let pads: number[] | undefined;
          for (let k = 0; k < this.boostPads.length; k++) if (this.boostPads[k]!.isInside(c)) (pads ??= []).push(k);
          if (pads) out.pads = pads;
        },
        restore: (s) => {
          this.hazards.setMemory(i, s.hz);
          for (let k = 0; k < this.boostPads.length; k++)
            this.boostPads[k]!.setInside(c, s.pads !== undefined && s.pads.includes(k));
        },
      };
    });
    const kitSet = new RepairKitSet(scene, !this.headless);
    for (const p of this.track.repairKitSpots)
      this.repairKits.push(new RepairKit(this, p, kitSet, (c) => this.onRepairTaken(c)));
    if (!this.headless && this.map.theme?.night) {
      boxSet.setNight(true);
      kitSet.setNight(true);
      for (const c of this.cars) c.setNight(true);
      this.buildNightLights(g);
    } else if (!this.headless && this.track.tunnels.length > 0) {
      this.tunnelLights = true;
      this.buildNightLights(g, true);
    }
    this.setupArena();
    this.raceManager = new RaceManager(this.track, this.cars, this.laps, !!this.map.arena);
    // same state as reset({ countdown: !headless })
    this.clock.reset(this.headless || this.tutorialOpt ? 0 : TUNING.race.countdownSeconds);
    if (this.tutorialOpt) this.startTutorial();

    if (!this.headless) {
      const local = this.specs.findIndex((sp) => sp.control === "local");
      this.viewCar = this.racers[this.viewRacer ?? (local >= 0 ? local : 0)] ?? this.racers[0]!;
      this.ownCar = this.pureSpectator ? null : this.viewCar; // a pure spectator has no car of its own
      if (local >= 0) this.input = new Input();
      this.chase = new CarCamera(scene, this.viewCar, g);
      this.viewCulling = new ViewCulling(scene, this.chase.camera);
      if (this.iceHoles) this.chase.groundAt = (x, z, y) => track.heightAt(x, z, y);
      if (this.track.tunnels.length > 0) this.chase.tunnel = new TunnelShape(this.track.spline, this.track.tunnels);
      scene.activeCamera = this.chase.camera;
      for (const c of this.cars) this.particles!.attachCar(c);
      if (g.skidMarks) this.skidMarks = new SkidMarks(scene, this.cars, this.map.terrain.surface);
      this.syncSnowfall(g);
      this.syncRain(g);
      const casters = [...this.track.shadowCasters];
      for (const c of this.cars) casters.push(...c.meshes);
      if (this.eventFx) casters.push(...this.eventFx.shadowCasters);
      this.env!.addShadowCasters(casters);
      P?.end("cars");
      await this.stage();
      await this.buildScenery(scene, g);
      this.checkCancelled();
      this.rockFx?.useSceneryRock();
      this.phaseRt?.useSceneryRock();
      await this.stage();
      P?.begin("hud");
      this.syncCarProbe();
      if (g.post) this.post = new PostProcessing(scene, this.chase.camera, g, this.map.theme);
      this.post?.setMotionMaskCars(this.cars);
      this.post?.setMotionMaskCulling(this.parkedCull);
      this.reattachPasses("post"); // snow, then rain: after the post chain (the smoke veil is built below, last)
      {
        const { SmokeVeil: SV } = await import("../effects/SmokeVeil"); // browser only: never loaded by the sim or the server
        this.checkCancelled();
        this.smokeVeil = new SV(scene, this.concealment, this.chase.camera);
      }
      await loadHudIcons();
      this.checkCancelled();
      // v30: Babylon GUI does not redraw text when a web font arrives: wait (<= 1.5 s, browser only, no-op headless)
      // for the HUD faces before the first draw; if that timed out, repaint the GUI once when the fonts settle.
      const fontsReady = await loadHudFonts();
      this.checkCancelled();
      this.hud = new Hud(scene, this.hudOptions());
      if (!fontsReady) onHudFontsLate(() => this.hud?.refreshFonts());
      if (this.tut) this.hud.setTutorial(true);
      this.gates = new CheckpointGates(scene, this.track);
      P?.end("hud");
      if (this.audioApp && !this.isCancelled()) {
        // loaded on demand: the sim and the server never import the audio code
        const { RaceAudio: RA } = await import("../audio/RaceAudio");
        if (!this.isCancelled()) {
          this.audio = new RA(this.audioApp, this.audioHost());
          P?.begin("audio");
          await this.audio.prepare((f) => P?.within("audio", f));
          P?.end("audio");
        }
      }
      await this.stage();
      await this.warmUp();
      this.checkCancelled(); // the warm-up returns early when it is superseded
    }
    this.checkCancelled(); // a stage that swallowed the cancellation (headless too)
    this.cancelledOpt = undefined;
    this.loadProfiler = null;
  }

  /** The asset library of this session (the App's shared one, else its own). */
  private async libraryForLoad(): Promise<AssetLibrary> {
    let assets = this.assetsOpt ?? this.ownedAssets;
    if (!assets) {
      const { AssetLibrary: Library } = await import("../assets/AssetLibrary");
      assets = this.ownedAssets ??= new Library();
    }
    return assets;
  }

  /** The build (or the session) is superseded: disposed, or the owner's `cancelled` hook says so. */
  private isCancelled(): boolean {
    return this.disposed || (this.cancelledOpt?.() ?? false);
  }

  /** Stops a build at a stage boundary: SliceCancelled, which `create` turns into a disposed half-built session. */
  private checkCancelled(): void {
    if (this.isCancelled()) throw new SliceCancelled();
  }

  /** A load stage boundary: lets the page paint, then stops a superseded build. */
  private async stage(): Promise<void> {
    await this.paintYield();
    this.checkCancelled();
  }

  /** Time-slicing for a browser build step: a big budget on the loading screen (a profiler is attached: progress moves
   *  the `phase` bar), a small one for a live rebuild (pause menu: frames keep running). Undefined headless. */
  private pacing(phase: string): BuildPacing | undefined {
    if (this.headless && this.yieldMs <= 0) return undefined;
    const P = this.loadProfiler;
    return {
      slicer: new Slicer(this.headless ? this.yieldMs : P ? LOAD_SLICE_MS : MENU_SLICE_MS),
      isCancelled: () => this.isCancelled(),
      onProgress: P ? (f) => P.within(phase, f) : undefined,
    };
  }

  /** Browser: lets the page paint (and the progress bar move) between two load phases. No-op headless / without a
   *  profiler. Races a timer against requestAnimationFrame because rAF stops in a hidden tab or pane. */
  private paintYield(): Promise<void> {
    if (this.headless || !this.loadProfiler) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const fin = (): void => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      setTimeout(fin, 60);
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(fin, 0));
    });
  }

  /**
   * Browser, last load phase: compiles what the first race frames would otherwise compile (hundreds of ms of long
   * tasks on WebGPU). The canvas is hidden and the App render loop does not see this session yet. Steps:
   * (1) a few effect templates far below the world (one missile per look, one hazard of each kind) so their materials
   * exist, (2) `forceCompilationAsync` for every distinct material with the first mesh that uses it (covers meshes that
   * are not in view), (3) `scene.whenReadyAsync()`, (4) two or three real scene renders from the chase camera with
   * ~16 ms gaps (several `scene.render()` in one engine frame break WebGPU compute particles), then (5) the templates
   * are removed again. Nothing keeps its warm-up state: no sim tick runs, the clock, cars and camera are untouched.
   * Failures are logged and never fatal; a superseded load (`dispose`) stops at the next step.
   */
  /** Tracks the effects created since the last settle() (new keys of the engine's effect cache); settle() waits until
   *  they have compiled (1 s cap each), so their compiles run in tasks of their own. */
  private effectSettler(pause: (ms: number) => Promise<void>): { pending(): number; settle(): Promise<void> } {
    const cache = (): Record<string, Effect> =>
      (this.engine as unknown as { _compiledEffects?: Record<string, Effect> })._compiledEffects ?? {};
    let known = new Set(Object.keys(cache()));
    return {
      pending: () => Object.keys(cache()).length - known.size,
      settle: async () => {
        const all = cache();
        const fresh: Effect[] = [];
        for (const key of Object.keys(all)) if (!known.has(key)) fresh.push(all[key]!);
        known = new Set(Object.keys(all));
        await yieldToMain();
        for (const eff of fresh) {
          if (eff.isReady()) continue;
          await Promise.race([eff.whenCompiledAsync(), pause(1000)]);
          await yieldToMain();
        }
      },
    };
  }

  /** Near / far weapon models per car: far on the low preset, and for cars beyond ~35 m from the camera (hysteresis). */
  private updateWeaponDetail(): void {
    const cam = this.chase?.camera.position;
    if (!cam) return;
    const low = this.graphics.preset === "low";
    const cars = this.cars;
    const far = this.weaponFar;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]!;
      let f = low;
      if (!f && car !== this.viewCar) {
        const p = car.renderPosition;
        const dx = p.x - cam.x;
        const dz = p.z - cam.z;
        f = nextFar(far[i] ?? false, dx * dx + dz * dz);
      }
      far[i] = f;
      car.setWeaponsFar(f);
      const d = car.renderPosition.subtractToRef(cam, this.tmpDetail).lengthSquared();
      car.setWheelsFar(this.parkedCull && car !== this.viewCar && d > WHEEL_DETAIL_M * WHEEL_DETAIL_M);
    }
  }
  private readonly weaponFar: boolean[] = [];
  private readonly tmpDetail = new Vector3();

  // ---- v35 visible body damage (vehicle/damageSchedule.ts)
  /** The geometry a race car is built with at this race start: off (headless, the setting off), plain or dense vertices (touch: plain). */
  private carDamageMode(): "off" | "base" | "dense" {
    return this.headless ? "off" : damageModeOf(this.graphics.carDamage, getDeviceFormFactor() !== "desktop");
  }
  private readonly damageCands: DamageCandidate[] = [];
  // the redraw in progress for the flying parts (effects/PartDebris.ts), kept in fields so the hook allocates nothing
  private pdCar: Car | null = null;
  private pdIndex = 0;
  private pdPrev = 0;
  private pdNext = 0;
  private pdDist = 0;
  private pdTick = 0;
  private readonly pdHook = (cur: readonly BodyBuffers[], geo: DamageGeometry): void => {
    if (this.pdCar)
      this.partDebris?.onDraw(this.pdCar, this.pdIndex, this.pdPrev, this.pdNext, cur, geo, this.pdTick, this.pdDist);
  };
  /** The tick the wreck and part throws are seeded with (a replica: the tick it shows). */
  private partTick(): number {
    return Math.floor(this.replica ? this.iceDisplayTick : this.tickCount);
  }
  /** Body redraw work: ms per frame that did any (a redraw takes 1 to about 6 frames), most recent 600. Debug (`bodyDamageStats`). */
  private readonly damageMs: number[] = [];
  private damageUpdates = 0;
  /** The car whose body redraw is under way (Car.beginBody / stepBody), null = none. */
  private damageCar: Car | null = null;

  /**
   * One car redraws its body damage per frame at most: the viewed car first, then the nearest within DAMAGE_NEAR_M. The setting off
   * puts every car back to the undamaged body at once (turning it on again shows the current levels, through the same rule).
   */
  private updateCarDamage(): void {
    const cars = this.cars;
    const on = this.graphics.carDamage !== "off";
    const mode = this.carDamageMode();
    const wear = this.graphics.carDamage === "high" && mode === "dense"; // paint wear: high on a desktop only (v35 WP4)
    const cands = this.damageCands;
    const view = this.viewCar;
    const vp = view ? view.renderPosition : (this.chase?.camera.position ?? null);
    this.partDebris?.observe(view, this.partTick());
    let any = false;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]!;
      const c = (cands[i] ??= newCandidate());
      if (!car.hasBodyShape) {
        c.wanted = c.drawn = 0;
        continue;
      }
      if (!on) {
        car.restoreBody();
        c.wanted = c.drawn = 0;
        continue;
      }
      any = true;
      car.setSurfaceWear(wear);
      c.wanted = car.bodyShownBits;
      c.drawn = car.bodyDrawnBits;
      c.isView = car === view;
      const p = car.renderPosition;
      c.distSq = vp ? (p.x - vp.x) ** 2 + (p.y - vp.y) ** 2 + (p.z - vp.z) ** 2 : 0;
    }
    if (!any) return;
    const t0 = performance.now();
    // one redraw at a time, in slices: the next car is picked when the last one is done
    if (!this.damageCar) {
      const k = pickDamageUpdate(cands, cars.length, DAMAGE_NEAR_M);
      if (k < 0) return;
      const car = (this.damageCar = cars[k]!);
      const pd = this.partDebris;
      if (pd) {
        this.pdCar = car;
        this.pdIndex = k;
        this.pdPrev = car.bodyDrawnBits;
        this.pdNext = cands[k]!.wanted;
        this.pdDist = Math.sqrt(cands[k]!.distSq);
        this.pdTick = this.partTick();
        car.beginBody(cands[k]!.wanted, this.pdHook);
      } else car.beginBody(cands[k]!.wanted);
    }
    if (this.damageCar.stepBody(DAMAGE_STEP_MS[mode === "base" ? "base" : "dense"])) this.damageCar = null;
    const ms = performance.now() - t0;
    this.damageUpdates++;
    if (this.damageMs.length >= 600) this.damageMs.shift();
    this.damageMs.push(ms);
  }
  /** Debug: the damage update count and cost (ms) since the last reset; `reset` clears it. */
  bodyDamageStats(reset = false): {
    updates: number;
    meanMs: number;
    p95Ms: number;
    maxMs: number;
    shapes: number;
    parts: PartDebrisStats | null;
  } {
    const a = [...this.damageMs].sort((x, y) => x - y);
    const n = a.length;
    const out = {
      updates: this.damageUpdates,
      meanMs: n ? a.reduce((x, y) => x + y, 0) / n : 0,
      p95Ms: n ? a[Math.min(n - 1, Math.floor(n * 0.95))]! : 0,
      maxMs: n ? a[n - 1]! : 0,
      shapes: this.cars.filter((c) => c.hasBodyShape).length,
      parts: this.partDebris?.stats(reset) ?? null,
    };
    if (reset) {
      this.damageMs.length = 0;
      this.damageUpdates = 0;
    }
    return out;
  }

  private async warmUp(): Promise<void> {
    const P = this.loadProfiler;
    const scene = this.scene;
    P?.begin("warmup");
    const temps: { dispose(): void }[] = [];
    setWaterDepthWarm(scene, true);
    try {
      this.buildKillCam(); // before anything compiles: the ghost cars' materials are compiled with the rest
      // the weapon models (every item at both detail levels): shared geometry, built here and never in a race
      for (const [id, detail] of WEAPON_PREFILL) {
        prefillWeaponModel(scene, id, detail);
        await yieldToMain();
        if (this.isCancelled()) return;
      }
      // the damaged bodies: two updates of every deformable car (the code is warm, both vertex buffers have been written once),
      // then back to the undamaged body. A race then does no first-time work for damage (docs/PLAN-v35-car-damage.md "Rendering")
      for (const car of this.cars) {
        if (!car.hasBodyShape) continue;
        car.drawBody(packLevels(WARM_LEVELS_A));
        await yieldToMain();
        car.drawBody(packLevels(WARM_LEVELS_B));
        car.restoreBody();
        await yieldToMain();
        if (this.isCancelled()) return;
      }
      const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
      // (1) effect templates, far below the world
      const NEAR = this.track.gridSpot(0, Math.max(1, this.specs.length));
      const far = new Vector3(NEAR.position.x, NEAR.position.y - 400, NEAR.position.z);
      // pooled visuals (missiles, the barrier): the pools are filled now and one of each kind is shown far below for the
      // compile; the templates go back to the pools afterwards, nothing is disposed (nor built later in a race)
      prefillMissilePool(scene);
      prefillBarrierPool(scene);
      for (const kind of ["missile", "tailgunner", "hornet", "dart", "skyhammer"] as const) {
        const m = acquireMissileMeshes(scene, kind);
        m.node.position.copyFrom(far);
        temps.push({ dispose: () => releaseMissileMeshes(scene, m) });
      }
      {
        const holder = new TransformNode("warmBarrier", scene);
        holder.position.copyFrom(far);
        const visual = buildBarrierMesh(scene, holder);
        temps.push({
          dispose: () => {
            visual.dispose();
            holder.dispose();
          },
        });
      }
      // particles: one system of every pooled spec (the very ones the race reuses), the thin-instance pools with one
      // instance (THIN_INSTANCES is a shader define that exists only while the instance count is above 0), and on a frozen
      // map one hole in each visual phase; endWarm() (in `finally`) puts all of it back
      if (this.particles) this.particles.warmAll(far, true);
      this.debris?.warm(far);
      this.partDebris?.warm(far);
      this.gunFx?.warm(far);
      this.tetherFx?.warm(far);
      this.chainWrapFx?.warm(far);
      this.iceFx?.warm(this.tickCount);
      this.worldFx?.warm(far);
      if (this.particles) {
        await yieldToMain();
        if (this.isCancelled()) return;
        this.particles.prefillShots(far);
        await yieldToMain();
        if (this.isCancelled()) return;
        this.particles.prefillTrails(far);
      }
      if (this.hazardFx) {
        const fx = this.hazardFx;
        fx.prefill(); // shared materials, textures and parked oil / spike / mine visuals: the fake hazards below return to these
        const kinds = ["oil", "spikes", "mine"] as const;
        fx.sync(
          kinds.map((k, i) => ({ id: -1 - i, k, x: far.x + i * 4, y: far.y, z: far.z, yaw: 0, ttl: 10, age: 0 })),
          0,
        );
        temps.push({ dispose: () => fx.sync([], 0) });
      }
      if (this.isCancelled()) return;
      P?.within("warmup", 0.1);

      // every material built since NightLights must take its full light count before anything compiles
      this.nightLights?.flushMaterials();
      // the prepass (SSAO's geometry buffer) and image processing by post-process switch on at the first
      // scene.isReady()/render: before that every material compiles without PREPASS / with image processing in the
      // shader, the wrong variants, and the right ones then all compile in one task (0.5 s on Frostline)
      scene.prePassRenderer?.update();

      // (2) every distinct material against the first mesh that uses it
      // Each start compiles its shaders synchronously (WebGPU: GLSL -> SPIR-V on the main thread), so the starts are
      // spread over tasks (~30 ms each) while the async rest of every job overlaps.
      const seen = new Set<unknown>();
      const mats: [Material, Mesh][] = [];
      for (const mesh of scene.meshes) {
        const mat = mesh.material;
        if (!mat || seen.has(mat) || !(mesh instanceof Mesh)) continue;
        seen.add(mat);
        mats.push([mat, mesh]);
      }
      // The compile work runs in the jobs' async continuations, so a few jobs at a time keep each task short.
      const PARALLEL = 4;
      for (let k = 0; k < mats.length; k += PARALLEL) {
        await Promise.all(
          mats.slice(k, k + PARALLEL).map(([mat, mesh]) =>
            mat.forceCompilationAsync(mesh).catch(() => {
              /* a material that cannot be pre-compiled simply compiles on first use */
            }),
          ),
        );
        if (this.isCancelled()) return;
        P?.within("warmup", 0.1 + (0.35 * Math.min(mats.length, k + PARALLEL)) / mats.length);
        await yieldToMain();
      }
      if (this.isCancelled()) return;
      P?.within("warmup", 0.45);

      // (3) per-mesh readiness (effects incl. shadow / depth variants), spread over tasks; then whatever the scene
      // still waits for (textures). isReady() only creates an effect: its shader processing and compile run later in
      // async continuations, and every effect created in one slice compiles in the same task (a 0.5 s stall on
      // Frostline). So a slice ends after a few new effects, and the next starts once they have compiled.
      const EFFECTS_PER_SLICE = 2;
      const effects = this.effectSettler(pause);
      let sliceStart = performance.now();
      // one mesh per shader variant: warm-up cost scales with the distinct variants, not with the chunk / tile count
      // (long maps have thousands of identical road, terrain and city chunks)
      const allMeshes = scene.meshes.slice();
      const casters = new Set<AbstractMesh>();
      for (const l of scene.lights) {
        for (const m of l.getShadowGenerator()?.getShadowMap()?.renderList ?? []) casters.add(m);
      }
      const variantSeen = new Set<string>();
      const meshes: AbstractMesh[] = [];
      for (const m of allMeshes) {
        const key = warmVariantKey(m, casters);
        if (key === null) meshes.push(m);
        else if (!variantSeen.has(key)) {
          variantSeen.add(key);
          meshes.push(m);
        }
      }
      for (let k = 0; k < meshes.length; k++) {
        this.nightLights?.flushMaterials(); // a material built since (lazily, by a pool) takes the full light count
        try {
          meshes[k]!.isReady(true);
        } catch {
          /* checked again by whenReadyAsync */
        }
        if (performance.now() - sliceStart > 30 || effects.pending() >= EFFECTS_PER_SLICE) {
          await effects.settle();
          if (this.isCancelled()) return;
          P?.within("warmup", 0.45 + (0.1 * (k + 1)) / meshes.length);
          sliceStart = performance.now();
        }
      }
      // scenery joins the shadow map only near the camera: a kind that does not grow at the grid has no caster yet, and its
      // shadow variant compiled in the race, at the first chunk that came near
      const shadowSeen = new Set<string>();
      const shadowWarm: AbstractMesh[] = []; // one caster per variant, drawn into the shadow map in (4c)
      const shadowGens = scene.lights.map((l) => l.getShadowGenerator()).filter((g) => g !== null);
      for (const m of this.scenery?.casters ?? []) {
        const key = `${m.material?.uniqueId}:${m.hasThinInstances ? 1 : 0}:${(m as Mesh).getVerticesDataKinds().join(",")}`;
        if (!m.material || shadowSeen.has(key)) continue;
        shadowSeen.add(key);
        shadowWarm.push(m);
        for (const sub of m.subMeshes ?? [])
          for (const g of shadowGens) g.isReady(sub, m.hasThinInstances, m.material.needAlphaBlendingForMesh(m));
        if (effects.pending() >= EFFECTS_PER_SLICE) {
          await effects.settle();
          if (this.isCancelled()) return;
        }
      }
      await effects.settle();
      await Promise.race([scene.whenReadyAsync(), pause(4000)]); // never hang the load on a scene that is not "ready"
      if (this.isCancelled()) return;
      P?.within("warmup", 0.55);

      // (3b) tunnel headlights off for the race start. NightLights.setActive keeps the lights enabled (intensity 0), so
      // the shader variant is the one steps (2) and (3) compiled; no second pass over the meshes
      if (this.nightLights && this.tunnelLights) {
        this.nightLights.setActive(false);
        for (const c of this.cars) c.setNight(false);
      }

      // (4) real renders from the chase camera, real gaps between them; the car probe draws one mesh per material of
      // everything it can ever reflect meanwhile (its pass has its own shader variants). One pass also on day maps with
      // tunnels: their headlights stay enabled (intensity 0 when off), so ON and OFF are the same variants
      this.chase?.snap();
      const lightStates: (boolean | null)[] = [null];
      // the contact-shadow blobs switch on at the first race frame (ContactShadow.update): on for these renders, so
      // the main pass and the motion mask (its own blob material) compile their variants now
      const blobs: Mesh[] = [];
      for (const c of this.cars) {
        const b = c.contactShadowMesh;
        if (b && !b.isDisposed() && !b.isEnabled()) {
          b.setEnabled(true);
          blobs.push(b);
        }
      }
      try {
        for (let li = 0; li < lightStates.length; li++) {
          const on = lightStates[li]!;
          if (on !== null && this.nightLights) {
            this.nightLights.setActive(on);
            for (const c of this.cars) c.setNight(on);
          }
          this.carProbe?.beginWarm();
          // the probe's and the water mirror's variants in small batches, one render each (a render compiles its new
          // shaders in one task)
          const mirrorWarm = waterMirrorWarm(scene);
          mirrorWarm?.begin();
          for (;;) {
            const probeMore = this.carProbe?.nextWarmBatch(3) ?? false;
            const mirrorMore = mirrorWarm?.next(3) ?? false;
            if (!probeMore && !mirrorMore) break;
            this.nightLights?.flushMaterials();
            scene.render();
            await pause(16);
            if (this.isCancelled()) return;
          }
          mirrorWarm?.end();
          this.carProbe?.endWarm();
          for (let i = 0; i < 4; i++) {
            this.nightLights?.flushMaterials(); // the probe's stand-in materials appear at its activation (first render)
            scene.render();
            await pause(16);
            if (this.isCancelled()) return;
            P?.within("warmup", 0.7 + (0.28 * (li * 4 + i + 1)) / (lightStates.length * 4));
          }
        }
        // (4c) one draw of every variant, in view or not: the renders above only drew what the grid sees, and the GPU builds a
        // render pipeline at the first draw (park grass, ramp sides, tunnel lamps and missiles stalled the race 40-250 ms)
        if (this.viewCulling) {
          const drawn = new Set<string>();
          const variants = scene.meshes.filter((m) => {
            if (!m.material || m.getTotalVertices() === 0 || m.isDisposed()) return false;
            const key = `${warmVariantKey(m, casters)}:${m.material.getClassName()}:${m.getWorldMatrix().determinant() < 0 ? 1 : 0}`;
            return drawn.has(key) ? false : drawn.add(key);
          });
          this.post?.setGlareWarm(true);
          for (let i = 0; i < variants.length + shadowWarm.length; i += WARM_DRAWS_PER_RENDER) {
            const batch = [...shadowWarm, ...variants].slice(i, i + WARM_DRAWS_PER_RENDER);
            const csm = this.env?.shadows ?? null;
            const registered = csm?.getShadowMap()?.renderList ?? [];
            const cast = batch.filter((m) => shadowWarm.includes(m) && !registered.includes(m));
            for (const m of cast) csm?.addShadowCaster(m, false);
            this.viewCulling.warmDraw(batch);
            try {
              scene.render();
            } finally {
              this.viewCulling.warmDone();
              for (const m of cast) csm?.removeShadowCaster(m, false);
            }
            await pause(16);
            if (this.isCancelled()) return;
          }
          this.post?.setGlareWarm(false);
        }
        // (4b) the smoke veil leaves the chain while there is no smoke, and the pass before it then draws to the canvas instead
        // of a render target (a pipeline variant of its own). The renders above ran with the veil in the chain; these run
        // without it, and the warm-up ends in the state a race starts in. No other pass in the chain: the veil never leaves.
        if (this.smokeVeil?.warmSwap(false)) {
          for (let i = 0; i < 4; i++) {
            this.nightLights?.flushMaterials();
            scene.render();
            await pause(16);
            if (this.isCancelled()) return;
          }
        }
      } finally {
        this.carProbe?.endWarm();
        waterMirrorWarm(scene)?.end();
        for (const b of blobs) if (!b.isDisposed()) b.setEnabled(false);
      }
    } catch (e) {
      console.error("[RaceSession] shader warm-up failed; continuing", e);
    } finally {
      for (const t of temps) {
        try {
          t.dispose();
        } catch {
          /* disposed with the scene */
        }
      }
      try {
        this.particles?.endWarm();
        this.gunFx?.endWarm();
        this.debris?.endWarm();
        this.partDebris?.endWarm();
        this.tetherFx?.endWarm();
        this.chainWrapFx?.endWarm();
        this.iceFx?.endWarm();
      } catch {
        /* disposed with the scene */
      }
      P?.end("warmup");
      setWaterDepthWarm(scene, false);
      this.parkedCull = true;
      this.post?.setMotionMaskCulling(true);
      this.env?.setShadowCulling(true);
      this.viewCulling?.setEnabled(true);
    }
  }

  /**
   * Browser only: renders one frame and reads a small copy of what reached the screen, then classifies it
   * (effects/frameSanity.ts): is the race showing the white / yellowish wash of a broken renderer? null headless,
   * disposed or when the pixels cannot be read.
   * WebGPU: `engine.readPixels` copies the swap chain texture (usage CopySrc) right after the frame was recorded, before
   * `endFrame` submits it (a canvas `drawImage` reads back blank until the browser has presented a first frame, which a
   * race load has not). The copy is submitted synchronously here; only the buffer mapping is awaited. WebGL: the engine
   * canvas is drawn into a tiny 2D canvas in the same task as the render (preserveDrawingBuffer is off).
   */
  async checkFrame(): Promise<FrameSanity | null> {
    const canvas = this.engine.getRenderingCanvas();
    if (this.headless || this.disposed || !canvas || typeof document === "undefined") return null;
    try {
      this.nightLights?.flushMaterials();
      const W = 32;
      const H = 18;
      this.engine.beginFrame();
      this.scene.render();
      if (this.engine.isWebGPU) {
        const e = this.engine as WebGPUEngine;
        const w = e.getRenderWidth();
        const h = e.getRenderHeight();
        const pending = e.readPixels(0, 0, w, h);
        e.endFrame();
        const px = (await pending) as Uint8Array;
        const bgra =
          (e as unknown as { _options?: { swapChainFormat?: string } })._options?.swapChainFormat?.startsWith("bgra") ??
          false;
        if (px.length < w * h * 4) return null;
        const small = downsampleRgba(px, w, h, W, H, bgra);
        return classifyFrame(small, W, H);
      }
      this.engine.endFrame();
      const probe = document.createElement("canvas");
      probe.width = W;
      probe.height = H;
      const ctx = probe.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(canvas, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;
      return classifyFrame(data, W, H);
    } catch (e) {
      console.warn("[RaceSession] frame check unavailable", e);
      return null;
    }
  }

  /** Snow maps: creates / retunes / removes the snowfall for the graphics' `snowfall` setting (render only). */
  private syncSnowfall(g: GraphicsConfig): void {
    const snow = this.map.theme?.weather?.snow;
    if (!snow || this.headless || !this.chase) return;
    if (g.snowfall === "off") {
      this.snowfall?.dispose();
      this.snowfall = null;
    } else if (this.snowfall) {
      this.snowfall.setQuality(g.snowfall); // rebuilds its pass at the end of the chain
      this.reattachPasses("snow");
    } else {
      // dynamic: the headless sim and the server never load the effect
      void import("../effects/Snowfall").then(({ Snowfall: S }) => {
        if (this.disposed || this.snowfall || this.graphics.snowfall === "off" || !this.chase) return;
        // a post-process on the view camera, created after the post chain so it is the last stage (reattach() if not)
        this.snowfall = new S(this.scene, snow, this.graphics.snowfall, this.track, this.chase.camera);
        this.reattachPasses("snow"); // it landed last: rain and the smoke veil go after it
      });
    }
  }

  /** The time-of-day sweep (`theme.sunSweep`): the sun light for the race time now and the rain. Only the light moves. */
  private updateSunSweep(): void {
    const tick = this.iceTickNow();
    const t = tick * TUNING.sim.fixedDt - TUNING.race.countdownSeconds;
    const s = sunAt(this.map.theme, t, this.rainNow(tick));
    if (s) this.env?.setSun(s.direction, s.color, s.intensity);
  }

  /** Rain intensity 0..1 at sim tick `tick` (the map's curve over the race time, or the debug override). */
  private rainNow(tick: number): number {
    if (this.rainOverride !== null) return this.rainOverride;
    return rainIntensity(this.map.theme?.weather?.rain, tick * TUNING.sim.fixedDt - TUNING.race.countdownSeconds);
  }

  /** Rain maps: creates / retunes the render side for the graphics' `rain` and `rainLens` (render only). */
  private syncRain(g: GraphicsConfig): void {
    const rain = this.map.theme?.weather?.rain;
    if (!rain || this.headless || !this.chase) return;
    if (this.rainWorld) {
      this.rainWorld.setGraphics(g); // may create / rebuild its pass at the end of the chain
      this.reattachPasses("rain");
      return;
    }
    // dynamic: the headless sim and the server never load the effect
    void import("../effects/RainWorld").then(({ RainWorld: R }) => {
      if (this.disposed || this.rainWorld || !this.chase) return;
      this.rainWorld = new R(
        this.scene,
        rain,
        this.graphics,
        this.track,
        this.chase.camera,
        this.particles,
        !!this.map.theme?.night,
        () => this.env?.sun.direction,
      );
      this.reattachPasses("rain"); // it landed last: the smoke veil goes after it
    });
  }

  /**
   * Re-creates the passes that belong after `from` in the camera's chain (the order of a fresh load: post chain, snow, rain, smoke
   * veil; effects/passOrder.ts): every pass a rebuild appends lands last, so the later ones are re-created behind it.
   */
  private reattachPasses(from: TailPass | "post"): void {
    const camera = this.chase?.camera;
    if (!camera) return;
    for (const pass of passesAfter(from)) {
      if (pass === "snow") this.snowfall?.reattach();
      else if (pass === "rain") this.rainWorld?.reattach(camera);
      else this.smokeVeil?.reattach();
    }
  }

  /** Night maps: (re)creates the light pool for the graphics' `nightCarLights` (the old one is disposed first). */
  private buildNightLights(g: GraphicsConfig, initial = false): void {
    this.nightLights?.dispose();
    this.nightLights = null;
    const track = this.track;
    if (this.tunnelLights) {
      // tunnel mode: no spots at all on the low preset; otherwise built enabled at load (the warm-up compiles both
      // variants and switches them off) and disabled on a live rebuild until the view car is near a tunnel
      for (const c of this.cars) c.setNight(false);
      if (g.nightCarLights <= 0) return;
      this.nightLights = new NightLights(
        this.scene,
        g,
        this.particles,
        this.racers,
        (x, z, nearY) => track.heightAt(x, z, nearY),
        { tunnel: true, active: initial },
      );
      return;
    }
    this.nightLights = new NightLights(this.scene, g, this.particles, this.racers, (x, z, nearY) =>
      track.heightAt(x, z, nearY),
    );
  }

  /** Browser only: PBR materials for the track meshes and the trees/rocks/grass. Failures are logged, never fatal.
   *  `parts` picks what to (re)build on a live graphics change: the new part is built first and swapped in, so the
   *  old one keeps rendering meanwhile. */
  private async buildScenery(
    scene: Scene,
    g: GraphicsConfig,
    parts = { dressing: true, scenery: true },
  ): Promise<void> {
    try {
      const [{ AssetLibrary }, { dressTrack }, { buildScenery }] = await Promise.all([
        import("../assets/AssetLibrary"),
        import("../scenery/TrackMaterials"),
        import("../scenery/Scenery"),
      ]);
      if (this.isCancelled()) return;
      let assets = this.assetsOpt ?? this.ownedAssets;
      if (!assets) assets = this.ownedAssets = new AssetLibrary();
      const P = this.loadProfiler;
      const pacing = this.pacing("scenery");
      if (parts.dressing) {
        P?.begin("materials");
        assets.beginTextureEpoch(scene);
        // day maps with tunnels: the baked light map the ground materials sample (cached per map)
        // (a slice-by-slice bake; a repeat of the map is a cache hit)
        const lightPacing = this.pacing("materials");
        const tunnelLight =
          !this.map.theme?.night && this.track.tunnels.length > 0 && lightPacing
            ? await runSliced(
                tunnelLightMapForGen(this.map.id, this.track.spline, this.track.tunnels),
                lightPacing.slicer,
                { isCancelled: lightPacing.isCancelled },
              )
            : null;
        const dressing = await dressTrack(scene, { ...this.track.visuals, tunnelLight }, this.map, g, assets);
        P?.end("materials");
        await this.paintYield();
        if (this.isCancelled()) {
          dressing.dispose();
          return;
        }
        const old = this.trackDressing;
        this.trackDressing = dressing;
        old?.dispose();
        assets.pruneTextures(scene); // textures of the previous quality
      }
      if (parts.scenery) {
        P?.begin("scenery");
        const scenery = await buildScenery(
          scene,
          this.track,
          this.map,
          grandPhoneGraphics(g, this.grandPhone()),
          assets,
          undefined,
          pacing,
        );
        P?.end("scenery");
        if (this.isCancelled()) {
          scenery.dispose();
          return;
        }
        const old = this.scenery;
        old?.setShadowGenerator(null);
        this.scenery = scenery;
        this.carProbe?.setScenery(scenery);
        scenery.setShadowGenerator(this.env?.shadows ?? null, this.env?.shadowCasterRange);
        old?.dispose();
      }
    } catch (e) {
      if (e instanceof SliceCancelled) return; // the session was disposed meanwhile
      console.error("[RaceSession] scenery/materials failed; continuing with placeholder visuals", e);
    }
  }

  /** The reduced-detail profile of a grand map on a phone (app/mobilePerf.ts), else null. */
  private grandPhone(): ReturnType<typeof grandPhoneProfile> {
    return this.headless ? null : grandPhoneProfile(getDeviceFormFactor(), mapScale(this.map));
  }

  /** Browser only: (re)creates the shared car reflection probe for graphics.reflections (none on "low"); the old
   *  one is disposed first, which gives the cars back the scene environment. */
  private syncCarProbe(): void {
    this.carProbe?.dispose();
    this.carProbe = null;
    const q = this.graphics.reflections;
    const view = this.viewCar;
    const env = this.env;
    if (this.headless || this.disposed || q === "low" || !view || !env) return;
    const v = this.track.visuals;
    const fixed = [v.road, ...v.roadChunks, ...v.lines, ...v.kerbs, ...v.barriers, ...v.bridges, ...v.pads];
    if (v.terrain) fixed.push(v.terrain);
    try {
      this.carProbe = new CarReflectionProbe(this.scene, CAR_PROBE_SETTINGS[q], {
        fixed,
        cars: this.cars,
        view,
        scenery: this.scenery,
        envReady: env.ready,
      });
    } catch (e) {
      console.warn("[RaceSession] car reflection probe unavailable; static reflections only", e);
    }
  }

  /**
   * Browser only: applies a changed GraphicsConfig to the running race (settings menu, pause overlay) and
   * rebuilds only what the changed keys affect. Applies are serialised and latest-wins: a call while a rebuild
   * runs just replaces the pending config, which is applied right after. Resolves once this config (or a newer
   * one) is applied. No-op headless.
   */
  applyGraphics(next: GraphicsConfig): Promise<void> {
    if (this.headless || this.disposed) return Promise.resolve();
    this.pendingGraphics = next;
    this.applyLoop ??= this.runApplyLoop();
    return this.applyLoop;
  }

  private async runApplyLoop(): Promise<void> {
    await Promise.resolve(); // the caller stores the promise before the loop can finish
    try {
      while (this.pendingGraphics && !this.disposed) {
        const next = this.pendingGraphics;
        this.pendingGraphics = null;
        try {
          await this.applyGraphicsNow(next);
        } catch (e) {
          console.error("[RaceSession] applying graphics failed", e);
        }
      }
    } finally {
      this.applyLoop = null;
    }
  }

  private async applyGraphicsNow(requested: GraphicsConfig): Promise<void> {
    const next = grandPhoneRain(requested, this.grandPhone());
    const prev = this.graphics;
    const changed = (...keys: (keyof GraphicsConfig)[]): boolean => keys.some((k) => prev[k] !== next[k]);
    this.graphics = next;
    const scene = this.scene;
    const env = this.env;
    const chase = this.chase;

    if (changed("drawDistance")) chase?.setGraphics(next);

    if (env && changed("shadows")) {
      this.scenery?.setShadowGenerator(null); // release the old generator before it is disposed
      env.setShadowQuality(next.shadows);
      this.scenery?.setShadowGenerator(env.shadows, env.shadowCasterRange);
    }

    if (changed("reflections")) this.syncCarProbe();

    if (changed("gpuParticles")) this.particles?.setGpu(next.gpuParticles);
    this.syncBlastQuality(next);
    this.partDebris?.setSetting(next.carDamage);

    if ((this.nightLights || this.tunnelLights) && changed("nightCarLights")) this.buildNightLights(next);

    if (changed("snowfall")) this.syncSnowfall(next);
    if (changed("rain", "rainLens")) this.syncRain(next);
    if (changed("snowCover")) this.scenery?.setSnowCover(next.snowCover);

    if (changed("skidMarks")) {
      if (next.skidMarks && !this.skidMarks) this.skidMarks = new SkidMarks(scene, this.cars, this.map.terrain.surface);
      else if (!next.skidMarks) {
        this.skidMarks?.dispose();
        this.skidMarks = null;
      }
    }

    // track materials + water: texture quality, water quality (and the preset, which sizes the mirror)
    const dressing =
      changed("textureQuality", "waterQuality", "preset") ||
      (changed("snowCover") && this.map.terrain.surface === "alpine");
    // scenery: its density, draw distance and atlas resolution
    const sceneryParts = changed("foliageDensity", "grassDensity", "drawDistance", "textureQuality");
    // the post chain is built after the world so it sees the final camera far plane, but is swapped first
    // when only it changed; either way the world rebuild below does not touch it
    const postKeys: (keyof GraphicsConfig)[] = [
      "antiAliasing",
      "ssao",
      "bloom",
      "motionBlur",
      "lightShafts",
      "atmosphere",
      "renderScale",
      "post",
      "preset",
    ];
    if ((prev.reflections === "high") !== (next.reflections === "high")) postKeys.push("reflections"); // SSR on/off
    if (next.lightShafts) postKeys.push("drawDistance"); // the sun disc sits inside the far plane
    if (chase && changed(...postKeys)) {
      applyRenderScale(this.engine, next.renderScale);
      this.post?.dispose();
      this.post = null;
      if (next.post) this.post = new PostProcessing(scene, chase.camera, next, this.map.theme);
      this.post?.setMotionMaskCars(this.cars);
      this.reattachPasses("post"); // snow, rain, smoke veil: the order of a fresh load, after the new chain
    }

    if (dressing || sceneryParts) {
      await this.buildScenery(scene, next, { dressing, scenery: sceneryParts });
    }
  }

  // ------------------------------------------------------------------ GameContext

  rng(): number {
    return this.rngFn();
  }
  carFromBody(body: PhysicsBody): Car | undefined {
    return this.bodyToCar.get(body);
  }
  spawnWeapon(weapon: Weapon): void {
    this.weapons.push(weapon);
    this.weaponIds.set(weapon, this.nextWeaponId++);
  }
  explosionAt(at: Vector3, struck: Car | null = null, scale = 1): void {
    const e: NetEvent = {
      type: "explosion",
      tick: this.tickCount,
      at: [round(at.x, 3), round(at.y, 3), round(at.z, 3)],
      car: struck ? this.cars.indexOf(struck) : null,
    };
    if (scale !== 1) e.s = round(scale, 2);
    this.netEvents.push(e);
    this.shakeFor(at, scale, struck !== null && struck === this.viewCar);
    this.audio?.explosion(at, scale);
    this.rumbleBlast(at, scale);
    this.gunFx?.blast(at, scale);
    if (scale >= SKY_DUST_FX_MIN) this.particles?.dustRing(at, 1.7, 70); // the Skyhammer's blast (v26): a ring of dust over the ground
  }
  gunRound(owner: Car, from: Vector3, to: Vector3, hit: "none" | "ground" | "car", tracer: boolean): void {
    owner.gun.flash = TUNING.weapons.gatling.muzzleLifeS;
    if (hit !== "none" && this.bulletHits.length < MAX_BULLET_HITS) {
      this.bulletHits.push([round(to.x, 2), round(to.y, 2), round(to.z, 2), hit === "car" ? 1 : 0]);
    }
    if (hit === "ground" && this.worldHazards && !this.replica)
      this.worldHazards.bullet(to.x, to.y, to.z, TUNING.world.rockfall.bulletHp, this.tickCount);
    if (hit !== "none") this.audio?.bulletImpact(to, hit === "car");
    if (!this.gunFx) return;
    this.gunFx.muzzle(owner);
    if (tracer) this.gunFx.tracer(from, to);
    if (hit !== "none") this.gunFx.impact(to, hit === "car", from);
  }
  /** Every weapon in flight (the flares and the missile warning read it). */
  get liveWeapons(): readonly Weapon[] {
    return this.weapons;
  }
  /** Per frame: the replica's presentation scan at the displayed tick, the crossing bell, and the HUD hazard warning. */
  private worldFrame(dt: number): void {
    const wh = this.worldHazards;
    if (!wh) return;
    if (this.replica) {
      wh.basculeSync(Math.floor(this.iceDisplayTick));
      this.stepWorld(Math.floor(this.iceDisplayTick), false);
    }
    if (this.eventFx || this.rockFx) {
      const tt =
        (this.replica ? this.iceDisplayTick : this.tickCount + (this.paused ? 0 : this.sim.alpha)) * TUNING.sim.fixedDt;
      this.eventFx?.sync(tt, dt);
      this.rockFx?.sync(tt);
    }
    const car = this.viewCar;
    if (!car || this.headless) return;
    const tick = this.replica ? this.iceDisplayTick : this.tickCount;
    this.worldCues(wh, car, tick * TUNING.sim.fixedDt);
    const L = this.track.length;
    const carS = lapDistance(this.raceManager.progress(car), L);
    const w = pickWarning(wh.events, wh.rocks, wh.zones, wh.worldSeed, tick, wh.forcedOf(), carS, L);
    if (!this.hazardWarning) this.hazardWarning = new HazardWarning();
    this.hazardWarning.set(w ? warningText(w) : null, !!w && w.seconds <= 0.05);
    if (
      w &&
      w.kind !== "rockfall" &&
      w.seconds <= TUNING.world.bellLeadS &&
      tick - this.lastBellTick >= TUNING.world.bellEveryTicks
    ) {
      this.lastBellTick = tick;
      this.audio?.worldCue("crossingBell", this.tmpHit.set(car.position.x + 0, car.position.y, car.position.z));
    }
  }

  private readonly worldCued = new Set<string>();
  private readonly cueState = newCrossingState();
  /** The train horn and the jet's roar: once per cycle, at the crossing, when its window is about to open within earshot of the view car. */
  private worldCues(wh: WorldHazards, car: Car, t: number): void {
    if (!this.audio) return;
    if (this.worldCued.size > 64) this.worldCued.clear();
    for (const re of wh.events) {
      if (re.kind !== "train" && re.kind !== "aircraft") continue;
      for (let ci = 0; ci < re.crossings.length; ci++) {
        const c = re.crossings[ci]!;
        if (!c.hazardous) continue;
        const st = crossingState(re, ci, wh.worldSeed, t, wh.forcedStart[re.index] ?? null, this.cueState);
        if (st.phase !== "warn" || st.toOpenS > 3.2) continue;
        const key = `${re.id}:${ci}:${st.window.n}`;
        if (this.worldCued.has(key)) continue;
        this.worldCued.add(key);
        if (Math.hypot(car.position.x - c.x, car.position.z - c.z) > 700) continue;
        this.audio.worldCue(re.kind === "train" ? "trainHorn" : "jetPass", this.tmpHit.set(c.x, c.y + 3, c.z));
      }
    }
  }

  /** GameContext.worldBlast: a blast near a cliff may start a rockfall; it damages resting boulders. */
  worldBlast(at: Vector3, radius: number, hp: number, owner: number): void {
    if (this.replica) return; // online: the server decides, the snapshot's rocks list shows it
    const f = this.worldHazards?.blast(at.x, at.y, at.z, radius, hp, owner, this.tickCount);
    if (f) this.worldHazards?.scan(this.tickCount);
  }
  /**
   * v31: after the physics step of `tick`: lethal contacts (authoritative sessions only), then the presentation / net events of
   * what the world did. Replicas call it with `authoritative` false at the displayed tick.
   */
  private stepWorld(tick: number, authoritative: boolean): void {
    const wh = this.worldHazards;
    if (!wh) return;
    wh.afterPhysics(tick, this.cars, authoritative, authoritative ? this.onWorldHit : null);
    wh.scan(tick);
    wh.drain(this.worldOut);
    for (const ev of this.worldOut) {
      const at = this.tmpHit.set(ev.x, ev.y, ev.z);
      if (ev.kind === "hit") {
        this.netEvents.push({
          type: "worldHit",
          tick: this.tickCount,
          car: ev.car,
          s: ev.src,
          i: ev.index,
          ...(ev.owner >= 0 ? { o: ev.owner } : {}),
        });
      } else if (ev.kind === "trigger") {
        this.netEvents.push({
          type: "rockfall",
          tick: this.tickCount,
          zone: ev.index,
          o: ev.owner,
          at: [round(ev.x, 2), round(ev.y, 2), round(ev.z, 2)],
        });
      } else if (ev.kind === "rumble") this.audio?.worldCue("rockRumble", at);
      else if (ev.kind === "land") {
        this.audio?.worldCue("rockThud", at);
        this.particles?.dustRing(at);
        this.shakeFor(at, 0.5 + ev.r * 0.3, false);
      } else if (ev.kind === "break") {
        this.audio?.worldCue("rockShatter", at);
        this.particles?.explosion(at, 0.6, null);
      }
    }
    this.worldOut.length = 0;
  }
  private readonly onWorldHit = (car: Car, ev: WorldOutEvent): void => {
    const ci = this.cars.indexOf(car);
    if (ci >= 0 && !car.isProtected) this.worldKillCause[ci] = worldHitCause(this.map, ev.src, ev.index);
    car.applyHit({
      hp: TUNING.world.killHp,
      fromAngleDeg: 0,
      kind: "world",
      partGain: 0,
      source: ev.owner >= 0 ? ev.owner : -1,
    });
  };
  flareAt(car: Car): void {
    if (this.tut && this.tutThreat && car === this.racers[0]) this.tut.onDecoy(); // the press just broke a lock aimed at the player
    this.netEvents.push({ type: "flare", tick: this.tickCount, car: this.racers.indexOf(car) });
    this.flareBurstAt(car);
  }
  /** GameContext.chainWrapAt: a wrap (the state itself is on the car): the `chainWrap` event for the clients, and the presentation. */
  chainWrapAt(car: Car, at: Vector3): void {
    this.netEvents.push({
      type: "chainWrap",
      tick: this.tickCount,
      car: this.racers.indexOf(car),
      at: [round(at.x, 2), round(at.y, 2), round(at.z, 2)],
    });
    this.chainWrapFxAt(car, at);
  }
  /** The clank and the sparks of a wrap (a replica plays them from the `chainWrap` event). */
  private chainWrapFxAt(car: Car, at: Vector3): void {
    if (!this.particles && !this.audio) return;
    const p = this.chainScratch.set(
      car.position.x - car.forward.x * 1.3,
      car.position.y - 0.2,
      car.position.z - car.forward.z * 1.3,
    ); // the rear wheels
    this.chainNormal.set(-car.forward.x, 0.3, -car.forward.z);
    this.particles?.sparks(p, this.chainNormal);
    this.audio?.chainWrap(at, car);
  }
  private readonly chainScratch = new Vector3();
  private readonly chainNormal = new Vector3();
  /** GameContext.grappleFired: the launch thump (spatial, a bit louder for the view car) and the `grapple` event for the clients. */
  grappleFired(owner: Car, mode: "harpoon" | "anchor" | "miss"): void {
    this.netEvents.push({
      type: "grapple",
      tick: this.tickCount,
      car: this.racers.indexOf(owner),
      m: NET_GRAPPLE_MODES.indexOf(mode),
    });
    this.audio?.grappleFire(owner);
  }
  deploy(owner: Car, kind: DeployKind): void {
    const p = dropPoint(this, owner, kind);
    const ownerIdx = this.cars.indexOf(owner);
    if (kind === "barrier") {
      this.spawnBarrier(p, ownerIdx);
    } else {
      this.hazards.spawn({ kind, owner: ownerIdx, x: p.x, y: p.y, z: p.z, yaw: p.yaw });
    }
    this.netEvents.push({ type: "deploy", tick: this.tickCount, car: ownerIdx, k: kind });
    this.deployFx(kind, p.x, p.y, p.z, owner);
  }
  /**
   * GameContext.dropSmoke: the Smoke item dropped a burst (`puff` false: radius burstRadiusM, burstTtlS) or a trail puff
   * behind `owner`. Spawns the volume and plays the cloud. ONLINE: the snapshot's `smoke` list carries the volume (a replica mirrors
   * it, `syncReplica`) and a burst sends a `smoke` NetEvent for the particles and the hiss. A client's own press shows the cloud
   * at once (`notePredictedPress` -> `predictSmoke`); the server's volume then takes it over.
   */
  dropSmoke(owner: Car, puff: boolean): void {
    const S = TUNING.weapons.smoke;
    const sp = this.smokeSpot(owner, puff);
    this.spawnSmoke(
      this.cars.indexOf(owner),
      sp.x,
      sp.y,
      sp.z,
      owner.velocity.x * S.carVelShare,
      owner.velocity.z * S.carVelShare,
      puff,
    );
  }

  /** Where a burst / puff of `owner`'s Smoke starts (behind the rear mount, on the ground); a reused vector. */
  private smokeSpot(owner: Car, puff: boolean): Vector3 {
    const S = TUNING.weapons.smoke;
    const m = owner.mountWorld("rear", this.smokeScratch);
    const yaw = owner.heading;
    const back = puff ? S.dropBackM * 0.5 : S.dropBackM;
    const x = m.x - Math.sin(yaw) * back;
    const z = m.z - Math.cos(yaw) * back;
    const y = this.track.heightAt(x, z, owner.position.y - owner.rideHeight) + S.dropUpM;
    return this.smokeScratch.set(x, y, z);
  }
  private readonly smokeScratch = new Vector3();
  /** Replica: the own press's burst that flew before the server's volume came (see `predictSmoke`, `syncSmokeList`). */
  private predSmoke: { key: number; id: number; vol: SmokeVolume }[] = [];
  /** Replica: the newest snapshot tick whose tether / smoke lists were applied. */
  private listsTick = -1;
  /** Replica: a tether on a predicted car appeared or ended since the last reconciliation: it must replay from the server state. */
  private tetherReplay = false;
  private readonly watchTmp: number[] = [];
  private readonly tiedTmp: number[] = [];

  /** Debug / netsim: the ids (the snapshot's `chains` ids) of the chains lying on the road now. */
  lyingChainIds(): number[] {
    const out: number[] = [];
    for (const w of this.weapons) if (w instanceof LyingChain && !w.done) out.push(this.weaponIds.get(w) ?? 0);
    return out;
  }

  /** Debug `smokeAt`: a burst of radius `r` (default the item's) at ground (x, z), nobody's. Returns the live volume count. */
  smokeAtPoint(x: number, z: number, r: number | null): number {
    const y = this.track.heightAt(x, z, 0) + TUNING.weapons.smoke.dropUpM;
    this.spawnSmoke(-1, x, y, z, 0, 0, false, r ?? undefined);
    return this.concealment.count;
  }

  /** Spawns one cloud volume and its look and sound (the visuals are no-ops headless). */
  private spawnSmoke(
    owner: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    puff: boolean,
    radius?: number,
  ): void {
    const S = TUNING.weapons.smoke;
    const r = radius ?? (puff ? S.puffRadiusM : S.burstRadiusM);
    this.concealment.spawn(owner, x, y, z, vx, vz, r, puff ? S.puffTtlS : S.burstTtlS, puff);
    if (!puff) {
      this.netEvents.push({
        type: "smoke",
        tick: this.tickCount,
        car: owner,
        at: [round(x, 2), round(y, 2), round(z, 2)],
        r: round(r, 2),
      });
      this.particles?.smokeBurst(this.smokeScratch.set(x, y - 0.4, z), r);
      this.audio?.smokeDrop(this.smokeScratch, owner >= 0 ? (this.cars[owner] ?? null) : null);
    }
  }

  /**
   * Online client, a predicted press of the own Smoke (GameContext.notePredictedPress): the burst's volume, particles and hiss
   * appear at once, as a volume with a negative id. The server's volume of the same burst (a snapshot's `smoke` list, the `smoke`
   * event of the own car is swallowed) takes it over in `syncSmokeList`; one nothing took over (no fuel, a wreck) is dropped there.
   */
  private predictSmoke(car: Car, key: number): void {
    const S = TUNING.weapons.smoke;
    const sp = this.smokeSpot(car, false);
    const vol = this.concealment.spawn(
      this.cars.indexOf(car),
      sp.x,
      sp.y,
      sp.z,
      car.velocity.x * S.carVelShare,
      car.velocity.z * S.carVelShare,
      S.burstRadiusM,
      S.burstTtlS,
      false,
    );
    const id = this.concealment.markPredicted(vol);
    this.predSmoke.push({ key, id, vol });
    this.particles?.smokeBurst(this.tmpPos0.set(sp.x, sp.y - 0.4, sp.z), S.burstRadiusM);
    this.audio?.smokeDrop(this.tmpPos0, car);
  }

  /**
   * Online client: the snapshot's smoke list into the concealment pool, and the predicted bursts of the own car resolved against
   * it: a server volume of the own car (a burst, age = the ticks since the predicted key) is the one the press made, so the
   * predicted volume takes its id and state (no second cloud); a predicted burst the snapshot (at `key + SMOKE_GRACE_TICKS`) still
   * does not know fizzles.
   */
  private syncSmokeList(snap: NetSnapshot): void {
    const list = decodeSmoke(snap.smoke);
    const taken = new Set<number>();
    const own = this.replica?.myIndex ?? -1;
    for (let i = this.predSmoke.length - 1; i >= 0; i--) {
      const p = this.predSmoke[i]!;
      if (!this.concealment.predictedLive(p.vol, p.id)) {
        this.predSmoke.splice(i, 1);
        continue;
      }
      const want = (snap.tick - p.key) / TICK_RATE;
      let best: (typeof list)[number] | null = null;
      for (const s of list) {
        if (
          s.puff ||
          s.owner !== own ||
          taken.has(s.id) ||
          this.concealment.list.some((v) => v.active && v.id === s.id)
        )
          continue;
        if (Math.abs(s.age - want) > SMOKE_MATCH_S) continue;
        if (!best || Math.abs(s.age - want) < Math.abs(best.age - want)) best = s;
      }
      if (best) {
        taken.add(best.id);
        this.concealment.adopt(p.vol, best);
        this.predSmoke.splice(i, 1);
      } else if (snap.tick > p.key + SMOKE_GRACE_TICKS) {
        p.vol.active = false;
        this.concealment.count--;
        this.predSmoke.splice(i, 1);
      }
    }
    this.concealment.syncReplica(list, taken);
  }
  breakIce(at: Vector3, kind: IceBlastKind, owner: number): void {
    const holes = this.iceHoles;
    if (!holes) return;
    const H = TUNING.ice.holes;
    if (at.y - this.track.heightAt(at.x, at.z, at.y) > H.surfaceReach || !isIce(this.track, at.x, at.z)) return;
    const hole = holes.spawn(at.x, at.z, kind, owner, this.tickCount);
    if (hole.r0 > 0) {
      this.hazards.removeInDisc(hole.x, hole.z, hole.r0);
      this.iceOpening.push(hole);
    }
    const y = this.track.heightAt(at.x, at.z, at.y);
    this.netEvents.push({
      type: "iceCrack",
      tick: this.tickCount,
      id: hole.id,
      at: [round(at.x, 2), round(y, 2), round(at.z, 2)],
      r: hole.r0,
    });
    this.iceCrackFx(hole.x, y, hole.z, hole.r0);
  }
  /** The crack of a new hole (presentation; also played on replicas from the `iceCrack` event). */
  private iceCrackFx(x: number, y: number, z: number, r: number): void {
    if (r > 0) this.audio?.onIceEvent("crack", x, y, z);
  }
  /** A hole opened: water, spray and mist (presentation; replicas play it from the `iceOpen` event). */
  private iceOpenFx(h: IceHole): void {
    const y = this.track.heightAt(h.x, h.z);
    this.audio?.onIceEvent("open", h.x, y, h.z);
    this.iceFx?.openBurst(h.x, y, h.z, h.r0);
  }
  /** A car went under the ice (presentation; replicas play it from the `sunk` event). */
  private sunkFx(car: Car): void {
    if (this.replica) car.iceState = "sunk"; // the replica's camera and water look follow it (the sim sets it itself)
    const p = car.position;
    const y = this.track.heightAt(p.x, p.z, p.y);
    this.audio?.onIceEvent("sunk", p.x, y, p.z, car === this.viewCar);
    if (car !== this.viewCar) this.audio?.onIceEvent("splash", p.x, y, p.z);
    this.iceFx?.splash(p.x, y, p.z);
  }
  /** "refreeze" once per hole when it starts to freeze: scans the phases (offline: after each tick; replica: per snapshot). */
  private scanIcePhases(tick: number): void {
    const holes = this.iceHoles;
    if (!holes) return;
    for (const h of holes.list) {
      if (h.r0 <= 0) continue;
      const ph = holePhase(h, tick);
      const was = this.icePhases.get(h.id);
      if (was === ph) continue;
      this.icePhases.set(h.id, ph);
      if (ph === "freezing" && was !== undefined)
        this.audio?.onIceEvent("refreeze", h.x, this.track.heightAt(h.x, h.z), h.z);
    }
    if (this.icePhases.size > 64) {
      const ids = new Set(holes.list.map((h) => h.id));
      for (const id of this.icePhases.keys()) if (!ids.has(id)) this.icePhases.delete(id);
    }
  }
  /** Ice after the physics step: the `iceOpen` events, sunk cars (events, kill credit), sinking props, the hole list's upkeep. */
  private stepIce(): void {
    const holes = this.iceHoles;
    if (!holes) return;
    const tick = this.tickCount;
    const H = TUNING.ice.holes;
    if (this.iceOpening.length > 0) {
      let w = 0;
      for (const h of this.iceOpening) {
        if (holeAge(h, tick) >= H.crackS) {
          if (holeLive(h, tick)) {
            this.netEvents.push({ type: "iceOpen", tick, id: h.id });
            this.iceOpenFx(h);
          }
        } else this.iceOpening[w++] = h;
      }
      this.iceOpening.length = w;
    }
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i]!;
      if (car.justRim) {
        car.justRim = false;
        this.netEvents.push({ type: "iceRim", tick, car: i });
        this.audio?.onIceEvent("rim", car.position.x, car.position.y, car.position.z, car === this.viewCar);
      }
      if (!car.justSunk) continue;
      car.justSunk = false;
      if (car.sunkBy >= 0 && car.sunkBy !== i) this.iceKills[car.sunkBy] = (this.iceKills[car.sunkBy] ?? 0) + 1;
      this.netEvents.push({ type: "sunk", tick, car: i, by: car.sunkBy });
      this.sunkFx(car);
    }
    for (const b of this.barriers) if (!b.sinking && holes.inOpenHole(b.position.x, b.position.z, tick)) b.sink();
    holes.prune(tick);
    this.scanIcePhases(tick);
  }
  /** Puts a barrier block on the road at `pose` (the drop path of a Barrier item; scenarios place them with owner -1). */
  spawnBarrier(pose: { x: number; y: number; z: number; yaw: number }, owner = -1): Barrier {
    const mesh = this.headless ? undefined : buildBarrierMesh;
    const b = new Barrier(this.scene, this.track, this.hazards.allocId(), owner, pose, mesh);
    this.barriers.push(b);
    while (this.barriers.length > TUNING.weapons.barrier.cap) this.barriers.shift()!.dispose();
    return b;
  }
  /** The puff where a deployable lands (presentation; also played on replicas from the `deploy` event). */
  private deployFx(kind: DeployKind, x: number, y: number, z: number, owner: Car | null = null): void {
    this.audio?.deploy(owner, kind, { x, y, z });
    const tint: [number, number, number] =
      kind === "oil" ? [0.05, 0.05, 0.06] : kind === "mine" ? [0.35, 0.33, 0.25] : [0.5, 0.46, 0.4];
    this.particles?.deployPuff(new Vector3(x, y, z), tint);
  }
  /** Turns the bumper shield events of this tick into net events and effects (flash, debris). */
  private drainShields(): void {
    for (const car of this.cars) {
      if (car.shieldEvents.length === 0) continue;
      car.drainShieldEvents(this.shieldTmp);
      const idx = this.cars.indexOf(car);
      for (const e of this.shieldTmp) {
        if (idx === 0) this.tut?.onShieldHit();
        this.netEvents.push({
          type: e.kind === "break" ? "shieldBreak" : "shieldHit",
          tick: this.tickCount,
          car: idx,
          slot: e.slot,
        });
        this.shieldFx(car, e.slot, e.kind === "break");
      }
    }
  }
  /** Feeds this tick's health losses (and new wrecks) into the damage ledger, then hands each to the presentation hook. */
  private drainDamage(): void {
    this.drainPass();
    if (this.wreckBlasts.length === 0) return;
    // v22 WP4: the wrecks of this tick explode; a second pass books the blasts' damage this tick (events and health drop stay
    // in the same tick). A wreck the blasts cause is queued by that pass and explodes on the next tick, not recursively.
    const due = this.wreckBlasts.splice(0);
    for (const w of due) this.wreckBlast(w.car, w.source, w.item);
    this.drainPass();
  }
  private drainPass(): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i]!;
      car.drainDamageEvents(this.damageTmp);
      let koSource = -1;
      let koItem: ItemId | undefined;
      for (const e of this.damageTmp) {
        if (e.wrecked) {
          koSource = e.source === i ? -1 : e.source; // the world and a car's own doing credit nobody
          koItem = e.item;
          // the event can come a tick before the car counts as wrecked (CarHealth.checkWreck): kept until the wreck
          const w = (this.wreckingEv[i] ??= { ...e });
          Object.assign(w, e);
          this.wreckingHeld[i] = true;
        }
        this.ledger.record(i, e);
        this.onDamageEvent?.(i, e);
        this.recorder?.noteHit(car.position.x, car.position.y, car.position.z, e.lost, i, e.source);
        if (this.tut) this.tutorialDamage(i, e);
        // headless = the authoritative server / sim: the `dmg` net event (the server filters it per slot, server/dmgEvents.ts)
        if (this.headless) {
          this.netEvents.push({
            type: "dmg",
            tick: this.tickCount,
            car: i,
            src: e.source,
            hp: e.lost,
            ab: e.absorbed,
            k: dmgKindCode(e.kind),
            ...(e.wrecked ? { w: 1 as const } : {}),
            ...(e.item ? { i: ITEM_IDS.indexOf(e.item) } : {}),
            ...(e.immune ? { im: 1 as const } : {}),
          });
        } else {
          this.showDamageNumber(i, e.source, e.lost, e.absorbed, e.kind, e.wrecked, e.immune === true);
        }
      }
      const wrecked = car.wrecked;
      if (wrecked && !this.wreckSeen[i]) {
        this.ledger.noteWreck(i);
        // v22 WP4: the wreck explodes, only where the sim is authoritative (offline, the server; not a replica, not a prediction)
        if (!this.replica && !this.predictingNow && car.wreckCause === null) {
          this.wreckBlasts.push({ car, source: koSource, item: koItem });
        }
        // the kill feed: decided once per wreck where the sim is authoritative (offline, the server: a `kill` event to all).
        // `onWreckResolved` fires here too, so a replica (an online client) never fires it and the replay recorder learns of no
        // wreck online: the online kill cam (v38 WP4) taps the replica's own wreck events instead.
        if (!this.replica && !this.predictingNow) {
          const kill = resolveKill(i, this.wreckingHeld[i] ? this.wreckingEv[i]! : null, {
            wreckCause: car.wreckCause,
            sunkBy: car.sunkBy,
            worldCause: this.worldKillCause[i] ?? null,
          });
          this.emitKill(kill);
          this.applyTakedown(kill);
          // the item comes from the held wrecking event when that came a tick earlier (koItem only knows this tick's)
          this.fireWreckResolved(
            kill,
            resolvedWreckItem(this.wreckingHeld[i] ? this.wreckingEv[i] : undefined, koItem),
          );
        }
        this.wreckingHeld[i] = false;
        this.worldKillCause[i] = null;
      } else if (!wrecked && this.wreckSeen[i]) {
        this.wreckingHeld[i] = false; // respawned
        this.worldKillCause[i] = null;
      }
      this.wreckSeen[i] = wrecked;
    }
  }
  /**
   * Takedown (CarPerk.takedownHp): the car credited with a wreck repairs that many HP (the kill feed's credit rule, once per
   * wreck, where the sim is authoritative: the health replicates). A wrecked killer gets nothing.
   */
  private applyTakedown(k: KillEvent): void {
    const killer = k.killer >= 0 ? this.cars[k.killer] : undefined;
    const hp = killer?.spec.perk.takedownHp ?? 0;
    if (!killer || hp <= 0 || killer === this.cars[k.victim] || killer.wrecked) return;
    killer.healBy(hp);
    if (killer === this.ownCar) this.hud?.takedownFlash(hp);
  }
  private wreckBlasts: { car: Car; source: number; item: ItemId | undefined }[] = [];
  private readonly wreckListeners = new Set<(e: ResolvedWreck) => void>();
  /**
   * Called once per resolved wreck, in drainPass right after resolveKill (sim side, deterministic: offline and the server, not
   * a replica). Listeners observe: the kill cam only records presentation, the arena's rules act on the sim side.
   * Returns the unsubscribe function.
   */
  onWreckResolved(listener: (e: ResolvedWreck) => void): () => void {
    this.wreckListeners.add(listener);
    return () => this.wreckListeners.delete(listener);
  }
  private fireWreckResolved(kill: KillEvent, item: ItemId | undefined): void {
    if (this.wreckListeners.size === 0) return;
    const e: ResolvedWreck = { tick: this.tickCount, victim: kill.victim, killer: kill.killer, cause: kill.cause };
    if (item) e.item = item;
    for (const l of this.wreckListeners) {
      try {
        l(e);
      } catch (err) {
        // a listener must never abort drainPass: that would break the sim or the server's tick
        devLog("onWreckResolved listener threw", err);
      }
    }
  }
  /** One wreck for the kill feed: the `kill` net event on the server, a feed line in the browser. */
  private emitKill(k: KillEvent): void {
    this.kills.push(k);
    if (this.headless) {
      this.netEvents.push({
        type: "kill",
        tick: this.tickCount,
        car: k.victim,
        by: k.killer,
        c: killCauseCode(k.cause),
      });
      return;
    }
    if (this.tut) return; // the tutorial wrecks parked targets on purpose: no feed
    this.killModel.push(k, this.localRacer());
  }
  /** Per frame (browser): ages the feed and draws it under the lap / position block. */
  private killFeedFrame(dt: number): void {
    const m = this.killModel;
    if (m.lines.length === 0 && !this.killFeedView) return;
    if (!this.paused) m.update(dt);
    this.killFeedView ??= new KillFeed();
    if (this.cssColors.length !== this.carColors.length)
      this.cssColors = this.carColors.map((c) => c.toGammaSpace().toHexString());
    this.killFeedView.render(
      m.lines,
      (l) => m.alpha(l),
      this.killNames,
      this.hud?.topRightRect() ?? null,
      !!this.hud && !this.tut,
    );
  }
  private readonly killNames = {
    name: (car: number): string =>
      car < 0 ? "" : car < this.specs.length ? this.specs[car]!.name : driverName(car - this.specs.length),
    color: (car: number): string => this.cssColors[car] ?? "#eef3fb",
  };
  private readonly wreckAt = new Vector3();
  private readonly wreckDir = new Vector3();
  /** The wreck blast of a car that just wrecked (TUNING.damage.wreckBlast): a shove and splash HP on the cars around it, credited to the KO's source. */
  private wreckBlast(car: Car, source: number, item: ItemId | undefined): void {
    const W = TUNING.damage.wreckBlast;
    const at = this.wreckAt.copyFrom(car.position);
    at.y += 0.5;
    this.recorder?.note("blast", at.x, at.y, at.z, 1, this.cars.indexOf(car), source);
    const dir = this.wreckDir.copyFrom(car.velocity);
    if (dir.lengthSquared() < 1e-4) dir.copyFrom(car.forward);
    detonate(this, car, at, dir, null, {
      impulse: W.impulse,
      radius: W.radius,
      splashFactor: W.splashFactor,
      upFraction: W.upFraction,
      hit: { hp: W.hp, partGain: TUNING.damage.parts.hitGain * 0.5, kind: "missile" },
      splashHp: 1,
      fxScale: W.fxScale,
      source,
      item,
    });
  }
  /** The racer the local input drives (offline: the "local" spec; online: this client's racer), -1 when none. */
  private localRacer(): number {
    return this.replica ? this.replica.myIndex : this.specs.findIndex((sp) => sp.control === "local");
  }
  /** Floating damage numbers (offline from the drain, online from `dmg` events): dealt = my weapon on another car, taken = my car lost HP. */
  private showDamageNumber(
    target: number,
    src: number,
    lost: number,
    absorbed: number,
    kind: NetDmgKind,
    wrecked: boolean,
    immune = false,
  ): void {
    if (target === this.localRacer()) this.rumbleFeed.damage(lost, absorbed, kind, wrecked, immune);
    const hud = this.hud;
    if (!hud) return;
    const local = this.localRacer();
    if (local < 0) return;
    const car = this.cars[target];
    if (!car) return;
    if (target === local) hud.damageNumber({ side: "taken", target: car, lost, absorbed, kind, wrecked, immune });
    else if (src === local) hud.damageNumber({ side: "dealt", target: car, lost, absorbed, kind, wrecked, immune });
  }
  /** Live damage board numbers of `racer` (rounded dealt, wrecks): the ledger offline, the server's `stats` online. */
  liveDamage(racer: number): { dealt: number; wrecks: number } {
    if (this.replica) return this.replica.liveDamage?.(racer) ?? { dealt: 0, wrecks: 0 };
    const s = this.ledger.stats(racer);
    return { dealt: Math.round(s.dealt), wrecks: s.wrecks };
  }
  /** Who hurt whom this race (the authoritative session only: replicas never fill it). */
  get damage(): DamageLedger {
    return this.ledger;
  }
  /**
   * The standings right now (the racers only, no parked dummies) as the Tab scoreboard shows them: the same code as the
   * results, so it works on a replica too (the replicated race states carry the lap times and finish times).
   * `order` = the racer index of each row.
   */
  liveStandings(): { standings: Standing[]; order: number[] } {
    // a pure spectator (online, no own racer) has no "you" row
    const { standings, order } = this.buildStandings(this.pureSpectator ? null : (this.ownCar ?? this.racers[0]!));
    const n = this.specs.length;
    const keep: number[] = [];
    order.forEach((car, row) => {
      if (car < n) keep.push(row);
    });
    return {
      standings: keep.map((row, i) => ({ ...standings[row]!, position: i + 1 })),
      order: keep.map((row) => order[row]!),
    };
  }
  /** The server-measured latency code of `racer` (ms >= 0, -1 bot, -2 left, -3 unknown); null offline (no ping column). */
  liveLatency(racer: number): number | null {
    return this.replica?.liveLatency ? this.replica.liveLatency(racer) : null;
  }
  private overviewFit: OverviewFit | null = null;
  private readonly overviewDots: OverviewDot[] = [];
  /** The Tab scoreboard's full-map overview on grand maps (null elsewhere): the lap line and a dot per racer. */
  scoreboardOverview(): OverviewFrame | null {
    if (!isGrand(this.map)) return null;
    if (!this.overviewFit) {
      const wp = this.track.waypoints;
      const xs = new Float64Array(wp.length);
      const zs = new Float64Array(wp.length);
      for (let i = 0; i < wp.length; i++) {
        xs[i] = wp[i]!.x;
        zs[i] = wp[i]!.z;
      }
      this.overviewFit = fitOverview(xs, zs);
    }
    if (this.cssColors.length !== this.carColors.length)
      this.cssColors = this.carColors.map((c) => c.toGammaSpace().toHexString());
    const you = this.localRacer();
    this.overviewDots.length = this.cars.length;
    for (let i = 0; i < this.cars.length; i++) {
      const p = overviewPoint(this.overviewFit, this.cars[i]!.position.x, this.cars[i]!.position.z);
      const d = (this.overviewDots[i] ??= { x: 0, y: 0, color: "", you: false });
      d.x = p.x;
      d.y = p.y;
      d.color = this.cssColors[i] ?? "#fff";
      d.you = i === you;
    }
    return { fit: this.overviewFit, dots: this.overviewDots };
  }
  /** The Tab scoreboard's rows right now (browser overlay; ui/hud/scoreboardModel.ts). */
  scoreboardRows(): ScoreboardRow[] {
    const { standings, order } = this.liveStandings();
    const online = !!this.replica?.liveLatency;
    if (this.cssColors.length !== this.carColors.length)
      this.cssColors = this.carColors.map((c) => c.toGammaSpace().toHexString());
    return buildScoreboardRows({
      standings,
      order,
      totalLaps: this.totalLaps,
      damage: (r) => this.liveDamage(r),
      latency: online ? (r) => this.liveLatency(r) ?? -3 : null,
      youRacer: this.localRacer(),
      viewRacer: this.viewCar ? this.cars.indexOf(this.viewCar) : -1,
      colors: this.cssColors,
      wrecked: (r) => this.cars[r]?.wrecked ?? false,
      ...(this.arena ? { arena: this.arenaBoardSource(this.arena) } : {}),
    });
  }
  /** The arena numbers the Tab scoreboard shows (lives, deaths, arena rank). */
  private arenaBoardSource(m: ArenaMatch): NonNullable<Parameters<typeof buildScoreboardRows>[0]["arena"]> {
    const mode = m.rules.mode;
    const hud = (r: number) => m.hud(r, this.matchTick(), (i) => this.arenaHealth(i));
    return {
      mode,
      maxLives: mode === "lastStanding" ? m.options.lives : 0,
      of: (r) => {
        const h = hud(r);
        return { lives: h.lives, deaths: h.deaths, rank: h.rank, out: m.rules.isOut(r) };
      },
    };
  }
  private cssColors: string[] = [];
  /** The scoreboard is open: the nametags and damage numbers hide under it. */
  setScoreboardOpen(open: boolean): void {
    this.hud?.setScoreboardOpen(open);
  }
  /** The flash on a hit shield, or the debris burst when it breaks / falls off (presentation; also played on replicas from the events). */
  private shieldFx(car: Car, slot: "front" | "rear", broke: boolean): void {
    car.flashShield(slot);
    this.audio?.shield(car, slot, broke);
    if (!broke || !this.particles) return;
    const dir = slot === "front" ? 1 : -1;
    const out = new Vector3(car.forward.x * dir, 0, car.forward.z * dir);
    if (out.lengthSquared() < 1e-6) out.set(0, 0, dir);
    out.normalize();
    this.particles.shieldBurst(car.mountWorld(slot, new Vector3()), out);
  }
  /** The flare burst behind a car (presentation; also played on replicas from the event). */
  private flareBurstAt(car: Car): void {
    const back = new Vector3(-car.forward.x, 0, -car.forward.z);
    if (back.lengthSquared() < 1e-6) back.set(0, 0, -1);
    back.normalize();
    const at = car.position.add(back.scale(car.spec.length * 0.5 + 0.3));
    at.y += 0.5;
    this.particles?.flareBurst(at, back);
    this.audio?.flare(car);
  }
  /** WP5: the black smoke and debris counts follow the preset: halved on low and on touch devices (overdraw, fill rate). */
  private syncBlastQuality(g: GraphicsConfig): void {
    const q = g.preset === "low" || sharedTouchControls() ? 0.5 : 1;
    this.particles?.setQuality(q);
    this.debris?.setQuality(q);
  }
  /** Camera shake by the distance of an explosion to the view car (`scale`: the weapon's blast size). */
  private shakeFor(at: Vector3, scale = 1, direct = false): void {
    const view = this.viewCar;
    if (!view || !this.chase) return;
    const dp = Vector3.Distance(view.position, at);
    if (direct || dp < 2) {
      this.chase.shake(1); // a direct hit on the view car, or its own wreck (the blast sits on it): full shake
      return;
    }
    // v27 WP5: a steeper falloff to nothing at 60 m (the Skyhammer: ~100 m), and the big blasts shake harder than the Seeker (1.2)
    const k = Math.max(0, 1 - dp / (EXPLOSION_SHAKE_RANGE_M * Math.max(1, scale / 1.5)));
    this.chase.shake(Math.min(1, Math.pow(k, 1.4) * 1.1 * Math.min(1.5, Math.max(0.25, scale))));
  }
  /**
   * Points the view (camera subject) at racer `racer`, or back at the own car with null (spectating; debug
   * `__game.setViewCar`). Presentation only: the sim, the results and the own car's input never read the view car.
   * In the browser it re-targets and snaps the chase camera (again on the next frame, at the render pose), moves the
   * reflection probe, re-points the audio listener / view engine voice and the HUD (subject readouts, nametags, minimap
   * centre); the night headlights, tunnel lights and post effects read `viewCar` every frame. Nothing is created or
   * compiled: every car's probe stand-ins exist and are warmed at load. Headless it only sets `viewCar`.
   * False (nothing changes) for an index that is not a racer or a disposed session.
   */
  setViewCar(racer: number | null): boolean {
    if (this.disposed) return false;
    // null = back to the own car; a pure spectator has none: the view stays where it is
    if (racer === null && this.pureSpectator) return false;
    const car = racer === null ? this.ownCar : (this.racers[racer] ?? null);
    if (racer !== null && !car) return false;
    if (car === this.viewCar) return true;
    this.viewCar = car;
    if (this.headless || !car) return true;
    if (this.chase) {
      this.chase.target = car;
      this.chase.snap();
      this.viewSnapPending = true;
    }
    this.missedWatch.reset();
    this.gates?.skipPop();
    this.carProbe?.setView(car);
    this.audio?.setViewCar(car);
    this.hud?.setViewCar(this.cars.indexOf(car));
    this.partDebris?.noteViewChange();
    return true;
  }

  // ------------------------------------------------------------------ spectating (v19 WP3)

  /** Spectator mode is on: the own racer is done and the view follows another car (or the own car again once nobody is
   *  left). Own-only HUD parts hide, the client sends neutral input, Look back is ignored. */
  get spectating(): boolean {
    return this.spectator.active || this.pureSpectator;
  }
  /** The racer being spectated (null: not spectating, or back on the own car because nobody is left). */
  get spectateTarget(): number | null {
    return this.spectator.active ? this.spectator.target : null;
  }

  /**
   * Spectator mode control. `"auto"`: starts by itself once the own racer has a finish time or is retired and somebody
   * is still racing (the default online). `true`: auto, and starts now if anybody other than the own car is racing, even
   * while the own car still races (debug / sandbox: an offline race ends when the player finishes). `false`: off and back
   * to the own car, and stays off until `"auto"` / `true` (the default offline). Returns whether spectator mode is on.
   */
  setSpectate(on: boolean | "auto"): boolean {
    if (this.disposed) return false;
    if (on === false) {
      if (this.pureSpectator) return this.spectating; // nothing else to watch: always on
      this.spectateMode = "off";
      this.stopSpectating();
      return false;
    }
    this.spectateMode = "auto";
    if (on === true && !this.spectator.active && this.clock.phase !== "finished" && !this.result) {
      if (this.spectator.start(this.spectateRacers(), this.spectateOwn())) this.spectateSwitched();
    }
    return this.spectator.active;
  }

  /** Watches the next (1) or previous (-1) car still racing, by race position. False when not spectating, inside the
   *  switch cooldown (TUNING.hud.spectate.cooldownS) or when there is no other car. */
  spectateCycle(dir: 1 | -1): boolean {
    if (this.disposed || !this.spectator.active) return false;
    if (!this.spectator.cycle(dir, this.spectateRacers(), this.spectateOwn())) return false;
    this.spectateSwitched();
    return true;
  }

  /**
   * Once per frame (frame() calls it; a headless test calls it after advancing): in "auto" starts spectator mode once
   * the own racer is done, moves off a car that finished / retired / left (after the hold), and ends it when the race is
   * over (the finish banner and the result are the own car's).
   */
  updateSpectate(dt: number): void {
    if (this.disposed) return;
    if (this.pureSpectator) {
      // no own racer: always watching; starts at once (the leader), holds the last car once nobody is left, and keeps
      // that view to the end (there is no own car to return to)
      if (this.clock.phase === "finished" || this.result) return;
      const racers = this.spectateRacers();
      if (!this.spectator.active) {
        if (this.spectator.start(racers, -1)) this.spectateSwitched();
      } else if (this.spectator.step(dt, racers, -1)) this.spectateSwitched();
      return;
    }
    if (this.clock.phase === "finished" || this.result) {
      this.stopSpectating();
      return;
    }
    const sp = this.spectator;
    const racers = this.spectateRacers();
    const own = this.spectateOwn();
    if (sp.step(dt, racers, own)) this.spectateSwitched();
    else if (
      !sp.active &&
      this.spectateMode === "auto" &&
      this.clock.phase === "racing" &&
      shouldSpectate(racers, own) &&
      this.ownFinishShown(own)
    ) {
      if (sp.start(racers, own)) this.spectateSwitched();
    }
  }

  /** Whether spectating may start by itself: at once for a retired racer; after a finish only once the FINISH banner
   *  (own place and time, hudState `ownFinish`) has been up for TUNING.hud.spectate.finishHoldS. */
  private ownFinishShown(own: number): boolean {
    const car = this.racers[own];
    const t = car ? this.raceManager.finishTime(car) : null;
    return t === null || this.clock.raceTime - t >= TUNING.hud.spectate.finishHoldS;
  }

  /** The cars still racing other than the own one, by position (as of the last spectate update; empty when off). */
  spectateCandidates(): readonly number[] {
    return this.spectator.active ? this.spectator.candidates : [];
  }

  // ------------------------------------------------------------------ idle warning (v19 WP3 step 4, online client)

  /** Online client: the input this client sampled for input tick `tick` (App's NetClient input source calls it for
   *  every tick it sends, the pause overlay's neutral input included). A no-op without the idle warning. */
  noteNetInput(tick: number, input: Readonly<InputState>): void {
    this.idleEst?.sent(tick, input);
  }

  /**
   * Online client, once per frame (frame() calls it; a headless test calls it after advancing): steps the estimate
   * through the new snapshots and projects it to now (the later of the server's current tick and the newest input tick
   * sent), so the countdown keeps running from the wall clock while no snapshot or frame arrives.
   */
  updateIdleWarning(): void {
    const est = this.idleEst;
    const src = this.replica;
    if (!est || !src || this.disposed) return;
    est.ingest(src.snapshots(), src.myIndex);
    const now = Math.max(Math.floor(src.serverTick()), est.lastSentTick);
    this.idleWarn = this.spectating ? null : est.warning(now);
  }

  /** The idle warning to show now ("DRIVE / PASS A CHECKPOINT OR YOU WILL BE RETIRED IN n"), or null. Online only. */
  get idleWarning(): IdleWarning | null {
    return this.idleWarn;
  }

  /** Online: the server retired the own racer before it finished ("RETIRED: NO INPUT" / "RETIRED: NO PROGRESS", the
   *  reason from the client's own estimate; plain "RETIRED" without one), else null. */
  get ownRetiredNote(): string | null {
    const est = this.idleEst;
    if (!est || !this.replica) return null;
    const own = this.replica.myIndex;
    const car = this.racers[own];
    if (!car || !this.netRetired[own] || this.raceManager.finishTime(car) !== null) return null;
    return retiredNote(est.done === "retired" ? est.retiredFor : null);
  }

  /** Debug / tests: the estimate's state (null without the idle warning). */
  idleEstimateState(): { idleFor: number; stalledFor: number; done: string | null; retiredFor: string | null } | null {
    const e = this.idleEst;
    return e
      ? { idleFor: e.tracker.idleFor, stalledFor: e.tracker.stalledFor, done: e.done, retiredFor: e.retiredFor }
      : null;
  }

  /** A racer retired or left: offline its slot's flag, online the last processed snapshot's. */
  racerRetired(racer: number): boolean {
    return this.replica ? !!this.netRetired[racer] : !!this.controls[racer]?.retired;
  }

  /** The own racer's index for spectating: the own car (local / replica racer), else the view racer option, else 0
   *  (headless, where the result is also built for racer 0). */
  private spectateOwn(): number {
    if (this.pureSpectator) return -1;
    if (this.ownCar) return this.racers.indexOf(this.ownCar);
    const local = this.localRacer();
    return local >= 0 ? local : (this.viewRacer ?? 0);
  }

  /** The standings spectating reads (a reused buffer). */
  private spectateRacers(): readonly SpectateRacer[] {
    const rm = this.raceManager;
    const buf = this.spectateBuf;
    const n = this.racers.length;
    for (let i = 0; i < n; i++) {
      const car = this.racers[i]!;
      const r = (buf[i] ??= { position: 0, finished: false, retired: false });
      r.position = rm.position(car);
      r.finished = rm.finishTime(car) !== null;
      r.retired = this.racerRetired(i);
      r.eliminated = this.arena?.rules.isOut(i) ?? false;
    }
    buf.length = n;
    return buf;
  }

  private stopSpectating(): void {
    if (!this.spectator.active) return;
    this.spectator.stop();
    this.setViewCar(null);
  }

  /** The spectated racer changed: point the view at it (null: the own car) and play the switch cue. */
  private spectateSwitched(): void {
    this.setViewCar(this.spectator.target);
    this.audio?.spectateSwitch();
  }

  racePosition(car: Car): number {
    return this.raceManager.position(car);
  }

  /** Seconds left of the Skyhammer supply cooldown (GameContext.skyhammerLockS): after a launch no box gives one. */
  skyhammerLockS = 0;

  skyhammerLaunched(): void {
    this.skyhammerLockS = TUNING.weapons.skyhammer.rollCooldownS;
  }

  racerActive(car: Car): boolean {
    if (car.role !== "racer") return false;
    if (this.arena?.rules.isOut(this.racers.indexOf(car))) return false;
    if (this.raceManager.finished(car)) return false;
    const i = this.racers.indexOf(car);
    return i < 0 || !this.racerRetired(i);
  }

  // ------------------------------------------------------------------ sim

  /** Online client: the local player's Look back state (the offline sim reads it from the view car's input). */
  setLookBack(on: boolean): void {
    this.lookBackHeld = on;
  }

  /** One fixed step. */
  private tick(): void {
    if (this.frozen) {
      this.frozenStep();
      return;
    }
    const dt = TUNING.sim.fixedDt;
    for (const car of this.cars) car.restorePhysicsPose(); // no-op unless something rendered in between

    // 1. input (per racer; the countdown holds every car)
    if (this.traffic) {
      const t0 = this.botTimer?.() ?? 0;
      const rm = this.raceManager;
      this.traffic.capture(this.cars, this.racers.length, this.track, (c) => rm.progress(c));
      this.captureWorld(this.traffic);
      if (this.botTimer) this.botMsTotal += this.botTimer() - t0;
    }
    const phase = this.clock.phase;
    const controls = this.controls;
    const inputs = this.lastInputs; // reused every tick (exposed read-only as appliedInputs)
    const engineThrottle = this.engineThrottleBuf;
    inputs.length = controls.length;
    engineThrottle.length = controls.length;
    for (let i = 0; i < controls.length; i++) inputs[i] = this.racerInput(controls[i]!, i);
    if (this.idleRetire) {
      const rule = TUNING.race.idle;
      for (let i = 0; i < controls.length; i++) {
        const ctl = controls[i]!;
        ctl.drove = ctl.fresh && !isNeutral(inputs[i]!, rule);
      }
    }
    if (this.ownCar) {
      const vi = this.racers.indexOf(this.ownCar);
      this.lookBackHeld = vi >= 0 && inputs[vi]!.lookBack; // the own car's Look back drives the rear camera
    }
    if (this.gateLatch) {
      // the buttons of the gate press that ended a freeze reach the first tick after it even if a quick tap was released
      // during the ease-in (a Seeker card dismissed with a tap still fires)
      const l = this.gateLatch;
      const r = inputs[0]!;
      inputs[0] = {
        ...r,
        useItem: r.useItem || l.useItem,
        useSecondary: r.useSecondary || l.useSecondary,
        useFront: r.useFront || l.useFront,
        reset: r.reset || l.reset,
      };
      this.gateLatch = null;
    }
    if (this.tut) {
      // the tutorial director: after the input stage, before the items stage, so a gate press and its effect land on the same tick
      this.tutThreat = this.incomingThreat(this.racers[0]!) !== null;
      this.updateDummyWindow();
      this.tut.step(dt, inputs[0]!);
      this.updateDummyWindow(); // a retry / checkpoint teleport inside the step
      // v24 release mask: the director's mask (also masks a gate latch merged above) is applied before the edge stage, so
      // a button held through a Continue needs a new press (edge tracking goes on)
      const lock = this.tut.lockedButtons;
      if (lock !== 0) {
        const r = inputs[0]!;
        inputs[0] = {
          ...r,
          useItem: r.useItem && (lock & ACTION_BIT.primary) === 0,
          useSecondary: r.useSecondary && (lock & ACTION_BIT.secondary) === 0,
          useFront: r.useFront && (lock & ACTION_BIT.front) === 0,
          drift: r.drift && (lock & ACTION_BIT.drift) === 0,
        };
      }
    }

    // 2. rising edges per racer (ignored in the countdown and after the finish, but still tracked, so a
    // button held through GO does not fire on GO)
    this.rawInputs.length = inputs.length;
    for (let i = 0; i < inputs.length; i++) this.rawInputs[i] = inputs[i]!;
    for (let i = 0; i < inputs.length; i++) engineThrottle[i] = inputs[i]!.throttle; // the gearbox sees the driver's own throttle (not the grid hold)
    for (let i = 0; i < controls.length; i++) inputs[i] = this.stageEdges(i, inputs[i]!, phase, dt);

    // 3. cars
    for (const car of this.cars) {
      const i = this.racers.indexOf(car);
      car.update(dt, i >= 0 ? inputs[i]! : NEUTRAL_INPUT, i >= 0 ? engineThrottle[i] : 0);
    }
    // 3b. tethers: the cable pulls (impulses at the hooks) on top of the wheel forces, before the physics step
    this.tethers.step(dt);
    this.tethers.drainEvents(this.onTetherEvent);
    // 3c. world forces (v31): the jump launch assist, force zones
    this.stepWorldForces(this.cars, dt, true);

    // 4. pickups, pads, weapons
    for (const p of this.pickups) p.update(dt);
    for (const k of this.repairKits) k.update(dt);
    for (const b of this.boostPads) b.update(dt);
    // update a snapshot of the list: a weapon may spawn another (not updated this tick)
    const snap = this.weaponSnap;
    const live = this.weapons;
    snap.length = live.length;
    for (let i = 0; i < live.length; i++) snap[i] = live[i]!;
    for (let i = 0; i < snap.length; i++) snap[i]!.update(dt);
    snap.length = 0;
    for (const b of this.barriers) b.update(dt);
    let anyDone = false;
    for (let i = 0; i < live.length; i++)
      if (live[i]!.done) {
        anyDone = true;
        break;
      }
    if (anyDone) {
      const alive: Weapon[] = [];
      for (const w of this.weapons) {
        if (w.done) {
          w.dispose();
          this.weaponIds.delete(w);
        } else alive.push(w);
      }
      this.weapons = alive;
    }

    // 5. physics
    this.worldHazards?.prePhysics(this.tickCount);
    stepPhysics(this.scene, dt);

    // 6. post
    for (const car of this.cars) car.postPhysics(dt);
    this.stepWorld(this.tickCount, true);
    this.stepAnchors(this.racers);
    this.stepHazards(dt);
    this.concealment.step(dt);
    if (this.skyhammerLockS > 0) this.skyhammerLockS = Math.max(0, this.skyhammerLockS - dt);
    this.stepIce();
    this.jumps.stepFall(this.cars); // the chasm of a mandatory jump wrecks whoever fell into it (v31)
    this.drainShields();
    this.drainDamage();
    for (const car of this.cars) if (car.wreckOver(dt)) this.respawnWrecked(car);
    this.clock.advance(dt);
    if (phase !== "countdown") this.raceManager.update(dt);
    if (this.phaseRt && !this.replica && phase === "racing") this.stepPhases();
    this.time += dt;
    this.tickCount++;
    this.checkFinish();
    if (this.tut && this.headless) this.syncHeadlessFreeze();
  }

  /**
   * World forces before the physics step (v31): the mandatory jumps' launch assist and the force zones push `cars`; the
   * authoritative tick (`auth`) also nudges missiles and darts and drifts the smoke. Pure functions of the car state and the
   * tick, so a predicting client pushes its own car the way the server does.
   */
  private stepWorldForces(cars: readonly Car[], dt: number, auth: boolean): void {
    this.jumps.stepAssist(cars, dt);
    const fz = this.forces;
    if (fz.count === 0) return;
    const timeS = this.iceTickNow() * dt;
    const a = this.forceAccel;
    for (const car of cars) {
      if (car.wrecked) continue;
      const p = car.position;
      if (accelAt(fz, p.x, p.y, p.z, timeS, car.spec.frontalArea, car.spec.mass, a)) car.push(a.x, a.y, a.z, dt);
    }
    if (!auth || this.replica) return;
    const F = TUNING.world.force;
    for (const w of this.weapons) {
      if (!(w instanceof Projectile) || w.done) continue;
      const p = w.position;
      if (accelAt(fz, p.x, p.y, p.z, timeS, F.projectileArea, F.projectileMass, a))
        w.nudge(a.x * F.projectileFactor, a.y * F.projectileFactor, a.z * F.projectileFactor, dt);
    }
    for (const v of this.concealment.list) {
      if (!v.active) continue;
      if (accelAt(fz, v.x, v.y, v.z, timeS, 1, 1, a)) {
        v.vx += a.x * F.smokeDrift * dt;
        v.vz += a.z * F.smokeDrift * dt;
      }
    }
  }
  private readonly forceAccel = { x: 0, y: 0, z: 0 };

  /** Browser: the run-up chevrons and force-zone streaks, the camera shake and the wind in a zone (v31). */
  private updateWorldFx(dt: number): void {
    void dt;
    const timeS =
      (this.replica ? this.iceDisplayTick : this.tickCount + (this.paused ? 0 : this.sim.alpha)) * TUNING.sim.fixedDt;
    const view = this.viewCar && !this.viewCar.wrecked ? this.viewCar.position : (this.chase?.camera.position ?? null);
    this.worldFx?.sync(
      timeS,
      view,
      this.jumps.plans.map((_, i) => this.jumps.isEnabled(i)),
    );
    let inZone = 0;
    if (this.viewCar && !this.viewCar.wrecked && this.forces.count > 0) {
      const p = this.viewCar.position;
      inZone = this.forces.intensityAt(p.x, p.y, p.z, timeS);
      if (inZone > 0) this.chase?.shake(Math.min(1, TUNING.world.force.shakeAmp * inZone * 6));
    }
    this.audio?.setWorldWind(inZone);
  }

  /** Debug: every force zone's id, current duty level and strength (`__game.forceZones()`). */
  forceZoneState(): { id: string; level: number; strength: number; look: string }[] {
    const t = this.iceTickNow() * TUNING.sim.fixedDt;
    return this.forces.zones.map((z, i) => ({
      id: z.id,
      level: this.forces.levelOf(i, t),
      strength: z.spec.strength,
      look: z.spec.look ?? "wind",
    }));
  }

  /**
   * The rising-edge stage of one racer's tick (shared by the authoritative tick and `stepPredicted`): the item buttons
   * (routing, cooldowns, shield lifetimes) and the reset press run while racing and not wrecked; the edge state is
   * always tracked, so a button held through GO does not fire on GO. Returns the input the car then runs with: `raw`,
   * or both pedals during the countdown (the vehicle's "hold" state; brake alone would reverse once the car is at rest).
   */
  private stageEdges(i: number, raw: Readonly<InputState>, phase: RacePhase, dt: number): Readonly<InputState> {
    const ctl = this.controls[i]!;
    const car = this.racers[i]!;
    if (phase === "racing" && !car.wrecked) {
      const edges = { primary: ctl.prevUse, secondary: ctl.prevSecondary, front: ctl.prevFront };
      // a Skyhammer press the sim refuses (no target / no sky): the own driver's note (presentation only, the charge stays)
      // (online: the predicted own car notes it once, the first time its tick is stepped; a replay of the tick says nothing)
      const own = this.predictingNow ? car === this.predictedOwn() : car === this.ownCar;
      const roof = own && raw.useItem && !edges.primary ? car.loadout.roof : null;
      const roofCharges = roof?.id === "skyhammer" ? roof.charges : -1;
      routeItemInput(this, car, edges, raw, dt);
      if (roofCharges >= 0 && car.loadout.roof === roof && roof!.charges === roofCharges && roof!.cooldown <= 0) {
        const sol = skyhammerSolution(this, car);
        if (
          !sol.ok &&
          (!this.predictingNow ||
            (this.predStepTick >= 0 && this.presented.first(this.predStepTick, REFUSE_PRESENT_CODE)))
        ) {
          this.refusalNotes++;
          this.hud?.itemRefused(sol.reason === "noTarget" ? "NO TARGET" : "NO SKY");
          this.audio?.itemRefused();
        }
      }
      tickItems(this, car, dt);
      if (raw.reset && !ctl.prevReset && !(this.tut && i === 0 && this.tut.onPlayerReset())) this.resetToTrack(car);
    }
    ctl.prevUse = raw.useItem;
    ctl.prevSecondary = raw.useSecondary;
    ctl.prevFront = raw.useFront;
    ctl.prevReset = raw.reset;
    return phase === "countdown" ? COUNTDOWN_HOLD_INPUT : raw;
  }

  /** How many refused Skyhammer presses of the own car were noted (flash + cue; offline and the predicted online car). Tests. */
  get refusalNoteCount(): number {
    return this.refusalNotes;
  }
  private refusalNotes = 0;
  private readonly dealtByItemMap: Partial<Record<ItemId, number>> = {};
  /** Online: the hit points this racer dealt per weapon, summed from its `dmg` events (the server's ledger is authoritative). Tests. */
  get dealtByItem(): Readonly<Partial<Record<ItemId, number>>> {
    return this.dealtByItemMap;
  }

  /** The item boxes (tests). */
  get pickupBoxList(): readonly PickupBox[] {
    return this.pickups;
  }

  /** The boost pads (tests). */
  get boostPadList(): readonly BoostPad[] {
    return this.boostPads;
  }

  /** The race phase of the clock (the next tick runs in it). */
  get racePhase(): RacePhase {
    return this.clock.phase;
  }

  /** True only inside `stepPredicted` (GameContext.predicting): item presses stay car-local and spawn nothing. */
  get predicting(): boolean {
    return this.predictingNow;
  }
  private predictingNow = false;
  private readonly predBuf = {
    fed: [] as Readonly<InputState>[],
    throttle: [] as number[],
    cars: [] as Car[],
    hz: [] as HazardCar[],
    padBefore: [] as boolean[],
  };

  /**
   * One fixed tick of the listed racers, the same per-car stages the authoritative `tick()` runs for them, in the same
   * order (restore the physics pose, the rising-edge stage, `car.update`, the boost pads, the physics step,
   * `postPhysics`, the oil grip pass, the wreck timer): what an online client does to predict its own car (and later the
   * nearest cars). `inputs[k]` is the raw input of racer `racers[k]`. Differences from the authoritative tick, all
   * deliberate: item presses are car-local only (`predicting`: nothing spawns, nothing is fired or dropped, no gatling
   * hits), spikes and mines are not tested (they stay the server's), and the clock, the race manager, the other cars
   * (caller-placed kinematic proxies), pickups, weapons and the damage ledger are not stepped. A reset press or a
   * wreck respawn reads the racer's gate state from `raceManager` (restore it with `setCarState` first).
   * `opts.phase` is the clock phase of the tick (default: this session's clock); `opts.ageHazards` also ages the
   * hazard list by one tick (a session that owns the list; a client whose list comes from snapshots leaves it).
   */
  stepPredicted(
    racers: readonly number[],
    inputs: readonly Readonly<InputState>[],
    opts: { phase?: RacePhase; ageHazards?: boolean } = {},
  ): void {
    const dt = TUNING.sim.fixedDt;
    const phase = opts.phase ?? this.clock.phase;
    const b = this.predBuf;
    const n = racers.length;
    b.fed.length = n;
    b.throttle.length = n;
    b.cars.length = n;
    b.hz.length = n;
    this.predictingNow = true;
    try {
      for (let k = 0; k < n; k++) {
        const car = this.racers[racers[k]!]!;
        b.cars[k] = car;
        car.restorePhysicsPose();
      }
      for (let k = 0; k < n; k++) {
        const raw = inputs[k]!;
        b.throttle[k] = raw.throttle; // the gearbox sees the driver's own throttle (not the grid hold)
        b.fed[k] = this.stageEdges(racers[k]!, raw, phase, dt);
      }
      for (let k = 0; k < n; k++) b.cars[k]!.update(dt, b.fed[k]!, b.throttle[k]);
      // tethers on the predicted cars: forces only, from the tether state the caller restored (race/Tethers.ts "ONLINE")
      this.tethers.step(dt, b.cars);
      this.stepWorldForces(b.cars, dt, false); // the assist and the zones push the predicted cars as the server does
      for (const p of this.boostPads) p.boostCars(b.cars);
      const pads = this.boostPads;
      const before = b.padBefore;
      before.length = pads.length * n;
      for (let k = 0; k < pads.length; k++)
        for (let c = 0; c < n; c++) before[k * n + c] = pads[k]!.overlaps(b.cars[c]!);
      this.worldHazards?.prePhysics(this.predStepTick);
      stepPhysics(this.scene, dt);
      // the pad overlaps come from the poses, not from Havok's events (which follow its own memory, not the restored state)
      for (let k = 0; k < pads.length; k++)
        for (let c = 0; c < n; c++) pads[k]!.predictOverlap(b.cars[c]!, before[k * n + c]!);
      for (let k = 0; k < n; k++) b.cars[k]!.postPhysics(dt);
      this.stepAnchors(b.cars);
      if (opts.ageHazards) this.hazards.step(dt);
      for (let k = 0; k < n; k++) b.hz[k] = this.fillHazardCar(racers[k]!);
      this.hazardEvents.length = 0;
      this.hazards.process(b.hz, this.hazardEvents, dt, true);
      for (let k = 0; k < n; k++) if (b.cars[k]!.wreckOver(dt)) this.respawnWrecked(b.cars[k]!);
    } finally {
      this.predictingNow = false;
    }
  }

  /** Sets racer `i`'s button edge memory (the item and reset buttons of the previous tick) from the input it last ran
   *  with: what a rewind to a state needs before replaying (the memory is the previous tick's input, not CarState). */
  setPreviousInput(
    i: number,
    input: Readonly<Pick<InputState, "useItem" | "useSecondary" | "useFront" | "reset">>,
  ): void {
    const ctl = this.controls[i];
    if (!ctl) return;
    ctl.prevUse = input.useItem;
    ctl.prevSecondary = input.useSecondary;
    ctl.prevFront = input.useFront;
    ctl.prevReset = input.reset;
  }

  /** Fills (and returns) car `i`'s entry of the hazard pass input from the car's current wheel contacts. */
  private fillHazardCar(i: number): HazardCar {
    const car = this.cars[i]!;
    const s = this.hazardCars[i]!;
    s.wrecked = car.wrecked;
    s.protected = car.isProtected;
    s.x = car.position.x;
    s.y = car.position.y;
    s.z = car.position.z;
    for (let w = 0; w < 4; w++) {
      const g = car.vehicle.wheels[w]!.grounded;
      s.grounded[w] = g;
      if (!g) continue;
      const c = car.wheelContact(w);
      s.wx[w] = c.x;
      s.wy[w] = c.y;
      s.wz[w] = c.z;
    }
    return s;
  }

  /**
   * Road hazards after the physics step (docs/WEAPONS.md "tick order": hazards vs wheels): barriers cache their pose and
   * despawn, the ground hazards age, then every car's wheel contacts are tested against them: oil writes each car's per-wheel
   * grip multipliers (used by the next tick's vehicle update), spikes puncture the wheels that rolled over them, a mine goes off.
   */
  private stepHazards(dt: number): void {
    if (this.barriers.length > 0) {
      let alive = 0;
      for (const b of this.barriers) {
        b.postPhysics();
        if (b.done) b.dispose();
        else this.barriers[alive++] = b;
      }
      this.barriers.length = alive;
    }
    this.hazards.step(dt);
    for (let i = 0; i < this.cars.length; i++) this.fillHazardCar(i);
    const events = this.hazardEvents;
    events.length = 0;
    this.hazards.process(this.hazardCars, events, dt);
    const S = TUNING.weapons.spikes;
    for (const e of events) {
      const car = this.cars[e.car]!;
      if (this.tut && e.owner === 0 && e.car === TUTORIAL_ROOKIE)
        this.tut.onRookieHit(e.type === "puncture" ? "spikes" : "mine");
      if (e.type === "puncture") {
        car.puncture(e.wheel, S.wheelDamage, S.hpPerWheel, e.owner);
        this.netEvents.push({ type: "puncture", tick: this.tickCount, car: e.car, wheel: e.wheel });
        const c = car.wheelContact(e.wheel);
        this.particles?.punctureBurst(new Vector3(c.x, c.y + 0.1, c.z));
        this.audio?.puncture(c);
      } else {
        mineBlast(this, e.x, e.y, e.z, car, e.owner);
      }
    }
  }

  /** The barriers in play (tests, the bots' world view). */
  get barrierList(): readonly Barrier[] {
    return this.barriers;
  }

  /** The missiles in flight (tests; the bots read them through `Traffic.world`). */
  liveMissiles(): HomingMissile[] {
    return this.weapons.filter((w): w is HomingMissile => w instanceof HomingMissile && !w.done);
  }

  /** A car took a repair kit (sim event): the net event for replicas, then the presentation. */
  private onRepairTaken(car: Car): void {
    const idx = this.racers.indexOf(car);
    if (idx >= 0) this.netEvents.push({ type: "repair", tick: this.tickCount, car: idx });
    if (idx === 0) this.tut?.onRepair();
    this.repairFx(car);
  }

  /** Presentation of a repair: green sparks off the car, the cue, and for the own car the HUD flash. No-op headless. */
  private repairFx(car: Car): void {
    const at = car.position.clone();
    at.y += 0.6;
    this.particles?.repairBurst(at);
    this.audio?.repair(car);
    if (car === this.ownCar) this.hud?.repairFlash();
  }

  /** Refills the bots' live view: cars, active pickup boxes and the missiles in flight. */
  private captureWorld(traffic: Traffic): void {
    const w = traffic.world;
    w.cars = this.cars;
    w.racers = this.racers.length;
    w.smoke = this.concealment;
    w.tethers = this.tethers;
    if (w.los === null) w.los = (a, b) => carsSeeEachOther(this, a, b);
    if (w.pickupActive.length !== this.pickups.length) w.pickupActive = new Uint8Array(this.pickups.length);
    for (let i = 0; i < this.pickups.length; i++) w.pickupActive[i] = this.pickups[i]!.active ? 1 : 0;
    if (w.repairActive.length !== this.repairKits.length) w.repairActive = new Uint8Array(this.repairKits.length);
    for (let i = 0; i < this.repairKits.length; i++) w.repairActive[i] = this.repairKits[i]!.active ? 1 : 0;
    w.beginMissiles();
    for (const wp of this.weapons) {
      if (wp.done || !(wp instanceof HomingMissile)) continue;
      const p = wp.position;
      const d = wp.direction;
      const t = wp.targetCar;
      w.addMissile(p.x, p.z, d.x, d.z, t ? this.cars.indexOf(t) : -1, this.cars.indexOf(wp.ownerCar));
    }
    // a chain in flight that would catch a car is listed like a missile homing on it (the bots' dodge): unguided, so the "target" is
    // whoever the span would hit if nothing changes
    for (const wp of this.weapons) {
      if (wp.done || !(wp instanceof ChainWeights)) continue;
      const d = wp.direction;
      const t = chainThreatened(this.cars, wp.ownerCar, wp.position, d.x, d.z);
      // v26: the bots' view of Skyhammers in flight (aimed at whom, which phase) and of who is still racing (their target pick)
      if (w.racerLive.length !== this.racers.length) w.racerLive = new Uint8Array(this.racers.length);
      for (let i = 0; i < this.racers.length; i++) w.racerLive[i] = this.racerActive(this.racers[i]!) ? 1 : 0;
      for (const wp of this.weapons) {
        if (wp.done || !(wp instanceof SkyMissile)) continue;
        const t = wp.targetCar;
        w.addSky(t ? this.cars.indexOf(t) : -1, wp.phase === "climb" ? 0 : wp.phase === "cruise" ? 1 : 2);
      }
      if (t === null) continue;
      w.addMissile(
        wp.position.x,
        wp.position.z,
        d.x,
        d.z,
        this.cars.indexOf(t),
        this.cars.indexOf(wp.ownerCar),
        TUNING.ai.combat.chainDodgeMul,
      );
    }
    w.beginHazards();
    const hz = this.hazardInput;
    for (const h of this.hazards.list) {
      hz.id = h.id;
      hz.kind = h.kind === "oil" ? HZ_OIL : h.kind === "spikes" ? HZ_SPIKES : HZ_MINE;
      hz.owner = h.owner;
      hz.x = h.x;
      hz.y = h.y;
      hz.z = h.z;
      hz.yaw = h.yaw;
      hz.halfAlong = h.kind === "spikes" ? h.halfAlong : h.radius;
      hz.halfAcross = h.kind === "spikes" ? h.halfAcross : h.radius;
      hz.vx = 0;
      hz.vz = 0;
      hz.age = h.age;
      w.addHazard(hz, this.track);
    }
    if (this.iceHoles) {
      // live holes (cracking, open, freezing) are hard obstacles with a safety margin
      const tick = this.tickCount;
      for (const h of this.iceHoles.list) {
        if (!holeLive(h, tick)) continue;
        hz.id = HOLE_HAZARD_ID + h.id;
        hz.kind = HZ_HOLE;
        hz.owner = h.owner;
        hz.x = h.x;
        hz.y = this.track.heightAt(h.x, h.z);
        hz.z = h.z;
        hz.yaw = 0;
        hz.halfAlong = hz.halfAcross = h.r0 + TUNING.ai.hazards.holeMarginM;
        hz.vx = 0;
        hz.vz = 0;
        hz.age = holeAge(h, tick);
        w.addHazard(hz, this.track);
      }
    }
    const B = TUNING.weapons.barrier;
    for (const b of this.barriers) {
      hz.id = b.id;
      hz.kind = HZ_BARRIER;
      hz.owner = b.owner;
      hz.x = b.position.x;
      // the reticle of a Skyhammer in its dive: a short-lived soft hazard for the cars beside the target (expert bots steer round it)
      for (const wp of this.weapons) {
        if (wp.done || !(wp instanceof SkyMissile) || wp.phase !== "dive") continue;
        const t = wp.targetCar;
        if (!t) continue;
        const a = wp.aimPoint;
        hz.id = SKY_HAZARD_ID + w.hazardCount;
        hz.kind = HZ_SKY;
        hz.owner = this.cars.indexOf(t);
        hz.x = a.x;
        hz.y = t.position.y;
        hz.z = a.z;
        hz.yaw = 0;
        hz.halfAlong = hz.halfAcross = TUNING.ai.combat.skyBystanderRadiusM;
        hz.vx = t.velocity.x;
        hz.vz = t.velocity.z;
        hz.age = 0;
        w.addHazard(hz, this.track);
      }
      hz.y = b.position.y;
      hz.z = b.position.z;
      hz.yaw = b.yaw;
      hz.halfAlong = B.depth / 2;
      hz.halfAcross = B.length / 2;
      hz.vx = b.velocity.x;
      hz.vz = b.velocity.z;
      hz.age = b.age;
      w.addHazard(hz, this.track);
    }
    if (this.worldHazards) {
      // v31: resting containers (boxes) and landed / landing boulders (discs) are obstacles like a barrier
      this.worldHazards.obstacles(this.tickCount, (kind, id, x, y, z, yaw, hxx, hzz) => {
        hz.id = id;
        hz.kind = HZ_BARRIER;
        hz.owner = -1;
        hz.x = x;
        hz.y = y;
        hz.z = z;
        hz.yaw = kind === "box" ? yaw : 0;
        hz.halfAlong = hzz;
        hz.halfAcross = hxx;
        hz.vx = 0;
        hz.vz = 0;
        hz.age = 0;
        w.addHazard(hz, this.track);
      });
    }
    w.endHazards();
  }
  private readonly hazardInput: HazardInput = {
    id: 0,
    kind: 0,
    owner: -1,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    halfAlong: 0,
    halfAcross: 0,
    vx: 0,
    vz: 0,
    age: 0,
  };

  /** Racer `i`'s raw input for this tick (before the countdown hold): the driver's input with the debug overrides
   *  (held input, one-tick use-item press) applied. */
  private racerInput(ctl: RacerSlot, i: number): InputState {
    const raw = this.driverInput(ctl, i);
    if (ctl.retired) return raw;
    const held = ctl.held; // this slot's reused copy: the driver's input with the debug override on top
    held.throttle = raw.throttle;
    held.brake = raw.brake;
    held.steer = raw.steer;
    held.drift = raw.drift;
    held.useItem = raw.useItem;
    held.useSecondary = raw.useSecondary;
    held.useFront = raw.useFront;
    held.lookBack = raw.lookBack;
    held.reset = raw.reset;
    if (ctl.inputOverride) {
      Object.assign(held, ctl.inputOverride);
      ctl.fresh = true; // a debug override drives the car (sandbox)
    }
    if (ctl.pulseUse) {
      // a rising edge needs the button up on the previous tick: if it was down, release it this tick, press the next
      held.useItem = !ctl.prevUse;
      if (held.useItem) ctl.pulseUse = false;
    }
    if (ctl.pulseSecondary) {
      held.useSecondary = !ctl.prevSecondary;
      if (held.useSecondary) ctl.pulseSecondary = false;
    }
    if (ctl.pulseFront) {
      held.useFront = !ctl.prevFront;
      if (held.useFront) ctl.pulseFront = false;
    }
    return held;
  }

  private driverInput(ctl: RacerSlot, i: number): InputState {
    const car = this.racers[i]!;
    const queued = ctl.queue.take(this.tickCount); // always consumed, so queued ticks do not pile up
    // only an external racer's input can be stale (repeated); local input is polled every tick, overrides drive
    ctl.fresh = ctl.spec.control !== "external" || ctl.queue.fresh;
    if (ctl.retired) return NEUTRAL_INPUT;
    if (this.tut && i === TUTORIAL_ROOKIE) return NEUTRAL_INPUT; // the director's input replaces it (the slot's inputOverride)
    if (ctl.autopilotOverride !== null) {
      ctl.fresh = true;
      return autopilotInput(car, this.track, ctl.autopilotOverride);
    }
    if (i === 0 && this.inputOverride) {
      ctl.fresh = true;
      return { ...NEUTRAL_INPUT, ...this.inputOverride };
    }
    if (this.raceManager.finishTime(car) !== null)
      return autopilotInput(car, this.track, TUNING.autopilot.targetSpeedKmh * TUNING.race.coolDownSpeedFactor);
    switch (ctl.spec.control) {
      case "local":
        return this.input ? this.input.poll() : NEUTRAL_INPUT;
      case "autopilot":
        return autopilotInput(
          car,
          this.track,
          ctl.spec.autopilotSpeedKmh ?? TUNING.autopilot.targetSpeedKmh,
          ctl.spec.autopilotLateralAccel,
          this.autopilotRoutePiece(ctl.spec.autopilotRoute),
        );
      case "ai": {
        const t0 = this.botTimer?.() ?? 0;
        const rm = this.raceManager;
        const view = this.botView;
        view.racing = this.clock.phase === "racing" && rm.finishTime(car) === null;
        view.countdown = this.clock.phase === "countdown";
        view.nextCheckpoint = rm.nextCheckpoint(car);
        view.missed = rm.missed(car);
        view.wrongWay = rm.wrongWay(car);
        const wh = this.worldHazards;
        if (wh && wh.events.length > 0) {
          const aw = this.botWorld;
          aw.events = wh.events;
          aw.seed = wh.worldSeed;
          aw.t = this.tickCount * TUNING.sim.fixedDt;
          aw.forced = wh.forcedOf();
          aw.lapLength = this.track.length;
          aw.carS = rm.progress(car) * this.track.length;
          view.world = aw;
        }
        if (wh && wh.hasRouteClosures) view.routeClosedAt = this.routeClosedAt;
        if (this.jumps.plans.length > 0) view.jumpOn = this.jumpOnAt;
        if (this.phaseRt) {
          view.closedPieces = this.phaseRt.closedPieces;
          view.closures = this.phaseRt.closures;
          view.closureKey = this.phaseRt.closureKey;
          view.surfaceKey = this.phaseRt.surfaceKey;
        }
        const input = ctl.bot!.input(car, this.track, this.traffic, view);
        if (this.botTimer) {
          this.botMsTotal += this.botTimer() - t0;
          this.botInputs++;
        }
        return input;
      }
      case "external":
        return queued;
    }
  }

  /** v31 WP4a: starts the course phases whose trigger has come (the leader's lap, the race time); the server tells the replicas. */
  private stepPhases(): void {
    let lap = 0;
    for (const c of this.racers) lap = Math.max(lap, this.raceManager.lap(c));
    const started = this.phaseRt!.tick(lap + 1, this.clock.raceTime);
    for (const id of started) this.netEvents.push({ type: "phase", tick: this.tickCount, id });
  }

  /** v31 WP4b: the route piece an autopilot racer drives (RacerSpec.autopilotRoute): a branch id, "main", or undefined (the track as is). */
  private autopilotRoutePiece(route: string | undefined): number | undefined {
    if (route === undefined) return undefined;
    if (route === "main") return 0;
    return this.track.branches?.find((b) => b.id === route)?.piece;
  }

  /**
   * The EndRacer rows (a reused buffer): finished = has a finish time, retired = left / retired, bot = an AI /
   * autopilot racer (the tutorial's Rookie too; on a replica a server-side bot seat). Returns the same array each call.
   */
  private endRacers(): readonly EndRacer[] {
    const rows = this.endRows;
    const n = this.racers.length;
    for (let i = 0; i < n; i++) {
      const r = (rows[i] ??= { finished: false, retired: false, bot: false });
      r.finished = this.raceManager.finishTime(this.racers[i]!) !== null;
      r.retired = this.racerRetired(i) || (this.arena?.rules.isOut(i) ?? false);
      const c = this.controls[i];
      r.bot = this.replica
        ? !!this.replicaBots[i]
        : !!c && (c.spec.control === "autopilot" || c.spec.control === "ai" || (!!this.tut && i === TUTORIAL_ROOKIE));
    }
    rows.length = n;
    return rows;
  }

  /** The race ends when every human racer (local/external) has finished; with no humans, when every racer has. With
   *  `waitForBots`: when every racer has, or `TUNING.race.botWaitS` after the last human was done. */
  private checkFinish(): void {
    const clock = this.clock;
    if (clock.phase === "racing" && this.arena) {
      // an arena match ends by its own rules (lives gone, the clock, the Last car standing cap)
      if (this.idleRetire) this.retireIdleHumans(this.idleRetire); // online: an idle human is out of the match
      if (this.arena.rules.done(this.matchTick())) clock.finish(clock.raceTime);
    } else if (clock.phase === "racing") {
      let nonBots = 0;
      for (let i = 0; i < this.controls.length; i++) {
        const c = this.controls[i]!;
        if (c.spec.control !== "autopilot" && c.spec.control !== "ai" && !(this.tut && i === TUTORIAL_ROOKIE))
          nonBots++;
      }
      if (this.idleRetire && nonBots > 0) this.retireIdleHumans(this.idleRetire);
      const rows = this.endRacers();
      let over = raceDone(rows, this.waitForBots);
      if (!over && this.waitForBots && nonBots > 0 && humansDone(rows)) {
        this.humansDoneAt ??= clock.raceTime;
        over = clock.raceTime - this.humansDoneAt >= TUNING.race.botWaitS;
      }
      if (over) this.finishRace(rows, nonBots > 0);
    }
    if (clock.phase !== "finished" || this.result || !clock.finishDelayElapsed(TUNING.race.finishDelaySeconds)) return;
    this.result = this.buildResult(this.ownCar ?? this.racers[0]!);
    this.onFinished.notifyObservers(this.result);
  }

  /** Finishes the race clock: at the last finish time (the humans' without waitForBots), or now when somebody is
   *  still racing (cap / endRace). Every human retired before finishing: no finish time, keep the race time. */
  private finishRace(rows: readonly EndRacer[], anyHuman: boolean): void {
    let last = 0;
    let unfinished = false;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      if (!r.finished) {
        if (!r.retired && (this.waitForBots || !r.bot || !anyHuman)) unfinished = true;
        continue;
      }
      if (this.waitForBots || (anyHuman ? !r.bot && !r.retired : true))
        last = Math.max(last, this.raceManager.finishTime(this.racers[i]!)!);
    }
    this.clock.finish(unfinished || last <= 0 ? this.clock.raceTime : last);
  }

  /**
   * Ends the race now (v0.48): only while the clock races and every human is done with bots still racing (the player
   * offline, the host online through ServerRace). The bots are placed by their progress. False otherwise (a replica
   * never ends a race itself).
   */
  endRace(): boolean {
    if (this.disposed || this.replica || this.clock.phase !== "racing") return false;
    const rows = this.endRacers();
    if (!onlyBotsLeft(rows)) return false;
    this.finishRace(rows, true);
    return true;
  }

  /** Who may end the race once only bots are left: "self" (offline), "host" (online host), "guest" (online guest). */
  setEndRaceRole(role: "self" | "host" | "guest" | null): void {
    this.endRaceRole = role;
  }

  /**
   * The END RACE prompt: null unless the own racer is done (finished / retired) and only bots are still racing;
   * then "end" when this client may end the race (role "self" / "host"), else "wait". Works on a replica.
   */
  get endRacePrompt(): "end" | "wait" | null {
    if (this.disposed || this.pureSpectator || this.clock.phase !== "racing" || this.result) return null;
    const role = this.endRaceRole;
    if (role === null) return null;
    const rows = this.endRacers();
    if (!onlyBotsLeft(rows)) return null;
    const own = rows[this.spectateOwn()];
    if (!own || !(own.finished || own.retired)) return null;
    return role === "guest" ? "wait" : "end";
  }

  /**
   * The activity rule (RaceSessionOptions.idleRetire, online server only; src/race/activity.ts), once per racing tick:
   * every human who has not finished or left steps their clocks (fresh non-neutral input this tick, a new gate passed,
   * held while wrecked) and is retired, the same as a player who left (DNF, neutral input), once idle or stalled after
   * the grace period. Finished racers and bots are never retired; the countdown never counts (the race clock is not
   * racing then). A reset press counts as input, not as progress.
   */
  private retireIdleHumans(limits: IdleRetireLimits): void {
    const rm = this.raceManager;
    const controls = this.controls;
    const dt = TUNING.sim.fixedDt;
    const raceTime = this.clock.raceTime;
    for (let i = 0; i < controls.length; i++) {
      const c = controls[i]!;
      if (c.retired || c.spec.control === "autopilot" || c.spec.control === "ai" || (this.tut && i === TUTORIAL_ROOKIE))
        continue;
      const car = this.racers[i]!;
      if (rm.finishTime(car) !== null) continue;
      const serial = rm.lastGateEvent(car)?.serial ?? 0;
      // an arena has no gates: nobody can "stall" on them (only the idle rule applies)
      const progressed = serial !== c.gateSerial || !!this.map.arena;
      c.gateSerial = serial;
      const state = c.activity.step(dt, raceTime, { drove: c.drove, progressed, hold: car.wrecked }, limits);
      if (state !== "active") {
        c.retired = true;
        c.retiredFor = state;
        this.arena?.rules.retire(i, this.matchTick()); // Last car standing: a retired human is out, not a life-holder
      }
    }
  }

  /** Why the activity rule retired racer `i` ("idle" / "stalled"), or null (racing, finished, left, or a bot). */
  idleRetiredFor(i: number): "idle" | "stalled" | null {
    return this.controls[i]?.retiredFor ?? null;
  }

  /** An AI / autopilot racer (not a dummy or a human) that has not left the race. */
  private isRacingBot(i: number): boolean {
    const c = this.controls[i];
    return !!c && !c.retired && (c.spec.control === "ai" || c.spec.control === "autopilot");
  }

  /**
   * The standings from `ref`'s point of view (its row has isPlayer): finished cars by finish time, then the rest by
   * progress, with the damage stats. `order` = the car index of each row (the ledger's key). `ref` null: no row has
   * isPlayer (a spectator's result).
   */
  private buildStandings(ref: Car | null): { standings: Standing[]; order: number[] } {
    const rm = this.raceManager;
    const entries = this.cars.map((car, i) => {
      const laps = rm.lapTimes(car);
      return {
        car,
        name: i < this.specs.length ? this.specs[i]!.name : driverName(i - this.specs.length),
        avatar:
          i < this.specs.length
            ? (this.specs[i]!.avatar ?? avatarForName(this.specs[i]!.name))
            : avatarForName(driverName(i - this.specs.length)),
        finishTime: rm.finishTime(car),
        progress: rm.progress(car),
        bestLap: laps.length ? Math.min(...laps) : null,
        index: i,
      };
    });
    entries.sort((a, b) => {
      if (a.finishTime !== null && b.finishTime !== null)
        return a.finishTime - b.finishTime || rm.compareFinished(a.car, b.car) || a.index - b.index;
      if (a.finishTime !== null) return -1;
      if (b.finishTime !== null) return 1;
      return b.progress - a.progress || a.index - b.index;
    });
    const arena = this.arena;
    if (arena) {
      // the arena's order (dummies last); no lap, finish or progress
      const ord = arena.order((i) => this.arenaHealth(i));
      const at = (i: number): number => (ord.indexOf(i) < 0 ? 1e9 + i : ord.indexOf(i));
      entries.sort((a, b) => at(a.index) - at(b.index));
    }
    const winnerTime = entries[0]?.finishTime ?? null;
    const standings: Standing[] = entries.map((e, i) => {
      const finished = arena ? true : e.finishTime !== null;
      let gap = "DNF";
      if (arena) {
        const r = arena.rules.racers[e.index];
        gap = r ? (r.out ? "OUT" : `${r.kos} KO`) : "";
      } else if (finished) gap = i === 0 || winnerTime === null ? "" : `+${(e.finishTime! - winnerTime).toFixed(3)}`;
      // still racing when the humans finished (bots): show where they were rather than DNF
      else if (this.isRacingBot(e.index))
        gap = `Lap ${Math.min(this.totalLaps, Math.max(0, Math.floor(e.progress)) + 1)}/${this.totalLaps}`;
      const st = roundedStats(this.ledger.stats(e.index));
      return {
        name: e.name,
        avatar: e.avatar,
        isPlayer:
          ref !== null &&
          e.car === ref &&
          (this.specs[this.racers.indexOf(ref)]?.control === "local" || this.ownCar === null),
        position: i + 1,
        finished,
        totalTime: e.finishTime,
        bestLap: e.bestLap,
        lapsCompleted: rm.lap(e.car),
        gap,
        stats: { dealt: st.dealt, wrecks: st.wrecks, taken: st.taken, hits: st.hits },
      };
    });
    return { standings, order: entries.map((e) => e.index) };
  }

  /** A racer's health as a fraction of its maximum (the arena's tie-break at the cap). */
  private arenaHealth(i: number): number {
    const c = this.racers[i];
    return c ? c.health / c.spec.damage.maxHealth : 0;
  }

  /** The result from `ref`'s point of view (its lap times and position; its standing has isPlayer). */
  private buildResult(ref: Car): RaceResult {
    const rm = this.raceManager;
    const { standings, order } = this.buildStandings(ref);
    const arena = this.arena
      ? this.arena.result(
          order.filter((i) => i < this.racers.length),
          (i) => this.ledger.stats(i).dealt,
          TUNING.sim.fixedDt,
        )
      : undefined;
    const lapTimes = [...rm.lapTimes(ref)];
    return {
      mapId: this.map.id,
      laps: this.totalLaps,
      totalTime: rm.finishTime(ref) ?? this.clock.raceTime,
      lapTimes,
      bestLap: lapTimes.length ? Math.min(...lapTimes) : this.clock.raceTime,
      position: standings.find((x) => x.isPlayer)?.position ?? standings.findIndex((x) => x.name === ref.name) + 1,
      standings,
      myStats: roundedStats(this.ledger.stats(this.racers.indexOf(ref))),
      mostDamage: this.mostDamage(order),
      ...(arena ? { arena } : {}),
    };
  }

  /** The standings row (ties go to the higher position) of the racer who dealt the most damage; undefined if nobody dealt any. */
  private mostDamage(order: readonly number[]): number | undefined {
    let best: number | undefined;
    let bestDealt = 0;
    order.forEach((car, row) => {
      const d = this.ledger.stats(car).dealt;
      if (d > bestDealt) {
        bestDealt = d;
        best = row;
      }
    });
    return best;
  }

  /**
   * Touch overlay: the HUD layout follows the last-used device (touch layout unless a pad is in use), the ROOF / REAR
   * buttons show the loadout, and the first-race coach shows during the countdown. Only changed values reach the DOM.
   */
  private syncTouchHud(hs: Parameters<Hud["update"]>[0]): void {
    const tc = sharedTouchControls();
    if (!tc || !this.hud) return;
    tc.setSpectating(!!hs.spectating); // the two arrow buttons replace ROOF / REAR / BACK
    tc.setEndRace(hs.spectate?.endRace === "end");
    tc.setWatchOnly(this.pureSpectator); // no car of its own: no stick, pedal or DRIFT either
    const want = hs.inputDevice === "pad" ? "desktop" : "touch";
    if (this.hud.layout !== want) this.hud.setLayout(want);
    if (want !== "touch") return;
    this.touchSlots.update(tc, hs, performance.now());
    const early =
      hs.phase === "countdown" || (hs.phase === "racing" && hs.raceTime < TUNING.input.touch.coachHideAfterGoS);
    tc.showCoach(early && tc.coachDue);
  }

  private readonly touchSlots = new TouchSlotFeeder();

  private hudOptions(): HudOptions {
    const css = (c: Color3): string => c.toGammaSpace().toHexString();
    return {
      layout: sharedTouchControls() && sharedInputDevice().device !== "pad" ? "touch" : "desktop",
      waypoints: this.track.waypoints,
      bridges: this.map.bridges ?? [],
      tunnels: this.map.tunnels ?? [],
      waypointStep: this.track.length / this.track.waypoints.length,
      branches: this.track.branches?.map((b) => b.waypoints),
      grand: isGrand(this.map),
      courseTicks: this.courseTicks(),
      roadHalfWidth: this.track.halfWidth,
      boundary: this.track.boundary,
      checkpoints: this.track.checkpoints,
      boostPads: this.track.boostPadSpots,
      pickups: this.pickups,
      cars: this.cars.map((car, i) => ({
        car,
        isPlayer: car === this.viewCar,
        color: css(this.carColors[i]!),
      })),
      raceInfo: this.raceManager,
      buildings: this.track.obstacles.filter((o) => o.kind === "building"),
      concealed: (car) => this.concealment.isHidden(car.renderPosition.x, car.renderPosition.y, car.renderPosition.z),
    };
  }

  /** One reused HUD state (the Hud and the audio read it synchronously and keep no reference to it). */
  private readonly hudBuf = {} as Parameters<Hud["update"]>[0];
  /** Grand maps (plan v31 WP7): sector timer and the reused gap buffers (no per-frame allocation beyond the text). */
  private sectorTimer: SectorTimer | null = null;
  /** The AssetLibrary memo shared with the menu backdrop (browser): heights, the racing line. */
  private trackDataCache: Map<string, unknown> | undefined;
  private readonly gapMe: GapRacer = { distance: 0, speed: 0 };
  private readonly gapOthers: GapRacer[] = [];

  /** The lines across the course progress round the minimap: lap lines over several laps, else the sector starts (the
   *  map's regions, else equal sectors; none on a sprint map). */
  private courseTicks(): number[] {
    const n = sectorCount(this.map);
    const sectors =
      sectorFractions(this.map, this.track.length) ?? Array.from({ length: Math.max(0, n - 1) }, (_, i) => (i + 1) / n);
    return courseTickFractions(this.totalLaps, sectors);
  }

  /** The sector time line and the gaps ahead / behind, "" on maps that are not grand. */
  private grandHudText(view: Car): string {
    if (!isGrand(this.map)) return "";
    const rm = this.raceManager;
    const clock = this.clock;
    if (!this.sectorTimer)
      this.sectorTimer = new SectorTimer(
        sectorCount(this.map),
        undefined,
        sectorFractions(this.map, this.track.length) ?? undefined,
      );
    const p = rm.progress(view);
    const lap = rm.lap(view);
    this.sectorTimer.update(lap, p - Math.floor(p), clock.raceTime);
    const L = this.track.length;
    this.gapMe.distance = p * L;
    this.gapMe.speed = view.speedKmh / 3.6;
    let n = 0;
    for (const c of this.racers) {
      if (c === view || rm.finished(c)) continue;
      const g = (this.gapOthers[n] ??= { distance: 0, speed: 0 });
      g.distance = rm.progress(c) * L;
      g.speed = c.speedKmh / 3.6;
      n++;
    }
    this.gapOthers.length = n;
    const gp = gaps(this.gapMe, this.gapOthers);
    const sector = sectorText(this.sectorTimer.view(clock.raceTime));
    const gap = `${gapText(gp.ahead, "-")}  ${gapText(gp.behind, "+")}`.trim();
    return sector && gap ? `${sector}\n${gap}` : sector || gap;
  }
  private grappleModeAt = -999;
  private grappleModeVal: GrappleMode | null = null;
  private grappleModeCar: Car | null = null;

  /** The Grapple front-slot glyph (v23): what a Front press would do for `view` right now, probed every `probeEveryTicks` sim ticks; null without a charged Grapple. */
  private grappleModeOf(view: Car): GrappleMode | null {
    const it = view.loadout.front;
    if (it === null || it.id !== "grapple" || it.charges <= 0 || view.wrecked || this.clock.phase !== "racing") {
      this.grappleModeVal = null;
      this.grappleModeCar = null;
      return null;
    }
    const age = this.tickCount - this.grappleModeAt;
    if (view !== this.grappleModeCar || age < 0 || age >= TUNING.weapons.grapple.probeEveryTicks) {
      this.grappleModeVal = probeFor(this, view).mode;
      this.grappleModeAt = this.tickCount;
      this.grappleModeCar = view;
    }
    return this.grappleModeVal;
  }
  private readonly hudLastLap = { index: 0, time: 0, completedAt: 0, deltaToBest: null as number | null };
  private readonly threatBuf: {
    side: "front" | "left" | "right" | "rear" | "above";
    distance: number;
    safe: boolean;
  } = {
    side: "front",
    distance: 0,
    safe: false,
  };

  private hudState(): Parameters<Hud["update"]>[0] {
    const rm = this.raceManager;
    const clock = this.clock;
    const view = this.viewCar!;
    const laps = rm.lapTimes(view);
    const n = laps.length;
    const finishTime = clock.phase === "finished" ? rm.finishTime(view) : null;
    let lapTime = 0;
    // a car that finished while others still race shows its last lap, not a running cool-down lap
    const viewDone = rm.finished(view);
    if (clock.phase === "racing" && !viewDone) lapTime = clock.raceTime - rm.lapStart(view);
    else if (clock.phase === "finished" || viewDone) lapTime = laps[n - 1] ?? 0;
    // best of all laps, and of all but the last (no slice / spread)
    let best = Infinity;
    let bestPrev = Infinity;
    for (let i = 0; i < n; i++) {
      const t = laps[i]!;
      if (t < best) best = t;
      if (i < n - 1 && t < bestPrev) bestPrev = t;
    }
    let lastLap: typeof this.hudLastLap | null = null;
    if (n > 0) {
      lastLap = this.hudLastLap;
      lastLap.index = n;
      lastLap.time = laps[n - 1]!;
      lastLap.completedAt = rm.lapStart(view);
      lastLap.deltaToBest = n > 1 ? laps[n - 1]! - bestPrev : null;
    }
    const dev = sharedInputDevice();
    const h = this.hudBuf;
    h.inputDevice = dev.device;
    h.padStyle = dev.padStyle;
    h.speedKmh = view.speedKmh;
    h.grandText = this.grandHudText(view);
    // the race progress round the minimap (the Hud decides whether its minimap shows it); not in the tutorial, a lesson
    // is no race to the line
    if (!this.tut && !this.arena) {
      h.courseFraction = courseFraction(rm.progress(view), this.totalLaps);
      h.courseLeftM = courseLeftM(h.courseFraction, this.track.length * this.totalLaps);
    } else h.courseFraction = -1;
    h.gear = view.gear;
    h.shiftSeq = view.shiftSeq;
    h.shifting = view.shifting;
    h.health = view.health;
    h.damage = view.damage;
    h.maxHealth = view.spec.damage.maxHealth;
    h.wrecked = view.wrecked;
    h.wreckRespawnIn = view.wrecked ? view.hp.wreckLeft : 0;
    h.arena = this.arena
      ? this.arena.hud(this.racers.indexOf(view), this.matchTick(), (i) => this.arenaHealth(i))
      : undefined;
    h.lookBack = this.lookBackHeld;
    // the reset belongs to the own car (R / pad Y / the touch RESET reset it, whichever car is watched); none once the
    // own car is done (finished, retired, spectating)
    const own = this.ownCar ?? view;
    const ownIdx = this.racers.indexOf(own);
    const spect = this.spectating; // a pure spectator (no own racer) always is
    const ownRacing =
      own.role === "racer" && clock.phase === "racing" && !rm.finished(own) && !this.racerRetired(ownIdx) && !spect;
    // the own car crossed the line while others still race: its FINISH banner until spectating takes over
    const ownFinish = own.role === "racer" && !spect ? rm.finishTime(own) : null;
    h.ownFinishTime = ownFinish;
    h.ownFinishPosition = ownFinish !== null ? rm.position(own) : 0;
    // playground mode (tutorial): driving back and forth over the area is normal: no stuck hint, no wrong way / missed gate
    const quiet = this.tut?.view.playground === true;
    h.stuckHint = ownRacing && !own.wrecked && own.stuckHint && !quiet;
    // online: the idle warning (the client's estimate of the server's activity clocks), only while the own car races
    h.idleWarning = ownRacing ? this.idleWarn : null;
    // touch: the stuck hint is a RESET button; so is the "pass a checkpoint" warning (a reset is the way out of a wedge)
    sharedTouchControls()?.setResetVisible(h.stuckHint || (h.idleWarning?.reason === "stalled" && !own.wrecked));
    // touch: the small RESET button under PAUSE is there for the whole running race (not while wrecked / done)
    sharedTouchControls()?.setResetButtonVisible(ownRacing && !own.wrecked);
    // reset confirmation (v28, input/resetConfirm.ts): the filter lives in Input; here its context (stuck / a frozen tutorial
    // card: the first press fires; no race for the own car: disarm) and the armed window for the HUD and the touch button
    const rc = sharedResetConfirm();
    const resetCancel = !ownRacing || own.wrecked || this.paused;
    rc.setContext({
      bypass: h.stuckHint || h.idleWarning?.reason === "stalled" || this.frozen,
      cancel: resetCancel,
    });
    const armLeft = resetCancel ? 0 : rc.armedLeft(performance.now() / 1000);
    h.resetArmLeft = armLeft;
    h.protectLeft = view.protectLeft;
    h.protectTotal = view.spec.perk.protectS ?? TUNING.respawn.protectS;
    h.perk = view.spec.perk;
    sharedTouchControls()?.setResetArmed(armLeft > 0 ? armLeft / TUNING.input.resetConfirmS : null);
    h.waterDepth = view.waterDepth;
    h.loadout = view.loadout;
    h.gunLocked = view.gun.locked;
    h.grappleMode = this.grappleModeOf(view);
    h.rolling = this.rolls.length > 0 && view === this.predictedOwn();
    h.boosting = view.boosting;
    h.lap = rm.lap(view);
    h.totalLaps = this.totalLaps;
    h.position = rm.position(view);
    h.totalCars = this.racers.length;
    h.fps = this.shownFps;
    h.phase = clock.phase;
    h.countdown = clock.countdownLeft;
    h.waitingForPlayers = !!this.replica?.waitingForStart;
    h.raceTime = clock.raceTime;
    h.lapTime = lapTime;
    h.bestLap = n > 0 ? best : null;
    h.lastLap = lastLap;
    h.finishTime = finishTime;
    h.nextCheckpoint = rm.nextCheckpoint(view);
    // the sim's flag (a later gate crossed) or the watch's (drove past the gate: within a fraction of a second)
    h.missedCheckpoint = (rm.missed(view) || this.missedWatch.missed) && !quiet;
    h.missedGateDist = this.missedWatch.distance;
    h.missedGateAngle = this.missedWatch.angle;
    // told to go back already: WRONG WAY would only contradict the banner (presentation only; rm.wrongWay is unchanged)
    h.wrongWay = rm.wrongWay(view) && !quiet && !h.missedCheckpoint;
    h.checkpoint = rm.lastGateEvent(view);
    if (this.arena) {
      // an arena has no gates and no direction: no splits, missed gate or wrong way
      h.checkpoint = null;
      h.missedCheckpoint = false;
      h.wrongWay = false;
    }
    h.boundaryGlow = this.boundaryGlow();
    h.incoming = this.incomingThreat(view);
    h.hazards = this.hazardMarks;
    h.spectating = spect;
    h.spectate = null;
    if (spect) {
      // the driver's own warnings and flashes are not the spectator's: no MISSILE warning (and its loop), checkpoint
      // split, missed gate or wrong way; the item panel and AIM BACK strip hide in the HUD
      h.incoming = null;
      h.checkpoint = null;
      h.missedCheckpoint = false;
      h.wrongWay = false;
      h.boundaryGlow = 0;
      // a pure spectator's banner names whatever it watches (also the last car, held once nobody is left)
      const target = this.pureSpectator ? this.racers.indexOf(view) : this.spectator.target;
      if (target !== null && target >= 0 && (this.pureSpectator || view !== own)) {
        const b = this.spectateBanner;
        b.name = this.specs[target]?.name ?? "";
        b.position = h.position;
        b.lap = Math.min(h.lap + 1, this.totalLaps);
        b.totalLaps = this.totalLaps;
        b.stillRacing = this.spectator.candidates.length;
        b.note = this.ownRetiredNote;
        b.endRace = this.endRacePrompt;
        h.spectate = b;
      }
    }
    return h;
  }
  private readonly spectateBanner: SpectateBanner = {
    name: "",
    position: 0,
    lap: 0,
    totalLaps: 0,
    stillRacing: 0,
    note: null,
    endRace: null,
  };

  /**
   * The nearest homing projectile aimed at `view` within TUNING.hud.incomingMissileM, as the side it comes from (offline:
   * the weapons; online: the replica visuals, which carry the target racer index), or null. Returns a reused object.
   */
  private incomingThreat(
    view: Car,
  ): { side: "front" | "left" | "right" | "rear" | "above"; distance: number; safe: boolean } | null {
    const px = view.position.x;
    const pz = view.position.z;
    let found = false;
    let sky = false; // a Skyhammer is locked on `view` (any distance: it flies over the whole field)
    let skyD = 0;
    let bx = 0;
    let bz = 0;
    let bestD = TUNING.hud.incomingMissileM;
    if (this.replica) {
      const me = this.racers.indexOf(view);
      if (me >= 0)
        for (const v of this.missileVisuals.values()) {
          if (v.target !== me) continue;
          const d = Math.hypot(v.position.x - px, v.position.z - pz);
          if (v.kind === "skyhammer") {
            sky = true;
            skyD = d;
            continue;
          }
          if (d < bestD) {
            bestD = d;
            bx = v.position.x;
            bz = v.position.z;
            found = true;
          }
        }
    } else {
      for (const w of homingOn(this.weapons, view, this.homingBuf)) {
        const d = Math.hypot(w.position.x - px, w.position.z - pz);
        if (w instanceof SkyMissile) {
          sky = true;
          skyD = d;
          continue;
        }
        if (d < bestD) {
          bestD = d;
          bx = w.position.x;
          bz = w.position.z;
          found = true;
        }
      }
    }
    const t = this.threatBuf;
    if (!found) {
      if (!sky) return null;
      // "INCOMING" from the launch to the impact; SAFE while the view car is under cover (a roof, a tunnel). The cover ray is
      // cast at most once per tick
      if (this.skySafeTick !== this.tickCount) {
        this.skySafeTick = this.tickCount;
        this.skySafeVal = carCovered(this, view);
      }
      t.side = "above";
      t.distance = skyD;
      t.safe = this.skySafeVal;
      return t;
    }
    t.side = incomingSide(px, pz, view.forward.x, view.forward.z, bx, bz);
    t.distance = bestD;
    t.safe = false;
    return t;
  }

  /** 0..1 within BOUNDARY_GLOW_M of the invisible boundary (distance from the road edge = boundary.distance). */
  private boundaryGlow(): number {
    const p = this.viewCar!.position;
    const left = this.map.boundary.distance - this.track.distanceToRoad(p.x, p.z);
    return Math.min(Math.max(1 - left / BOUNDARY_GLOW_M, 0), 1);
  }

  /** A tether attached or broke (drained after the tether step): the net events and the cues. */
  private readonly onTetherEvent = (e: Readonly<TetherEvent>): void => {
    const at: [number, number, number] = [round(e.x, 2), round(e.y, 2), round(e.z, 2)];
    const k = tetherKindCode(e.kind);
    if (e.type === "attach")
      this.netEvents.push({
        type: "tetherHit",
        tick: this.tickCount,
        id: e.id,
        k,
        o: e.owner,
        a: e.carA,
        b: e.carB,
        at,
      });
    else
      this.netEvents.push({
        type: "tetherBreak",
        tick: this.tickCount,
        id: e.id,
        k,
        o: e.owner,
        a: e.carA,
        b: e.carB,
        c: tetherCauseCode(e.cause),
        at,
      });
    this.tut?.onTether(e);
    if (!this.audio) return;
    if (e.type === "attach") this.audio.tetherHook(e);
    else this.audio.tetherSnap(e);
  };

  // ------------------------------------------------------------------ battle arena (v40, src/arena/)

  /** Builds the arena match when the race runs an arena mode on an arena map (offline and the server; not a replica). */
  private setupArena(): void {
    const spec = this.map.arena;
    const mode = resolveGameMode(this.modeOpts.gameMode, !!spec);
    if (!spec || mode === "race" || this.replica) return;
    const options = sanitizeArenaOptions(this.modeOpts.arena, {
      lives: spec.defaultLives,
      durationS: spec.defaultDurationS,
    });
    this.arena = new ArenaMatch(mode, options, spec, this.racers.length);
    const rules = this.arena.rules;
    // the rules score the wrecks the kill feed decided: one source of truth (roadmap 3.3)
    this.onWreckResolved((e) => {
      if (e.victim >= this.racers.length) return;
      const out = rules.onWreck(e.victim, e.killer, this.matchTick());
      // the feed line of this wreck (pushed just before) says the racer is out of the match
      if (out.eliminated) {
        const line = this.killModel.lines[0];
        if (line && line.victim === e.victim) line.out = true;
      }
    });
    if (mode === "lastStanding") this.spectateMode = "auto"; // a racer out of lives watches the others
  }

  /** The arena clock in sim ticks since GO. */
  private matchTick(): number {
    return Math.round(this.clock.raceTime / TUNING.sim.fixedDt);
  }

  /** The game mode this race runs ("race" unless an arena mode is on). */
  get gameMode(): GameMode {
    return this.arena?.mode ?? "race";
  }

  /** The arena match (rules and numbers), or null in a race. Read-only for tests and the HUD. */
  get arenaMatch(): ArenaMatch | null {
    return this.arena;
  }

  /** Puts a racer on the arena spawn farthest from the live enemies (a wreck respawn, or R). */
  private arenaTeleport(car: Car): void {
    const arena = this.arena!;
    const idx = this.cars.indexOf(car);
    const positions = this.cars.map((c) => ({ x: c.position.x, z: c.position.z }));
    const s = arena.spawnFor(idx, this.tickCount, positions);
    car.teleport({ position: new Vector3(s.x, this.track.heightAt(s.x, s.z), s.z), heading: s.heading }, 0);
    this.raceManager.respawned(car);
    if (car === this.viewCar && !this.predReplaying) this.chase?.snap();
  }

  /**
   * A wreck is over: back on the road with full health and TUNING.respawn.protectS seconds of spawn protection. Racers come back
   * where they last were on the road (their road anchor, `respawnOnRoad`; no anchor or no free spot: their last passed
   * checkpoint), dummies at their spot.
   */
  private respawnWrecked(car: Car): void {
    // Last car standing: a racer out of lives stays wrecked (the wreck stays as cover, the player spectates)
    if (this.arena?.rules.holdsWreck(this.cars.indexOf(car))) return;
    this.tethers.releaseCar(this.cars.indexOf(car), "reset");
    if (car.role === "racer") {
      if (this.arena) this.arenaTeleport(car);
      else this.respawnOnRoad(car);
    } else car.teleport(car.spot, 0);
    car.restore();
    if (car.role === "racer") car.startProtect(car.spec.perk.protectS ?? TUNING.respawn.protectS);
    this.hazards.clearOily(this.cars.indexOf(car));
    if (this.tut && car === this.racers[0]) this.tut.onPlayerRespawn();
  }

  // ------------------------------------------------------------------ road anchor (v28, track/roadAnchor.ts)

  private anchorHints: number[] = [];
  private readonly anchorTmp: RoadAnchor = { dist: 0, lateral: 0, y: 0 };
  private readonly anchorSampleTmp = {
    x: 0,
    y: 0,
    z: 0,
    upY: 1,
    wheelsGrounded: 0,
    wrecked: false,
    sunk: false,
    waterDepth: 0,
  };
  private readonly blockerCars: { x: number; z: number }[] = [];
  private readonly blockerDiscs: BlockerDisc[] = [];
  private readonly blockers: Blockers = { cars: this.blockerCars, discs: this.blockerDiscs };

  /** The tick the ice holes are read at (the same rule as the cars' ice environment). */
  private iceTickNow(): number {
    return this.replica ? (this.predStepTick >= 0 ? this.predStepTick : this.iceDisplayTick) : this.tickCount;
  }

  /** The other lane of the fork at lap distance `dist` when `piece`'s lane is shut by a crane's container ahead and the other is open; else -1. */
  private openRouteAt(piece: number, dist: number): number {
    const wh = this.worldHazards;
    if (!wh) return -1;
    const t = this.tickCount;
    const pad = TUNING.ai.route.closePadS;
    const shut = (p: number): boolean => wh.routeClosedAt(p, t, 0, pad, dist - 5, dist + 250);
    if (!shut(piece)) return -1;
    let other = -1;
    for (const b of this.track.branches) if (dist >= b.from && dist <= b.to) other = piece === 0 ? b.piece : 0;
    return other >= 0 && !shut(other) ? other : -1;
  }

  private anchorCtxObj: AnchorContext | null = null;
  /** The anchor maths' view of the track and of `car`'s gate state (its window: last passed gate to the next one). One shared object, refilled per call. */
  private anchorCtxFor(car: Car): AnchorContext {
    let c = this.anchorCtxObj;
    if (!c) {
      const holes = this.iceHoles;
      c = this.anchorCtxObj = {
        track: this.track,
        window: { from: 0, to: 0 },
        zones: flightZonesOf(this.track),
        openRoute: this.worldHazards?.hasRouteClosures
          ? (piece: number, dist: number): number => this.openRouteAt(piece, dist)
          : undefined,
        holeAt:
          holes || this.worldHazards
            ? (x: number, z: number, pad: number): boolean => {
                const t = this.iceTickNow();
                if (holes)
                  for (const h of holes.list) {
                    if (!holeLive(h, t)) continue;
                    const r = h.r0 + pad;
                    if ((x - h.x) * (x - h.x) + (z - h.z) * (z - h.z) <= r * r) return true;
                  }
                // v31: never respawn on a crossing that is warning, occupied or about to warn, nor beside a resting container / boulder
                return (
                  this.worldHazards?.zoneAt(x, z, pad + TUNING.world.respawnPadM, t, TUNING.world.respawnLeadS) ?? false
                );
              }
            : undefined,
      };
    }
    const rm = this.raceManager;
    gateWindow(
      this.track.checkpoints,
      rm.lastPassedCheckpoint(car),
      rm.nextCheckpoint(car),
      this.track.length,
      undefined,
      c.window,
    );
    return c;
  }

  /**
   * Once per tick after the physics step (before the wreck check of `respawnWrecked`): every listed racer that is upright on
   * the road, inside the edge margin on its own deck, in gate order and clear of ramp flights and ice holes refreshes its
   * road anchor. Cheap: nearest() with the last waypoint as the hint, nothing for a car that is wrecked or tumbling.
   */
  private stepAnchors(cars: readonly Car[]): void {
    const tmp = this.anchorSampleTmp;
    for (const car of cars) {
      if (car.role !== "racer" || car.wrecked) continue;
      const veh = car.vehicle;
      if (car.up.y <= 0.8 || veh.wheelsGrounded < 3) continue;
      const ci = this.cars.indexOf(car);
      const hint = this.anchorHints[ci] ?? -1;
      let near = this.track.nearest(car.position, hint < 0 ? undefined : hint);
      // a stale hint (a teleport, a respawn, a reset): too far, or the wrong deck of a crossover (right place, 11 m off in height)
      if (
        hint >= 0 &&
        (near.distance > 25 || (near.distance < 12 && Math.abs(car.position.y - near.height) > TUNING.respawn.deckTolM))
      )
        near = this.track.nearest(car.position);
      this.anchorHints[ci] = near.index;
      const ctx = this.anchorCtxFor(car);
      tmp.x = car.position.x;
      tmp.y = car.position.y;
      tmp.z = car.position.z;
      tmp.upY = car.up.y;
      tmp.wheelsGrounded = veh.wheelsGrounded;
      tmp.wrecked = car.wrecked;
      tmp.sunk = car.iceState !== "none";
      tmp.waterDepth = car.waterDepth;
      if (anchorSample(near, tmp, ctx, this.anchorTmp)) {
        const a = car.anchor;
        if (a) {
          a.dist = this.anchorTmp.dist;
          a.lateral = this.anchorTmp.lateral;
          a.y = this.anchorTmp.y;
          if (this.anchorTmp.piece !== undefined) a.piece = this.anchorTmp.piece;
        } else car.anchor = { ...this.anchorTmp };
      }
    }
  }

  /** What a respawn of `car` must keep clear of: the other cars, mines / spike strips / oil slicks and barriers. */
  private respawnBlockers(car: Car): Blockers {
    const cars = this.blockerCars;
    const discs = this.blockerDiscs;
    cars.length = 0;
    discs.length = 0;
    for (const o of this.cars) if (o !== car) cars.push({ x: o.position.x, z: o.position.z });
    for (const h of this.hazards.list) {
      const r =
        h.kind === "spikes" ? Math.hypot(h.halfAlong, h.halfAcross) : h.kind === "oil" ? oilRadiusAt(h) : h.radius;
      discs.push({ x: h.x, z: h.z, r });
    }
    for (const b of this.barriers)
      discs.push({ x: b.position.x, z: b.position.z, r: TUNING.weapons.barrier.length / 2 });
    return this.blockers;
  }

  /**
   * A wrecked racer comes back where it last was on the road: `respawnSpot` from its anchor (backed off, inside the edge, facing
   * the road, clear of ramp flights, ice holes, hazards and cars). No anchor, or nothing free: `resetToTrack` (the last passed
   * gate or the grid slot), as before v28. Never behind the last passed gate or ahead of the gate state.
   */
  private respawnOnRoad(car: Car): void {
    const a = car.anchor;
    let pick: ReturnType<typeof respawnSpot> | null;
    // v31: a car that fell into a mandatory jump's chasm comes back a full run-up before the kicker (not at its anchor), and so
    // does one wrecked on the run-up or over the gap: from its anchor it could not reach the speed the jump needs
    const jump =
      car.wreckCause === "fell" ? car.fellJump : a && !a.piece ? this.jumps.runUpAt(a.dist, this.track.length) : -1;
    const fell = jump >= 0 ? this.jumps.fallAnchor(jump) : null;
    if (fell) {
      const plan = this.jumps.plans[jump]!;
      const base = this.anchorCtxFor(car);
      const ctx: AnchorContext = {
        ...base,
        window: { from: plan.runUpFrom - TUNING.respawn.maxBackM, to: plan.lip },
        zones: [],
      };
      pick = respawnSpot(fell, ctx, this.respawnBlockers(car));
    } else pick = a ? respawnSpot(a, this.anchorCtxFor(car), this.respawnBlockers(car)) : null;
    if (!pick) {
      this.resetToTrack(car);
      return;
    }
    car.teleport(pick.spot, 0);
    this.raceManager.respawned(car);
    if (car === this.viewCar && !this.predReplaying) this.chase?.snap();
  }
  /** Puts a racer back onto the road at the last gate it passed in order (its start grid slot before the first gate). A reset ends any spawn protection. */
  private resetToTrack(car: Car): void {
    if (this.arena && car.role === "racer") {
      // R in an arena: a spawn, no gate, no life lost; not for a racer that is out, and one press per cooldown
      // (`TUNING.arena.resetCooldownS`) so it is no free escape
      const idx = this.cars.indexOf(car);
      if (!this.arena.takeReset(idx, this.matchTick(), TUNING.sim.fixedDt)) return;
      car.clearProtect();
      this.tethers.releaseCar(idx, "reset");
      this.arenaTeleport(car);
      return;
    }
    car.clearProtect();
    this.tethers.releaseCar(this.cars.indexOf(car), "reset");
    let gate = this.track.checkpoints[this.raceManager.lastPassedCheckpoint(car)];
    // on a map with route branches the reset goes to the gate on the route the car was on (its twin on that branch)
    const piece = car.anchor?.piece ?? 0;
    if (gate && piece > 0) gate = gate.alts?.find((a) => a.piece === piece) ?? gate;
    const spot: Spot = gate
      ? { position: new Vector3(gate.x, gate.y, gate.z), heading: gate.heading }
      : this.track.gridSpot(this.gridSlots[this.racers.indexOf(car)]!, this.racers.length);
    car.teleport(spot, 0);
    this.raceManager.respawned(car);
    if (car === this.viewCar && !this.predReplaying) this.chase?.snap();
  }

  // ------------------------------------------------------------------ server API (multiplayer step 2)

  /** The tick the next stepTick() runs (= ticks run since the race start). */
  get currentTick(): number {
    return this.tickCount;
  }
  /** Runs one fixed sim tick (the server's real-time loop; the browser uses frame()). */
  stepTick(): void {
    if (!this.disposed) this.tick();
  }
  /** Queues racer `racer`'s input for `tick` (external racers; repeats the last one on a missing tick). */
  pushInput(racer: number, tick: number, input: Partial<InputState>): void {
    this.controls[racer]?.queue.push(tick, input);
  }
  /** Racer `racer`'s bot brain (null for a non-bot racer): tests read its counters and reseed it. */
  botOf(racer: number): BotDriver | null {
    return this.controls[racer]?.bot ?? null;
  }
  /** The inputs the last tick ran with, per racer (after overrides/autopilot, before the countdown hold). */
  /** The result of a tutorial race as it stands (the pause menu's "Finish tutorial" in playground mode ends the run with it). */
  tutorialResult(): RaceResult {
    return this.result ?? this.buildResult(this.racers[0]!);
  }

  /** The tutorial in a tutorial race (RaceSessionOptions.tutorial), else null. */
  get tutorial(): TutorialControl | null {
    return this.tut;
  }

  /** Screen rectangle (CSS px, viewport coordinates) of a HUD part, for the tutorial spotlight; null when not shown. */
  hudScreenRect(part: HudSpot): { x: number; y: number; w: number; h: number } | null {
    return this.hud?.screenRect(part) ?? null;
  }

  get appliedInputs(): readonly InputState[] {
    return this.lastInputs;
  }
  /** A racer left: neutral input from now on, the finish no longer waits for it, ranked DNF unless finished. */
  retireRacer(racer: number): void {
    const ctl = this.controls[racer];
    if (ctl) ctl.retired = true;
  }
  /** Restarts the race on the grid (the same as debug reset). */
  restartRace(opts: ResetOptions = {}): void {
    this.resetAll(opts);
  }
  /** Completed lap times and finish time (race seconds, null while racing) of racer `racer` (netsim parity). */
  racerTimes(racer: number): { lapTimes: number[]; finishTime: number | null } {
    const car = this.racers[racer];
    if (!car) return { lapTimes: [], finishTime: null };
    return { lapTimes: [...this.raceManager.lapTimes(car)], finishTime: this.raceManager.finishTime(car) };
  }
  /** The finished race's result from racer `racer`'s point of view (null before the result is ready). */
  resultFor(racer: number): RaceResult | null {
    const car = this.racers[racer];
    if (!this.result || !car) return null;
    return this.buildResult(car);
  }
  /**
   * The finished race's result for a spectator (a late joiner who only watched; null before the result is ready): the
   * same standings with no `isPlayer` row, position 0, no lap times or own stats, the winner's time as `totalTime`.
   */
  spectatorResult(): RaceResult | null {
    if (!this.result) return null;
    const { standings, order } = this.buildStandings(null);
    return {
      mapId: this.map.id,
      laps: this.totalLaps,
      totalTime: standings[0]?.totalTime ?? this.clock.raceTime,
      lapTimes: [],
      bestLap: 0,
      position: 0,
      standings,
      mostDamage: this.mostDamage(order),
      spectator: true,
    };
  }
  /** The authoritative state for a snapshot; drains the events since the previous call. */
  captureNet(): NetWorld {
    const rm = this.raceManager;
    const states: CarState[] = [];
    const cars = this.cars.map((car, ci) => {
      const st = car.getState();
      states.push(st);
      const raw = this.rawInputs[ci];
      const q = st.rot;
      let f = 0;
      if (car.boosting) f |= CAR_FLAG_BOOSTING;
      if (car.drifting) f |= CAR_FLAG_DRIFTING;
      if (car.isBraking) f |= CAR_FLAG_BRAKING;
      if (car.wrecked) f |= CAR_FLAG_WRECKED;
      if (car.stuckHint && !car.wrecked) f |= CAR_FLAG_STUCK;
      if (car.isProtected) f |= CAR_FLAG_PROTECTED;
      if (car.throttle > 0.05) f |= CAR_FLAG_THROTTLE;
      if (smokeTrailing(car)) f |= CAR_FLAG_SMOKING;
      const gun = car.gun;
      const gatling = car.loadout.roof?.id === "gatling";
      if (gatling && gun.firing && !car.wrecked) f |= CAR_FLAG_FIRING;
      if (gatling && gun.back) f |= CAR_FLAG_AIMBACK;
      if (gatling && gun.locked) f |= CAR_FLAG_OVERHEAT;
      const aimed = gatling && gun.firing && gun.target >= 0 && gun.target < this.racers.length;
      return {
        ...(aimed ? { gt: gun.target } : {}),
        ...(encodeShieldLeft(car.loadout) ? { sl: encodeShieldLeft(car.loadout) } : {}),
        ...(gatling ? { gh: Math.round((car.loadout.roof?.heat ?? 0) * 100) } : {}),
        ...wrapField(car),
        ...(raw ? { in: encodeApplied(raw) } : {}),
        p: [round(st.pos[0], 3), round(st.pos[1], 3), round(st.pos[2], 3)] as [number, number, number],
        q: [round(q[0], 4), round(q[1], 4), round(q[2], 4), round(q[3], 4)] as [number, number, number, number],
        v: [round(st.linVel[0], 3), round(st.linVel[1], 3), round(st.linVel[2], 3)] as [number, number, number],
        w: [round(st.angVel[0], 3), round(st.angVel[1], 3), round(st.angVel[2], 3)] as [number, number, number],
        st: round(st.vehicle.steer, 4),
        f,
        hp: round(car.health, 2),
        dm: car.damage.map((d) => Math.round(d)),
        ...(car.bodyDamageBits > 0 ? { bd: car.bodyDamageBits } : {}),
        ld: encodeLoadout(car.loadout),
      };
    });
    const racers = this.racers.map((car, i) => {
      const s = rm.getCarState(car);
      return {
        p: round(s.p, 5),
        n: s.next,
        lap: s.lap,
        missed: s.missed,
        wrongWay: s.wrongWay,
        finishTime: s.finishTime,
        serial: s.serial,
        retired: this.controls[i]!.retired,
      };
    });
    const projectiles: NetProjectile[] = [];
    for (const w of this.weapons) {
      const pose = w.netPose?.();
      if (!pose) continue;
      const target = isHoming(w) ? w.targetCar : null;
      projectiles.push({
        id: this.weaponIds.get(w) ?? 0,
        k: w.kind ?? "missile",
        ...(isHoming(w) ? { t: target ? this.racers.indexOf(target as Car) : -1 } : {}),
        ...ownerField(w, this.racers),
        ...aimField(w),
        p: [round(pose.p[0], 3), round(pose.p[1], 3), round(pose.p[2], 3)] as [number, number, number],
        q: [round(pose.q[0], 4), round(pose.q[1], 4), round(pose.q[2], 4), round(pose.q[3], 4)] as [
          number,
          number,
          number,
          number,
        ],
      });
    }
    const hazards: NetHazard[] = [];
    for (const h of this.hazards.list) {
      hazards.push({
        id: h.id,
        k: h.kind,
        p: [round(h.x, 2), round(h.y, 2), round(h.z, 2)],
        yaw: round(h.yaw, 3),
        ttl: round(h.ttl, 1),
        ag: round(h.age, 1),
      });
    }
    for (const b of this.barriers) {
      const pose = b.netPose();
      hazards.push({
        id: b.id,
        k: "barrier",
        p: [round(pose.p[0], 3), round(pose.p[1], 3), round(pose.p[2], 3)],
        yaw: round(b.yaw, 3),
        ttl: round(b.ttl, 1),
        ag: round(b.age, 1),
        q: [round(pose.q[0], 4), round(pose.q[1], 4), round(pose.q[2], 4), round(pose.q[3], 4)],
      });
    }
    const holeList: NetHole[] = [];
    if (this.iceHoles)
      for (const h of this.iceHoles.list) holeList.push([h.id, h.x, h.z, h.r0, h.born, h.freezeS, h.owner, h.ff]);
    if (this.bulletHits.length > 0) {
      this.netEvents.push({ type: "bulletHit", tick: this.tickCount, h: this.bulletHits });
      this.bulletHits = [];
    }
    const events = this.netEvents;
    this.netEvents = [];
    const tethers = encodeTethers(this.tethers.slots);
    const smoke = this.concealment.count > 0 ? encodeSmoke(this.concealment.list) : [];
    const lying: LyingChainNet[] = [];
    for (const w of this.weapons) if (w instanceof LyingChain && !w.done) lying.push(w.net(this.weaponIds.get(w) ?? 0));
    const chains = encodeChains(lying);
    const phases = this.phaseRt && this.phaseRt.active.length > 0 ? [...this.phaseRt.active] : null;
    return {
      ...(phases ? { phases } : {}),
      ...(tethers.length > 0 ? { tethers } : {}),
      ...(smoke.length > 0 ? { smoke } : {}),
      ...(chains.length > 0 ? { chains } : {}),
      tick: this.tickCount,
      clock: {
        phase: this.clock.phase,
        countdown: round(this.clock.countdownLeft, 3),
        raceTime: round(this.clock.raceTime, 4),
      },
      cars,
      racers,
      raceStates: this.racers.map((car) => rm.getCarState(car)),
      states,
      applied: this.rawInputs,
      pickups: this.pickups.map((p) => p.active),
      repairs: this.repairKits.map((k) => k.active),
      projectiles,
      hazards,
      holes: holeList,
      ...(this.worldHazards && this.worldHazards.rocks && this.worldHazards.rocks.falls.length > 0
        ? { rocks: this.worldHazards.netRocks() }
        : {}),
      events,
    };
  }

  // ------------------------------------------------------------------ replica (online client)

  /** The own car's autopilot input at its current (displayed) pose: the `?autodrive` debug flag. */
  viewAutopilotInput(): InputState {
    const car = this.ownCar ?? this.racers[this.replica?.myIndex ?? 0] ?? this.racers[0]!;
    const src = this.replica;
    const snaps = src?.snapshots();
    const last = snaps?.[snaps.length - 1];
    const c = last?.cars[src!.myIndex];
    if (!src || !last || !c) return autopilotInput(car, this.track, TUNING.autopilot.targetSpeedKmh);
    // Online (no prediction yet): steer from where the car will be when this input runs on the server, i.e. the
    // newest snapshot extrapolated by its age plus the input lead (~4 ticks), not from the 100 ms old displayed pose.
    const t = Math.max(0, src.serverTick() - last.tick + 4) * TUNING.sim.fixedDt;
    const [qx, qy, qz, qw] = c.q;
    const fx = 2 * (qx * qz + qw * qy);
    const fz = 1 - 2 * (qx * qx + qy * qy);
    const pose = {
      position: new Vector3(c.p[0] + c.v[0] * t, c.p[1] + c.v[1] * t, c.p[2] + c.v[2] * t),
      heading: Math.atan2(fx, fz) + c.w[1] * t,
      speedKmh: Math.hypot(c.v[0], c.v[1], c.v[2]) * 3.6,
    };
    return autopilotInput(pose, this.track, TUNING.autopilot.targetSpeedKmh);
  }

  /**
   * Replica mode, once per frame (frame() calls it; callable headless): applies every snapshot up to the render tick
   * (race states, live racer fields, pickups, events), then shows cars, clock and missiles interpolated between the
   * snapshots around `serverTick() - interpDelayTicks()`.
   */
  updateReplica(dt: number): void {
    const src = this.replica;
    if (!src || this.disposed) return;
    this.time += dt;
    const snaps = src.snapshots();
    const renderTick = src.serverTick() - src.interpDelayTicks();
    // The first batch: a racer's is the grid snapshot (no events), but a spectator who joined a running race has up to
    // two seconds of snapshots buffered while it loaded. Their state applies in order; their events (explosions,
    // sparks, sounds) are old news, so only the last few ticks' play.
    const firstBatch = this.lastProcessedTick < 0;
    for (const s of snaps) {
      if (s.tick > renderTick) break;
      if (s.tick <= this.lastProcessedTick) continue;
      this.processSnapshot(s, !firstBatch || s.tick >= renderTick - CATCH_UP_EVENT_TICKS);
      this.lastProcessedTick = s.tick;
    }
    this.iceDisplayTick = renderTick;
    this.syncReplicaLists(snaps, dt);
    const br = bracketSnapshots(snaps, renderTick);
    if (!br) return;

    const view = this.viewCar;
    const before = view ? view.position.clone() : null;
    // the own car: simulated here from the inputs sent and reconciled with the server (else drawn from snapshots like the rest)
    this.updatePrediction(dt);
    const predicted = this.predOn ? src.myIndex : -1;
    for (let i = 0; i < this.racers.length; i++) {
      if (i === predicted) continue;
      const a = br.a.cars[i];
      if (!a) continue;
      const out = blendCar(
        a,
        br.b?.cars[i] ?? null,
        br.t,
        br.extrap,
        this.blended[i]!,
        br.b ? br.b.tick - br.a.tick : 0,
      );
      const racer = this.racers[i]!;
      if (this.nearSimFlag[i]) {
        // simulated with the own car (drawn by the prediction): only the items, shields and gun come from the snapshots
        racer.applyNetPresentation(out, dt);
        continue;
      }
      const left = this.nearLeft.get(i);
      if (left) {
        // just left the near tier: blend from where the simulation drew it to the interpolated pose
        this.nearLeft.delete(i);
        if (!correctionBetween(racer.renderCorrection, left.pos, left.rot, out.p, out.q)) racer.clearRenderCorrection();
        this.nearFast[i] = TUNING.net.prediction.near.tierBlendS;
      } else if (!isClear(racer.renderCorrection)) {
        this.nearFast[i] = (this.nearFast[i] ?? 0) - dt;
        racer.stepRenderCorrection(dt, TUNING.net.prediction.near.tierHalfLifeScale);
      }
      racer.applyNetState(out, dt);
    }
    if (
      view &&
      this.chase &&
      (!this.replicaPosed || Vector3.Distance(before!, view.position) > TELEPORT_DISTANCE / 2)
    ) {
      this.chase.snap();
      this.cameraSnapped = true;
    }
    this.replicaPosed = true;

    this.updateShots(dt, snaps);
    this.updateOwnGun(dt, br);
    this.updateReplicaGuns(dt);
    // A racer's clock (countdown numbers, GO, race time) is shown where its input is, not where the remote cars are drawn:
    // GO then appears as the first key of the racing phase is sampled, the same server tick for every player whatever the
    // ping (and the tick the predicted own car is released on). A spectator's clock stays with the cars it watches.
    const inputTick = this.pureSpectator ? null : (src.inputTickNow?.() ?? null);
    const clk = (inputTick !== null ? clockAtTick(snaps, inputTick) : null) ?? blendClock(br);
    this.clock.set(clk.phase, clk.countdown, clk.raceTime);

    const seen = new Set<number>();
    const incoming = this.predOn ? this.incomingMissileLead(src, br) : null;
    for (const m of blendProjectiles(br)) {
      seen.add(m.id);
      if (this.shotByServerId.has(m.id)) continue; // the own shot's predicted visual follows it (updateShots)
      let vis = this.missileVisuals.get(m.id);
      if (!vis) {
        vis = new MissileVisual(this.scene, this.particles, m.k);
        this.missileVisuals.set(m.id, vis);
      }
      // the phase is read from the snapshot motion, so before the own-car lead moves `m.p` along it
      if (m.k === "skyhammer") this.skyReplicaState(vis, m, br);
      if (incoming && m.t === src.myIndex) this.advanceIncoming(m, br, incoming);
      vis.setPose(m.p, m.q);
      vis.target = m.t ?? -1;
      if (m.k === "grapple") vis.setOwner(m.o ?? -1); // the flight cable from the launcher
    }
    for (const [id, vis] of this.missileVisuals) {
      if (id < 0 || seen.has(id)) continue; // negative ids: the own car's predicted shots (updateShots)
      vis.dispose();
      this.missileVisuals.delete(id);
    }
    this.replicaHazards(blendHazards(br), dt);
    this.scanIcePhases(this.iceDisplayTick);
    for (const p of this.pickups) p.animate(dt);
    for (const k of this.repairKits) k.animate(dt);
    for (const b of this.boostPads) b.update(dt);
  }

  /**
   * Replica, once per frame: the world lists that are state, not events, follow the NEWEST snapshot (not the lagging render tick):
   * the tethers (the own car's pull is predicted, so its cable must be the server's present) and the smoke volumes (locks, veil,
   * minimap). Tethers with an end on a predicted car are merged (the predicted reel stays) and a change of theirs asks the
   * prediction for a replay (`tetherReplay`); every other case restores from the snapshot. Then the pools age: smoke drifts, snapped
   * cables leave, the cable ends / tension follow the cars' poses.
   */
  private syncReplicaLists(snaps: readonly NetSnapshot[], dt: number): void {
    const last = snaps[snaps.length - 1];
    if (last && last.tick > this.listsTick) {
      this.listsTick = last.tick;
      const list = decodeTethers(last.tethers);
      const watch = this.predOn ? this.predWatch() : EMPTY_WATCH;
      const touched = this.tethers.applyReplica(list, !this.predOn, watch);
      if (touched && this.predOn) this.tetherReplay = true;
      this.syncSmokeList(last);
      this.replicaChains = decodeChains(last.chains);
      if (last.phases && this.phaseRt) this.phaseRt.activate(last.phases);
      this.lyingViews?.sync(this.replicaChains);
    }
    this.tethers.drainEvents(NOOP_TETHER_EVENT);
    this.tethers.stepReplica(dt);
    this.concealment.step(dt);
  }

  /** The cars a predicted step moves: the own car and the near cars it simulates. */
  private predWatch(): number[] {
    const w = this.watchTmp;
    w.length = 0;
    w.push(this.replica!.myIndex);
    for (const j of this.nearSim) w.push(j);
    return w;
  }

  /** Does a live tether tie the own car to a car the prediction simulates with it (a near car)? Their cable is a contact. */
  private tetherToNear(own: number): boolean {
    if (this.nearSim.length === 0) return false;
    const n = this.tethers.tetheredWith(own, this.watchTmp);
    for (let i = 0; i < n; i++) if (this.nearSim.includes(this.watchTmp[i]!)) return true;
    return false;
  }

  // ------------------------------------------------------------------ own-car prediction (online client, v20 WP2)

  /** Whether the own car is predicted right now (its body simulated, drawn from the predicted state). */
  get ownCarPredicted(): boolean {
    return this.predOn;
  }

  /** Prediction numbers so far (debug API, netsim): reconciliations, replays, the sizes of the corrections drawn, the cost. */
  predictionStats(): {
    on: boolean;
    frames: number;
    steps: number;
    matches: number;
    replays: number;
    hardReplays: number;
    replayTicks: number;
    replayMs: number;
    /** The last replay's cost, ms. */
    lastReplayMs: number;
    /** Corrections blended so far (the `corrections` list is capped) and the last one's size, m. */
    correctionCount: number;
    lastCorrection: number;
    /** "Ahead" replays (a stalled client) whose jump was snapped instead of blended. */
    aheadSnaps: number;
    /** What each blended replay moved the own car's physics pose by (m; an offset still fading is not counted again). */
    corrections: readonly number[];
    /** The whole offset between the drawn pose and the new physics pose after each blended replay (m): what a player sees. */
    offsets: readonly number[];
    reasons: Readonly<Record<string, number>>;
    samples: readonly string[];
    /** The input key the predicted car runs next = the tick it is at (-1 while not anchored). */
    nextKey: number;
  } {
    const c = this.predCounters;
    return { on: this.predOn, ...c, nextKey: this.pred?.nextKey ?? -1 };
  }

  /** The own racer's prediction should run now: allowed, the race ticks run on the server, and the racer is still racing. */
  private predictionWanted(snaps: readonly NetSnapshot[]): boolean {
    const src = this.replica;
    if (!src || !this.predictOpt || this.pureSpectator || src.myIndex < 0) return false;
    const own = src.myIndex;
    const car = this.racers[own];
    if (!car || this.netRetired[own]) return false;
    const last = snaps[snaps.length - 1];
    if (!last || last.me === undefined) return false; // the server sends `me` only while the racer races (and ticks run)
    const live = last.racers[own];
    if (!live || live.finishTime !== null || last.clock.phase === "finished") return false;
    return true;
  }

  /** Switches the own car's prediction on or off for this frame and runs it. */
  private updatePrediction(dt: number): void {
    const src = this.replica;
    if (!src || !this.predictOpt) return;
    const snaps = src.snapshots();
    const want = this.predictionWanted(snaps);
    if (want && !this.predOn) this.enablePrediction(snaps);
    else if (!want && this.predOn) this.disablePrediction();
    if (!this.predOn) return;
    this.runPrediction(dt, snaps);
  }

  /**
   * Seconds the displayed projectiles lag the own car's timeline (the predicted tick against the render tick), or null when
   * the own car is not drawn ahead. A missile locked on the own car is drawn that far on, up to the car (incomingMissileAdvance).
   */
  private incomingMissileLead(
    src: ReplicaSource,
    br: { a: NetSnapshot; b: NetSnapshot | null; t: number },
  ): number | null {
    const car = this.racers[src.myIndex];
    if (!car || !this.pred || !br.b) return null;
    const lead = this.pred.nextKey - (br.a.tick + br.t * (br.b.tick - br.a.tick));
    return lead > 0 ? Math.min(lead, TUNING.net.prediction.near.missileLeadMaxTicks) / TICK_RATE : null;
  }

  /** The replica's Skyhammer visuals in flight (the HUD reads `aimPoint` / `phase` / `target`; netsim checks them). */
  skyVisuals(): MissileVisual[] {
    const out: MissileVisual[] = [];
    for (const [id, v] of this.missileVisuals) if (id > 0 && v.kind === "skyhammer") out.push(v);
    return out;
  }

  /** A Skyhammer replica's aim point (`a`) and phase (climb / cruise / dive from its motion to the next snapshot: protocol v11). */
  private skyReplicaState(vis: MissileVisual, m: NetProjectile, br: { a: NetSnapshot; b: NetSnapshot | null }): void {
    if (m.a) {
      const ap = (vis.aimPoint ??= { x: 0, y: 0, z: 0 });
      ap.x = m.a[0];
      ap.y = m.a[1];
      ap.z = m.a[2];
    }
    const n = br.b?.projectiles.find((x) => x.id === m.id);
    const span = br.b ? (br.b.tick - br.a.tick) / TICK_RATE : 0;
    if (!n || span <= 0) return;
    const vy = (n.p[1] - m.p[1]) / span;
    const vh = Math.hypot(n.p[0] - m.p[0], n.p[2] - m.p[2]) / span;
    const S = TUNING.weapons.skyhammer;
    vis.phase = vy < -S.diveSpeed * 0.5 ? "dive" : vy > 5 && vh < vy * 0.3 ? "climb" : "cruise";
  }

  private advanceIncoming(m: NetProjectile, br: { a: NetSnapshot; b: NetSnapshot | null }, leadS: number): void {
    const b = br.b;
    if (!b) return;
    const n = b.projectiles.find((x) => x.id === m.id);
    const span = (b.tick - br.a.tick) / TICK_RATE;
    if (!n || span <= 0) return;
    const car = this.racers[this.replica!.myIndex]!;
    const v: [number, number, number] = [(n.p[0] - m.p[0]) / span, (n.p[1] - m.p[1]) / span, (n.p[2] - m.p[2]) / span];
    const q = car.root.position;
    incomingMissileAdvance(m.p, v, [q.x, q.y, q.z], leadS, m.p);
  }

  private newestMe(snaps: readonly NetSnapshot[], after: number): NetSnapshot | null {
    for (let k = snaps.length - 1; k >= 0; k--) {
      const s = snaps[k]!;
      if (s.tick <= after) return null;
      if (s.me) return s;
    }
    return null;
  }

  private enablePrediction(snaps: readonly NetSnapshot[]): void {
    const src = this.replica!;
    const snap = this.newestMe(snaps, -1);
    const own = src.myIndex;
    const car = this.racers[own];
    if (!snap?.me || !car) return;
    const pred = (this.pred ??= new Prediction());
    this.predSamples.length = 0;
    src.drainSampledInputs?.(this.predSamples);
    for (const s of this.predSamples) this.noteSampled(pred, s);
    car.makePredicted();
    this.predRm = snap.me.rm;
    pred.anchor(snap.tick, snap.me.s);
    car.setState(snap.me.s);
    this.setPreviousInput(own, fromNetInput(snap.me.in));
    this.predLastMeTick = snap.tick;
    this.predTeleported = false;
    this.predOn = true;
    this.stepPending(pred, car, own);
    this.chase?.snap(); // the car was drawn from snapshots (behind): the camera starts at the predicted car
    car.resetRenderHistory();
  }

  private disablePrediction(): void {
    const src = this.replica!;
    const car = this.racers[src.myIndex];
    this.predOn = false;
    this.clearShots();
    this.pred?.unanchor();
    this.predStepTick = -1;
    for (const j of this.nearSim.slice()) this.leaveNear(j, false);
    this.nearSel = [];
    this.nearEntered.length = 0;
    this.nearLeft.clear();
    this.nearDrawnBefore.clear();
    this.predLastMeSnap = null;
    if (!car) return;
    car.restorePhysicsPose();
    car.clearRenderCorrection();
    car.makeReplicaProxy();
    for (let j = 0; j < this.predNear.length; j++) this.predNear[j] = false;
  }

  private noteSampled(pred: Prediction, s: SampledInput): void {
    pred.logInput(s.tick, s.input);
    if (s.tick > this.predMaxKey) this.predMaxKey = s.tick;
  }

  /** One frame of an active prediction: new inputs, the newest server state, new ticks, the render correction and pose. */
  private runPrediction(dt: number, snaps: readonly NetSnapshot[]): void {
    const src = this.replica!;
    const pred = this.pred!;
    const own = src.myIndex;
    const car = this.racers[own]!;
    this.predCounters.frames++;
    this.presented.prune(pred.nextKey - 400);
    this.pendingFx.prune(pred.nextKey);
    this.predSamples.length = 0;
    src.drainSampledInputs?.(this.predSamples);
    for (const s of this.predSamples) this.noteSampled(pred, s);
    // v35 body damage is the server's, never the prediction's: the newest snapshot's value, whatever the predicted steps and replays dented
    if (snaps.length > 0) car.setNetBodyBits(snaps[snaps.length - 1]!.cars[own]?.bd);
    this.updateNearSet(pred, snaps, own, car);
    const me = this.newestMe(snaps, this.predLastMeTick);
    if (me?.me) this.reconcile(pred, car, own, me, snaps);
    if (this.nearEntered.length > 0) this.replayEntrants(pred, car, own);
    this.stepPending(pred, car, own);
    // the own car's presentation events are the server's: drop what the predicted sim queued (shield flashes, damage entries)
    if (car.shieldEvents.length > 0) car.drainShieldEvents(this.predShieldTmp);
    car.drainDamageEvents(this.predDamageTmp);
    car.stepRenderCorrection(dt);
    const alpha = this.predictAlpha();
    car.applyRenderPose(alpha);
    this.drawNearCars(dt, alpha);
  }

  // ------------------------------------------------------------------ instant feedback (online client, v20 WP4)

  /** Counters and logs of the predicted firing / pickups (debug API, netsim `predictedFire`). */
  fireStats(): typeof this.fireCtr & {
    liveShots: number;
    unmatchedShots: number;
    visuals: number;
    rolling: number;
    rollKeys: number[];
  } {
    return {
      ...this.fireCtr,
      liveShots: this.shots.list.length,
      unmatchedShots: this.shots.list.filter((x) => x.serverId < 0).length,
      visuals: this.missileVisuals.size,
      rolling: this.rolls.length,
      rollKeys: this.rolls.map((r) => r.key),
    };
  }

  /** The own racer when its prediction runs (the only car whose presses are presented at once), else null. */
  private predictedOwn(): Car | null {
    const src = this.replica;
    if (!src || !this.predOn) return null;
    return this.racers[src.myIndex] ?? null;
  }

  /**
   * GameContext.notePredictedPress: a predicted press of the own car used a charge. Plays what the press looks and sounds like at
   * once, the first time its tick is stepped: a replay of the same tick (reconciliation) finds it in `presented` and plays nothing.
   * The result (the projectile that really flies, the hazard that really lies there) is the server's.
   */
  notePredictedPress(car: Car, item: ItemId, aim: "front" | "back"): void {
    if (car !== this.predictedOwn()) return;
    const key = this.predStepTick;
    if (key < 0) return;
    if (!this.presented.first(key, ITEM_IDS.indexOf(item))) return;
    this.fireCtr.presses++;
    if (this.fireCtr.pressLog.length < 4000) this.fireCtr.pressLog.push({ item, key, atMs: performance.now() });
    switch (item) {
      case "flares":
        this.flareBurstAt(car);
        this.pendingFx.add("flare", key);
        break;
      case "oil":
      case "spikes":
      case "barrier":
      case "mine": {
        const p = dropPoint(this, car, item);
        this.deployFx(item, p.x, p.y, p.z, car);
        this.pendingFx.add(`deploy:${item}`, key);
        break;
      }
      case "smoke":
        this.predictSmoke(car, key);
        this.pendingFx.add("smoke", key);
        break;
      case "missile":
      case "tailgunner":
      case "hornet":
      case "darts": {
        const kind: ShotKind = item === "darts" ? "dart" : item;
        const back = item === "tailgunner" ? true : aim === "back";
        const delays = launchDelays(kind, car.spec.perk.hornetCount);
        const t0 = this.pred ? this.pred.nextKey - 1 + this.predictAlpha() : key;
        delays.forEach((d, i) => {
          const shot = this.shots.add(kind, key + d, back ? "back" : "front", i, delays.length);
          if (d === 0) this.launchShot(shot, car, key, t0);
        });
        break;
      }
      case "skyhammer": {
        // it climbs straight up at once (the refusals were mirrored by the press: ItemTypes.predictedPress); the server's projectile takes it over
        const shot = this.shots.add("skyhammer", key);
        this.launchShot(shot, car, key, this.pred ? this.pred.nextKey - 1 + this.predictAlpha() : key);
        break;
      }
      case "chainshot": {
        // one chain along the nose (backward with Look back); the server's projectile takes it over
        const shot = this.shots.add("chainshot", key, aim === "back" ? "back" : "front");
        this.launchShot(shot, car, key, this.pred ? this.pred.nextKey - 1 + this.predictAlpha() : key);
        break;
      }
      case "grapple": {
        // the bolt flies at once toward what the probe says (a car, an anchor post, or straight ahead) and the thump plays now
        const p = probeFor(this, car);
        const shot = this.shots.add("grapple", key, "front", 0, 1, p.mode);
        if (p.mode === "anchor") shot.toward = { x: p.anchorX, y: p.anchorY, z: p.anchorZ };
        else if (p.mode === "harpoon" && p.target)
          shot.toward = {
            x: p.target.position.x,
            y: car.position.y + TUNING.weapons.grapple.boltSpawnUpM,
            z: p.target.position.z,
          };
        this.launchShot(shot, car, key, this.pred ? this.pred.nextKey - 1 + this.predictAlpha() : key);
        this.audio?.grappleFire(car);
        this.pendingFx.add("grapple", key);
        break;
      }
      default:
        break;
    }
  }

  /** Launches a predicted shot: the pose a projectile of its kind has leaving `car`, a visual (one that sounds like a launch) and a muzzle puff. */
  private launchShot(s: Shot, car: Car, atKey: number, t0: number): void {
    const sp = launchSpec(s.kind);
    let fx = car.forward.x;
    let fz = car.forward.z;
    const l = Math.hypot(fx, fz);
    if (l < 1e-3) {
      fx = 0;
      fz = 1;
    } else {
      fx /= l;
      fz /= l;
    }
    if (s.aim === "back") {
      fx = -fx;
      fz = -fz;
    }
    if (s.kind === "hornet") {
      const a = fanOffset(s.idx, s.of, TUNING.weapons.hornet.fanDeg);
      const c = Math.cos(a);
      const sn = Math.sin(a);
      const nx = fx * c + fz * sn;
      const nz = -fx * sn + fz * c;
      fx = nx;
      fz = nz;
    }
    const pos = this.tmpPos0.set(
      car.position.x + fx * sp.ahead,
      car.position.y + sp.up,
      car.position.z + fz * sp.ahead,
    );
    const dir = this.tmpDir0.set(fx, 0, fz);
    if (s.kind === "skyhammer") dir.set(0, 1, 0);
    if (s.toward) {
      dir.set(s.toward.x - pos.x, s.toward.y - pos.y, s.toward.z - pos.z);
      if (dir.lengthSquared() < 1e-4) dir.set(fx, 0, fz);
    }
    this.shots.launch(s, pos, dir, t0);
    const vis = new MissileVisual(this.scene, this.particles, s.kind);
    this.missileVisuals.set(-s.id, vis);
    if (s.kind === "grapple") vis.setOwner(this.cars.indexOf(car));
    this.setShotPose(vis, s.px, s.py, s.pz, s.dx, s.dy, s.dz);
    this.particles?.sparks(pos, this.tmpDir0);
    this.fireCtr.visuals++;
    if (this.fireCtr.visualLog.length < 4000)
      this.fireCtr.visualLog.push({ kind: s.kind, key: atKey, atMs: performance.now() });
  }
  private readonly tmpPos0 = new Vector3();
  private readonly tmpDir0 = new Vector3();

  private setShotPose(vis: MissileVisual, x: number, y: number, z: number, dx: number, dy: number, dz: number): void {
    Quaternion.RotationYawPitchRollToRef(
      Math.atan2(dx, dz),
      -Math.asin(Math.max(-1, Math.min(1, dy / (Math.hypot(dx, dy, dz) || 1)))),
      0,
      this.tmpQuat,
    );
    const q = this.tmpQuat;
    vis.setPose([x, y, z], [q.x, q.y, q.z, q.w]);
  }

  /** The own timeline's drawn tick: where between the last two predicted ticks the car is drawn. */
  private shotClock(): number {
    return this.pred ? this.pred.nextKey - 1 + this.predictAlpha() : 0;
  }

  /**
   * Every frame: the predicted shots fly straight on the own car's timeline; a server projectile of the own car that appears in a
   * snapshot takes the nearest shot of its kind over (matched, see PredictedShots.match), whose visual then follows that projectile
   * on the own timeline with the difference faded out; a shot nothing took over fizzles.
   */
  private updateShots(dt: number, snaps: readonly NetSnapshot[]): void {
    const src = this.replica;
    const car = this.predictedOwn();
    if (!src || !car || !this.pred) {
      if (this.shots.list.length > 0 || this.rolls.length > 0) this.clearShots();
      return;
    }
    const own = src.myIndex;
    const tickF = this.shotClock();
    const newest = snaps[snaps.length - 1];
    if (this.shots.list.length > 0) {
      for (const sn of snaps) {
        if (sn.tick <= this.shotSnapTick) continue;
        this.shotSnapTick = sn.tick;
        for (const m of this.shots.match(sn.tick, sn.projectiles, own)) {
          this.shotByServerId.set(m.serverId, m.shot);
          this.fireCtr.matched++;
          if (this.fireCtr.matchLog.length < 4000)
            this.fireCtr.matchLog.push({
              kind: m.shot.kind,
              key: m.shot.key,
              atMs: performance.now(),
              snapTick: sn.tick,
            });
        }
      }
      for (const s of this.shots.expire(newest?.tick ?? -1, tickF)) this.fizzleShot(s);
    } else if (newest) this.shotSnapTick = Math.max(this.shotSnapTick, newest.tick);
    for (const s of this.shots.list.slice()) {
      if (!s.launched) {
        if (tickF + 1 < s.key) continue;
        this.launchShot(s, car, s.key, tickF);
      }
      const vis = this.missileVisuals.get(-s.id);
      if (!vis) {
        this.shots.remove(s);
        continue;
      }
      if (s.serverId < 0) {
        shotPosition(s, tickF, this.tmpPosObj);
        this.setShotPose(vis, this.tmpPosObj.x, this.tmpPosObj.y, this.tmpPosObj.z, s.dx, s.dy, s.dz);
        continue;
      }
      this.followServerShot(s, vis, dt, tickF, snaps, newest);
    }
    // duplicates: a server projectile of the own car drawn the generic way while a shot of its kind still waits for one
    if (this.shots.list.some((x) => x.serverId < 0 && x.launched) && newest)
      for (const m of newest.projectiles)
        if (m.o === own && !this.shotByServerId.has(m.id) && this.missileVisuals.has(m.id)) {
          this.fireCtr.dupFrames++;
          break;
        }
  }
  private readonly tmpPosObj = { x: 0, y: 0, z: 0 };

  /** A matched shot: its visual follows the server projectile `s.serverId` of the newest snapshot, carried to the own timeline. */
  private followServerShot(
    s: Shot,
    vis: MissileVisual,
    dt: number,
    tickF: number,
    snaps: readonly NetSnapshot[],
    newest: NetSnapshot | undefined,
  ): void {
    const F = TUNING.net.prediction.fire;
    const raw = newest?.projectiles.find((x) => x.id === s.serverId);
    if (!raw || !newest) {
      s.holdS += dt; // the projectile ended on the server: its explosion is drawn a moment later (interpolation delay); wait
      if (s.holdS > F.holdMaxS) this.finishShot(s);
      return;
    }
    s.holdS = 0;
    const v = this.tmpVel;
    v[0] = s.dx * s.speed;
    v[1] = s.dy * s.speed;
    v[2] = s.dz * s.speed;
    for (let k = snaps.length - 2; k >= 0; k--) {
      const o = snaps[k]!.projectiles.find((x) => x.id === s.serverId);
      if (o) {
        const span = (newest.tick - snaps[k]!.tick) / TICK_RATE;
        if (span > 0) {
          v[0] = (raw.p[0] - o.p[0]) / span;
          v[1] = (raw.p[1] - o.p[1]) / span;
          v[2] = (raw.p[2] - o.p[2]) / span;
        }
        break;
      }
      if (snaps[k]!.tick < newest.tick - 8) break;
    }
    let maxM = Infinity;
    if (raw.t !== undefined && raw.t >= 0) {
      const tc = this.racers[raw.t];
      if (tc)
        maxM = Math.max(
          0,
          Math.hypot(tc.position.x - raw.p[0], tc.position.y - raw.p[1], tc.position.z - raw.p[2]) - 1.5,
        );
    }
    const out = this.tmpV3;
    advanceAlong(raw.p, v, newest.tick, tickF, maxM, out);
    if (!s.handed) {
      s.handed = true;
      shotPosition(s, tickF, this.tmpPosObj);
      s.offX = this.tmpPosObj.x - out[0];
      s.offY = this.tmpPosObj.y - out[1];
      s.offZ = this.tmpPosObj.z - out[2];
    } else {
      const f = fadeOffset(dt);
      s.offX *= f;
      s.offY *= f;
      s.offZ *= f;
    }
    vis.setPose([out[0] + s.offX, out[1] + s.offY, out[2] + s.offZ], raw.q);
  }

  /** A shot nothing took over: a small puff where it is and it is gone (no explosion: nothing hit anything). */
  private fizzleShot(s: Shot): void {
    const vis = this.missileVisuals.get(-s.id);
    this.fireCtr.fizzled++;
    if (this.fireCtr.fizzleLog.length < 4000)
      this.fireCtr.fizzleLog.push({ kind: s.kind, key: s.key, atMs: performance.now() });
    if (vis) {
      this.particles?.deployPuff(new Vector3(vis.position.x, vis.position.y, vis.position.z), [0.55, 0.55, 0.55]);
      vis.dispose();
      this.missileVisuals.delete(-s.id);
    }
  }

  private finishShot(s: Shot): void {
    this.missileVisuals.get(-s.id)?.dispose();
    this.missileVisuals.delete(-s.id);
    this.shotByServerId.delete(s.serverId);
    this.shots.remove(s);
  }

  private clearShots(): void {
    for (const s of this.shots.list.slice()) {
      this.missileVisuals.get(-s.id)?.dispose();
      this.missileVisuals.delete(-s.id);
    }
    this.shots.clear();
    this.shotByServerId.clear();
    this.pendingFx.clear();
    this.presented.clear();
    this.shotSnapTick = -1;
    this.endRolls();
  }

  /** The own car's gatling on the own timeline: it spins up, fires (tracers, sound) while the button is held and winds down on release. */
  private updateOwnGun(dt: number, br: { a: NetSnapshot }): void {
    const car = this.predictedOwn();
    const pred = this.pred;
    if (!car || !pred) return;
    const g = car.gun;
    const roof = car.loadout.roof;
    if (!roof || roof.id !== "gatling") return; // tickItems resets the gun of a car without one
    const T = TUNING.weapons.gatling;
    const input = pred.inputFor(pred.nextKey - 1) ?? NEUTRAL_INPUT;
    const racing = this.clock.phase === "racing" && !car.wrecked;
    const held = racing && input.useItem;
    const wire = br.a.cars[this.replica!.myIndex];
    g.locked = wire !== undefined && (wire.f & CAR_FLAG_OVERHEAT) !== 0; // the heat is the server's: it says when the gun jams
    g.held = held;
    const canSpin = held && !g.locked && roof.charges > 0;
    if (canSpin) g.spin = Math.min(T.spinUpS, g.spin + dt);
    else g.spin = Math.max(0, g.spin - (dt * T.spinUpS) / T.spinDownS);
    g.firing = canSpin && g.spin >= T.spinUpS - 1e-9;
    if (held) g.back = input.lookBack;
    if (held || g.spin > 0) {
      const t = gatlingTarget(
        car,
        this.cars,
        g.back ? "rear" : "front",
        T.range,
        T.coneDeg,
        undefined,
        (c) => c.wrecked,
      );
      g.target = t ? this.cars.indexOf(t) : -1;
    } else g.target = -1;
  }

  /** The server's flare / drop events of the own car are the ones already played at the press. */
  private swallowedByPress(e: NetEvent): boolean {
    const src = this.replica;
    if (!src || !this.predOn) return false;
    if (e.type === "flare" && e.car === src.myIndex && this.pendingFx.swallow("flare")) {
      this.fireCtr.swallowed++;
      return true;
    }
    if (e.type === "deploy" && e.car === src.myIndex && this.pendingFx.swallow(`deploy:${e.k}`)) {
      this.fireCtr.swallowed++;
      return true;
    }
    if (e.type === "grapple" && e.car === src.myIndex && this.pendingFx.swallow("grapple")) {
      this.fireCtr.swallowed++;
      return true;
    }
    if (e.type === "smoke" && e.car === src.myIndex && this.pendingFx.swallow("smoke")) {
      this.fireCtr.swallowed++;
      return true;
    }
    return false;
  }

  /**
   * Item boxes, once per newly stepped predicted tick: the own car's chassis entering an item box's trigger volume (the server's
   * rule, from the poses) hides the box at once and starts the roll (HUD, sound). The roll stays server RNG: `resolveRolls`.
   */
  private predictBoxes(key: number, car: Car, phase: RacePhase): void {
    if (this.pickups.length === 0 || !this.presented.first(key, 62)) return;
    const inside = this.boxInside;
    const cx = car.position.x;
    const cz = car.position.z;
    const canTake = mayTakeBox(car, phase === "racing");
    for (let i = 0; i < this.pickups.length; i++) {
      const b = this.pickups[i]!;
      const dx = b.position.x - cx;
      const dz = b.position.z - cz;
      if (dx * dx + dz * dz > 36 || !b.overlapsCar(car)) {
        inside.delete(i);
        continue;
      }
      if (inside.has(i)) continue;
      inside.add(i);
      if (!canTake || !b.active || key < this.predPickLockKey) continue;
      if (!ITEM_IDS.some((id) => pickupFactor(car.loadout, id, car.spec.perk) > 0)) continue; // every item capped: the server lets the car drive through
      this.predPickLockKey = key + Math.ceil(TUNING.pickup.rowLockout * TICK_RATE);
      b.predictHide();
      this.rolls.push({ box: i, key, atMs: performance.now() });
      this.fireCtr.boxHides++;
      this.audio?.pickupStarted(car);
    }
  }

  /** A server state of the own car: the predicted pickups it answers (granted, taken by another car, or not taken at all). */
  private resolveRolls(pred: Prediction, snap: NetSnapshot): void {
    if (this.rolls.length === 0 || !snap.me) return;
    const F = TUNING.net.prediction.fire;
    const ours = pred.stateAt(snap.tick);
    // boxes the server's car took that our predicted state of that tick has not (the predicted car never takes one): each answers
    // one roll, oldest first. The count sees a top-up the loadout cannot (a gatling's rounds, a part of a boost charge).
    let grants = ours ? Math.max(0, (snap.me.s.pick?.n ?? 0) - (ours.pick?.n ?? 0)) : 0;
    for (let i = 0; i < this.rolls.length;) {
      const r = this.rolls[i]!;
      const box = this.pickups[r.box];
      let verdict = "timeout";
      let item = "";
      if (pred.nextKey - r.key > F.rollMaxTicks) box?.clearPredicted();
      else if (!ours || snap.tick <= r.key) {
        i++;
        continue;
      } else {
        const granted =
          grants > 0 ? (grantedItem(ours.loadout, snap.me.s.loadout) ?? snap.me.s.pick?.id ?? null) : null;
        const v = resolvePickup(r.key, snap.tick, snap.pickups[r.box] !== false, granted);
        if (v.kind === "wait") {
          i++;
          continue;
        }
        verdict = v.kind;
        if (v.kind === "granted") {
          grants--;
          item = v.item;
          box?.settlePredicted(snap.pickups[r.box] === false);
          this.audio?.pickupResolved(v.item);
          this.fireCtr.granted++;
        } else if (v.kind === "lost") {
          box?.settlePredicted(true);
          this.audio?.pickupCancelled();
          this.fireCtr.lost++;
        } else {
          box?.settlePredicted(false);
          this.audio?.pickupCancelled();
          this.fireCtr.refused++;
        }
      }
      if (this.fireCtr.boxLog.length < 2000)
        this.fireCtr.boxLog.push({ box: r.box, key: r.key, atMs: r.atMs, verdict, verdictMs: performance.now(), item });
      this.rolls.splice(i, 1);
    }
  }

  private endRolls(): void {
    for (const r of this.rolls) this.pickups[r.box]?.clearPredicted();
    this.rolls.length = 0;
    this.boxInside.clear();
    this.predPickLockKey = -1;
    this.audio?.pickupCancelled();
  }

  /** Where between the last two predicted ticks the car is drawn: the fraction the input sampler was at (see NetClient). */
  private predictAlpha(): number {
    const a = (this.replica as { predictAlpha?: number } | null)?.predictAlpha;
    return a === undefined ? 1 : a;
  }

  /** Steps every sampled input key the car has not run yet. */
  private stepPending(pred: Prediction, car: Car, own: number): void {
    let guard = 0;
    while (pred.nextKey <= this.predMaxKey && guard++ < 400) this.predictStep(pred, car, own);
  }

  /** Runs the input of key `pred.nextKey`: other cars to their poses, the road hazards, the shared per-car step. */
  private predictStep(pred: Prediction, car: Car, own: number): void {
    const key = pred.nextKey;
    const snaps = this.replica!.snapshots();
    const input = pred.inputFor(key) ?? NEUTRAL_INPUT;
    this.placeRemotes(snaps, own, key, car);
    this.syncOilHazards(snaps, key, own);
    const x0 = car.position.x;
    const y0 = car.position.y;
    const z0 = car.position.z;
    const needGates = input.reset || car.wrecked;
    const rm = this.raceManager;
    // a reset press or a wreck respawn reads the own racer's gate state: the server's (me.rm), not the lagging displayed one
    const shown = needGates && this.predRm ? rm.getCarState(car) : null;
    if (shown && this.predRm) rm.setCarState(car, this.predRm);
    this.predStepTick = key;
    // the own car and the near cars step together (they can touch): the near ones with their last applied input
    const idx = this.stepIdx;
    const ins = this.stepIn;
    idx.length = 0;
    ins.length = 0;
    idx.push(own);
    ins.push(input);
    for (const j of this.nearSim) {
      idx.push(j);
      ins.push(this.nearIn[j]!);
    }
    try {
      this.stepPredicted(idx, ins, { phase: phaseAtTick(snaps, key) });
    } finally {
      this.predStepTick = -1;
      if (shown) rm.setCarState(car, shown);
    }
    this.predCounters.steps++;
    for (const j of this.nearSim) this.recordNear(j, key + 1);
    this.predictBoxes(key, car, phaseAtTick(snaps, key));
    if (this.predDiag) {
      const row = new Map<number, number[]>();
      for (const j of this.nearSim) {
        const o = this.racers[j]!;
        row.set(j, [o.position.x, o.position.y, o.position.z, o.velocity.x, o.velocity.y, o.velocity.z]);
      }
      this.nearTrace.set(key + 1, row);
      this.nearTrace.delete(key - 400);
    }
    const p = car.position;
    if (Math.hypot(p.x - x0, p.y - y0, p.z - z0) > TUNING.net.prediction.hardTeleportM) {
      this.predTeleported = true; // a reset or a respawn: nothing blends across it
      car.clearRenderCorrection();
    }
    pred.record(pred.wantsStateAfterStep() ? car.getState() : null);
  }

  /** The other cars' kinematic bodies at their poses for tick `tick`, those near the own car only (the rest sit where drawn). */
  private placeRemotes(snaps: readonly NetSnapshot[], own: number, tick: number, ownCar: Car): void {
    const P = TUNING.net.prediction;
    const pose = this.predPose;
    const horizon = P.deadReckonS * TICK_RATE;
    const reach = P.proxyReachM;
    // the cars the own car is tied to are placed at their dead-reckoned pose however far they are: the cable pulls the own car
    // toward where the other end is NOW, not where it was drawn a snapshot interval ago (v23 tethers)
    const tied = this.tethers.tetheredWith(own, this.tiedTmp);
    for (let j = 0; j < this.racers.length; j++) {
      if (j === own || this.nearSimFlag[j]) continue; // a near car is a dynamic body of the joint step
      const other = this.racers[j]!;
      const isTied = tied > 0 && this.tiedTmp.includes(j);
      const near =
        isTied ||
        (Math.abs(other.position.x - ownCar.position.x) < reach &&
          Math.abs(other.position.z - ownCar.position.z) < reach);
      if (!near) {
        if (this.predNear[j]) {
          // left the neighbourhood: stop carrying it (it sits at its drawn pose from now on)
          other.setProxyKinematics(
            [other.position.x, other.position.y, other.position.z],
            [
              other.root.rotationQuaternion!.x,
              other.root.rotationQuaternion!.y,
              other.root.rotationQuaternion!.z,
              other.root.rotationQuaternion!.w,
            ],
            [0, 0, 0],
            [0, 0, 0],
          );
          this.predNear[j] = false;
        }
        continue;
      }
      if (!remotePoseAt(snaps, j, tick, horizon, pose)) continue;
      other.setProxyKinematics(pose.p, pose.q, pose.v, pose.w);
      if (isTied) other.syncCachedPose(pose.v); // the cable end reads the cached sim pose
      this.predNear[j] = true;
    }
  }

  /** The replicated oil slicks as the hazard list of the car's grip pass, aged to `tick` (spikes and mines stay the server's). */
  private syncOilHazards(snaps: readonly NetSnapshot[], tick: number, own: number): void {
    const list = this.hazards.list;
    const { list: net, dtS } = hazardsAtTick(snaps, tick);
    let n = 0;
    const W = TUNING.weapons;
    for (const h of net) {
      if (h.k !== "oil") continue;
      const age = (h.ag ?? 99) + dtS;
      const slot = (this.predOil[n] ??= {
        id: 0,
        kind: "oil",
        owner: -1,
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        radius: W.oil.radius,
        halfAlong: 0,
        halfAcross: 0,
        ttl: 0,
        age: 0,
        uses: 0,
        hits: new Map(),
        retireIn: Infinity,
      });
      slot.id = h.id;
      slot.x = h.p[0];
      slot.y = h.p[1];
      slot.z = h.p[2];
      slot.yaw = h.yaw;
      slot.ttl = (h.ttl ?? 99) - dtS;
      slot.age = age;
      // the wire does not say who dropped it: a slick younger than the owner's grace is taken as the own car's (it just dropped it)
      slot.owner = age < W.hazards.ownerGraceS ? own : -1;
      list[n] = slot;
      n++;
    }
    list.length = n;
  }

  /**
   * A server state of the own car arrived (`snap.me`): compare it with what was predicted for that tick. Equal within the
   * tolerances and no near car to simulate with it: nothing happens. Else the car is put at the server's state and the stored
   * inputs since are run again (with the near cars, each reset to its state of the snapshot); the pose drawn before the replay
   * stays on screen and blends into the replayed one (render correction), unless the replay is long, a teleport (respawn,
   * reset) or a wreck: then it snaps.
   */
  private reconcile(pred: Prediction, car: Car, own: number, snap: NetSnapshot, snaps: readonly NetSnapshot[]): void {
    const me = snap.me!;
    this.predLastMeTick = snap.tick;
    this.predRm = me.rm;
    this.predLastMeSnap = snap;
    this.resolveRolls(pred, snap);
    this.syncGatlingAmmo(car, me.s);
    let d = pred.decide(snap.tick, me.s);
    if (d.kind === "stale") return;
    if (d.kind === "match") {
      // the near cars can touch the own car. forwardSim: they re-run with it from every server state; continuous: each is
      // steered by its history delta, and only a large error or a lasting flag mismatch re-seeds (a joint replay)
      let joint: ReturnType<Prediction["replayAt"]> = null;
      if (this.tetherReplay) {
        // a cable on the own car (or a near car) appeared or ended: the steps run so far had it or lacked it
        this.tetherReplay = false;
        joint = pred.replayAt(snap.tick, "tether", true);
      }
      if (!joint && this.nearSim.length > 0) {
        if (
          TUNING.net.prediction.near.mode === "forwardSim" ||
          this.nearContactLikely(car) ||
          this.tetherToNear(own) // a live cable to a near car is a contact: the joint replay runs while it holds
        )
          joint = pred.replayAt(snap.tick, "near", true);
        else if (this.steerNearCars(pred, snap)) {
          joint = pred.replayAt(snap.tick, "reseed", true);
        }
      }
      if (!joint) {
        this.predCounters.matches++;
        return;
      }
      d = joint;
    }
    if (d.kind !== "replay") return;
    this.countReplay(pred, d, me.s);
    this.doReplay(pred, car, own, d, snap);
    void snaps;
  }

  /**
   * The gatling's rounds and heat are the server's (a predicted tick fires nothing, and the prediction does not compare them): the
   * newest server value goes into the predicted car's mounted gatling, so the HUD counts the rounds down. A replay restores them too.
   */
  private syncGatlingAmmo(car: Car, server: CarState): void {
    const mine = car.loadout.roof;
    const theirs = server.loadout.roof;
    if (!mine || !theirs || mine.id !== "gatling" || theirs.id !== "gatling") return;
    mine.charges = theirs.charges;
    mine.heat = theirs.heat;
  }

  /** A car entered the near tier between server states: re-run from the newest one so it is simulated from its state. */
  private replayEntrants(pred: Prediction, car: Car, own: number): void {
    const snap = this.predLastMeSnap;
    const d = snap ? pred.replayAt(snap.tick, "enter") : null;
    if (!snap?.me || !d || d.kind !== "replay") {
      for (const j of this.nearEntered.slice()) this.leaveNear(j, false); // nothing to simulate it from
      this.nearEntered.length = 0;
      return;
    }
    this.countReplay(pred, d, snap.me.s);
    this.doReplay(pred, car, own, d, snap);
  }

  private countReplay(
    pred: Prediction,
    d: { from: number; to: number; hard: boolean; reason: string },
    mine: CarState,
  ): void {
    const c = this.predCounters;
    c.replays++;
    c.replayTicks += d.to - d.from;
    if (d.hard) c.hardReplays++;
    const key = d.reason.length > 40 ? d.reason.slice(0, 40) : d.reason;
    if (key in c.reasons || Object.keys(c.reasons).length < 40) c.reasons[key] = (c.reasons[key] ?? 0) + 1;
    if (
      c.samples.length < 12 &&
      d.reason !== "start" &&
      d.reason !== "ahead" &&
      d.reason !== "near" &&
      d.reason !== "reseed" &&
      d.reason !== "enter"
    ) {
      const was = pred.stateAt(d.from);
      const at = (o: unknown): unknown =>
        d.reason.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);
      c.samples.push(`${d.reason}@${d.from}: mine ${JSON.stringify(at(was))} server ${JSON.stringify(at(mine))}`);
    }
  }

  /** The mechanics of a reconciliation replay (see reconcile): own car and near cars back to their states of `snap`, run on to `d.to`. */
  private doReplay(
    pred: Prediction,
    car: Car,
    own: number,
    d: { from: number; to: number; hard: boolean; reason?: string },
    snap: NetSnapshot,
  ): void {
    const me = snap.me!;
    const was = this.predDiag ? pred.stateAt(d.from) : undefined;
    const ownDiff = was ? Math.hypot(was.pos[0] - me.s.pos[0], was.pos[1] - me.s.pos[1], was.pos[2] - me.s.pos[2]) : 0;
    const ownDv = was
      ? Math.hypot(was.linVel[0] - me.s.linVel[0], was.linVel[1] - me.s.linVel[1], was.linVel[2] - me.s.linVel[2])
      : 0;
    const c = this.predCounters;
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    // near cars the snapshot does not hold are not simulated (they drop back to proxies)
    for (const j of this.nearSim.slice()) if (!snap.cars[j]) this.leaveNear(j, false);
    const near = this.nearSim;
    const drawnPos = [car.drawnPos[0]!, car.drawnPos[1]!, car.drawnPos[2]!];
    const drawnRot = [car.drawnRot[0]!, car.drawnRot[1]!, car.drawnRot[2]!, car.drawnRot[3]!];
    const alpha = car.lastRenderAlpha;
    const drawnBefore = car.hasDrawnPose;
    const impacts = car.impactSeq; // a replayed impact is not a new one for the ears
    const nearDrawn: ({ pos: number[]; rot: number[] } | null)[] = [];
    const nearImpacts: number[] = [];
    for (const j of near) {
      const other = this.racers[j]!;
      const entered = this.nearEntered.includes(j);
      nearDrawn.push(
        entered
          ? (this.nearDrawnBefore.get(j) ?? null)
          : other.hasDrawnPose
            ? {
                pos: [other.drawnPos[0]!, other.drawnPos[1]!, other.drawnPos[2]!],
                rot: [other.drawnRot[0]!, other.drawnRot[1]!, other.drawnRot[2]!, other.drawnRot[3]!],
              }
            : null,
      );
      nearImpacts.push(other.impactSeq);
    }
    pred.rebase(d.from, me.s);
    // the tethers go back to the server's state of that tick (membership, rest length = the reel, age): the replayed steps pull from it
    this.tethers.applyReplica(decodeTethers(snap.tethers), true);
    this.tetherReplay = false;
    car.restorePhysicsPose();
    car.setState(me.s, true);
    this.setPreviousInput(own, fromNetInput(me.in));
    for (const j of near) this.resetNear(j, snap);
    this.predTeleported = false;
    this.predReplaying = true;
    try {
      let guard = 0;
      while (pred.nextKey < d.to && guard++ < 400) this.predictStep(pred, car, own);
    } finally {
      this.predReplaying = false;
    }
    car.impactSeq = Math.max(impacts, 0);
    if (d.to - d.from < 2) car.resetRenderHistory();
    if (d.hard || this.predTeleported || !drawnBefore) {
      car.clearRenderCorrection();
      if (d.hard || this.predTeleported) this.chase?.snap();
    } else {
      const jump = car.rebaseRenderCorrection(drawnPos, drawnRot, alpha);
      if (jump < 0) this.chase?.snap();
      else if (aheadJumpSnaps(d.reason ?? "", jump)) {
        // the client stalled and the server ran on: the car was where it was, not wrong. Beyond a few metres a slide would
        // only show the lost time: snap (the camera too).
        car.clearRenderCorrection();
        this.chase?.snap();
        c.aheadSnaps++;
      } else {
        // `jump` is the whole offset between the drawn pose and the new physics pose, a still fading earlier correction included:
        // a car in the near tier is replayed every snapshot, so one real correction would be counted again at each replay while
        // it fades. The statistic is what this replay itself moved (`rebaseDelta`); the visible offset is kept in `offsets`.
        const moved = car.rebaseDelta;
        c.correctionCount++;
        c.lastCorrection = moved;
        if (c.corrections.length < 20000) c.corrections.push(moved);
        if (c.offsets.length < 20000) c.offsets.push(jump);
      }
      if (this.predDiag) {
        const later = this.replica!.snapshots().filter((x) => x.tick > snap.tick);
        this.predDiag({
          jump,
          s: snap.tick,
          from: d.from,
          to: d.to,
          reason: d.reason ?? "",
          ownDiff,
          ownDv,
          near: near.map((j) => ({
            j,
            enteredAgo: pred.nextKey - (this.nearEnterKey.get(j) ?? -9999),
            predAtS: this.nearTrace.get(snap.tick)?.get(j),
            built: this.nearBuilt.get(j)!,
            wire: snap.cars[j]!,
            later: later.map((x) => ({ tick: x.tick, car: x.cars[j] })),
            dist: Math.hypot(car.position.x - this.racers[j]!.position.x, car.position.z - this.racers[j]!.position.z),
          })),
        });
      }
    }
    const N = TUNING.net.prediction.near;
    near.forEach((j, k) => {
      const other = this.racers[j]!;
      other.impactSeq = nearImpacts[k]!;
      if (d.to - d.from < 2) other.resetRenderHistory();
      const before = nearDrawn[k]!;
      if (d.hard || !before) other.clearRenderCorrection();
      else {
        const jump = other.rebaseRenderCorrection(before.pos, before.rot, alpha);
        if (jump < 0) other.clearRenderCorrection();
        else if (this.nearCounters.corrections.length < 20000) this.nearCounters.corrections.push(other.rebaseDelta); // what this re-run moved it (as the own car's)
      }
      if (this.nearEntered.includes(j)) this.nearFast[j] = N.tierBlendS;
    });
    this.nearEntered.length = 0;
    this.nearDrawnBefore.clear();
    if (typeof performance !== "undefined") {
      const ms = performance.now() - t0;
      c.replayMs += ms;
      c.lastReplayMs = ms;
      if (near.length > 0) {
        this.nearCounters.replays++;
        this.nearCounters.replayMs += ms;
      }
    }
  }

  /** Puts near car `j` at its state of snapshot `snap` (built from the wire state, net/nearCars.ts) with the input it last ran. */
  private resetNear(j: number, snap: NetSnapshot): void {
    const car = this.racers[j]!;
    const nc = snap.cars[j]!;
    const N = TUNING.net.prediction.near;
    const input = nearInput(nc.in, (this.nearIn[j] ??= { ...NEUTRAL_INPUT }));
    car.restorePhysicsPose();
    const snaps = this.replica!.snapshots();
    let prev: NetCar | null = null;
    for (let k = snaps.length - 1; k >= 0; k--)
      if (snaps[k]!.tick < snap.tick) {
        prev = snaps[k]!.cars[j] ?? null;
        break;
      }
    const st = carStateFromNet(nc, car.getState(), N.boostAssumedS, prev);
    car.setState(st, true);
    if (this.predDiag) this.nearBuilt.set(j, st);
    car.settleSuspension();
    for (const pad of this.boostPads) pad.setInside(car, pad.overlaps(car));
    this.setPreviousInput(j, input);
    // the history starts again at the state it was put to
    this.nearRing[j]?.clear();
    this.nearFlagBad[j] = 0;
    this.recordNear(j, snap.tick);
  }

  /** Continuous mode: a near car is close enough to touch the own car soon (net/nearCars.ts `nearContactRisk`). */
  private nearContactLikely(car: Car): boolean {
    const N = TUNING.net.prediction.near;
    const p = car.position;
    const v = car.velocity;
    for (const j of this.nearSim) {
      const o = this.racers[j]!;
      if (
        nearContactRisk(
          o.position.x - p.x,
          o.position.z - p.z,
          o.velocity.x - v.x,
          o.velocity.z - v.z,
          N.contactM,
          N.contactHorizonS,
        )
      )
        return true;
    }
    return false;
  }

  private recordNear(j: number, tick: number): void {
    const car = this.racers[j]!;
    const ring = (this.nearRing[j] ??= new NearHistory());
    const pv = this.nearPv;
    car.writePoseVel(pv, 0);
    ring.record(tick, pv, 0, (car.boosting ? NEAR_FLAG_BOOSTING : 0) | (car.drifting ? NEAR_FLAG_DRIFTING : 0));
  }

  /**
   * Continuous mode, the own car matched snapshot `snap`: refreshes every near car's repeated input from it and steers each by
   * its history delta (net/nearCars.ts `steerNear`). Returns true when a car needs a re-seed (position error over
   * `near.reseedM`, not finite, or the wire's drift / boost flags disagreeing with the local car's for more than
   * `near.reseedFlagSnaps` snapshots in a row): the caller then runs a joint replay from the wire.
   */
  private steerNearCars(pred: Prediction, snap: NetSnapshot): boolean {
    const N = TUNING.net.prediction.near;
    const dt = TUNING.sim.fixedDt;
    const now = pred.nextKey;
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    let reseed = false;
    for (const j of this.nearSim) {
      const wire = snap.cars[j];
      if (!wire) continue;
      const other = this.racers[j]!;
      nearInput(wire.in, (this.nearIn[j] ??= { ...NEUTRAL_INPUT }));
      if (this.nearEntered.includes(j)) continue; // waits for its first reset
      const ring = this.nearRing[j];
      if (!ring || (wire.f & CAR_FLAG_WRECKED) !== 0) continue;
      // the flags: the wire's at S against the local car's at S
      const flags = ring.read(snap.tick, this.nearPv2);
      if (flags >= 0 && nearFlagsDiffer(wire.f, flags)) {
        const bad = (this.nearFlagBad[j] ?? 0) + 1;
        this.nearFlagBad[j] = bad;
        if (bad > N.reseedFlagSnaps) {
          this.nearCounters.reseedFlags++;
          reseed = true;
          continue;
        }
      } else this.nearFlagBad[j] = 0;
      other.restorePhysicsPose();
      const body = this.nearPv;
      other.writePoseVel(body, 0);
      const r = steerNear(ring, wire, snap.tick, now, dt, N.reseedM, body, this.nearPv2, this.nearDelta, {
        m: N.reseedVertM,
        mps: N.reseedVertMps,
        tiltRad: N.reseedTiltRad,
      });
      if (r === "reseed") {
        this.nearCounters.reseedPos++;
        reseed = true;
        continue;
      }
      if (r !== "applied") continue;
      // the drawn pose before the nudge: the change fades through the car's render correction
      const alpha = other.lastRenderAlpha;
      const had = other.hasDrawnPose;
      const dpos = this.tmpDrawnPos;
      dpos[0] = other.drawnPos[0]!;
      dpos[1] = other.drawnPos[1]!;
      dpos[2] = other.drawnPos[2]!;
      const dr = this.tmpDrawnRot;
      dr[0] = other.drawnRot[0]!;
      dr[1] = other.drawnRot[1]!;
      dr[2] = other.drawnRot[2]!;
      dr[3] = other.drawnRot[3]!;
      other.nudgePoseVel(body, 0, wire);
      this.nearCounters.deltas++;
      if (had) {
        const jump = other.rebaseRenderCorrection(dpos, dr, alpha);
        if (jump < 0) other.clearRenderCorrection();
        else if (this.nearCounters.corrections.length < 20000) this.nearCounters.corrections.push(other.rebaseDelta); // what this re-run moved it (as the own car's)
      }
    }
    if (typeof performance !== "undefined") this.nearCounters.deltaMs += performance.now() - t0;
    if (reseed) this.nearCounters.reseeds++;
    return reseed;
  }
  private readonly tmpDrawnPos = [0, 0, 0];
  private readonly tmpDrawnRot = [0, 0, 0, 1];

  /**
   * The near tier of this frame: which remote cars are close enough to be simulated with the own car (net/nearCars.ts
   * `selectNear`, measured on the newest snapshots carried to the own car's tick), and the switches for the cars that
   * entered or left it. In "deadReckon" mode the selection is only recorded (the measurement reads it).
   */
  private updateNearSet(pred: Prediction, snaps: readonly NetSnapshot[], own: number, ownCar: Car): void {
    const N = TUNING.net.prediction.near;
    const last = snaps[snaps.length - 1];
    const before = snaps[snaps.length - 2];
    const cand = this.nearCand;
    cand.length = 0;
    const live = N.mode !== "deadReckon" && this.nearMax > 0;
    if (last && this.nearMax > 0) {
      const horizon = TUNING.net.prediction.deadReckonS * TICK_RATE;
      const ahead = Math.min(horizon, Math.max(0, pred.nextKey - last.tick));
      const ageOk = this.replica!.serverTick() - last.tick <= N.maxStateAgeTicks;
      const canEnter = this.predLastMeSnap !== null && pred.stateAt(this.predLastMeSnap.tick) !== undefined;
      const op = ownCar.position;
      for (let j = 0; j < this.racers.length; j++) {
        if (j === own) continue;
        const nc = last.cars[j];
        if (!nc) continue;
        const other = this.racers[j]!;
        const sim = this.nearSimFlag[j] === true;
        let eligible =
          ageOk &&
          (nc.f & CAR_FLAG_WRECKED) === 0 &&
          !this.netRetired[j] &&
          last.racers[j]?.finishTime === null &&
          !other.wrecked &&
          Number.isFinite(other.position.x + other.position.y + other.position.z);
        if (eligible && before?.cars[j] && jumped(before.cars[j]!, nc, TELEPORT_DISTANCE)) eligible = false;
        if (eligible && !sim && live && !canEnter) eligible = false;
        const age = ahead / TICK_RATE;
        const dist = Math.hypot(
          nc.p[0] + nc.v[0] * age - op.x,
          nc.p[1] + nc.v[1] * age - op.y,
          nc.p[2] + nc.v[2] * age - op.z,
        );
        // how soon it can touch the own car: the distance less the way it closes in over the contact horizon (a receding car keeps its distance)
        let threat = dist;
        if (dist > 1e-3) {
          const ov = ownCar.velocity;
          const closing = -(
            ((nc.v[0] - ov.x) * (nc.p[0] + nc.v[0] * age - op.x) +
              (nc.v[1] - ov.y) * (nc.p[1] + nc.v[1] * age - op.y) +
              (nc.v[2] - ov.z) * (nc.p[2] + nc.v[2] * age - op.z)) /
            dist
          );
          if (closing > 0) threat = dist - closing * N.contactHorizonS;
        }
        cand.push({ index: j, dist, eligible, threat, since: this.nearClock.since(j, pred.nextKey) });
      }
    }
    this.nearSel = selectNear(cand, this.nearSel, {
      count: this.nearMax,
      enterM: N.enterM,
      leaveM: N.leaveM,
      swapM: N.swapM,
      contactReachM: N.contactReachM,
      contactSwapM: N.contactSwapM,
      contactDwellTicks: N.contactDwellTicks,
      boostAssumedS: N.boostAssumedS,
    });
    if (!live) return;
    const sel = this.nearSel;
    for (const j of this.nearSim.slice()) if (!sel.includes(j)) this.leaveNear(j, true);
    for (const j of sel) if (!this.nearSimFlag[j]) this.enterNear(j);
  }

  private enterNear(j: number): void {
    const car = this.racers[j]!;
    const q = car.root.rotationQuaternion!;
    this.nearDrawnBefore.set(j, {
      pos: [car.root.position.x, car.root.position.y, car.root.position.z],
      rot: [q.x, q.y, q.z, q.w],
    });
    car.makePredicted();
    this.nearSimFlag[j] = true;
    this.nearSim.push(j);
    this.nearSim.sort((a, b) => a - b);
    this.nearEntered.push(j);
    this.nearEnterKey.set(j, this.pred?.nextKey ?? 0);
    this.nearClock.change(j, this.pred?.nextKey ?? 0);
    this.predNear[j] = false;
    this.nearCounters.enters++;
  }

  /** Near car `j` goes back to a kinematic proxy; with `blend` its drawn pose blends into the interpolated one (nearLeft). */
  private leaveNear(j: number, blend: boolean): void {
    const car = this.racers[j]!;
    const at = this.nearSim.indexOf(j);
    if (at >= 0) this.nearSim.splice(at, 1);
    this.nearSimFlag[j] = false;
    this.nearClock.change(j, this.pred?.nextKey ?? 0);
    this.nearRing[j]?.clear();
    const ei = this.nearEntered.indexOf(j);
    if (ei >= 0) this.nearEntered.splice(ei, 1);
    this.nearDrawnBefore.delete(j);
    if (blend && car.hasDrawnPose && ei < 0)
      this.nearLeft.set(j, {
        pos: [car.drawnPos[0]!, car.drawnPos[1]!, car.drawnPos[2]!],
        rot: [car.drawnRot[0]!, car.drawnRot[1]!, car.drawnRot[2]!, car.drawnRot[3]!],
      });
    car.restorePhysicsPose();
    car.clearRenderCorrection();
    const p = car.position;
    const v = car.velocity;
    const q = car.root.rotationQuaternion!;
    car.makeReplicaProxy();
    car.setProxyKinematics([p.x, p.y, p.z], [q.x, q.y, q.z, q.w], [v.x, v.y, v.z], [0, 0, 0]);
    this.predNear[j] = false;
    this.nearCounters.leaves++;
  }

  /** The simulated near cars, drawn like the own car: tick-interpolated pose plus their own fading correction. */
  private drawNearCars(dt: number, alpha: number): void {
    const N = TUNING.net.prediction.near;
    for (const j of this.nearSim) {
      const other = this.racers[j]!;
      if (other.shieldEvents.length > 0) other.drainShieldEvents(this.predShieldTmp);
      other.drainDamageEvents(this.predDamageTmp);
      const fast = (this.nearFast[j] ?? 0) > 0;
      if (fast) this.nearFast[j] = (this.nearFast[j] ?? 0) - dt;
      other.stepRenderCorrection(dt, fast ? N.tierHalfLifeScale : N.halfLifeScale);
      other.applyRenderPose(alpha);
    }
  }

  /** Debug: report every replay that moved the drawn own car (netsim diagnostics). */
  setPredictionDiag(fn: ((r: ReplayDiag) => void) | null): void {
    this.predDiag = fn;
  }

  /** Near cars of this frame for the measurement: racer index, the drawn position, and the position the physics used for the next tick. */
  nearView(): {
    tick: number;
    alpha: number;
    drawnTick: number;
    sim: boolean;
    cars: { index: number; drawn: [number, number, number]; body: [number, number, number] }[];
  } | null {
    const pred = this.pred;
    const src = this.replica;
    if (!this.predOn || !pred || !src) return null;
    const alpha = this.predictAlpha();
    const sim = TUNING.net.prediction.near.mode !== "deadReckon";
    const snaps = src.snapshots();
    const horizon = TUNING.net.prediction.deadReckonS * TICK_RATE;
    const cars: { index: number; drawn: [number, number, number]; body: [number, number, number] }[] = [];
    for (const j of this.nearSel) {
      const other = this.racers[j]!;
      let body: [number, number, number];
      let drawn: [number, number, number];
      if (sim && this.nearSimFlag[j]) {
        body = [other.position.x, other.position.y, other.position.z];
        drawn = [other.drawnPos[0]!, other.drawnPos[1]!, other.drawnPos[2]!];
      } else {
        const pose = this.predPose;
        body = remotePoseAt(snaps, j, pred.nextKey, horizon, pose)
          ? [pose.p[0], pose.p[1], pose.p[2]]
          : [other.position.x, other.position.y, other.position.z];
        drawn = [other.position.x, other.position.y, other.position.z];
      }
      cars.push({ index: j, drawn, body });
    }
    const drawnTick = sim ? pred.nextKey - 1 + alpha : src.serverTick() - src.interpDelayTicks();
    return { tick: pred.nextKey, alpha, drawnTick, sim, cars };
  }

  /** Near-tier counters (debug API, netsim). */
  nearStats(): {
    on: boolean;
    sim: readonly number[];
    selected: readonly number[];
    replays: number;
    replayMs: number;
    enters: number;
    leaves: number;
    corrections: readonly number[];
    deltas: number;
    reseeds: number;
    reseedPos: number;
    reseedFlags: number;
    deltaMs: number;
  } {
    const n = this.nearCounters;
    return {
      on: this.predOn,
      sim: this.nearSim,
      selected: this.nearSel,
      replays: n.replays,
      replayMs: n.replayMs,
      enters: n.enters,
      leaves: n.leaves,
      corrections: n.corrections,
      deltas: n.deltas,
      reseeds: n.reseeds,
      reseedPos: n.reseedPos,
      reseedFlags: n.reseedFlags,
      deltaMs: n.deltaMs,
    };
  }

  /** Replica: shows the (interpolated) snapshot hazards and keeps the minimap marks. */
  private replicaHazards(list: readonly NetHazard[], dt: number): void {
    const marks = this.hazardMarks;
    marks.length = 0;
    const views: HazardView[] = [];
    for (const h of list) {
      marks.push({ x: h.p[0], z: h.p[2], k: h.k });
      views.push({
        id: h.id,
        k: h.k,
        x: h.p[0],
        y: h.p[1],
        z: h.p[2],
        yaw: h.yaw,
        ttl: h.ttl ?? 99,
        age: h.ag ?? 99,
        q: h.q,
      });
    }
    this.hazardFx?.sync(views, dt);
    this.syncSkyReticles(dt);
  }

  /**
   * The Skyhammer ground reticles (v26): the aim point of each live one near its end. Offline: the SkyMissile's own aim point;
   * a replica: the locked racer's position under the visual (the projectile snapshot carries no aim point, only its target).
   */
  private syncSkyReticles(dt: number): void {
    const fx = this.skyReticle;
    if (!fx) return;
    const buf = this.reticleBuf;
    let n = 0;
    const add = (ax: number, ay: number, az: number, px: number, py: number, pz: number): void => {
      const r = (buf[n] ??= { x: 0, y: 0, z: 0, above: 0, horiz: 0 });
      r.x = ax;
      r.y = ay;
      r.z = az;
      r.above = py - ay;
      r.horiz = Math.hypot(px - ax, pz - az);
      n++;
    };
    if (this.replica) {
      for (const v of this.missileVisuals.values()) {
        if (v.kind !== "skyhammer" || v.target < 0) continue;
        if (v.phase === "climb") continue;
        const a = v.aimPoint;
        if (a) {
          add(a.x, a.y, a.z, v.position.x, v.position.y, v.position.z);
          continue;
        }
        const t = this.racers[v.target]; // no aim point on the wire yet: under the locked racer
        if (t) add(t.position.x, t.position.y, t.position.z, v.position.x, v.position.y, v.position.z);
      }
    } else {
      for (const w of this.weapons) {
        if (!(w instanceof SkyMissile) || w.done || w.phase === "climb") continue;
        const a = w.aimPoint;
        add(a.x, a.y, a.z, w.position.x, w.position.y, w.position.z);
      }
    }
    buf.length = n;
    fx.sync(buf, dt);
  }

  private readonly tmpHit = new Vector3();
  private readonly tmpMuzzle = new Vector3();
  private readonly tmpAimPt = new Vector3();

  /**
   * Replica: the gatlings of the cars that fire. The flags say who fires and which way; the turret yaw slews toward the
   * target's racer (or the nose / tail), a tracer is drawn at the gun's rate and the muzzle flash is kept lit.
   */
  private updateReplicaGuns(dt: number): void {
    const T = TUNING.weapons.gatling;
    for (let i = 0; i < this.racers.length; i++) {
      const car = this.racers[i]!;
      const g = car.gun;
      let want = g.back ? Math.PI : 0;
      const tgt = g.target >= 0 ? this.racers[g.target] : undefined;
      if (g.firing && tgt) {
        const dx = tgt.position.x - car.position.x;
        const dz = tgt.position.z - car.position.z;
        want = Math.atan2(dx * car.right.x + dz * car.right.z, dx * car.forward.x + dz * car.forward.z);
      }
      g.yaw = slewAngle(g.yaw, want, T.slewRate * dt);
      g.barrel += (g.firing ? 40 : 0) * dt;
      if (!g.firing) {
        this.replicaGunClock[i] = 0;
        continue;
      }
      let clock = (this.replicaGunClock[i] ?? 0) - dt;
      while (clock <= 0) {
        clock += 1 / T.roundsPerS;
        g.rounds++;
        g.flash = T.muzzleLifeS;
        this.gunFx?.muzzle(car);
        if (this.gunFx && g.rounds % T.tracerEvery === 0) {
          car.mountWorld("roof", this.tmpMuzzle);
          const s = Math.sin(g.yaw);
          const c = Math.cos(g.yaw);
          const dx = car.forward.x * c + car.right.x * s;
          const dz = car.forward.z * c + car.right.z * s;
          if (tgt) this.tmpAimPt.set(tgt.position.x, tgt.position.y + 0.3, tgt.position.z);
          else this.tmpAimPt.set(this.tmpMuzzle.x + dx * 60, this.tmpMuzzle.y, this.tmpMuzzle.z + dz * 60);
          this.gunFx.tracer(this.tmpMuzzle, this.tmpAimPt);
        }
      }
      this.replicaGunClock[i] = clock;
    }
  }

  /** Applies one snapshot's state; `events` false skips its events (a late spectator's catch-up, see updateReplica). */
  private processSnapshot(s: NetSnapshot, events = true): void {
    if (!this.snapshotSeen) {
      this.snapshotSeen = true;
      this.partDebris?.settle(); // the damage of the first snapshot is history, not news
    }
    const rm = this.raceManager;
    s.race?.forEach((state, i) => {
      const car = this.racers[i];
      if (state && car) rm.setCarState(car, state);
    });
    s.racers.forEach((l, i) => {
      const car = this.racers[i];
      this.netRetired[i] = l.retired;
      if (car)
        rm.patchLive(car, {
          p: l.p,
          next: l.n,
          lap: l.lap,
          missed: l.missed,
          wrongWay: l.wrongWay,
          finishTime: l.finishTime,
        });
    });
    if (this.iceHoles) {
      // `holes` is absent from a server that predates ice holes (protocol v7)
      const list = (s.holes as NetHole[] | undefined) ?? [];
      this.iceHoles.setAll(
        list.map(([id, x, z, r0, born, freezeS, owner, ff]) => ({ id, x, z, r0, born, freezeS, owner, ff })),
      );
    }
    this.worldHazards?.setRocks(s.rocks ?? []);
    s.pickups.forEach((active, i) => this.pickups[i]?.setActive(active));
    // `repairs` is absent from a server that predates repair kits
    (s.repairs as boolean[] | undefined)?.forEach((active, i) => this.repairKits[i]?.setActive(active));
    if (!events) return;
    for (const e of s.events) {
      if (this.swallowedByPress(e)) continue;
      if (e.type === "phase") {
        this.phaseRt?.activate([e.id]);
        continue;
      }
      if (e.type === "repair") {
        const car = this.racers[e.car];
        if (car) this.repairFx(car);
        continue;
      }
      if (e.type === "flare") {
        const car = this.racers[e.car];
        if (car) this.flareBurstAt(car);
        continue;
      }
      if (e.type === "deploy") {
        const car = this.racers[e.car];
        if (car) {
          const p = dropPoint(this, car, e.k);
          this.deployFx(e.k, p.x, p.y, p.z, car);
        }
        continue;
      }
      if (e.type === "puncture") {
        const car = this.racers[e.car];
        if (car && this.particles) {
          const c = car.wheelContact(e.wheel);
          this.particles.punctureBurst(new Vector3(c.x, c.y + 0.1, c.z));
        }
        if (car) this.audio?.puncture(car.wheelContact(e.wheel));
        continue;
      }
      if (e.type === "iceCrack") {
        this.iceCrackFx(e.at[0], e.at[1], e.at[2], e.r);
        continue;
      }
      if (e.type === "iceOpen") {
        const h = this.iceHoles?.list.find((x) => x.id === e.id);
        if (h) this.iceOpenFx(h);
        continue;
      }
      if (e.type === "sunk") {
        const car = this.cars[e.car];
        if (car) this.sunkFx(car);
        continue;
      }
      if (e.type === "iceRim") {
        const car = this.cars[e.car];
        if (car) this.audio?.onIceEvent("rim", car.position.x, car.position.y, car.position.z);
        continue;
      }
      if (e.type === "shieldHit" || e.type === "shieldBreak") {
        const car = this.cars[e.car];
        if (car) this.shieldFx(car, e.slot, e.type === "shieldBreak");
        continue;
      }
      if (e.type === "tetherHit" || e.type === "tetherBreak") {
        this.tmpHit.set(e.at[0], e.at[1], e.at[2]);
        if (e.type === "tetherHit") this.audio?.tetherHook(this.tmpHit);
        else this.audio?.tetherSnap(this.tmpHit);
        continue;
      }
      if (e.type === "smoke") {
        const car = e.car >= 0 ? (this.cars[e.car] ?? null) : null;
        this.tmpHit.set(e.at[0], e.at[1] - 0.4, e.at[2]);
        this.particles?.smokeBurst(this.tmpHit, e.r);
        this.audio?.smokeDrop(this.tmpHit, car);
        continue;
      }
      if (e.type === "grapple") {
        const car = this.cars[e.car];
        if (car) this.audio?.grappleFire(car);
        continue;
      }
      if (e.type === "chainWrap") {
        const car = this.cars[e.car];
        if (car) this.chainWrapFxAt(car, this.tmpHit.set(e.at[0], e.at[1], e.at[2]));
        continue;
      }
      if (e.type === "dmg") {
        const kind = dmgKindFromCode(e.k);
        if (kind && this.cars[e.car]) {
          this.showDamageNumber(e.car, e.src, e.hp, e.ab, kind, e.w === 1, e.im === 1);
          // the weapon of a hit this racer dealt (the same credit as the server's ledger, from the racer's own events)
          const item = dmgItemFromCode(e.i);
          if (item && e.src === this.localRacer() && e.car !== e.src)
            this.dealtByItemMap[item] = (this.dealtByItemMap[item] ?? 0) + e.hp;
        }
        continue;
      }
      if (e.type === "bulletHit") {
        for (const h of e.h) {
          this.tmpHit.set(h[0], h[1], h[2]);
          this.gunFx?.impact(this.tmpHit, h[3] === 1);
          this.audio?.bulletImpact(this.tmpHit, h[3] === 1);
        }
        continue;
      }
      if (e.type === "kill") {
        const cause = killCauseFromCode(e.c);
        if (cause && this.cars[e.car]) {
          const k: KillEvent = { victim: e.car, killer: e.by >= 0 && this.cars[e.by] ? e.by : -1, cause };
          this.kills.push(k);
          this.killModel.push(k, this.localRacer());
          // Takedown: the server healed the car (the health replicates); only the HUD line is the client's
          const tk = this.cars[k.killer];
          if (tk && tk === this.ownCar && !tk.wrecked && (tk.spec.perk.takedownHp ?? 0) > 0)
            this.hud?.takedownFlash(tk.spec.perk.takedownHp!);
        }
        continue;
      }
      if (e.type === "worldHit" || e.type === "rockfall") continue; // the wreck is in the car state; the fall's presentation comes from the scan
      const at = new Vector3(e.at[0], e.at[1], e.at[2]);
      this.particles?.explosion(at, e.s ?? 1, e.car !== null ? (this.cars[e.car]?.velocity ?? null) : null);
      this.audio?.explosion(at, e.s ?? 1);
      this.rumbleBlast(at, e.s ?? 1);
      this.gunFx?.blast(at, e.s ?? 1);
      if ((e.s ?? 1) >= SKY_DUST_FX_MIN) this.particles?.dustRing(at, 1.7, 70);
      this.shakeFor(at, e.s ?? 1, e.car !== null && this.viewCar !== null && this.cars.indexOf(this.viewCar) === e.car);
    }
  }

  // ------------------------------------------------------------------ frame

  /** What the race audio view reads of this session (the projectiles in flight: the weapons offline, the replica's visuals online). */
  private audioHost(): RaceAudioHost {
    const replica = !!this.replica;
    const visuals = this.missileVisuals;
    const weapons = (): Weapon[] => this.weapons;
    return {
      map: this.map,
      scene: this.scene,
      racers: this.racers,
      viewCar: this.viewCar!,
      replica,
      track: this.track,
      boostPads: this.track.boostPadSpots.map((p) => ({ x: p.position.x, z: p.position.z })),
      waypoints: this.track.waypoints,
      heightAt: (x, z) => this.track.heightAt(x, z),
      projectiles(out) {
        if (replica) {
          for (const v of visuals.values())
            out.push({ key: v, kind: v.kind, x: v.position.x, y: v.position.y, z: v.position.z });
        } else {
          for (const w of weapons()) {
            if (w.done || !(w instanceof Projectile)) continue;
            out.push({ key: w, kind: w.kind, x: w.position.x, y: w.position.y, z: w.position.z });
          }
        }
      },
    };
  }

  /** v38 WP3: ghost cars and the kill cam, built once at warm-up (offline, kill cam on, desktop / tablet). */
  private buildKillCam(): void {
    const rec = this.recorder;
    const chase = this.chase;
    if (!rec || !chase || this.replica || this.killCam || !killCamOn()) return;
    this.ghosts = new GhostCars(
      this.scene,
      this.specs.map((sp, i) => {
        const c = this.carColors[i]!;
        return {
          classId: sp.carClass ?? "striker",
          color: c,
          ...(sp.look ? { look: { ...sp.look, paint: [c.r, c.g, c.b] as [number, number, number] } } : {}),
        };
      }),
    );
    this.replayOverlay = new ReplayOverlay();
    const track = this.track;
    this.killCam = new KillCam({
      scene: this.scene,
      recorder: rec,
      chase,
      ghosts: this.ghosts,
      overlay: this.replayOverlay,
      cars: this.cars,
      racerCount: this.racers.length,
      ownIndex: () => (this.ownCar ? this.cars.indexOf(this.ownCar) : -1),
      viewingOwn: () => this.viewCar === this.ownCar && !this.spectating,
      raceActive: () =>
        this.clock.phase === "racing" && !!this.ownCar && this.raceManager.finishTime(this.ownCar) === null,
      paused: () => this.paused,
      heightAt: (x, z, y) => track.heightAt(x, z, y),
      blockersNear: (x, z, r) => {
        const out = [];
        for (const o of track.obstacles) {
          if (Math.abs(o.x - x) > r || Math.abs(o.z - z) > r) continue;
          out.push({
            x: o.x,
            z: o.z,
            radius: Math.max(o.radius, o.halfAlong ?? 0, (o.length ?? 0) / 2),
            y: o.y,
            height: o.height,
          });
        }
        return out;
      },
      blast: (x, y, z, scale) => {
        const at = new Vector3(x, y, z);
        this.particles?.explosion(at, scale, null);
        this.gunFx?.blast(at, scale);
      },
    });
    this.onWreckResolved((w) => {
      this.killCam?.setEnabled(killCamOn());
      this.killCam?.onWreck(w.victim, w.killer);
    });
  }
  /** True while the kill cam replay is on screen (the App mutes rumble while it plays). */
  get killCamPlaying(): boolean {
    return this.killCam?.playing ?? false;
  }

  /** The replay recorder (debug, tests); null headless and in the tutorial. */
  get replayRecorder(): ReplayRecorder | null {
    return this.recorder;
  }
  /** v38: books a resolved wreck into the recorder (clip window source). */
  private recordWreck(w: ResolvedWreck): void {
    const car = this.cars[w.victim];
    if (!car || !this.recorder) return;
    const hp = resolvedWreckLost(this.wreckingHeld[w.victim] ? this.wreckingEv[w.victim] : undefined);
    this.recorder.noteWreck(
      { victim: w.victim, killer: w.killer, cause: w.cause, item: w.item, hp },
      car.position.x,
      car.position.y,
      car.position.z,
    );
  }
  /** What the recorder reads of the projectiles in flight (the weapons offline, the replica's visuals online): one stable function, no allocation. */
  private readonly eachProjectile = (
    cb: (p: { kind: string; position: { x: number; y: number; z: number } }) => void,
  ): void => {
    if (this.replica) {
      this.projectileCb = cb;
      this.missileVisuals.forEach(this.eachVisual); // forEach: no iterator object per frame
      return;
    }
    const ws = this.weapons;
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i]!;
      if (!w.done && w instanceof Projectile) cb(w);
    }
  };
  private projectileCb: ((p: { kind: string; position: { x: number; y: number; z: number } }) => void) | null = null;
  private readonly eachVisual = (v: MissileVisual): void => this.projectileCb?.(v);

  /** The HUD's FPS readout, measured by the App over the frames it draws (app/fpsMeter.ts). */
  private shownFps = 0;
  setFps(fps: number): void {
    this.shownFps = fps;
  }

  /** Gamepad rumble (v41; input/rumbleDriver.ts, race/rumbleFeed.ts): presentation only, never writes the sim. The App hands in its driver (null = none). */
  private rumbleSink: RumbleSink | null = null;
  setRumble(sink: RumbleSink | null): void {
    this.rumbleSink = sink;
  }
  /** One feed for the whole session; it talks to whatever sink is set now (none = silent) so a pause keeps its edge memory. */
  private readonly rumbleOut: RumbleSink = {
    pulse: (k, s) => this.rumbleSink?.pulse(k, s),
    level: (c, v) => this.rumbleSink?.level(c, v),
  };
  private readonly rumbleFeed = new RumbleFeed(this.rumbleOut);
  /** Once per rendered frame: the view car's continuous levels. Only the own car, racing, not paused or frozen. */
  private rumbleBlast(at: Vector3, scale: number): void {
    const v = this.viewCar;
    if (!v) return;
    this.rumbleFeed.blast(Math.hypot(at.x - v.position.x, at.y - v.position.y, at.z - v.position.z), scale);
  }
  private updateRumble(
    hs: {
      phase: string;
      incoming: { side: string; distance: number; safe?: boolean } | null;
    },
    dt: number,
  ): void {
    const f = this.rumbleFeed;
    const view = this.viewCar;
    const live =
      !!view && !!this.rumbleSink && view === this.ownCar && !this.paused && !this.frozen && hs.phase === "racing";
    f.frame(view === this.ownCar ? view : null, live, hs.incoming, dt);
  }

  /** Called by the App's render loop: sim ticks (unless paused), visuals, render. */
  frame(dt: number): void {
    if (this.disposed) return;
    if (this.replica) {
      this.updateReplica(dt);
      this.updateIdleWarning();
    } else if (this.paused) this.sim.reset();
    else if (this.tut) {
      const scale = this.tutorialFrame(dt);
      if (scale > 0) this.sim.update(dt * scale);
    } else this.sim.update(dt);
    this.updateSpectate(dt);

    // render interpolation: show the cars/missiles between the last two ticks (render only; root is restored
    // to the physics pose right after scene.render())
    const interp = !this.replica && !this.paused;
    if (interp) {
      const alpha = this.sim.alpha;
      for (const car of this.cars) car.applyRenderPose(alpha);
      for (const w of this.weapons) w.applyRenderPose?.(alpha);
      for (const b of this.barriers) b.applyRenderPose(alpha);
    }
    if (!this.replica) this.offlineHazards(dt);
    if (this.recorder && !this.paused)
      this.recorder.sample(dt, this.cars, this.cars.indexOf(this.ownCar!), this.eachProjectile);
    this.worldFrame(dt);
    if (this.iceFx && this.iceHoles) {
      const t = this.replica ? this.iceDisplayTick : this.tickCount + (this.paused ? 0 : this.sim.alpha);
      this.iceFx.sync(this.iceHoles.list, t, dt, this.chase?.camera.position ?? null);
    }

    if (this.worldFx || this.forces.count > 0) this.updateWorldFx(dt);
    for (const car of this.cars) car.updateVisuals(dt);
    if (!this.headless) {
      this.updateWeaponDetail();
      this.updateCarDamage();
    }
    const nightBlend = this.map.theme?.night?.blend;
    if (nightBlend && this.scenery) {
      const level = Math.round(nightLevelAt(this.clock.raceTime, nightBlend) * 64) / 64;
      if (level !== this.nightLevelApplied) {
        this.nightLevelApplied = level;
        this.scenery.setNight(level);
      }
    }
    if (!this.cameraSnapped && !this.replica) {
      // first frame of a session: sit behind the car right away instead of easing in from wherever the
      // camera was constructed (it can be far off before the first physics step has run)
      this.cameraSnapped = true;
      this.chase?.snap();
    }
    if (this.viewSnapPending) {
      // setViewCar: sit behind the new subject at its render pose of this frame
      this.viewSnapPending = false;
      this.chase?.snap();
    }
    this.chase?.setLookBack(this.lookBackHeld && !this.paused && !this.spectating); // spectating: never
    this.killCam?.update(dt); // the kill cam holds the camera while it plays: chase.update leaves it alone
    this.chase?.update(dt);
    if (this.parkedCull && this.chase && !this.headless) this.updateParkedVisibility(this.chase.camera.position);
    // trees/rocks between the chase camera and the car fade out (camera only: colliders and shadows stay)
    const view = this.viewCar;
    if (this.chase && view) {
      const p = view.renderPosition;
      this.fadeFocus.set(p.x, p.y + 0.8, p.z);
      this.scenery?.setCameraFade(this.fadeFocus, this.chase.camera.position);
    }
    this.carProbe?.update(dt);
    this.particles?.update(dt);
    this.gunFx?.update(dt, this.racers);
    this.debris?.update(dt);
    this.partDebris?.update(dt);
    this.tetherFx?.sync(this.tethers.slots, this.cars, dt);
    this.chainWrapFx?.sync(this.cars, this.time);
    if (this.snowfall && this.chase) this.snowfall.update(dt, this.chase.camera);
    if (this.rainWorld && this.chase)
      this.rainWorld.update(dt, this.chase.camera, view ?? null, this.rainNow(this.iceTickNow()));
    if (this.env && this.map.theme?.sunSweep) this.updateSunSweep();
    if (this.smokeVeil)
      this.smokeVeil.update(dt, view ? this.cars.indexOf(view) : -2, this.lookBackHeld && !this.spectating);
    if (this.tunnelLights) this.updateTunnel(dt, view);
    if (this.nightLights) this.updateNightLights(dt, view);
    for (const car of this.cars) if (car.gun.flash > 0) car.gun.flash = Math.max(0, car.gun.flash - dt);
    this.skidMarks?.update(this.time);
    this.boostSmooth += ((view?.boosting ? 1 : 0) - this.boostSmooth) * (1 - Math.exp(-6 * dt));
    this.post?.setBoost(this.boostSmooth);
    this.post?.update(view?.speedKmh ?? 0, this.chase?.cuts ?? 0);
    if (view) {
      this.updateMissedWatch(dt, view);
      const missed = this.raceManager.missed(view) || this.missedWatch.missed;
      const next = this.raceManager.nextCheckpoint(view);
      // the start line before its first crossing (progress <= 0; a replica knows that too): no globe round the car on the grid
      this.gates?.setNext(next, missed, next === 0 && !missed && this.raceManager.progress(view) <= 0);
    }
    this.gates?.update(this.time, dt);
    if (view && (this.hud || this.audio)) {
      const hs = this.hudState();
      this.hud?.update(hs);
      this.syncTouchHud(hs);
      this.killFeedFrame(dt);
      this.audio?.tetherTension(this.paused ? 0 : this.tethers.tensionOf(this.cars.indexOf(view)), dt);
      if (this.audio && (this.map.theme?.weather?.rain || this.rainOverride !== null)) {
        const ri = this.rainNow(this.iceTickNow());
        this.audio.setRain(ri, roadWetness(ri));
      }
      this.audio?.update(dt, hs);
      this.updateRumble(hs, dt);
    }
    this.scene.render();
    for (const car of this.cars) car.restorePhysicsPose();
    for (const w of this.weapons) w.restoreNode?.();
    for (const b of this.barriers) b.restorePhysicsPose();
  }

  /** Feeds the missed-gate watch with the view car's render pose (once per frame); nothing while it cannot be missing a gate. */
  private updateMissedWatch(dt: number, view: Car): void {
    const w = this.missedWatch;
    const rm = this.raceManager;
    if (this.clock.phase !== "racing" || view.wrecked || rm.finished(view) || this.spectating) {
      w.reset();
      return;
    }
    if (this.paused) return;
    const track = this.track;
    let n = track.nearest(view.renderPosition, this.missedWatchHint);
    // a stale hint (respawn, another view car): search the whole lap, like RaceManager.update
    if (this.missedWatchHint !== undefined && n.distance > 25) n = track.nearest(view.renderPosition);
    this.missedWatchHint = n.index;
    const next = rm.nextCheckpoint(view);
    const p = view.renderPosition;
    w.update(
      dt,
      p.x,
      p.y,
      p.z,
      view.renderHeading,
      n.progress * track.length,
      track.length,
      next,
      track.checkpoints[next] ?? null,
    );
  }

  /** Day maps with tunnels (browser): cars go dark inside, the headlights run only near a tunnel, the eye adapts. */
  private updateTunnel(dt: number, view: Car | null): void {
    const track = this.track;
    const L = track.length;
    let viewS = -1;
    for (let ci = 0; ci < this.cars.length; ci++) {
      const car = this.cars[ci]!;
      // last frame's waypoint is the search hint (Track.nearest falls back to the full search when it is stale)
      const n = track.nearest(car.renderPosition, this.tunnelHints[ci]);
      this.tunnelHints[ci] = n.index;
      const s = n.progress * L;
      const near = n.distance < 25;
      const dark = near ? track.inTunnel(s, n.piece) : 0;
      car.setTunnelDark(dark);
      if (car === view) this.partDebris?.setDark(dark); // parts lying in a tunnel are dark too
      if (car === view && n.distance < 60 && !n.piece) viewS = s;
    }
    const lights = this.nightLights;
    if (lights) {
      // hysteresis: on within 80 m of a portal (or inside), off beyond 110 m
      const on = viewS >= 0 && nearTunnel(track.tunnels, viewS, L, lights.isActive ? 110 : 80);
      if (on !== lights.isActive) {
        lights.setActive(on);
        for (const c of this.cars) c.setNight(on);
      }
    }
    const cam = this.chase?.camera.position;
    let depth = 0;
    if (cam) {
      const n = track.nearest(cam, this.tunnelCamHint);
      this.tunnelCamHint = n.index;
      if (n.distance < 25) depth = track.inTunnel(n.progress * L, n.piece);
    }
    stepEye(this.eye, depth, dt);
    this.post?.setEye(this.eye, depth);
  }

  /** Night maps: feeds the projectiles in flight (sim or replica) to the light pool, then moves and fades the lights. */
  private updateNightLights(dt: number, view: Car | null): void {
    const night = this.nightLights!;
    if (this.replica) {
      for (const v of this.missileVisuals.values())
        night.addProjectile(v, v.position.x, v.position.y, v.position.z, v.kind);
    } else {
      for (const w of this.weapons) {
        if (w.done || !(w instanceof Projectile)) continue;
        const p = w.position;
        night.addProjectile(w, p.x, p.y, p.z, w.kind);
      }
    }
    night.update(dt, view);
  }

  /** Offline: the ground hazards' visuals (a barrier carries its own mesh) and the minimap marks. */
  private offlineHazards(dt: number): void {
    // the records are reused frame to frame (the lists change rarely): nothing is allocated in steady state
    const marks = this.hazardMarks;
    let n = 0;
    for (const h of this.hazards.list) {
      const m = marks[n];
      if (m) {
        m.x = h.x;
        m.z = h.z;
        m.k = h.kind;
      } else marks.push({ x: h.x, z: h.z, k: h.kind });
      n++;
    }
    for (const b of this.barriers) {
      const m = marks[n];
      if (m) {
        m.x = b.position.x;
        m.z = b.position.z;
        m.k = "barrier";
      } else marks.push({ x: b.position.x, z: b.position.z, k: "barrier" });
      n++;
    }
    marks.length = n;
    if (!this.hazardFx) return;
    const views = this.hazardViews;
    let v = 0;
    for (const h of this.hazards.list) {
      const w = views[v];
      if (w) {
        w.id = h.id;
        w.k = h.kind;
        w.x = h.x;
        w.y = h.y;
        w.z = h.z;
        w.yaw = h.yaw;
        w.ttl = h.ttl;
        w.age = h.age;
      } else views.push({ id: h.id, k: h.kind, x: h.x, y: h.y, z: h.z, yaw: h.yaw, ttl: h.ttl, age: h.age });
      v++;
    }
    views.length = v;
    this.hazardFx.sync(views, dt);
    this.syncSkyReticles(dt);
  }

  /**
   * Dynamic resolution (app/dynamicResolution.ts): apply the governor factor on top of the user's renderScale. With
   * FSR (post chain, renderScale < 1) the canvas is the native base and renderScale is done by the pipeline, so the
   * factor scales the canvas itself; otherwise it multiplies renderScale. No-op headless; cheap when unchanged.
   */
  setDynamicScale(factor: number): void {
    if (this.headless) return;
    const g = this.graphics;
    const f = g.dynamicResolution ? factor : 1;
    const fsr = g.post && g.renderScale < 0.999;
    const rs = GRAPHICS_RANGES.renderScale;
    applyRenderScale(this.engine, fsr ? f : effectiveRenderScale(g.renderScale, f, rs[0]));
  }

  /** Whether the live graphics config has the governor on. */
  get dynamicResolutionEnabled(): boolean {
    return !this.headless && this.graphics.dynamicResolution;
  }

  /** Debug: render one frame immediately, without waiting for requestAnimationFrame. */
  renderNow(dt = TUNING.sim.fixedDt): void {
    if (!this.headless) this.frame(dt);
  }

  // ------------------------------------------------------------------ tutorial (docs/PLAN-v16-tutorial.md)

  /** Mounts a fresh `item` on `car` in its slot (replacing what was there) with the pickup burst; null clears the loadout. */
  grantItem(car: Car, item: ItemId | null): void {
    if (item === null) {
      car.loadout = emptyLoadout();
      return;
    }
    car.loadout[itemMeta(item).slot] = mountItem(item, car.spec.perk);
    this.particles?.pickupBurst(car.position.clone());
  }

  /** Builds (or rebuilds, on a restart) the director, wires the Rookie and the item roll override. */
  private startTutorial(): void {
    if (this.racers.length < 2) throw new Error("a tutorial race needs racers [player, Rookie]");
    const rookie = this.racers[TUTORIAL_ROOKIE]!;
    rookie.noPickups = true;
    const host = this.makeTutorialHost();
    const zones = zoneTable(this.map.tutorialZones);
    const steps = tutorialStepsFor(this.tutorialRun, this.tutorialSince);
    this.tut = new TutorialDirector(host, zones, steps);
    if (this.tutorialRun) {
      // the short "New items" run: on the road a little before the first step's zone, at a walking pace for a card
      const first = steps[0];
      const at = first?.at ? zones.get(first.at) : undefined;
      if (at !== undefined) {
        host.teleportPlayer(at - 90, 60);
        this.updateDummyWindow();
      }
    }
    this.controls[TUTORIAL_ROOKIE]!.inputOverride = this.tut.rookieInput;
    const player = this.racers[0]!;
    this.itemRollOverride = (car) =>
      car === player
        ? this.tut!.rollItem([
            player.loadout.roof?.id ?? null,
            player.loadout.front?.id ?? null,
            player.loadout.rear?.id ?? null,
          ])
        : null;
    this.strayDummyS.length = 0;
    this.gateLatch = null;
    this.frozen = false;
    this.freezeLevel = 0;
    this.tutThreat = false;
  }

  private tutorialDamage(victim: number, e: Readonly<DamageEvent>): void {
    const tut = this.tut!;
    tut.onDamage(victim, e.source, e.item, e.lost, e.absorbed);
    if (victim === TUTORIAL_ROOKIE && e.kind === "crash") {
      // a crash into a barrier the player dropped
      const r = this.racers[TUTORIAL_ROOKIE]!.position;
      for (const b of this.barriers)
        if (b.owner === 0 && Math.hypot(b.position.x - r.x, b.position.z - r.z) < 9) tut.onRookieHit("barrier");
    }
  }

  /** A missile of `rookie` that left the launcher locked on a car (the player) has lost its lock (smoke or flares). */
  private rookieLockLost(rookie: Car): boolean {
    for (const w of this.weapons)
      if (w instanceof HomingMissile && !w.done && w.ownerCar === rookie && w.launchedWithLock && w.targetCar === null)
        return true;
    return false;
  }

  /** The car that fired `w` (projectiles, grapple bolts, chain weights, hornet swarms, lying chains), null for none. */
  private weaponOwner(w: Weapon): Car | null {
    return (w as { ownerCar?: Car }).ownerCar ?? null;
  }

  /** A missile / rocket / grapple bolt of the Rookie is in flight, or its tether is latched on the player (v24). */
  private rookieShotLive(rookie: Car): boolean {
    for (const w of this.weapons) if (!w.done && w.kind !== "chainlie" && this.weaponOwner(w) === rookie) return true;
    for (const t of this.tethers.slots)
      if (t.state === "live" && t.owner === TUTORIAL_ROOKIE && (t.a.car === 0 || t.b.car === 0)) return true;
    return false;
  }

  /** Parked cars far from the camera draw nothing (browser only; after the warm-up, which compiles every car as shown). */
  private updateParkedVisibility(cam: Vector3): void {
    for (let i = this.racers.length; i < this.cars.length; i++) {
      const c = this.cars[i]!;
      const p = c.renderPosition;
      const dx = p.x - cam.x;
      const dy = p.y - cam.y;
      const dz = p.z - cam.z;
      c.setShown(parkedShown(c.isShown, dx * dx + dy * dy + dz * dz));
    }
  }

  /** Puts the parked car `carIndex` back on its spot at rest, repaired, with its tethers released and oil cleared. */
  private parkDummy(carIndex: number): void {
    const d = this.cars[carIndex]!;
    this.tethers.releaseCar(carIndex, "reset");
    d.teleport(d.spot, 0);
    d.restore();
    this.hazards.clearOily(carIndex);
    this.strayDummyS[carIndex - this.racers.length] = 0;
  }

  /** Tutorial: moves the window of pooled parked cars to the player's lap distance; a car that changes spot is parked there. */
  private updateDummyWindow(): void {
    const pool = this.dummyPool;
    if (!pool) return;
    const s = lapDistance(this.raceManager.progress(this.racers[0]!), this.track.length);
    pool.update(s, this.moveDummyFn);
  }

  private readonly moveDummyFn = (car: number, spot: number): void => {
    const n = this.racers.length;
    this.cars[n + car]!.spot = this.track.dummySpots[spot]!;
    this.parkDummy(n + car);
  };

  /**
   * A fresh attempt's world (v24): parked dummies repaired and back on their spots with their tethers released, and everything
   * the player put into the world removed: its weapons in flight (a Rookie missile survives), barriers, ground hazards, tethers
   * on the player and its smoke. Bodies of removed weapons / barriers are disposed (no Havok leak).
   */
  private tutorialResetTargets(dummies = true): void {
    const n = this.racers.length;
    if (dummies) for (let i = n; i < this.cars.length; i++) this.parkDummy(i);
    this.tethers.releaseCar(0, "reset");
    const player = this.racers[0]!;
    const keep: Weapon[] = [];
    for (const w of this.weapons) {
      if (this.weaponOwner(w) === player) {
        w.dispose();
        this.weaponIds.delete(w);
      } else keep.push(w);
    }
    this.weapons = keep;
    const barriers: Barrier[] = [];
    for (const b of this.barriers) {
      if (b.owner === 0) b.dispose();
      else barriers.push(b);
    }
    this.barriers = barriers;
    const hz = this.hazards.list;
    let w = 0;
    for (const h of hz) if (h.owner !== 0) hz[w++] = h;
    hz.length = w;
    for (const v of this.concealment.list) if (v.active && v.owner === 0) v.active = false;
    this.concealment.recount();
  }

  /** Removes every live weapon of the Rookie (disposed like `tutorialResetTargets` does) and its tethers. */
  private tutorialClearRookieShots(): void {
    const rookie = this.racers[TUTORIAL_ROOKIE]!;
    let any = false;
    for (const w of this.weapons) if (this.weaponOwner(w) === rookie) any = true;
    if (any) {
      const keep: Weapon[] = [];
      for (const w of this.weapons) {
        if (this.weaponOwner(w) === rookie) {
          w.dispose();
          this.weaponIds.delete(w);
        } else keep.push(w);
      }
      this.weapons = keep;
    }
    this.tethers.releaseCar(TUTORIAL_ROOKIE, "reset");
  }

  private makeTutorialHost(): TutorialHost {
    const player = this.racers[0]!;
    const rookie = this.racers[TUTORIAL_ROOKIE]!;
    const L = this.track.length;
    const oil = { level: 0, inSlick: false };
    let prevFuel = -1;
    let burned = 0;
    const spotOn = (distance: number) => this.track.spotAt(Math.min(Math.max(distance, 0), L - 1), 0);
    return {
      trackLength: L,
      racerCount: this.racers.length,
      sample: (o) => {
        o.s = lapDistance(this.raceManager.progress(player), L);
        o.speedKmh = player.speedKmh;
        o.x = player.position.x;
        o.z = player.position.z;
        o.offRoad = player.offRoad;
        o.drifting = player.drifting;
        o.wrecked = player.wrecked;
        o.missileWarning = this.incomingThreat(player) !== null;
        // Boost fuel burned: the rear item's charges fall while burning; the slot clears when it runs dry (called once per tick)
        const rear = player.loadout.rear;
        const fuel = rear && rear.id === "boost" ? rear.charges : -1;
        if (fuel >= 0) {
          if (prevFuel >= 0 && fuel < prevFuel) burned += (prevFuel - fuel) / FUEL_PER_S;
        } else if (prevFuel > 0) burned += prevFuel / FUEL_PER_S;
        prevFuel = fuel;
        o.boostBurnedS = burned;
        o.finished = this.raceManager.finishTime(player) !== null;
        oilSummary(rookie.oil, oil);
        o.rookieOily = oil.inSlick || oil.level > 0.15;
        o.heading = player.heading;
        const gs = grappleState(player);
        o.towing = gs.phase === PHASE_LATCHED && gs.mode === "harpoon" && gs.target >= this.racers.length;
        o.anchored = gs.phase === PHASE_LATCHED && gs.mode === "anchor";
        o.lockLost = this.rookieLockLost(rookie);
        o.rookieShotLive = this.rookieShotLive(rookie);
        o.rookie.x = rookie.position.x;
        o.rookie.z = rookie.position.z;
        o.rookie.heading = rookie.heading;
        o.rookie.speedKmh = rookie.speedKmh;
        o.rookieWrecked = rookie.wrecked;
        o.rookieStuck = rookie.stuckHint;
      },
      fixStrayDummies: (dt) => {
        const n = this.racers.length;
        const away = this.strayDummyS;
        for (let i = 0; i < this.cars.length - n; i++) {
          const d = this.cars[n + i]!;
          const sp = d.spot.position;
          if (Math.hypot(d.position.x - sp.x, d.position.z - sp.z) > STRAY_DUMMY_M) away[i] = (away[i] ?? 0) + dt;
          else away[i] = 0;
          if ((away[i] ?? 0) >= STRAY_DUMMY_S) this.parkDummy(n + i);
        }
      },
      giveItem: (id) => {
        this.grantItem(player, id); // a fresh mount: full charges, heat 0, shield hp / life full
        resetGun(player.gun);
      },
      itemCharges: (id) => {
        const m = player.loadout[itemMeta(id).slot];
        return m && m.id === id ? m.charges : 0;
      },
      resetTargets: (dummies) => this.tutorialResetTargets(dummies),
      restorePlayer: (minHealth) => {
        player.hp.clearWrap();
        player.setDamage(-1, 0); // part damage 0 (tyre punctures are wheel part damage)
        this.hazards.clearOily(0);
        this.tethers.releaseCar(0, "reset");
        player.setHealth(Math.max(player.health, minHealth * player.spec.damage.maxHealth));
      },
      // Car.capSpeed scales the previous-tick velocity too: the cut is not read as a crash by the next impact check
      capPlayerSpeed: (kmh) => {
        player.capSpeed(kmh / 3.6);
      },
      clearRookieShots: () => this.tutorialClearRookieShots(),
      strikeShield: () => {
        // from directly behind (180 deg in the car frame), the Rookie credited, no impulse: the shield takes it as a real hit
        player.applyHit({
          hp: 30,
          fromAngleDeg: 180,
          kind: "bullet",
          partGain: TUNING.damage.parts.missileGain,
          source: TUTORIAL_ROOKIE,
          item: "missile",
        });
      },
      teleportPlayer: (distance, speedKmh) => {
        player.teleport(spotOn(distance), speedKmh / 3.6);
        this.raceManager.resync(player, false);
        this.hazards.clearOily(0);
        this.chase?.snap();
      },
      setPlayerCondition: (health, front) => {
        if (health !== undefined) player.setHealth(health * player.spec.damage.maxHealth);
        if (front !== undefined) player.setDamage(partIndex("front"), front * 100);
      },
      pointAt: (distance, out) => {
        const sp = spotOn(distance);
        out.x = sp.position.x;
        out.z = sp.position.z;
      },
      rookieTeleport: (distance, speedKmh) => {
        rookie.teleport(spotOn(distance), speedKmh / 3.6);
        this.raceManager.resync(rookie, false);
        this.hazards.clearOily(TUTORIAL_ROOKIE);
      },
      rookieRestore: () => {
        rookie.restore();
        this.hazards.clearOily(TUTORIAL_ROOKIE);
      },
      rookiePark: () => {
        // behind the player, beside the road, held with both pedals (never on the line, never finishes)
        const d = lapDistance(this.raceManager.progress(player), L) - 100;
        const lateral = this.track.halfWidth + Math.min(25, this.map.boundary.distance * 0.5);
        rookie.teleport(this.track.spotAt(Math.min(Math.max(d, 0), L - 1), lateral), 0);
        this.raceManager.resync(rookie, true);
      },
      rookieFire: (id) => {
        this.grantItem(rookie, id);
        const ctl = this.controls[TUTORIAL_ROOKIE]!;
        const b = itemMeta(id).button;
        if (b === "secondary") ctl.pulseSecondary = true;
        else if (b === "front") ctl.pulseFront = true;
        else ctl.pulseUse = true;
      },
    };
  }

  /** The local racer's input sampled while frozen: the same path a tick uses (so a scripted override works), polled once. */
  private sampleFrozenInput(): InputState {
    const raw = this.driverInput(this.controls[0]!, 0);
    this.lookBackHeld = raw.lookBack; // the rear camera follows the frozen sample (the Look back gate shows it)
    return raw;
  }

  /** Feeds one frozen sample to the director; when it ends the freeze, latches the sample's buttons for the next tick. */
  private feedFrozen(dt: number): void {
    const tut = this.tut!;
    const sample = this.sampleFrozenInput();
    tut.frozenInput(sample, dt);
    if (tut.currentPhase !== "frozen" && (sample.useItem || sample.useSecondary || sample.useFront || sample.reset))
      this.gateLatch = {
        useItem: sample.useItem,
        useSecondary: sample.useSecondary,
        useFront: sample.useFront,
        reset: sample.reset,
      };
  }

  /** Public freeze switch (no sim ticks; independent of `setPaused`). The tutorial drives it itself. */
  setFrozen(frozen: boolean): void {
    this.frozen = frozen;
  }
  get isFrozen(): boolean {
    return this.frozen;
  }

  /** A tick call while frozen (headless advance / stepTick): no sim, one input sample for the director. */
  private frozenStep(): void {
    const tut = this.tut;
    if (!tut) {
      this.frozen = false;
      return;
    }
    this.feedFrozen(TUNING.sim.fixedDt);
    if (this.headless) this.syncHeadlessFreeze();
  }

  /** Headless: no ease, the world stops / runs at once (deterministic). */
  private syncHeadlessFreeze(): void {
    const tut = this.tut!;
    if (tut.currentPhase === "easingOut") tut.arrive();
    else if (tut.currentPhase === "easingIn") tut.settle();
    this.frozen = tut.currentPhase === "frozen";
    this.freezeLevel = this.frozen ? 1 : 0;
    tut.setFreezeLevel(this.freezeLevel);
  }

  /** Browser frame of a tutorial race: eases the time scale toward / away from a freeze, samples the input once while
   *  frozen. Returns the factor for the sim's frame time (0 = the world is stopped). */
  private tutorialFrame(dt: number): number {
    const tut = this.tut!;
    const target = tut.wantsFreeze ? 1 : 0;
    const step = dt / TUTORIAL_TUNING.easeS;
    let lv = this.freezeLevel;
    lv = lv < target ? Math.min(target, lv + step) : Math.max(target, lv - step);
    this.freezeLevel = lv;
    tut.setFreezeLevel(lv);
    if (tut.currentPhase === "easingOut" && lv >= 1) {
      tut.arrive();
      this.frozen = true;
    }
    if (this.frozen) {
      this.feedFrozen(dt);
      if (tut.currentPhase !== "frozen") this.frozen = false; // gate pressed (or the step was skipped)
    }
    if (tut.currentPhase === "easingIn" && lv <= 0) tut.settle();
    return this.frozen ? 0 : 1 - lv;
  }

  /** Paused: no sim ticks (time and physics freeze), the scene still renders. */
  setPaused(paused: boolean): void {
    if (paused) sharedResetConfirm().cancel();
    if (this.replica) return; // an online race never pauses
    this.paused = paused;
    this.sim.reset();
  }

  /**
   * Offline restart without rebuilding the scene (App.restart): everything `resetAll` restores (cars, damage, loadouts,
   * guns, weapons, barriers, ground hazards, pickups, boost pads, race manager, clock, countdown, skid marks, bots, the
   * sim RNG and tick count, camera snap) plus the pause flag and the held look-back. The HUD, gates, minimap and night
   * lights are derived from that state every frame, so they need nothing. The grid order and the bot field stay the
   * ones this session was created with (a rebuild drew new random ones).
   */
  restartInPlace(rngSeed?: number): void {
    if (this.disposed || this.replica) return;
    if (rngSeed !== undefined) this.rngSeed = rngSeed; // a new item sequence for the new race
    this.setPaused(false);
    this.lookBackHeld = false;
    this.setViewCar(null); // a restarted race watches the own car again (no-op unless spectating)
    this.missedWatch.reset();
    this.gates?.skipPop();
    this.resetAll({ countdown: !this.tutorialOpt });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.killCam?.dispose();
    this.killCam = null;
    this.ghosts?.dispose();
    this.ghosts = null;
    this.replayOverlay?.dispose();
    this.replayOverlay = null;
    this.recorder = null;
    this.wreckListeners.clear();
    for (const w of this.weapons) w.dispose();
    this.weapons = [];
    this.weaponIds.clear();
    for (const v of this.missileVisuals.values()) v.dispose();
    this.missileVisuals.clear();
    this.input?.dispose();
    this.hud?.dispose();
    this.gates?.dispose();
    this.post?.dispose();
    this.carProbe?.dispose();
    this.carProbe = null;
    this.nightLights?.dispose();
    this.nightLights = null;
    this.snowfall?.dispose();
    this.snowfall = null;
    this.rainWorld?.dispose();
    this.rainWorld = null;
    this.smokeVeil?.dispose();
    this.smokeVeil = null;
    this.audio?.dispose();
    this.audio = null;
    this.rumbleSink = null;
    this.particles?.dispose();
    this.gunFx?.dispose();
    this.gunFx = null;
    this.debris?.dispose();
    this.debris = null;
    this.partDebris?.dispose();
    this.partDebris = null;
    this.tetherFx?.dispose();
    this.tetherFx = null;
    this.chainWrapFx?.dispose();
    this.chainWrapFx = null;
    this.lyingViews?.dispose();
    this.lyingViews = null;
    this.tethers?.clear();
    for (const b of this.barriers) b.dispose();
    this.barriers = [];
    this.hazardFx?.dispose();
    this.hazardFx = null;
    this.skyReticle?.dispose();
    this.skyReticle = null;
    this.iceFx?.dispose();
    this.iceFx = null;
    this.hazardWarning?.dispose();
    this.hazardWarning = null;
    this.killFeedView?.dispose();
    this.killFeedView = null;
    this.eventFx?.dispose();
    this.eventFx = null;
    this.rockFx?.dispose();
    this.rockFx = null;
    this.worldHazards?.dispose();
    this.worldHazards = null;
    this.worldFx?.dispose();
    this.worldFx = null;
    this.skidMarks?.dispose();
    this.scenery?.dispose();
    this.trackDressing?.dispose();
    this.ownedAssets?.dispose();
    this.env?.dispose();
    // Havok shapes: Babylon's PhysicsBody / HavokPlugin dispose never release them, only PhysicsShape.dispose does, so
    // everything that owns a shape releases it here, after every user above is gone. Any of these may be partly built
    // (or, for the track, unassigned) when the build was cancelled: Track.createAsync disposes a half-built track itself
    // and then throws before `this.track` is set, so it is never disposed twice.
    for (const p of this.pickups) p.dispose();
    this.pickups = [];
    for (const b of this.boostPads) b.dispose();
    this.boostPads = [];
    for (const k of this.repairKits) k.dispose();
    this.repairKits = [];
    for (const c of this.cars) c.dispose();
    this.bodyToCar.clear();
    this.phaseRt?.dispose();
    this.phaseRt = null;
    (this.track as Track | undefined)?.dispose();
    this.onFinished.clear();
    this.scene.dispose();
  }

  // ------------------------------------------------------------------ debug host

  private resetAll(opts: ResetOptions = {}): void {
    for (const w of this.weapons) w.dispose();
    this.weapons = [];
    this.weaponIds.clear();
    this.bulletHits = [];
    for (const b of this.barriers) b.dispose();
    this.barriers = [];
    this.hazards.clear();
    this.concealment.clear();
    this.skyhammerLockS = 0;
    this.tethers.clear();
    this.iceHoles?.clear();
    this.worldHazards?.reset();
    this.phaseRt?.reset();
    this.iceOpening = [];
    this.icePhases.clear();
    this.iceKills.fill(0);
    this.traffic?.world.clearHazards();
    this.netEvents = [];
    if (this.withDummies) {
      this.dummyPool?.place(
        0,
        (car, spot) => (this.cars[this.racers.length + car]!.spot = this.track.dummySpots[spot]!),
      );
      for (let i = this.racers.length; i < this.cars.length; i++) this.cars[i]!.teleport(this.cars[i]!.spot, 0);
    }
    this.racers.forEach((car, i) => car.teleport(this.track.gridSpot(this.gridSlots[i]!, this.racers.length), 0));
    for (const c of this.cars) {
      c.loadout = emptyLoadout();
      c.recentRolls = [];
      resetGun(c.gun);
      c.hitCount = 0;
      c.anchor = null;
      c.restore();
    }
    for (const p of this.pickups) p.reset();
    for (const k of this.repairKits) k.reset();
    for (const b of this.boostPads) b.reset();
    this.skidMarks?.clear();
    this.traffic?.clear();
    this.time = 0;
    this.tickCount = 0;
    this.rngFn = mulberry32(this.rngSeed);
    this.inputOverride = null;
    for (const ctl of this.controls) {
      ctl.queue.clear();
      ctl.prevUse = false;
      ctl.prevSecondary = false;
      ctl.prevFront = false;
      ctl.prevReset = false;
      ctl.autopilotOverride = null;
      ctl.inputOverride = null;
      ctl.pulseUse = false;
      ctl.pulseSecondary = false;
      ctl.pulseFront = false;
      ctl.retired = false;
      ctl.fresh = false;
      ctl.drove = false;
      ctl.activity.reset();
      ctl.gateSerial = 0;
      ctl.retiredFor = null;
      ctl.bot?.setRaceSeed(this.rngSeed); // the route preference varies per race
      ctl.bot?.reset();
    }
    this.humansDoneAt = null;
    this.sim.reset();
    this.totalLaps = opts.laps ?? this.laps;
    this.raceManager.setTotalLaps(this.totalLaps);
    this.raceManager.reset();
    this.ledger.reset();
    this.wreckSeen.fill(false);
    this.killCam?.reset();
    this.recorder?.reset();
    this.killModel.clear();
    this.kills.length = 0;
    this.worldKillCause.fill(null);
    this.wreckingHeld.fill(false);
    this.recorder?.reset(); // a restarted race records from nothing
    this.clock.reset(opts.countdown && !this.tutorialOpt ? TUNING.race.countdownSeconds : 0);
    this.result = null;
    this.stopSpectating(); // a restarted race watches the own car again
    if (this.tutorialOpt) this.startTutorial(); // a fresh director: the tutorial starts over
    this.chase?.snap();
  }

  private makeDebugHost(): DebugHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- getters in the literal need the session
    const s = this;
    return {
      forceEvent: (id: string): boolean => s.worldHazards?.force(id, s.tickCount) ?? false,
      worldEvents: (): WorldEventDebug[] => {
        const wh = s.worldHazards;
        if (!wh) return [];
        const t = s.tickCount * TUNING.sim.fixedDt;
        const rows: WorldEventDebug[] = wh.events.map((re, i) => {
          const r = debugRow(re, wh.worldSeed, t, wh.forcedStart[i] ?? null);
          return {
            id: r.id,
            kind: r.kind,
            phase: r.phase,
            cycle: r.cycle,
            u: r.u,
            nextOpenS: r.nextOpenS,
            detail: r.detail,
          };
        });
        for (const z of wh.zones) {
          const live = wh.rocks?.falls.filter((f) => f.zone === z.index).length ?? 0;
          rows.push({
            id: z.id,
            kind: "rockfall",
            phase: live > 0 ? "active" : "idle",
            cycle: live,
            u: 0,
            nextOpenS: Infinity,
            detail: `${live} falls`,
          });
        }
        return rows;
      },
      mapId: this.map.id,
      engineName: this.headless ? "null" : this.engine.isWebGPU ? "webgpu" : "webgl2",
      headless: this.headless,
      get track() {
        return s.track;
      },
      get cars() {
        return s.cars;
      },
      get racers() {
        return s.racers;
      },
      grantItem: (car, item) => s.grantItem(car, item),
      smokeAt: (x, z, r) => s.smokeAtPoint(x, z, r),
      get tethers() {
        return s.tethers;
      },
      killFeed: () => ({ kills: s.kills.map((k) => ({ ...k })), lines: s.killFeedView?.text ?? [] }),
      replayState: () =>
        s.recorder
          ? {
              phase: s.killCam?.phase ?? "off",
              playing: s.killCamPlaying,
              frames: s.recorder.ring.size,
              wrecks: s.recorder.wrecks.length,
            }
          : null,
      rumble: () => (s.rumbleSink as { debug?: () => unknown } | null)?.debug?.() ?? null,
      killFeedTest: (victim, killer, cause) => {
        const c = killCauseFromCode(
          (ITEM_IDS as readonly string[]).includes(cause)
            ? (ITEM_IDS as readonly string[]).indexOf(cause)
            : ITEM_IDS.length + (ENV_KILL_CAUSES as readonly string[]).indexOf(cause),
        );
        if (!c) throw new Error(`No kill cause ${cause}`);
        s.killModel.push({ victim, killer, cause: c }, s.localRacer());
      },
      damageNumberTest: (spec) => {
        const target = spec.side === "taken" ? s.ownCar : s.cars[spec.car ?? 1];
        if (!s.hud || !target) return;
        s.hud.damageNumber({
          side: spec.side ?? "dealt",
          target,
          lost: spec.lost ?? 20,
          absorbed: spec.absorbed ?? 0,
          kind: spec.kind ?? "missile",
          wrecked: spec.wrecked ?? false,
        });
      },
      damageStats: () => s.racers.map((_, i) => structuredClone(s.ledger.stats(i)) as RacerDamageStats),
      bodyDamageStats: (reset) => s.bodyDamageStats(reset),
      get pickups() {
        return s.pickups;
      },
      get boostPads() {
        return s.boostPads;
      },
      get repairKits() {
        return s.repairKits;
      },
      time: () => s.time,
      tickCount: () => s.tickCount,
      weaponCount: () => s.weapons.length,
      racerInfo: (i) => {
        const car = s.racers[i]!;
        const rm = s.raceManager;
        return {
          control: s.specs[i]!.control,
          lap: rm.lap(car),
          nextCheckpoint: rm.nextCheckpoint(car),
          position: rm.position(car),
          finished: rm.finishTime(car) !== null,
          ...(s.controls[i]!.bot ? { ai: s.controls[i]!.bot!.debug() } : {}),
        };
      },
      checkpointCount: () => s.raceManager.checkpointCount,
      missedCheckpoint: () => s.raceManager.missed(s.racers[0]!),

      wrongWay: () => s.raceManager.wrongWay(s.racers[0]!),
      step: () => s.tick(),
      setInputOverride: (input) => {
        s.inputOverride = input;
      },
      setRacerAutopilot: (racer, on, targetSpeedKmh) => {
        s.controls[racer]!.autopilotOverride = on ? targetSpeedKmh : null;
      },
      pushInput: (racer, tick, input) => s.controls[racer]!.queue.push(tick, input),
      setRacerInput: (racer, input) => {
        s.controls[racer]!.inputOverride = input ? { ...input } : null;
      },
      pressUseItem: (racer, button) => {
        if (button === "secondary") s.controls[racer]!.pulseSecondary = true;
        else if (button === "front") s.controls[racer]!.pulseFront = true;
        else s.controls[racer]!.pulseUse = true;
      },
      setRealtime: (on) => {
        s.sim.realtime = on;
      },
      teleportCar: (i, spot: Spot, speedMs, keepRaceState) => {
        const car = s.cars[i]!;
        s.tethers.releaseCar(i, "reset");
        car.teleport(spot, speedMs);
        if (car.role === "racer") s.raceManager.resync(car, keepRaceState);
        if (car === s.viewCar) s.chase?.snap();
      },
      phase: () => s.clock.phase,
      countdown: () => s.clock.countdownLeft,
      raceTime: () => s.clock.raceTime,
      totalLaps: () => s.totalLaps,
      result: () => s.result,
      racerTimes: (i) => s.racerTimes(i),
      reset: (opts) => s.resetAll(opts),
      setViewCar: (racer) => s.setViewCar(racer),
      viewCars: () => ({
        own: s.ownCar ? s.racers.indexOf(s.ownCar) : -1,
        view: s.viewCar ? s.racers.indexOf(s.viewCar) : -1,
      }),
      spectate: (on) => s.setSpectate(on),
      spectateCycle: (dir) => s.spectateCycle(dir),
      coursePhases: () => {
        const rt = s.phaseRt;
        return {
          phases: rt ? rt.phases.specs.map((p) => p.id) : [],
          active: rt ? [...rt.active] : [],
          closedBranches: rt ? [...rt.phases.effects().closedBranches] : [],
          closures: rt ? rt.closures.map((c) => ({ ref: c.ref, from: c.from, to: c.to, piece: c.piece })) : [],
        };
      },
      firePhase: (id) => {
        const started = s.phaseRt?.fire(id) ?? [];
        for (const p of started) s.netEvents.push({ type: "phase", tick: s.tickCount, id: p });
        return started;
      },
      setRain: (intensity) => {
        s.rainOverride = intensity === null ? null : Math.min(1, Math.max(0, intensity));
        return s.rainNow(s.iceTickNow());
      },
      spectateState: () => ({
        active: s.spectating,
        target: s.spectateTarget,
        candidates: [...s.spectateCandidates()],
      }),
      jumps: () => s.jumps.state(),
      setJumpEnabled: (id, on) => s.jumps.setEnabled(id, on),
      forceZones: () => s.forceZoneState(),
      setForceLevel: (id, level) => s.forces.setLevel(id, level),
    };
  }
}
