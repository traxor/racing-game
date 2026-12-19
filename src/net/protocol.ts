// Multiplayer wire protocol (lead-owned contract; do not change shapes without the lead).
// The server is authoritative: clients send only inputs (plus lobby requests); the server runs the race headless
// (RaceSession) and broadcasts snapshots. Everything is plain JSON for now; encode()/decode() are the only places
// that know the encoding, so a binary format can replace them later. DOM-free and Node-safe.
import type { BotDifficulty } from "../ai/types";
import type { CarLookWire } from "../vehicle/carLook";
import type { RaceResult } from "../app/AppState";
import type { RaceCarState } from "../race/RaceManager";
import type { CarState } from "../vehicle/CarState";
import type { DebugCommand, ScenarioProbe } from "../sandbox/scenario";
import type { InputState, ItemId, RacePhase } from "../types";
import { ITEM_IDS } from "../types";
import { killCauseFromCode } from "../race/killFeed";
import { itemMeta, mountItem } from "../weapons/loadout";
import type { Loadout, MountedItem } from "../weapons/loadout";
import type { CarClassId } from "../vehicle/CarClass";

export const PROTOCOL_VERSION = 14; // 14: v37 car classes hauler / torque / interceptor / courier (an older client cannot read them); 13: v31 world hazards (additive: raceStart `worldSeed`, snapshot `rocks` / `phases`, events `phase` / `worldHit` / rockfall trigger, rockfall blast owner); 12: spawn protection after a wreck respawn (v28: CAR_FLAG_PROTECTED, `dmg` event `im` for an immune hit, CarState `anchor` / `hp.protectLeft` in `me`); 11: Skyhammer item id and projectile kind (v26; NetProjectile `a`, the aim point); 10: front fire button (input bit), tethers, chain wrap, smoke (v23); 9: own-car prediction (snapshot `me` for the receiving racer: its full CarState, the input the server applied, its gate state; NetCar `in`: every car's applied input); 8: damage numbers + stats + latency (event `dmg`, snapshot `stats` and `lat`, messages `sping` / `spong`, LobbyPlayer.rttMs, RaceResult stats); 7: ice holes (snapshot `holes`, events iceCrack / iceOpen / sunk / iceRim)
export const DEFAULT_PORT = 8787;
/** Sim ticks per second (= 1 / TUNING.sim.fixedDt). */
export const TICK_RATE = 60;
/** The server sends a snapshot every SNAPSHOT_EVERY ticks (30 Hz). */
export const SNAPSHOT_EVERY = 2;
/** Clients send this many most-recent inputs in every input message (redundancy against loss/stalls). */
export const INPUT_REDUNDANCY = 4;
export const MAX_PLAYERS = 8;
/** Most laps a race can have: the lap selector's last choice and the server's limit. At least every map's `defaultLaps`. */
export const MAX_LAPS = 6;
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
  /** Primary fire (roof weapon). */
  useItem: 0 | 1;
  /** Secondary fire (rear item). */
  useSecondary: 0 | 1;
  /** Front fire (the front item). */
  useFront: 0 | 1;
  /** Look back (rear camera, backward aim). */
  lookBack: 0 | 1;
  reset: 0 | 1;
}

// ------------------------------------------------------------------ client -> server

export type ClientMessage =
  /** carClass/color optional (test bots, older clients): the server then uses the default class and colour. */
  | {
      type: "hello";
      version: number;
      name: string;
      carClass?: CarClassId;
      color?: [number, number, number];
      /** v37 WP5, additive (no version bump): the rest of the car's look (finish, second colour, livery, rim, tint); the paint is `color`. */
      look?: CarLookWire;
      /** Additive: the player's avatar id (`race/avatars.ts`); unknown / absent = the avatar of the name. */
      av?: string;
    }
  /** Additive: change this player's avatar (any phase; unknown ids are ignored, rate limited like `car`). */
  | { type: "setAvatar"; av: string }
  /** Lobby phase only (during a race: error raceRunning): change this player's car. Colour: linear albedo, the
   *  server clamps each channel to [CAR_COLOR_MIN, CAR_COLOR_MAX] = [0.01, 0.9] (server/validate.ts). */
  | { type: "car"; carClass: CarClassId; color: [number, number, number]; look?: CarLookWire }
  /** Host only, in the lobby. */
  | { type: "lobby"; mapId: string; laps: number }
  /** Host only, in the lobby (during a race: error raceRunning). The server keeps `count` AI bots in the lobby, clamped
   *  to 0..(MAX_PLAYERS - humans); each gets a server-picked name, class and paint. Rate limited per player. */
  | { type: "setBots"; count: number; difficulty: BotDifficulty }
  /** Host only, in the lobby. */
  | { type: "start" }
  /** Host only, in the lobby (during a race: error raceRunning): hands the host role to `playerId`, a connected human
   *  other than the sender (never a bot seat; else error badMessage). The lobby broadcast carries the new `hostId`.
   *  Additive, no version bump: old clients never send it, and the server is deployed before the client (an older
   *  server counts it as an invalid message and nothing changes). */
  | { type: "giveHost"; playerId: PlayerId }
  /**
   * Watch the running race as a pure spectator (`on: true`) or stop watching (`on: false`). Only a connected player who
   * is not a racer of the running race may watch (a late joiner); the server answers `on: true` with a `raceStart`
   * carrying `spectate: true` (the race's data, `startTick` = the server's current tick), at once one full snapshot of
   * the current state (every racer's race state, `stats`, `lat`; no events), then the snapshot stream and the `result`
   * (a `spectator` one: no own row). A spectator is no racer: it is not waited for (`ready`), holds nothing open, is
   * not in the standings or the activity rule, its `input` / `ready` are ignored and it gets no `dmg` events. Refused
   * with error `noRace` when no race is running (or it already has its result), with `badMessage` (and a violation)
   * from a racer of the race; rate limited per player (SPECTATE_REQUESTS_PER_SECOND). Lobby rows of spectators carry
   * `spectating`. Additive, no version bump (as `giveHost`): old clients never send it, and an older server counts it
   * as an invalid message and nothing changes.
   */
  | { type: "spectate"; on: boolean }
  /** The race scene finished loading after raceStart (the server holds the countdown until every racer is ready
   *  or READY_TIMEOUT_MS passed). */
  | { type: "ready" }
  /** v30 (additive): a lobby chat message (cleaned and rate limited by the server). */
  | { type: "chat"; t: string }
  /** v30 (additive): vote for a map for the next race (null: remove the vote). */
  | { type: "vote"; mapId: string | null }
  /**
   * v0.48 (additive, no version bump): host only, race phase only. Ends the running race at once when only bots are
   * still racing (every human finished, retired or left: `race/raceEnd.ts` `onlyBotsLeft`); the bots are placed by
   * their progress. Ignored otherwise (error `badMessage` from a non-host, nothing when humans still race).
   */
  | { type: "endRace" }
  /** v0.48 (additive): host only, lobby phase. Stops the automatic start of the next race (LobbyInfo.nextRace). */
  | { type: "cancelNextRace" }
  /** Inputs ordered by tick, the newest last (up to INPUT_REDUNDANCY, repeats of earlier messages are fine). */
  | { type: "input"; inputs: NetInput[] }
  /** t: client clock, ms (echoed in pong). */
  | { type: "ping"; t: number }
  /** The answer to a server `sping`: echoes its `t` at once (the server measures every client's latency itself). Protocol v8. */
  | { type: "spong"; t: number }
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
  /** v37: the rest of the look (absent from an older server: plain paint). Validated and clamped by the server. */
  look?: CarLookWire;
  /** Additive: the avatar id (absent from an older server: the client derives it from the name). */
  av?: string;
  /** Set for a server-side AI bot seat (no socket); its difficulty. */
  bot?: BotDifficulty;
  /** The server-measured round trip in ms (about 1 s old); absent for bots and before the first measurement. Protocol v8. */
  rttMs?: number;
  /** Watching the running race as a spectator (the `spectate` message; additive, absent = no). */
  spectating?: boolean;
  /** The map this player voted for (the `vote` message; v30, additive, absent = no vote). Cleared when a race starts. */
  vote?: string;
}

/** One lobby chat line (v30, additive). `name` comes from the server's lobby record, never from the sender. */
export interface ChatLine {
  /** Server-assigned, increasing per server. */
  id: number;
  from: PlayerId;
  name: string;
  /** Cleaned text: 1..CHAT_MAX_CHARS characters. */
  t: string;
  /** Server time (ms since epoch). */
  at: number;
}

/** Chat limits (v30), shared by the client's input and the server's cleaning. */
export const CHAT_MAX_CHARS = 200;
/** Lines the server keeps and sends to a joining player (`chatHistory`). */
export const CHAT_HISTORY_LINES = 50;

export interface LobbyInfo {
  players: LobbyPlayer[];
  hostId: PlayerId;
  mapId: string;
  laps: number;
  /** "lobby": waiting for the host; "race": a race is running (new players wait for it to end). */
  phase: "lobby" | "race";
  /**
   * v0.48 (additive): the server starts the next race by itself on `mapId` / `laps` in `inMs` milliseconds (counted from
   * when this lobby message was sent). Absent: no automatic start (the host starts it, or cancelled it).
   */
  nextRace?: { inMs: number };
}

/** A racer of a started race; `index` is its racer index (= car index, grid order; no dummies online). */
export interface NetRacer {
  index: number;
  playerId: PlayerId;
  name: string;
  /** Linear paint albedo. */
  color: [number, number, number];
  /** v37: the rest of the look (absent: plain paint). */
  look?: CarLookWire;
  /** Additive: the avatar id (absent: derived from the name). */
  av?: string;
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
  /** The loadout, compact (see NetLoadout). */
  ld: NetLoadout;
  /** Gatling firing at a car: that car's racer index (flags CAR_FLAG_FIRING set); absent = along the nose / tail. */
  gt?: number;
  /** Gatling heat in percent, integer 0..100 (only while a gatling is mounted; drives the HUD bar). */
  gh?: number;
  /** Shield seconds left in tenths, `[front, rear]` (integers; only present while a shield is mounted). Lets a replica
   *  refresh its countdown (a refresh at full hit points leaves `ld` unchanged). */
  sl?: [number, number];
  /** v23 Chain shot: the car is wrapped, `[seconds left, steering clamp, lateral grip multiplier]` (hundredths; absent = not wrapped).
   *  Replicas draw the chain round the wheels from it and near cars (the prediction's) steer and grip by it. */
  wr?: [number, number, number];
  /**
   * v35 body damage (docs/PLAN-v35-car-damage.md): the 10 zone levels 0..7 (src/vehicle/bodyDamage.ts BODY_ZONES order) packed into
   * one non-negative 30 bit integer, zone i at bits 3 * i. Absent = no damage (additive: no protocol bump, an older client ignores it).
   * Presentation only: a client shows the server's value and never predicts it (the prediction check skips it).
   */
  bd?: number;
  /** The input the server applied to this car on the tick the state belongs to (protocol v9), compact: see NetApplied. */
  in?: NetApplied;
}

/**
 * A car's applied input, compact (protocol v9, `NetCar.in`): `[steer, throttle, brake, bits]` with steer in -100..100,
 * throttle and brake in 0..100 (hundredths) and bits 1 = drift, 2 = look back / aim back, 4 = primary fire,
 * 8 = secondary fire, 16 = reset, 32 = front fire. The near-car forward simulation (WP3) repeats it; nothing authoritative reads it.
 */
export type NetApplied = [number, number, number, number];

export const APPLIED_DRIFT = 1;
export const APPLIED_LOOKBACK = 2;
export const APPLIED_USE = 4;
export const APPLIED_SECONDARY = 8;
export const APPLIED_RESET = 16;
export const APPLIED_FRONT = 32;

export function encodeApplied(i: Readonly<InputState>): NetApplied {
  return [
    Math.round(i.steer * 100),
    Math.round(i.throttle * 100),
    Math.round(i.brake * 100),
    (i.drift ? APPLIED_DRIFT : 0) |
      (i.lookBack ? APPLIED_LOOKBACK : 0) |
      (i.useItem ? APPLIED_USE : 0) |
      (i.useSecondary ? APPLIED_SECONDARY : 0) |
      (i.reset ? APPLIED_RESET : 0) |
      (i.useFront ? APPLIED_FRONT : 0),
  ];
}

export function decodeApplied(a: Readonly<NetApplied>): InputState {
  const bits = a[3];
  return {
    steer: a[0] / 100,
    throttle: a[1] / 100,
    brake: a[2] / 100,
    drift: (bits & APPLIED_DRIFT) !== 0,
    lookBack: (bits & APPLIED_LOOKBACK) !== 0,
    useItem: (bits & APPLIED_USE) !== 0,
    useSecondary: (bits & APPLIED_SECONDARY) !== 0,
    useFront: (bits & APPLIED_FRONT) !== 0,
    reset: (bits & APPLIED_RESET) !== 0,
  };
}

/**
 * Snapshot field `me` (protocol v9; only to the receiving racer, while its racer races): the server's truth about the
 * receiver's own car at the snapshot tick, what the client's prediction reconciles against. `s` = the full CarState
 * (numbers rounded to ME_DIGITS decimals), `in` = the input the server applied on that tick (the client's own input for
 * that tick, or the previous one repeated when it was late), `rm` = the racer's gate state (a predicted reset reads it).
 * Size: ~1.7 KB of JSON per snapshot (`s` ~1.2 KB after the rounding; docs/PLAN-v20-netcode-prediction.md "As built (WP5)" lists the
 * binary / delta / omit-defaults options). The client compares `s` with a tolerance and does not compare a roof gatling's `charges` /
 * `heat` (the server's value is authoritative).
 */
export interface NetMe {
  s: CarState;
  in: NetInput;
  rm: RaceCarState;
}

/** Decimals the numbers of `NetMe.s` are rounded to. The client compares with a tolerance far above it. */
export const ME_DIGITS = 6;

/** Rounds every number inside `x` (plain data: objects, arrays, numbers, strings, booleans, null) to `digits` decimals;
 *  returns a new structure. */
export function roundDeep<T>(x: T, digits: number): T {
  const k = 10 ** digits;
  const walk = (v: unknown): unknown => {
    if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * k) / k : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(v)) if (val !== undefined) out[key] = walk(val);
      return out;
    }
    return v;
  };
  return walk(x) as T;
}

/** Is `x` shaped like a NetMe the client can restore from? (the car state is indexed by Car.setState: check what it reads) */
export function isNetMe(x: unknown): x is NetMe {
  if (!x || typeof x !== "object") return false;
  const m = x as Partial<NetMe>;
  const s = m.s as Partial<CarState> | undefined;
  const vec = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every(isFiniteNum);
  if (!s || typeof s !== "object") return false;
  if (!vec(s.pos, 3) || !vec(s.rot, 4) || !vec(s.linVel, 3) || !vec(s.angVel, 3) || !vec(s.prevVel, 3)) return false;
  if (!s.vehicle || typeof s.vehicle !== "object" || !s.hp || typeof s.hp !== "object" || !s.loadout) return false;
  if (!Array.isArray(s.hp.parts) || !Array.isArray(s.vehicle.prevLen) || typeof s.hitCount !== "number") return false;
  const i = m.in as Partial<NetInput> | undefined;
  if (!i || typeof i !== "object" || !isFiniteNum(i.tick) || !isFiniteNum(i.steer)) return false;
  return !!m.rm && typeof m.rm === "object" && Array.isArray(m.rm.lapTimes);
}

/**
 * Wire form of a car's Loadout: `[roofId, roofCharges, frontId, frontHp, rearId, rearCountOrHp]`, each id an ItemId or
 * null (empty mount; its number is then 0). The roof carries charges (integer); the front carries its shield hit
 * points (integer, rounded up so a live shield never reads 0); the rear carries charges, or the hit points when the
 * item is a shield (the Rear guard; Flares carry charges). Heat, ttl and cooldown are not replicated (a replica counts
 * a shield's remaining seconds down itself, see Car.applyNetState).
 */
export type NetLoadout = [ItemId | null, number, ItemId | null, number, ItemId | null, number];

export function encodeLoadout(l: Loadout): NetLoadout {
  return [
    l.roof ? l.roof.id : null,
    l.roof ? l.roof.charges : 0,
    l.front ? l.front.id : null,
    l.front ? Math.ceil(l.front.hp) : 0,
    l.rear ? l.rear.id : null,
    l.rear ? (itemMeta(l.rear.id).shield ? Math.ceil(l.rear.hp) : Math.ceil(l.rear.charges)) : 0, // Boost fuel is fractional
  ];
}

/** Shield seconds left per bumper slot in tenths (0 for a non-shield or empty slot), or undefined when no shield. */
export function encodeShieldLeft(l: Loadout): [number, number] | undefined {
  const t = (m: Loadout["front"]): number => (m && itemMeta(m.id).shield ? Math.max(1, Math.ceil(m.ttl * 10)) : 0);
  const a = t(l.front);
  const b = t(l.rear);
  return a || b ? [a, b] : undefined;
}

function isItemId(x: unknown): x is ItemId {
  return typeof x === "string" && (ITEM_IDS as readonly string[]).includes(x);
}

function netMounted(id: unknown, n: number, useHp: boolean): MountedItem | null {
  if (!isItemId(id)) return null;
  const m = mountItem(id);
  if (useHp) m.hp = n;
  else m.charges = n;
  return m;
}

/** Writes a NetLoadout into `into` (a replica car's loadout); unknown item ids read as an empty mount. */
export function decodeLoadout(ld: NetLoadout, into: Loadout): Loadout {
  into.roof = netMounted(ld[0], ld[1], false);
  into.front = netMounted(ld[2], ld[3], true);
  into.rear = netMounted(ld[4], ld[5], isItemId(ld[4]) && itemMeta(ld[4]).shield !== undefined);
  return into;
}

/** Is `x` a well-formed NetLoadout (array of 6, ids ItemId|null, non-negative integers)? */
export function isNetLoadout(x: unknown): x is NetLoadout {
  if (!Array.isArray(x) || x.length !== 6) return false;
  for (const i of [0, 2, 4]) if (x[i] !== null && !isItemId(x[i])) return false;
  for (const i of [1, 3, 5])
    if (!Number.isInteger(x[i]) || (x[i] as number) < 0 || (x[i] as number) > 1000) return false;
  return true;
}

export const CAR_FLAG_BOOSTING = 1;
export const CAR_FLAG_DRIFTING = 2;
export const CAR_FLAG_BRAKING = 4;
export const CAR_FLAG_WRECKED = 8;
/** The roof gatling is firing (rounds are not replicated: clients draw tracers and the muzzle flash from this). */
export const CAR_FLAG_FIRING = 16;
/** The gatling aims backward (Look back held). */
export const CAR_FLAG_AIMBACK = 32;
/** The gatling is overheated (HUD flash). */
export const CAR_FLAG_OVERHEAT = 64;
/** The car is stuck (undrivable and still for TUNING.car.stuck.seconds): the owner's HUD shows the reset hint. */
export const CAR_FLAG_STUCK = 128;
/** The car is on the throttle (additive like CAR_FLAG_STUCK, protocol v6): replicas drive their gearbox / engine sound from it. */
export const CAR_FLAG_THROTTLE = 256;
/** The rear Smoke item is laying a trail (the button held past the hold delay; additive, v23): replicas draw the puffs from it. */
export const CAR_FLAG_SMOKING = 512;
/** The car is spawn-protected after a wreck respawn (v28, protocol v12, additive): no damage or weapon effect lands; replicas shimmer it and skip it as a lock target. */
export const CAR_FLAG_PROTECTED = 1024;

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

/** A projectile in flight (every snapshot): `k` = its kind ("missile", "tailgunner", "hornet", "dart", "chainshot", "grapple", "skyhammer"). */
export interface NetProjectile {
  id: number;
  k: string;
  /** Homing projectiles: the racer index it is locked on (-1 = nobody); absent for unguided ones. Drives the incoming-missile warning. */
  t?: number;
  /** The racer index that fired it (additive, protocol v9: absent from a server that predates predicted firing). A client matches
   *  its own predicted shots to the server's projectile by owner and kind (v20 WP4). */
  o?: number;
  /** The aim point of a Skyhammer (kind "skyhammer" only; additive, protocol v11): where it falls now (the target's position while
   *  locked, the last one after the lock is lost), rounded like `p`. The HUD draws the ground reticle there; `t` stays the lock. */
  a?: [number, number, number];
  p: [number, number, number];
  q: [number, number, number, number];
}

/** What a hazard of the snapshot is (the rear deployables that stay on the road). */
export type NetHazardKind = "oil" | "spikes" | "mine" | "barrier";
export const NET_HAZARD_KINDS: readonly NetHazardKind[] = ["oil", "spikes", "mine", "barrier"];

/**
 * A live road hazard (every snapshot: the list is small, 24 at most). Oil, spikes and mines are static (`p` = centre on the
 * ground, `yaw` = the dropper's heading, `ttl` = seconds left, `ag` = seconds since the drop: the oil spreads in, the mine
 * arms); the barrier is a moving physics block: `p` and `q` (rotation) change every snapshot and clients interpolate them.
 */
export interface NetHazard {
  id: number;
  k: NetHazardKind;
  p: [number, number, number];
  yaw: number;
  ttl?: number;
  ag?: number;
  /** Barrier only: the block's rotation quaternion x, y, z, w. */
  q?: [number, number, number, number];
}

const isFiniteNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/**
 * A hole in the ice (docs/PLAN-v8-snow.md WP2b, protocol v7): `[id, x, z, r0, bornTick, freezeS, owner, ff]`. Clients compute the
 * current radius and phase from the tick (race/IceHoles.ts), so nothing changes per tick on the wire. `r0` 0 = a crack decal
 * (Hornet); `owner` = car index of the shooter (-1 = nobody); `ff` = the tick the hole cap forced it to close fast, or -1.
 */
export type NetHole = [number, number, number, number, number, number, number, number];

/** Is `x` a well-formed NetHole (8 finite numbers, integer id / born / owner / ff, sane ranges)? */
export function isNetHole(x: unknown): x is NetHole {
  if (!Array.isArray(x) || x.length !== 8 || !x.every(isFiniteNum)) return false;
  const [id, , , r0, born, freezeS, owner, ff] = x as number[];
  if (!Number.isInteger(id) || !Number.isInteger(born) || !Number.isInteger(owner) || !Number.isInteger(ff))
    return false;
  return (
    r0! >= 0 && r0! <= 20 && freezeS! >= 0 && freezeS! <= 60 && owner! >= -1 && owner! < MAX_PLAYERS + 8 && ff! >= -1
  );
}

/** Is `x` a well-formed NetHazard (known kind, finite position and yaw, a quaternion only on a barrier)? */
export function isNetHazard(x: unknown): x is NetHazard {
  if (!x || typeof x !== "object") return false;
  const h = x as Partial<NetHazard>;
  if (!Number.isInteger(h.id) || !(NET_HAZARD_KINDS as readonly unknown[]).includes(h.k)) return false;
  if (!Array.isArray(h.p) || h.p.length !== 3 || !h.p.every(isFiniteNum) || !isFiniteNum(h.yaw)) return false;
  if (h.ttl !== undefined && !isFiniteNum(h.ttl)) return false;
  if (h.ag !== undefined && !isFiniteNum(h.ag)) return false;
  if (h.q !== undefined && (h.k !== "barrier" || !Array.isArray(h.q) || h.q.length !== 4 || !h.q.every(isFiniteNum)))
    return false;
  return true;
}

// ------------------------------------------------------------------ tethers and smoke (v23, protocol v10)

/** Tether kinds and break causes by wire code (append only; the codes are indexes). */
export const NET_TETHER_KINDS = ["harpoon", "anchor", "chain"] as const;
export const NET_TETHER_CAUSES = ["tension", "slip", "los", "ttl", "wreck", "reset", "manual"] as const;

/** One tether end on the wire: `[car, x, y, z]`. car >= 0: a racer index and (x, y, z) the attach point in CAR space; -1: a world point. */
export type NetTetherEnd = [number, number, number, number];

/**
 * A tether of the snapshot's `tethers` list (docs/PLAN-v23-tether-shadow.md WP5; additive field, absent while there is none).
 * The list holds the LIVE tethers and the ones that broke less than `snapHoldS` ago (`s` 1, `c` = the cause code), so a client
 * plays the snap whip from the list as well as from the `tetherBreak` event. `k` = NET_TETHER_KINDS code, `o` = the owner racer
 * (-1 nobody), `a` / `b` the ends, `r` = the rest length (STATE: a winch shrinks it), `ag` / `tt` = seconds lived / lifetime (0 =
 * none). `p` (live only) = the numbers the pull needs: `[minLen, maxLen, reelMps, stiffnessNpm, dampingNs, maxForceN, breakN, slipN]` (the eighth, the slipping clutch's pull, is absent from a server that predates it: 0),
 * so a client predicts the pull of ANY item's cable without knowing the item. Local points and world points are rounded to 1 cm.
 */
export interface NetTether {
  id: number;
  k: number;
  s: 0 | 1;
  c?: number;
  o: number;
  a: NetTetherEnd;
  b: NetTetherEnd;
  r: number;
  ag: number;
  tt: number;
  p?:
    | [number, number, number, number, number, number, number]
    | [number, number, number, number, number, number, number, number];
}

/** Is `x` a well-formed NetTether (finite numbers, known kind / cause codes, sane ranges)? Malformed ones are dropped by the client. */
export function isNetTether(x: unknown): x is NetTether {
  if (!x || typeof x !== "object") return false;
  const t = x as Partial<NetTether>;
  if (!Number.isInteger(t.id) || !Number.isInteger(t.k) || t.k! < 0 || t.k! >= NET_TETHER_KINDS.length) return false;
  if (t.s !== 0 && t.s !== 1) return false;
  if (t.c !== undefined && (!Number.isInteger(t.c) || t.c < 0 || t.c >= NET_TETHER_CAUSES.length)) return false;
  if (!Number.isInteger(t.o) || t.o! < -1 || t.o! > 64) return false;
  const end = (e: unknown): boolean =>
    Array.isArray(e) &&
    e.length === 4 &&
    e.every(isFiniteNum) &&
    Number.isInteger(e[0]) &&
    (e[0] as number) >= -1 &&
    (e[0] as number) < MAX_PLAYERS + 8 &&
    e.slice(1).every((v) => Math.abs(v as number) < 1e5);
  if (!end(t.a) || !end(t.b)) return false;
  if (!isFiniteNum(t.r) || t.r < 0 || t.r > 1e4 || !isFiniteNum(t.ag) || !isFiniteNum(t.tt)) return false;
  if (t.p !== undefined && !(Array.isArray(t.p) && (t.p.length === 7 || t.p.length === 8) && t.p.every(isFiniteNum)))
    return false;
  return t.s === 1 || t.p !== undefined; // a live tether needs its numbers
}

/**
 * A smoke volume of the snapshot's `smoke` list (additive, absent while no cloud exists): `[id, owner, x, y, z, vx, vz, age, ttl, r1,
 * puff]` = the server's volume serial, the dropper's racer index (-1 nobody), the centre (cm), the drift velocity (m/s), seconds lived,
 * lifetime, full radius and 1 for a trail puff. The list is complete each snapshot (a replica adds the ids it lacks, drops the ones that
 * are gone and keeps drifting the rest itself), so a lost or late snapshot never leaves a stale cloud.
 */
export type NetSmoke = [number, number, number, number, number, number, number, number, number, number, 0 | 1];

export function isNetSmoke(x: unknown): x is NetSmoke {
  if (!Array.isArray(x) || x.length !== 11 || !x.every(isFiniteNum)) return false;
  const [id, owner, px, py, pz, vx, vz, age, ttl, r1, puff] = x as number[];
  return (
    Number.isInteger(id) &&
    Number.isInteger(owner) &&
    owner! >= -1 &&
    owner! < MAX_PLAYERS + 8 &&
    Math.abs(px!) < 1e5 &&
    Math.abs(py!) < 1e5 &&
    Math.abs(pz!) < 1e5 &&
    Math.abs(vx!) < 200 &&
    Math.abs(vz!) < 200 &&
    age! >= 0 &&
    ttl! > 0 &&
    ttl! <= 120 &&
    r1! > 0 &&
    r1! <= 60 &&
    (puff === 0 || puff === 1)
  );
}

/**
 * A chain lying on the road (Chain shot that landed: weapons/ChainWeights.ts LyingChain) in the snapshot's `chains` list (additive,
 * absent while none lies): `[id, owner, x, y, z, yaw, age, ttl]` = the server's weapon id, the racer that threw it, the centre (cm),
 * the heading it lies across (rad), seconds lived and lifetime. The list is complete each snapshot (a chain that wrapped a car or
 * timed out is simply gone).
 */
export type NetChain = [number, number, number, number, number, number, number, number];

export function isNetChain(x: unknown): x is NetChain {
  if (!Array.isArray(x) || x.length !== 8 || !x.every(isFiniteNum)) return false;
  const [id, owner, px, py, pz, yaw, age, ttl] = x as number[];
  return (
    Number.isInteger(id) &&
    Number.isInteger(owner) &&
    owner! >= -1 &&
    owner! < MAX_PLAYERS + 8 &&
    Math.abs(px!) < 1e5 &&
    Math.abs(py!) < 1e5 &&
    Math.abs(pz!) < 1e5 &&
    Math.abs(yaw!) < 100 &&
    age! >= 0 &&
    ttl! > 0 &&
    ttl! < 600
  );
}

/** Is `x` a well-formed NetCar `wr` (a wrap: seconds left, steering clamp 0..1, grip multiplier 0..1)? */
export function isNetWrap(x: unknown): x is [number, number, number] {
  return (
    Array.isArray(x) &&
    x.length === 3 &&
    x.every(isFiniteNum) &&
    (x[0] as number) > 0 &&
    (x[0] as number) < 60 &&
    (x[1] as number) >= 0 &&
    (x[1] as number) <= 1 &&
    (x[2] as number) > 0 &&
    (x[2] as number) <= 1
  );
}

/** Kinds of a damage event, by wire code (`dmg.k` is the index; append only). */
export const DMG_KINDS = ["missile", "rocket", "crash", "bullet", "spikes", "water", "fall", "world"] as const;
export type NetDmgKind = (typeof DMG_KINDS)[number];

/** The wire code of a damage kind. */
export function dmgKindCode(kind: NetDmgKind): number {
  return DMG_KINDS.indexOf(kind);
}

/** The damage kind of a wire code, or null when the code is unknown. */
export function dmgKindFromCode(k: unknown): NetDmgKind | null {
  return typeof k === "number" && Number.isInteger(k) ? (DMG_KINDS[k] ?? null) : null;
}

/** The item of a `dmg.i` wire code, or null when it is absent or not an index of ITEM_IDS (an old or forged event: no item). */
export function dmgItemFromCode(i: unknown): ItemId | null {
  return typeof i === "number" && Number.isInteger(i) ? (ITEM_IDS[i] ?? null) : null;
}

/** Gameplay events since the previous snapshot (snapshots arrive in order over the reliable channel). */
export type NetEvent =
  | {
      type: "explosion";
      tick: number;
      at: [number, number, number];
      car: number | null;
      /** Blast size relative to the Seeker's (absent = 1): darts and hornets are smaller. */
      s?: number;
    }
  | { type: "flare"; tick: number; car: number }
  /** Racer `car` dropped a rear deployable (`k`: oil, spikes, barrier or mine): a puff behind it. */
  | { type: "deploy"; tick: number; car: number; k: "oil" | "spikes" | "barrier" | "mine" }
  /** A spike strip punctured wheel `wheel` (0,1 front; even = left) of car `car`. */
  | { type: "puncture"; tick: number; car: number; wheel: number }
  /** v31 WP4a: the course phase `id` started (MapDefinition.phases): the replica applies its changes at once. Additive. */
  | { type: "phase"; tick: number; id: string }
  /** Racer `car` took a repair kit (full repair: green sparks, cue, HUD flash for the view car). */
  | { type: "repair"; tick: number; car: number }
  /** A bumper shield absorbed a hit (a short flash on `slot` of racer `car`). */
  | { type: "shieldHit"; tick: number; car: number; slot: "front" | "rear" }
  /** A bumper shield broke (0 hit points) or fell off (its time ran out): debris and a flash. */
  | { type: "shieldBreak"; tick: number; car: number; slot: "front" | "rear" }
  /** Racer-cast blast broke the ice at `at` (a hole of the snapshot's `holes` list, `id`; `r` = its radius, 0 = a crack decal): the crack and its sound. */
  | { type: "iceCrack"; tick: number; id: number; at: [number, number, number]; r: number }
  /** The hole `id` opened (its crack phase is over): water, spray and mist. */
  | { type: "iceOpen"; tick: number; id: number }
  /** Racer `car` went under the ice (sunk; wrecked 1.2 s later); `by` = racer index whose hole it was (-1 = nobody): the kill credit. */
  | { type: "sunk"; tick: number; car: number; by: number }
  /** Racer `car` landed hard on the far rim of an ice hole (the rim boom). */
  | { type: "iceRim"; tick: number; car: number }
  /** Gatling rounds that struck something since the previous snapshot, batched: [x, y, z, kind] with kind 1 = a car, 0 = ground or scenery. */
  | { type: "bulletHit"; tick: number; h: [number, number, number, 0 | 1][] }
  /**
   * Protocol v8: car `car` lost `hp` hit points (shields took `ab` more), credited to racer `src` (-1 = the world: crash,
   * water); `k` = DMG_KINDS code; `w: 1` = this hit wrecked it;
   * `i` = the weapon's index in ITEM_IDS (additive, v26: absent = no item, e.g. a crash; read with `dmgItemFromCode`, which
   * ignores an out-of-range value). Sent only to the two racers involved (server/dmgEvents.ts),
   * hp / ab rounded to 0.1, merged per (src, car, k) within a snapshot for bullets, crashes and water.
   */
  | {
      type: "dmg";
      tick: number;
      car: number;
      src: number;
      hp: number;
      ab: number;
      k: number;
      w?: 1;
      i?: number;
      im?: 1;
    }
  /** v23: tether `id` attached (the hook cue at `at`; `k` = NET_TETHER_KINDS code, `o` owner racer, `a` / `b` the cars at the ends, -1 = a world end). */
  | {
      type: "tetherHit";
      tick: number;
      id: number;
      k: number;
      o: number;
      a: number;
      b: number;
      at: [number, number, number];
    }
  /** v23: tether `id` broke (the snap cue at `at`, the middle of the cable; `c` = NET_TETHER_CAUSES code). */
  | {
      type: "tetherBreak";
      tick: number;
      id: number;
      k: number;
      o: number;
      a: number;
      b: number;
      c: number;
      at: [number, number, number];
    }
  /** v23: racer `car` (-1 nobody) dropped a smoke burst of radius `r` at `at` (the cloud's particles and the hiss; trail puffs send none). */
  | { type: "smoke"; tick: number; car: number; at: [number, number, number]; r: number }
  /** v23: racer `car` threw its Grapple bolt (the launch thump); `m` = NET_GRAPPLE_MODES code. */
  | { type: "grapple"; tick: number; car: number; m: number }
  /** v23: a Chain shot wrapped racer `car` (the clank and the sparks at the rear wheels; `at` = where the chain struck). */
  | { type: "chainWrap"; tick: number; car: number; at: [number, number, number] }
  /**
   * v31 (additive, world hazards): racer `car` was wrecked by a scheduled world event (`s` 0: event `i` of the map's `events`: a
   * train, aircraft, bridge leaf or container) or by a falling boulder (`s` 1: zone `i` of the map's `rockfall`; `o` = the racer
   * whose blast triggered the fall, absent = nobody). The state of the world itself is never sent: it is a function of
   * `raceStart.worldSeed` and the tick.
   */
  | { type: "worldHit"; tick: number; car: number; s: 0 | 1; i: number; o?: number }
  /** v31: a blast by racer `o` (-1 nobody) triggered a fall of rockfall zone `zone` at `at` (the fall itself is in the snapshot's `rocks` list). */
  | { type: "rockfall"; tick: number; zone: number; o: number; at: [number, number, number] }
  /**
   * Kill feed (additive, no version bump: an older client drops the unknown type): racer `car` was wrecked by racer `by`
   * (-1 = nobody: the world, its own doing) with cause `c` (race/killFeed.ts `killCauseCode`: an item, or a crash, a train,
   * an aircraft, ...). Sent to every client; the authoritative session decides it once per wreck.
   */
  | { type: "kill"; tick: number; car: number; by: number; c: number };

/**
 * v31: a rockfall that is not purely the schedule's: `[zone, startTick, owner, shatteredMask]`. A blast-triggered fall (owner = the
 * racer, -1 for a debug fall) and any scheduled fall with a shattered boulder are listed while live; every other fall is a pure
 * function of the world seed (race/Rockfall.ts).
 */
export type NetRock = [number, number, number, number];

/** Is `x` a well-formed NetRock (4 finite integers, a sane zone and mask)? */
export function isNetRock(x: unknown): x is NetRock {
  if (!Array.isArray(x) || x.length !== 4 || !x.every(isFiniteNum)) return false;
  const [zone, startTick, owner, mask] = x as number[];
  return (
    Number.isInteger(zone) &&
    Number.isInteger(startTick) &&
    Number.isInteger(owner) &&
    Number.isInteger(mask) &&
    zone! >= 0 &&
    zone! < 64 &&
    startTick! >= 0 &&
    owner! >= -1 &&
    owner! < MAX_PLAYERS + 8 &&
    mask! >= 0 &&
    mask! < 1 << 12
  );
}

/** Grapple modes by wire code (append only). */
export const NET_GRAPPLE_MODES = ["harpoon", "anchor", "miss"] as const;

const NET_EVENT_V23: readonly string[] = ["tetherHit", "tetherBreak", "smoke", "grapple", "chainWrap"];

/** Is `e` a well-formed event of the v23 kinds? Events of other types pass (they are not validated here); the client drops the bad ones. */
export function isNetEventV23(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const ev = e as Record<string, unknown>;
  if (typeof ev.type !== "string" || !NET_EVENT_V23.includes(ev.type)) return true;
  if (!isFiniteNum(ev.tick)) return false;
  if (ev.type === "grapple")
    return (
      Number.isInteger(ev.car) &&
      Number.isInteger(ev.m) &&
      (ev.m as number) >= 0 &&
      (ev.m as number) < NET_GRAPPLE_MODES.length
    );
  const at = ev.at;
  if (!Array.isArray(at) || at.length !== 3 || !at.every(isFiniteNum)) return false;
  if (ev.type === "chainWrap") return Number.isInteger(ev.car);
  if (ev.type === "smoke") return isFiniteNum(ev.car) && isFiniteNum(ev.r) && ev.r >= 0 && ev.r <= 60;
  if (!["id", "k", "o", "a", "b"].every((k) => Number.isInteger(ev[k]))) return false;
  return ev.type === "tetherHit" || Number.isInteger(ev.c);
}

/** Is `e` a well-formed `kill` event (or another type, not judged here)? The client drops the bad ones. */
export function isNetKillEvent(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const ev = e as Record<string, unknown>;
  if (ev.type !== "kill") return true;
  return (
    isFiniteNum(ev.tick) &&
    Number.isInteger(ev.car) &&
    (ev.car as number) >= 0 &&
    Number.isInteger(ev.by) &&
    (ev.by as number) >= -1 &&
    killCauseFromCode(ev.c) !== null
  );
}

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
  /** Active flag of each repair kit (MapDefinition.repairKits order). */
  repairs: boolean[];
  projectiles: NetProjectile[];
  /** Live road hazards (oil, spikes, mines, barriers). */
  hazards: NetHazard[];
  /** The holes in the ice (live ones plus recent scars; [] on maps without a frozen lake). Protocol v7. */
  holes: NetHole[];
  /** v31 (additive): the live rockfalls the schedule alone does not give (blast-triggered ones, shattered boulders); absent while none. */
  rocks?: NetRock[];
  /** v31 WP4a: the course phases that have started, in order (absent while none; a late joiner's way in). Additive. */
  phases?: string[];
  /** v23: the live tethers and the ones that just broke (absent while there is none; see NetTether). */
  tethers?: NetTether[];
  /** v23: the live smoke volumes (absent while there is none; see NetSmoke). */
  smoke?: NetSmoke[];
  /** v23: the chains lying on the road (absent while none; see NetChain). */
  chains?: NetChain[];
  events: NetEvent[];
  /** Live damage board `[dealt, wrecks]` per racer (rounded), with the full race states only (about once a second). Protocol v8. */
  stats?: [number, number][];
  /** Server-measured round trip per racer in ms (rounded), sent with `stats`: -1 = bot, -2 = left the race, -3 = no fresh
   *  measurement. Protocol v8. */
  lat?: number[];
  /** Protocol v9: the receiving racer's own car, for its prediction (see NetMe). Absent for spectators, bots and once the racer finished or retired. */
  me?: NetMe;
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
      /** v31 (additive): the seed of the world events' schedules and rockfalls (derived from the race's rng seed); absent from a server that predates them. */
      worldSeed?: number;
      /** The answer to a `spectate` request: the race is already running (`startTick` = the server's tick now) and the
       *  receiver is no racer of it. Additive: absent in a normal race start. */
      spectate?: true;
    }
  | NetSnapshot
  /** Per client: its own racer is the one with `isPlayer` (standings flagged per receiver). A spectator gets a result
   *  with `spectator: true`, no `isPlayer` row, position 0, no lap times and no `myStats`. */
  | { type: "result"; result: RaceResult }
  /** t: echoed client time; tick: server tick when sent (fractional between ticks allowed). */
  | { type: "pong"; t: number; tick: number }
  /** Server clock `t` (ms), every second to each client in the lobby and in the race; the client answers `spong` at once. Protocol v8. */
  | { type: "sping"; t: number }
  | { type: "error"; code: ErrorCode; message: string }
  /** v30 (additive): one new chat line, to everyone connected (spectators too). */
  | { type: "chat"; line: ChatLine }
  /** v30 (additive): the last CHAT_HISTORY_LINES lines, sent once to a player after `welcome`. */
  | { type: "chatHistory"; lines: ChatLine[] }
  /** Reply to a debug message: ok, or an error text; probe for { do: "probe" }. */
  | { type: "debugResult"; id: number; ok: boolean; error?: string; probe?: ScenarioProbe };

/** `noRace`: a `spectate` request while no race runs (additive: older clients show the message, it is not fatal). */
export type ErrorCode =
  | "version"
  | "full"
  | "notHost"
  | "badMessage"
  | "raceRunning"
  | "kicked"
  | "noRace"
  /** v30: chat message over the rate limit (dropped). */
  | "chatRate"
  /** v30: vote for an unknown / not allowed map (dropped). */
  | "badVote";

/** `spectate` messages accepted per second and player; more are a violation (each `on: true` costs a raceStart and a
 *  full snapshot). */
export const SPECTATE_REQUESTS_PER_SECOND = 2;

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
    useSecondary: i.useSecondary ? 1 : 0,
    useFront: i.useFront ? 1 : 0,
    lookBack: i.lookBack ? 1 : 0,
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
    useSecondary: n.useSecondary === 1,
    useFront: n.useFront === 1,
    lookBack: n.lookBack === 1,
    reset: n.reset === 1,
  };
}

/** Rounds to `digits` decimals (wire compaction). */
export function round(x: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}
