// Multiplayer wire protocol (lead-owned contract; do not change shapes without the lead).
// The server is authoritative: clients send only inputs (plus lobby requests); the server runs the race headless
// (RaceSession) and broadcasts snapshots. Everything is plain JSON for now; encode()/decode() are the only places
// that know the encoding, so a binary format can replace them later. DOM-free and Node-safe.
import type { BotDifficulty } from "../ai/types";
import type { RaceResult } from "../app/AppState";
import type { RaceCarState } from "../race/RaceManager";
import type { DebugCommand, ScenarioProbe } from "../sandbox/scenario";
import type { InputState, ItemId, RacePhase } from "../types";
import type { CarClassId } from "../vehicle/CarClass";

export const PROTOCOL_VERSION = 4;
export const DEFAULT_PORT = 8787;
/** Sim ticks per second (= 1 / TUNING.sim.fixedDt). */
export const TICK_RATE = 60;
/** The server sends a snapshot every SNAPSHOT_EVERY ticks (30 Hz). */
export const SNAPSHOT_EVERY = 2;
/** Clients send this many most-recent inputs in every input message (redundancy against loss/stalls). */
export const INPUT_REDUNDANCY = 4;
export const MAX_PLAYERS = 8;
export const MIN_PLAYERS_TO_START = 1;
/** Largest message the server accepts, bytes. */
export const MAX_CLIENT_MESSAGE_BYTES = 4096;
/** Inputs are accepted only for ticks in [serverTick - INPUT_PAST_WINDOW, serverTick + INPUT_FUTURE_WINDOW]. */
export const INPUT_PAST_WINDOW = 8;
export const INPUT_FUTURE_WINDOW = 30;
/** Per player: at most this many input entries per second (each message counts its entries); excess dropped. */
export const MAX_INPUTS_PER_SECOND = 300;
/** Dropped/invalid messages before the server disconnects a client. */
export const MAX_VIOLATIONS = 50;
/** The server starts the countdown at most this long after raceStart, even if a racer never reported ready. */
export const READY_TIMEOUT_MS = 20000;

export type PlayerId = number;

/** An input for one sim tick. Wire form of InputState (booleans as 0/1 to keep it short). */
export interface NetInput {
  tick: number;
  steer: number;
  throttle: number;
  brake: number;
  drift: 0 | 1;
  useItem: 0 | 1;
  reset: 0 | 1;
}

// ------------------------------------------------------------------ client -> server

export type ClientMessage =
  /** carClass/color optional (test bots, older clients): the server then uses the default class and colour. */
  | { type: "hello"; version: number; name: string; carClass?: CarClassId; color?: [number, number, number] }
  /** Lobby phase only (during a race: error raceRunning): change this player's car. Colour: linear albedo, the
   *  server clamps each channel to [0.02, 0.9]. */
  | { type: "car"; carClass: CarClassId; color: [number, number, number] }
  /** Host only, in the lobby. */
  | { type: "lobby"; mapId: string; laps: number }
  /** Host only, in the lobby (during a race: error raceRunning). The server keeps `count` AI bots in the lobby, clamped
   *  to 0..(MAX_PLAYERS - humans); each gets a server-picked name, class and paint. Rate limited per player. */
  | { type: "setBots"; count: number; difficulty: BotDifficulty }
  /** Host only, in the lobby. */
  | { type: "start" }
  /** The race scene finished loading after raceStart (the server holds the countdown until every racer is ready
   *  or READY_TIMEOUT_MS passed). */
  | { type: "ready" }
  /** Inputs ordered by tick, the newest last (up to INPUT_REDUNDANCY, repeats of earlier messages are fine). */
  | { type: "input"; inputs: NetInput[] }
  /** t: client clock, ms (echoed in pong). */
  | { type: "ping"; t: number }
  | { type: "leave" }
  /** Sandbox/test only: accepted only by a server started with --debug and only from a loopback address; anything
   *  else is a violation. `id` is echoed in the debugResult. `at`: race time to apply it at (the server holds it until
   *  then and replies once applied); omitted = now. */
  | { type: "debug"; id: number; cmd: DebugCommand; at?: number };

// ------------------------------------------------------------------ server -> client

export interface LobbyPlayer {
  id: PlayerId;
  name: string;
  /** Racing in the current race (false: joined during a race, waits for the next one). */
  inRace: boolean;
  carClass: CarClassId;
  /** Linear paint albedo (validated/clamped by the server). */
  color: [number, number, number];
  /** Set for a server-side AI bot seat (no socket); its difficulty. */
  bot?: BotDifficulty;
}

export interface LobbyInfo {
  players: LobbyPlayer[];
  hostId: PlayerId;
  mapId: string;
  laps: number;
  /** "lobby": waiting for the host; "race": a race is running (new players wait for it to end). */
  phase: "lobby" | "race";
}

/** A racer of a started race; `index` is its racer index (= car index, grid order; no dummies online). */
export interface NetRacer {
  index: number;
  playerId: PlayerId;
  name: string;
  /** Linear paint albedo. */
  color: [number, number, number];
  /** Fixed for the whole race (NetCar snapshots do not repeat it). */
  carClass: CarClassId;
  /** Set for a server-side AI bot (its playerId belongs to no connection); its difficulty. */
  bot?: BotDifficulty;
}

/** Car state for rendering (positions rounded to mm, rotations/velocities to 1e-3/1e-4). */
export interface NetCar {
  /** Position of the chassis root. */
  p: [number, number, number];
  /** Rotation quaternion x, y, z, w. */
  q: [number, number, number, number];
  /** Linear velocity, m/s. */
  v: [number, number, number];
  /** Angular velocity, rad/s. */
  w: [number, number, number];
  /** Smoothed steering angle (rad, RaycastVehicle steer). */
  st: number;
  /** Bit flags: CAR_FLAG_*. */
  f: number;
  hp: number;
  /** Damage per part, integers 0..100 (src/vehicle/Damage.ts DAMAGE_PARTS order: fl, fr, rl, rr, front, rear, engine). */
  dm: number[];
  item: ItemId | null;
}

export const CAR_FLAG_BOOSTING = 1;
export const CAR_FLAG_DRIFTING = 2;
export const CAR_FLAG_BRAKING = 4;
export const CAR_FLAG_WRECKED = 8;

/** Per racer race progress, every snapshot (what the HUD/minimap need continuously). */
export interface NetRacerLive {
  /** RaceManager progress in laps (positions are computed from it). */
  p: number;
  /** Next checkpoint index. */
  n: number;
  lap: number;
  missed: boolean;
  wrongWay: boolean;
  finishTime: number | null;
  /** RaceManager gate serial; when it changes, `race` in the snapshot carries the full state of that racer. */
  serial: number;
  /** Disconnected mid-race (DNF; the car stays as an obstacle). */
  retired: boolean;
}

export interface NetMissile {
  id: number;
  p: [number, number, number];
  q: [number, number, number, number];
}

/** Gameplay events since the previous snapshot (snapshots arrive in order over the reliable channel). */
export type NetEvent = { type: "explosion"; tick: number; at: [number, number, number]; car: number | null };

export interface NetSnapshot {
  type: "snapshot";
  /** Server tick the state belongs to (after that tick ran). */
  tick: number;
  /** For the receiving client: newest input tick the server has received from it, and how many inputs arrived too
   *  late to be used so far (the client raises its input lead when this grows). */
  ack: { lastInputTick: number; late: number };
  clock: { phase: RacePhase; countdown: number; raceTime: number };
  /** Every car (racers only online), by racer index. */
  cars: NetCar[];
  racers: NetRacerLive[];
  /** Full RaceManager state for racers whose serial changed since the previous snapshot, and for every racer in the
   *  first snapshot of a race and every 30th snapshot (index = racer index, null = unchanged). */
  race?: (RaceCarState | null)[];
  /** Active flag of each pickup box (map order). */
  pickups: boolean[];
  missiles: NetMissile[];
  events: NetEvent[];
}

export type ServerMessage =
  | { type: "welcome"; version: number; playerId: PlayerId; tickRate: number; snapshotEvery: number }
  | ({ type: "lobby" } & LobbyInfo)
  /** Followed by one snapshot of the grid; the countdown starts once every racer sent `ready`. */
  | {
      type: "raceStart";
      mapId: string;
      laps: number;
      racers: NetRacer[];
      startTick: number;
      /** Seed of the start-grid shuffle (the server's RaceSession used it; clients only render server poses). */
      gridSeed: number;
    }
  | NetSnapshot
  /** Per client: its own racer is the one with `isPlayer` (standings flagged per receiver). */
  | { type: "result"; result: RaceResult }
  /** t: echoed client time; tick: server tick when sent (fractional between ticks allowed). */
  | { type: "pong"; t: number; tick: number }
  | { type: "error"; code: ErrorCode; message: string }
  /** Reply to a debug message: ok, or an error text; probe for { do: "probe" }. */
  | { type: "debugResult"; id: number; ok: boolean; error?: string; probe?: ScenarioProbe };

export type ErrorCode = "version" | "full" | "notHost" | "badMessage" | "raceRunning" | "kicked";

// ------------------------------------------------------------------ helpers

export function encode(msg: ClientMessage | ServerMessage): string {
  return JSON.stringify(msg);
}

/** Parses a message; returns null for anything that is not a JSON object with a string `type`. Callers still
 *  validate every field (src/server/validate.ts): decode() only checks the envelope. */
export function decode(data: string): { type: string; [k: string]: unknown } | null {
  try {
    const v: unknown = JSON.parse(data);
    if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as { type?: unknown }).type === "string")
      return v as { type: string; [k: string]: unknown };
  } catch {
    /* fallthrough */
  }
  return null;
}

export function toNetInput(tick: number, i: InputState): NetInput {
  return {
    tick,
    steer: Math.round(i.steer * 1000) / 1000,
    throttle: Math.round(i.throttle * 1000) / 1000,
    brake: Math.round(i.brake * 1000) / 1000,
    drift: i.drift ? 1 : 0,
    useItem: i.useItem ? 1 : 0,
    reset: i.reset ? 1 : 0,
  };
}

export function fromNetInput(n: NetInput): InputState {
  return {
    steer: n.steer,
    throttle: n.throttle,
    brake: n.brake,
    drift: n.drift === 1,
    useItem: n.useItem === 1,
    reset: n.reset === 1,
  };
}

/** Rounds to `digits` decimals (wire compaction). */
export function round(x: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}
