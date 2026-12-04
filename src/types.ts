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
import type { RaceResult } from "./app/AppState";
import type { Particles } from "./effects/Particles";
import type { TrackLayout } from "./track/TrackLayout";
import type { Car } from "./vehicle/Car";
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
  /** Held state of the use-item button. Items fire on the rising edge (handled in RaceSession). */
  useItem: boolean;
  /** Held state of the reset-car button (rising edge handled in RaceSession). */
  reset: boolean;
}

export const NEUTRAL_INPUT: Readonly<InputState> = Object.freeze({
  throttle: 0,
  brake: 0,
  steer: 0,
  drift: false,
  useItem: false,
  reset: false,
});

/** Havok collision filter bits (shape.filterMembershipMask / filterCollideMask). */
export const CollisionGroup = {
  GROUND: 1, // drivable surface. Wheel rays collide ONLY with this.
  WALL: 2, // track barriers
  CAR: 4, // car chassis
  PROJECTILE: 8, // missiles
  TRIGGER: 16, // pickup boxes, boost pads (trigger shapes)
} as const;

/** A position on the ground plus a facing direction. */
export interface Spot {
  position: Vector3;
  heading: number;
}

export type ItemId = "missile";

/** Passed to gameplay objects so they can reach the rest of the game without importing RaceSession. */
export interface GameContext {
  readonly scene: Scene;
  readonly track: TrackLayout;
  /** All cars: player first, then dummies. */
  readonly cars: readonly Car[];
  readonly player: Car;
  /** null in headless mode. Always call as ctx.particles?.x(). */
  readonly particles: Particles | null;
  /** Simulated seconds since start/reset. */
  readonly time: number;
  /** Deterministic RNG, 0..1. */
  rng(): number;
  carFromBody(body: PhysicsBody): Car | undefined;
  /** Registers a weapon; RaceSession calls update(dt) each tick and dispose() once done. */
  spawnWeapon(weapon: Weapon): void;
  /** Camera hit shake, 0..1. No-op in headless mode. */
  shakeCamera(amount: number): void;
  /** 1-based race position of a car (slice: by track progress). */
  racePosition(car: Car): number;
}

// ---------------------------------------------------------------- debug / verification API

export interface CarSnapshot {
  name: string;
  pos: [number, number, number];
  speedKmh: number;
  /** Signed speed along the car's forward axis, m/s. */
  forwardSpeed: number;
  /** Signed speed along the car's right axis, m/s. */
  lateralSpeed: number;
  heading: number;
  /** World Y of the car's up axis: 1 upright, 0 on its side, -1 on its roof. */
  upY: number;
  wheelsGrounded: number;
  boosting: boolean;
  drifting: boolean;
  heldItem: ItemId | null;
  hitCount: number;
  /** Wheels whose ray hit the terrain (grass/dirt) instead of the road. */
  wheelsOffRoad: number;
  /** 2+ wheels off the road: off-road grip/drag apply. */
  offRoad: boolean;
  /** Hit points, 0..TUNING.damage.maxHealth. */
  health: number;
  /** Health reached 0: no control, smoking; respawns after TUNING.damage.wreckSeconds. */
  wrecked: boolean;
  /** Water depth at the car (water level - ground height under the car), metres; 0 on dry land. */
  waterDepth: number;
}

export interface DebugSnapshot {
  /** Id of the map this session is running. */
  mapId: string;
  time: number;
  tick: number;
  player: CarSnapshot;
  dummies: CarSnapshot[];
  /** Live weapons (missiles in flight). */
  weapons: number;
  pickups: { pos: [number, number, number]; active: boolean }[];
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
  /** The session's track (read-only queries: checkpoints, boundary, obstacles, heights). */
  track(): TrackLayout;
  /** Sets the player's health (0 wrecks the car on the next tick). */
  setHealth(hp: number): void;
  giveItem(item: ItemId | null): void;
  /** false: the render loop stops ticking the sim; only advance() moves time. Default true. */
  setRealtime(on: boolean): void;
  /** Restores the initial state: cars at their spots and at rest, items/hit counts/laps cleared,
   *  pickups active, weapons removed, time/tick 0, rng reseeded, input override and autopilot off.
   *  Race flow: phase "racing" with raceTime 0 unless opts.countdown; result cleared. Every car at full
   *  health, not wrecked. */
  reset(opts?: ResetOptions): void;
  /** The result RaceSession.onFinished delivered for the current race (since the last reset), or null. */
  raceResult(): RaceResult | null;
}
