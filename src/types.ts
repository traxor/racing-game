// Shared contracts. Every module codes against these. Do NOT change without the lead's approval.
//
// Conventions (whole codebase):
// - Units: metres, kilograms, seconds, radians. Speeds are m/s unless the name says Kmh.
// - Babylon left-handed, Y up. A car's local forward is +Z, right is +X.
// - heading = atan2(forward.x, forward.z): 0 faces +Z, positive turns toward +X (to the right).
//   Orientation from heading: Quaternion.RotationAxis(Vector3.Up(), heading).
// - steer +1 = turn right (heading increases).
// - Simulation runs in fixed ticks (TUNING.sim.fixedDt). Game logic never reads wall-clock time
//   or Math.random(); use ctx.time and ctx.rng() so headless runs are deterministic.
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { Scene } from "@babylonjs/core/scene";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { BotDebug, BotDifficulty } from "./ai/types";
import type { RaceResult } from "./app/AppState";
import type { Particles } from "./effects/Particles";
import type { RacerDamageStats } from "./race/DamageLedger";
import type { IceBlastKind } from "./race/IceHoles";
import type { TetherOpts, TetherSystem } from "./race/Tethers";
import type { TrackLayout } from "./track/TrackLayout";
import type { Car } from "./vehicle/Car";
import type { CarAssist, CarClassId } from "./vehicle/CarClass";
import type { CarTune } from "./vehicle/carTune";
import type { CarState } from "./vehicle/CarState";
import type { DamagePart } from "./vehicle/Damage";
import type { BodyZone } from "./vehicle/bodyDamage";
import type { CarLook } from "./vehicle/carLook";
import type { Concealment } from "./weapons/concealment";
import type { Loadout } from "./weapons/loadout";
import type { Weapon } from "./weapons/Weapon";

export interface InputState {
  /** 0..1 */
  throttle: number;
  /** 0..1. Brakes while moving forward; reverses once (almost) stopped. */
  brake: number;
  /** -1 (left) .. +1 (right) */
  steer: number;
  /** Held: drift / handbrake. */
  drift: boolean;
  /** Held state of the Primary fire button (roof weapon). Presses fire on the rising edge, holds/releases are routed
   *  to the item (handled in RaceSession via pickups/ItemTypes). */
  useItem: boolean;
  /** Held state of the Secondary fire button (the rear item). */
  useSecondary: boolean;
  /** Held state of the Front fire button (the front item; v23). */
  useFront: boolean;
  /** Held: rear camera, and roof weapons that can fire backward aim backward. */
  lookBack: boolean;
  /** Held state of the reset-car button (rising edge handled in RaceSession). */
  reset: boolean;
}

export const NEUTRAL_INPUT: Readonly<InputState> = Object.freeze({
  throttle: 0,
  brake: 0,
  steer: 0,
  drift: false,
  useItem: false,
  useSecondary: false,
  useFront: false,
  lookBack: false,
  reset: false,
});

/** Havok collision filter bits (shape.filterMembershipMask / filterCollideMask). */
export const CollisionGroup = {
  GROUND: 1, // drivable surface (terrain, road). Wheel rays collide with GROUND | ICE (GROUND_QUERY).
  WALL: 2, // track barriers
  CAR: 4, // car chassis
  PROJECTILE: 8, // missiles
  TRIGGER: 16, // pickup boxes, boost pads (trigger shapes)
  PROP: 32, // barriers (dynamic props): collide with cars, ground, walls and other props, never with wheel rays
  /**
   * Ice (the ploughed ice lane and the lake's ice sheet, docs/PLAN-v8-snow.md): ICE ONLY, never together with GROUND, so
   * a car / prop that sinks through a hole can drop ICE from its collide mask and fall. Everything that should stand on
   * ice includes ICE in its collide mask (cars, barriers, projectiles) and every ground query (wheel rays, hitscan,
   * drop-point rays) asks for `GROUND_QUERY` = GROUND | ICE.
   */
  ICE: 64,
  /**
   * Ground made of one solid shape (jump ramps, moving bridge decks), always together with GROUND: a car the ground guard holds off
   * the road drops GROUND | ICE from its collide mask for the tick (the seams of the road mesh) and still hits these.
   */
  SOLID: 128,
} as const;

/** Mask of every walkable surface for ground queries: the terrain and road (GROUND) and ice. */
export const GROUND_QUERY = CollisionGroup.GROUND | CollisionGroup.ICE;

/** A position on the ground plus a facing direction. */
export interface Spot {
  position: Vector3;
  heading: number;
}

/** Every item a box can give (one entry per TUNING.weapons.items key). */
export const ITEM_IDS = [
  "missile",
  "darts",
  "tailgunner",
  "hornet",
  "flares",
  "gatling",
  "ramplate",
  "rearguard",
  "oil",
  "spikes",
  "barrier",
  "mine",
  "boost",
  "smoke",
  "chainshot",
  "grapple",
  "skyhammer",
] as const;
export type ItemId = (typeof ITEM_IDS)[number];

/** Passed to gameplay objects so they can reach the rest of the game without importing RaceSession. */
export interface GameContext {
  readonly scene: Scene;
  readonly track: TrackLayout;
  /** All cars: player first, then dummies. */
  readonly cars: readonly Car[];
  /** The car the camera/HUD follow (the local racer unless RaceSession.setViewCar moved it to another racer), or null
   *  (headless). Presentation only: gameplay code must not depend on it. */
  readonly viewCar: Car | null;
  /** null in headless mode. Always call as ctx.particles?.x(). */
  readonly particles: Particles | null;
  /** Simulated seconds since start/reset. */
  readonly time: number;
  /** Deterministic RNG, 0..1. */
  rng(): number;
  carFromBody(body: PhysicsBody): Car | undefined;
  /** Registers a weapon; RaceSession calls update(dt) each tick and dispose() once done. */
  spawnWeapon(weapon: Weapon): void;
  /** An explosion happened at `at` (sim event; `struck` = the car hit directly, if any). The session turns it into presentation, e.g. camera shake by
   *  the distance to the view car. No-op headless. */
  explosionAt(at: Vector3, struck?: Car | null, scale?: number): void;
  /** Every weapon in flight (read-only: the flares look for the homing ones aimed at their owner). */
  readonly liveWeapons: readonly Weapon[];
  /**
   * One gatling round left `from` and ended at `to` (sim event): `hit` says what it struck. Presentation only: the
   * session draws tracers, sparks and dust (no-op headless) and batches the hits into a NetEvent for replicas.
   */
  gunRound(owner: Car, from: Vector3, to: Vector3, hit: "none" | "ground" | "car", tracer: boolean): void;
  /**
   * v31: a blast of `radius` / `hp` went off at `at` (sim event, weapons/blast.ts detonate): near a cliff of a rockfall zone with
   * `triggerByBlast` it starts a fall credited to `owner` (car index), and it damages resting boulders. Optional: absent on hosts
   * without world hazards.
   */
  worldBlast?(at: Vector3, radius: number, hp: number, owner: number): void;
  /** `car` fired flares (sim event: the burst behind it is presentation; replicas get it as a NetEvent). */
  flareAt(car: Car): void;
  /** 1-based race position of a car (by track progress; in an arena the place by score, shared by level racers). */
  racePosition(car: Car): number;
  /** v26: the car is a racer still in the race: not finished, not retired / left (parked dummies: false). Wrecked cars count (they respawn). */
  racerActive(car: Car): boolean;
  /**
   * A blast of `kind` went off at `at` (sim event, from weapons/blast.ts detonate): over ice and within TUNING.ice.holes.surfaceReach
   * of the surface it breaks the ice (race/IceHoles.ts). `owner` = car index of the shooter (-1 = nobody). A no-op on maps
   * without ice.
   */
  breakIce(at: Vector3, kind: IceBlastKind, owner: number): void;
  /** The smoke volumes (weapons/concealment.ts): the shared query for locks, bots, the veil, the minimap and the nametags. */
  readonly concealment: Concealment;
  /** `owner` dropped smoke behind it (sim event, from the Smoke item): a burst (tap) or a trail puff (`puff`). Spawns the volume in `concealment`. */
  dropSmoke(owner: Car, puff: boolean): void;
  /** A Chain shot wrapped `car` at `at` (sim event, weapons/chainshot.ts): sparks and the clank. No-op headless. ONLINE (later): a `chainWrap` NetEvent. */
  chainWrapAt(car: Car, at: Vector3): void;
  /** `owner` drops a rear deployable behind it (sim event): oil, spikes and mine are ground hazards, the barrier a physics block. */
  deploy(owner: Car, kind: DeployKind): void;
  /** True only while a client predicts its own car (RaceSession.stepPredicted): item presses run their car-local part
   *  only, nothing is spawned, fired or dropped. Absent / false in every authoritative tick. */
  readonly predicting?: boolean;
  /** Predicting client only: a predicted press of `item` on `car` used a charge (the press whose result is the server's). The session
   *  plays its feedback once per predicted tick (v20 WP4); a no-op for every car but the own one. */
  notePredictedPress?(car: Car, item: ItemId, aim: "front" | "back"): void;
  /** Seconds left of the Skyhammer supply cooldown: after any launch no box rolls one for TUNING.weapons.skyhammer.rollCooldownS
   *  (the whole field shares it; items already mounted are not affected). Absent = 0. */
  readonly skyhammerLockS?: number;
  /** Battle arena (v0.60.1): the box rolls from `TUNING.arena.roll` (flat weights: race positions mean nothing there). Absent = a race. */
  readonly arenaRoll?: boolean;
  /** A Skyhammer was launched (sim event, weapons/Skyhammer.ts): starts the supply cooldown. Optional: unit-check contexts omit it. */
  skyhammerLaunched?(): void;
  /** Tutorial only: the item a box gives `car` instead of rolling (null / absent = a normal roll; item rows still give one item per pass). */
  itemRollOverride?: ((car: Car) => ItemId | null) | null;
  /** The tether pool (v23, race/Tethers.ts): `attachCars` / `attachAnchor` / `release` / `releaseCar` / `forCar`, and
   *  `findAnchor(carIndex)` = the solid obstacle (tree, rock, building) a car would hook, as a world point on its surface.
   *  Car indices are positions in `cars`. */
  readonly tethers: TetherSystem;
  /** The Grapple threw its bolt (sim event: the launch cue; `mode` = what the probe said). Optional: unit-check contexts omit it. */
  grappleFired?(owner: Car, mode: "harpoon" | "anchor" | "miss"): void;
}

/** The rear deployables (the item ids whose press drops something on the road). */
export type DeployKind = "oil" | "spikes" | "barrier" | "mine";

// ---------------------------------------------------------------- racers

/** Who drives a racer. local: this machine's keyboard/gamepad. autopilot: the built-in waypoint driver (bots).
 *  ai: the racing-line bot (src/ai/BotDriver), skill from `ai.difficulty`.
 *  external: inputs pushed per tick from outside (network/server path; DebugApi.pushInput). */
export type RacerControl = "local" | "autopilot" | "ai" | "external";

/** One racer of a session (fixed at creation, grid order). Cars are indexed racers first, then the map's dummies. */
export interface RacerSpec {
  name: string;
  control: RacerControl;
  /** Linear paint albedo. Default: a palette colour by grid slot. */
  color?: [number, number, number];
  /** v37: the cosmetic look (finish, second colour, livery, rim, tint; carLook.ts). Its `paint` is `color`. Default: plain paint. */
  look?: CarLook;
  /** Avatar id (race/avatars.ts) shown on the scoreboard and results. Default: the avatar of `name` (a bot's fixed one). */
  avatar?: string;
  /** autopilot only: target speed. Default TUNING.autopilot.targetSpeedKmh. */
  autopilotSpeedKmh?: number;
  /** autopilot only: cornering limit (m/s^2) of its speed profile. Default TUNING.autopilot.lateralAccel. */
  autopilotLateralAccel?: number;
  /** autopilot only, maps with route branches (v31 WP4b): the route it drives: a branch id, or "main" for the main road
   *  through every branch's range. Default: the nearest road (the main road unless it starts on a branch). */
  autopilotRoute?: string;
  /** Car class (vehicle/CarClass.ts). Default striker. */
  carClass?: CarClassId;
  /** ai only: the bot's difficulty. Default "medium". */
  ai?: { difficulty: BotDifficulty };
  /**
   * The car's performance bonus (expert bots; vehicle/CarClass.ts `CarAssist`). Default: an "ai" racer gets its difficulty's
   * (`botAssist`), everyone else none. An online replica / a mirror of such a race sets it on the "external" copy of a bot.
   */
  assist?: CarAssist;
  /** Upgrades (vehicle/carTune.ts): the car's tuned spec. Default stock; replaces `assist` (they never stack). */
  tune?: CarTune;
  /** Drives through item boxes and repair kits without taking them (the tutorial's Rookie; always set for it there). */
  noPickups?: boolean;
}

/** Default when RaceSessionOptions.racers is omitted: today's single player. */
export const DEFAULT_RACERS: readonly RacerSpec[] = Object.freeze([{ name: "You", control: "local" }]);

// ---------------------------------------------------------------- debug / verification API

export interface CarSnapshot {
  name: string;
  pos: [number, number, number];
  speedKmh: number;
  /** Gearbox: gear (-1 R, 0 N, 1..n) and engine RPM. */
  gear: number;
  rpm: number;
  /** Signed speed along the car's forward axis, m/s. */
  forwardSpeed: number;
  /** Signed speed along the car's right axis, m/s. */
  lateralSpeed: number;
  heading: number;
  /** Yaw rate about the car's up axis, rad/s (+ = turning right, heading increasing). 0 on online replicas. */
  yawRate: number;
  /** Heading minus the planar velocity direction, rad (+ = nose right of travel, e.g. drifting right); 0 below 1 m/s. */
  slipAngle: number;
  /** Powerslide phase (src/vehicle/driftModel.ts DRIFT_*: 0 idle, 1 entering, 2 holding, 3 exiting). */
  driftPhase: number;
  /** World Y of the car's up axis: 1 upright, 0 on its side, -1 on its roof. */
  upY: number;
  wheelsGrounded: number;
  /** The "press R to reset" hint is showing (undrivable and still for TUNING.car.stuck.seconds). */
  stuckHint: boolean;
  boosting: boolean;
  drifting: boolean;
  /** The roof item id (the pre-loadout single held item), or null. Kept so scenarios can keep reading it. */
  heldItem: ItemId | null;
  /** Everything mounted on the car (roof / front / rear). */
  loadout: Loadout;
  hitCount: number;
  /** Wheels whose ray hit the terrain (grass/dirt) instead of the road. */
  wheelsOffRoad: number;
  /** 2+ wheels off the road: off-road grip/drag apply. */
  offRoad: boolean;
  /** Hit points, 0..the car's maxHealth (CarSpec.damage). */
  health: number;
  /** Health reached 0 (or the engine is destroyed): no control, smoking; respawns after TUNING.damage.wreckSeconds. */
  wrecked: boolean;
  /** Damage per part, 0..100 (src/vehicle/Damage.ts): scenario paths like "racers.1.damage.fl". */
  damage: Record<DamagePart, number>;
  /** v35 body damage level 0..7 per zone (src/vehicle/bodyDamage.ts BODY_ZONES): what the car shows (a client: the server's value). Paths like "racers.1.bodyDamage.front". */
  bodyDamage: Record<BodyZone, number>;
  /** Top speed without boost after engine damage, km/h. */
  topSpeedKmh: number;
  /** Water depth at the car (water level - ground height under the car), metres; 0 on dry land. */
  waterDepth: number;
  /** Breakable ice (frozen-lake maps): the car's chassis ignores ice while "falling" through a hole, "sunk" once under it. */
  iceState?: "none" | "falling" | "sunk";
  /** "drowned" / "fell" while the car is wrecked by a sunk wreck / a chasm fall, else null/absent. */
  wreckCause?: string | null;
  /** The car's class. */
  carClass: CarClassId;
  /** Hit point pool of the class. */
  maxHealth: number;
  /** maxHealth / armor, rounded to 0.1: how much damage the car takes to wreck, in Striker HP. */
  effectiveHp: number;
}

export interface RacerSnapshot extends CarSnapshot {
  control: RacerControl;
  /** Completed laps. */
  lap: number;
  nextCheckpoint: number;
  /** 1-based race position. */
  position: number;
  finished: boolean;
  /** ai racers only: the bot's debug view. */
  ai?: BotDebug;
}

/** Input of `DebugApi.damageNumberTest`: defaults dealt / car 1 / 20 HP / no shield / missile / not wrecking. */
export interface DamageNumberTestSpec {
  side?: "dealt" | "taken";
  car?: number;
  lost?: number;
  absorbed?: number;
  kind?: "missile" | "rocket" | "crash" | "bullet" | "spikes" | "water" | "fall" | "world";
  wrecked?: boolean;
}

/** One row of `DebugApi.worldEvents()`. */
export interface WorldEventDebug {
  id: string;
  kind: "train" | "aircraft" | "bascule" | "crane" | "rockfall";
  phase: "idle" | "warn" | "active" | "clear";
  /** The cycle index (-2 = forced, -1 = none; rockfall: live falls). */
  cycle: number;
  /** Seconds since the cycle started (negative: warning lead). */
  u: number;
  /** Seconds until the next occupied window of the first crossing opens (negative: open now; Infinity: none). */
  nextOpenS: number;
  detail: string;
}

export interface DebugSnapshot {
  /** Id of the map this session is running. */
  mapId: string;
  time: number;
  /** Ticks run since reset. The next advance() step runs tick number `tick` (DebugApi.pushInput). */
  tick: number;
  /** racers[0] (the local racer in a normal session). Every player* field below refers to it. */
  player: CarSnapshot;
  /** All racers in grid order (racers[0] is `player`). */
  racers: RacerSnapshot[];
  /** The map's parked dummy cars (not racers). */
  dummies: CarSnapshot[];
  /** Damage stats of every racer, grid order (race/DamageLedger.ts; unrounded copies). */
  damage: RacerDamageStats[];
  /** Live weapons (missiles in flight). */
  weapons: number;
  pickups: { pos: [number, number, number]; active: boolean }[];
  repairKits: { pos: [number, number, number]; active: boolean }[];
  boostPads: { pos: [number, number, number]; heading: number }[];
  /** Completed laps of the player. */
  lap: number;
  /** Player progress round the track, 0..1. */
  progress: number;
  /** Distance of the player from the track centreline, metres. */
  offCentre: number;
  engine: string;
  headless: boolean;
  /** Race flow (src/race/RaceClock.ts). */
  phase: RacePhase;
  /** Seconds left in the countdown (0 once racing). */
  countdown: number;
  /** Race time since GO, seconds; frozen at the player's finish time once finished. */
  raceTime: number;
  /** Laps the race is run over (the session's laps, or reset({ laps })). */
  totalLaps: number;
  /** Player checkpoints (src/race/Checkpoints.ts): index of the gate the player must pass next
   *  (0 = the start/finish line, i.e. all gates of this lap passed). */
  nextCheckpoint: number;
  checkpointCount: number;
  /** The player crossed a later gate while `nextCheckpoint` is still missing; cleared once it is passed. */
  missedCheckpoint: boolean;
  /** Driving against the track direction for longer than TUNING.race.checkpoints.wrongWaySeconds. */
  wrongWay: boolean;
}

/**
 * countdown: cars held (player input forced to brake), no laps/time counted.
 * racing: from GO until the player completes the last lap.
 * finished: the player crossed the line; a cool-down autopilot drives on and RaceSession.onFinished
 * fires TUNING.race.finishDelaySeconds (sim time) later.
 */
export type RacePhase = "countdown" | "racing" | "finished";

export interface ResetOptions {
  /** Start with the 3-2-1 countdown (the browser race start). Default false: straight to racing. */
  countdown?: boolean;
  /** Override the lap count of the race (e.g. 1 for a finish scenario). Default: the session's laps. */
  laps?: number;
}

/** Exposed as game.debug, and as window.__game in the browser. */
export interface DebugApi {
  snapshot(): DebugSnapshot;
  /** Runs round(seconds / fixedDt) sim ticks synchronously, without rendering. */
  advance(seconds: number): DebugSnapshot;
  /** Overrides player input (merged over NEUTRAL_INPUT). null returns control to keyboard/gamepad. */
  setInput(input: Partial<InputState> | null): void;
  /** Simple waypoint-following driver for the player. Overrides setInput and the keyboard. */
  setAutopilot(on: boolean, targetSpeedKmh?: number): void;
  /** Puts the player on the ground at (x, z), upright, facing heading, moving forward at speedMs.
   *  A teleport never counts as crossing a gate. By default the checkpoint state is resynced to the
   *  new position (next gate = the first gate ahead of it, missed flag cleared); keepRaceState = true
   *  keeps it (used to test shortcuts). */
  teleport(x: number, z: number, heading: number, speedMs?: number, keepRaceState?: boolean): void;
  /** Forces the HUD's button prompts to a device (and pad style); null clears the force. */
  setInputDevice(device: "kbm" | "pad" | "touch" | null, style?: "xbox" | "playstation" | "generic"): void;
  /** The session's track (read-only queries: checkpoints, boundary, obstacles, heights). */
  track(): TrackLayout;
  /** Sets the player's health (0 wrecks the car on the next tick). */
  setHealth(hp: number): void;
  /** Sets the player's damage of one part, or "all" (0..100; engine 100 wrecks on the next tick). */
  setDamage(part: DamagePart | "all", pct: number): void;

  // --- several racers (car index: racers first in grid order, then the dummies)
  /** Queues racer `racer`'s input for tick `tick` (see DebugSnapshot.tick). A tick without an input repeats the
   *  last one received. For external racers (and as a debug override, any racer whose control is not local). */
  pushInput(racer: number, tick: number, input: Partial<InputState>): void;
  /** Holds `input` (fields merged over the racer's driver input, any control) from the next tick until cleared with
   *  null (sandbox "input" step). Reset by reset(). */
  setRacerInput(racer: number, input: Partial<InputState> | null): void;
  /** A direct homing-missile hit on `car` without flying one: Car.onHit with the same impulse HomingMissile applies
   *  (explosionImpulse, upFraction up, the rest horizontal away from the burst), the burst `hitRadius` from the car
   *  centre on the side `fromAngleDeg` in the car frame (0 front, 90 right, 180 rear = default, a chasing missile). */
  missileHit(car: number, fromAngleDeg?: number): void;
  /** Presses Primary fire (default) or Secondary fire once for `racer`: the next tick on which the button was up
   *  presses it (rising edge). */
  pressUseItem(racer: number, button?: "primary" | "secondary" | "front"): void;
  /** Autopilot override for one racer (any control); off returns it to its own control. */
  setRacerAutopilot(racer: number, on: boolean, targetSpeedKmh?: number): void;
  /** teleport() for any car (racer or dummy); racers resync their checkpoint state unless keepRaceState. */
  teleportCar(car: number, x: number, z: number, heading: number, speedMs?: number, keepRaceState?: boolean): void;
  setCarHealth(car: number, hp: number): void;
  /** setDamage() for any car. */
  setCarDamage(car: number, part: DamagePart | "all", pct: number): void;
  /** v35: sets one body damage zone (BODY_ZONES name or index) to a level 0..7 on `car` (default 0, the player's). Looks only: no HP, part or handling change. */
  setBodyDamage(zone: BodyZone | number, level: number, car?: number): void;
  /** v35 debug: sets EVERY body zone of `car` (default 0, the player's) to `level` (default 4), to look at damage without crashing. Level 0 repairs the body. */
  damageDemo(level?: number, car?: number): void;
  /** v35 debug: how many body damage updates ran and what each cost in ms (mean, p95, max of the last 600), and how many cars have a deformable body (the Car damage setting at the race start). `reset` clears the counts. */
  bodyDamageStats(reset?: boolean): {
    updates: number;
    meanMs: number;
    p95Ms: number;
    maxMs: number;
    shapes: number;
    /** flying parts / wreck wheels / sparks: counts and CPU ms since the last reset (null: not built) */
    parts: {
      frames: number;
      throws: number;
      shards: number;
      wheels: number;
      sparks: number;
      scrapes: number;
      sounds: number;
      observeMs: number;
      updateMs: number;
      drawMs: number;
      maxThrowMs: number;
    } | null;
  };
  /** A hit of `hp` struck from `angleDeg` in the car frame (0 front, 90 right, 180 rear, -90 left), through the crash
   *  attribution path (HP pool + parts) without physics. */
  applyImpactAt(car: number, angleDeg: number, hp: number): void;
  /** Mounts a fresh `item` in its slot (replacing what was there); null clears the car's whole loadout. */
  giveItemTo(car: number, item: ItemId | null): void;
  /** Debug: shows a floating damage number as if the sim had reported the hit (HUD only, no damage). `car` is the target's
   *  index in the car list; side "taken" targets your own car whatever `car` says. */
  damageNumberTest(spec: DamageNumberTestSpec): void;
  /** Kill feed: every wreck of this race (victim, killer -1 = nobody, cause: an item id or crash / water / ice / fall / train /
   *  aircraft / bridge / container / rockfall / world / wreck) and the lines the HUD shows now. */
  killFeed(): { kills: { victim: number; killer: number; cause: string }[]; lines: string[] };
  /** Debug: puts a line on the kill feed (HUD only; nothing is wrecked). `killer` -1 = nobody. */
  killFeedTest(victim: number, killer: number, cause: string): void;
  /** Gamepad rumble (v41): the driver's state (active, vibration, strong / weak now, sends, pad, recent pulses); null without a driver. */
  rumble(): unknown;
  /** Render-pose round trip on every car (applyRenderPose(alpha) then restorePhysicsPose()): what a rendered frame
   *  does to the cars. Must never change the sim (scenario renderPoseNoSimEffect). */
  renderPoseCycle(alpha: number): void;
  /** Full serializable state of a car (src/vehicle/CarState.ts). */
  carState(car: number): CarState;
  /** Restores a car to a state from carState() (no impact damage from the jump). */
  setCarState(car: number, state: CarState): void;

  giveItem(item: ItemId | null): void;
  /** Debug: drops a smoke cloud (a burst of radius `r`, default TUNING.weapons.smoke.burstRadiusM) at ground (x, z); no owner. Returns the volume count. */
  smokeAt(x: number, z: number, r?: number): number;
  /** false: the render loop stops ticking the sim; only advance() moves time. Default true. */
  setRealtime(on: boolean): void;
  /** Restores the initial state: cars at their spots and at rest, items/hit counts/laps cleared,
   *  pickups active, weapons removed, time/tick 0, rng reseeded, input override and autopilot off (every racer:
   *  queued inputs cleared, per-racer autopilot overrides off, racers on their grid slots).
   *  Race flow: phase "racing" with raceTime 0 unless opts.countdown; result cleared. Every car at full
   *  health, not wrecked. */
  reset(opts?: ResetOptions): void;
  /** The result RaceSession.onFinished delivered for the current race (since the last reset), or null. */
  raceResult(): RaceResult | null;
  /** Completed lap times (cool-down laps after the finish do not count) and finish time (null while racing) of racer `racer`. */
  racerTimes(racer: number): { lapTimes: number[]; finishTime: number | null };
  /** Points the camera subject (camera, listener, probe, headlights, HUD subject, nametags, minimap) at racer `racer`,
   *  or back at the own car with null (RaceSession.setViewCar; presentation only, nothing is built). False for an index
   *  that is not a racer. */
  setViewCar(racer: number | null): boolean;
  /** Racer index of the own car and of the view car (-1 = none: headless before setViewCar). */
  viewCars(): { own: number; view: number };
  /** Spectator mode (RaceSession.setSpectate): true starts it now (if another car is racing, even while the own car
   *  races), "auto" starts it once the own racer finishes / retires (the online default), false ends it and keeps it off
   *  (the offline default). Returns whether spectator mode is on. */
  spectate(on: boolean | "auto"): boolean;
  /** Next (1) / previous (-1) spectated car, as the spectate keys do; false when not spectating or inside the cooldown. */
  spectateCycle(dir: 1 | -1): boolean;
  /** Debug (v31 WP5): overrides the rain intensity (0..1) in the sim and the render, null = the map's own; returns the intensity now. */
  setRain(intensity: number | null): number;
  /** Spectator mode now: on, the watched racer (null = the own car) and the cars still racing (by position). */
  spectateState(): { active: boolean; target: number | null; candidates: number[] };
  /** Debug (v31): starts world event / rockfall zone `id` (map `events` / `rockfall`) now: an event's next cycle begins in 0.2 s,
   *  a rockfall's rumble in 0.2 s. False for an unknown id or a map without world hazards. Offline / sandbox only (not replicated). */
  forceEvent(id: string): boolean;
  /** Debug (v31): the state of every world event and rockfall zone now (phase, cycle, seconds into it, next opening). [] on maps without any. */
  worldEvents(): WorldEventDebug[];
  /** Course phases (v31 WP4a): the map's phase ids, the ones that started (in order), the closed branches and the closed lane spans. */
  coursePhases(): {
    phases: string[];
    active: string[];
    closedBranches: string[];
    closures: { ref: string; from: number; to: number; piece: number }[];
  };
  /** Debug (v31 WP4a): starts the phases an event id triggers (or the phase of that id). Returns the phase ids started. */
  firePhase(id: string): string[];
  /** Mandatory jumps (v31, race/Jumps.ts): id, enabled, lip / gap / run-up metres, design speeds, falls, assist ticks. */
  jumps(): {
    id: string;
    enabled: boolean;
    lip: number;
    gap: number;
    far: number;
    runUp: number;
    vReqKmh: number;
    vDesignKmh: number;
    landingTo: number;
    falls: number;
    assistTicks: number;
    maxLipSpeed: number;
  }[];
  /** Switches a conditional jump on / off by id (the hook a world event uses); false for an unknown id. */
  setJumpEnabled(id: string, on: boolean): boolean;
  /** Force zones (v31, race/ForceZones.ts): id, current duty level 0..1, strength (N/m^2), look. */
  forceZones(): { id: string; level: number; strength: number; look: string }[];
  /** Sets the level of an `external` force zone (0..1); false for an unknown id. */
  setForceLevel(id: string, level: number): boolean;
  /** Debug (v23): ties car `a` to car `b` (kind "harpoon": a's front bumper to b's rear bumper) or to a world point
   *  (kind "anchor"). `opts` overrides the tether numbers (rest length, stiffness, reel, break limits, TTL ...). Returns the
   *  tether id, or -1 when the pool is full. */
  tether(a: number, b: number | { x: number; y: number; z: number }, opts?: TetherOpts): number;
  /** Debug: releases tether `id` (cause "manual"), or every tether without an id. Returns how many were live. */
  untether(id?: number): number;
  /** Debug: the live and snapping tethers (id, kind, state, cause, ends' cars, tension N, length m, rest m, age s). */
  tethers(): {
    id: number;
    kind: string;
    state: string;
    cause: string | null;
    carA: number;
    carB: number;
    tension: number;
    length: number;
    rest: number;
    age: number;
  }[];
}
