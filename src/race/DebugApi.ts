// DebugApi: builds the debug/verification API (contract in src/types.ts) for one RaceSession.
// The session hands over a DebugHost with the few internals the API needs.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { BoostPad } from "../pickups/BoostPad";
import type { PickupBox } from "../pickups/PickupBox";
import type { TrackLayout } from "../track/TrackLayout";
import type { RaceResult } from "../app/AppState";
import type { CarSnapshot, DebugApi, DebugSnapshot, InputState, ItemId, RacePhase, ResetOptions, Spot } from "../types";
import type { Car } from "../vehicle/Car";

export interface DebugHost {
  readonly mapId: string;
  readonly track: TrackLayout;
  readonly cars: readonly Car[];
  readonly player: Car;
  readonly headless: boolean;
  readonly engineName: string;
  readonly pickups: readonly PickupBox[];
  readonly boostPads: readonly BoostPad[];
  time(): number;
  tickCount(): number;
  weaponCount(): number;
  playerLap(): number;
  nextCheckpoint(): number;
  checkpointCount(): number;
  missedCheckpoint(): boolean;
  wrongWay(): boolean;
  /** One fixed sim step. */
  step(): void;
  setHealth(hp: number): void;
  setInputOverride(input: Partial<InputState> | null): void;
  setAutopilot(on: boolean, targetSpeedKmh: number): void;
  setRealtime(on: boolean): void;
  teleportPlayer(spot: Spot, speedMs: number, keepRaceState: boolean): void;
  reset(opts?: ResetOptions): void;
  phase(): RacePhase;
  countdown(): number;
  raceTime(): number;
  totalLaps(): number;
  result(): RaceResult | null;
}

function carSnapshot(c: Car): CarSnapshot {
  return {
    name: c.name,
    pos: [c.position.x, c.position.y, c.position.z],
    speedKmh: c.speedKmh,
    forwardSpeed: c.forwardSpeed,
    lateralSpeed: c.lateralSpeed,
    heading: c.heading,
    upY: c.up.y,
    wheelsGrounded: c.wheelsGrounded,
    wheelsOffRoad: c.wheelsOffRoad,
    offRoad: c.offRoad,
    boosting: c.boosting,
    drifting: c.drifting,
    heldItem: c.heldItem,
    hitCount: c.hitCount,
    health: c.health,
    wrecked: c.wrecked,
    waterDepth: c.waterDepth,
  };
}

const xyz = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];

export function createDebugApi(host: DebugHost): DebugApi {
  const snapshot = (): DebugSnapshot => {
    const n = host.track.nearest(host.player.position);
    return {
      mapId: host.mapId,
      time: host.time(),
      tick: host.tickCount(),
      player: carSnapshot(host.player),
      dummies: host.cars.filter((c) => c !== host.player).map(carSnapshot),
      weapons: host.weaponCount(),
      pickups: host.pickups.map((p) => ({ pos: xyz(p.position), active: p.active })),
      boostPads: host.boostPads.map((b) => ({ pos: xyz(b.spot.position), heading: b.spot.heading })),
      lap: host.playerLap(),
      progress: n.progress, // 0..1 round the track (DebugSnapshot contract), not cumulative laps
      offCentre: n.distance,
      engine: host.engineName,
      headless: host.headless,
      phase: host.phase(),
      countdown: host.countdown(),
      raceTime: host.raceTime(),
      totalLaps: host.totalLaps(),
      nextCheckpoint: host.nextCheckpoint(),
      checkpointCount: host.checkpointCount(),
      missedCheckpoint: host.missedCheckpoint(),
      wrongWay: host.wrongWay(),
    };
  };

  return {
    snapshot,
    advance: (seconds) => {
      const n = Math.round(seconds / TUNING.sim.fixedDt);
      for (let i = 0; i < n; i++) host.step();
      return snapshot();
    },
    setInput: (input) => host.setInputOverride(input),
    setAutopilot: (on, targetSpeedKmh) => host.setAutopilot(on, targetSpeedKmh ?? TUNING.autopilot.targetSpeedKmh),
    teleport: (x, z, heading, speedMs = 0, keepRaceState = false) => {
      host.teleportPlayer({ position: new Vector3(x, host.track.heightAt(x, z), z), heading }, speedMs, keepRaceState);
    },
    track: () => host.track,
    setHealth: (hp) => host.setHealth(hp),
    giveItem: (item: ItemId | null) => {
      host.player.heldItem = item;
    },
    setRealtime: (on) => host.setRealtime(on),
    reset: (opts) => host.reset(opts),
    raceResult: () => host.result(),
  };
}
