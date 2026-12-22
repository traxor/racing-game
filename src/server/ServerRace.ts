/// <reference types="node" />
// ServerRace: one authoritative online race. Runs a headless RaceSession at a real-time 60 Hz, accepts per-tick
// inputs from the players (validated, windowed, rate limited), and broadcasts a snapshot every SNAPSHOT_EVERY ticks.
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { lookFromWire } from "../vehicle/carLook";
import type { CarLookWire } from "../vehicle/carLook";
import type { BotDifficulty } from "../ai/types";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { IdleRetireLimits } from "../race/activity";
import { filterDmgEvents } from "./dmgEvents";
import { LAT_BOT, LAT_LEFT, LAT_UNKNOWN } from "./pingTracker";
import {
  INPUT_FUTURE_WINDOW,
  INPUT_PAST_WINDOW,
  MAX_INPUTS_PER_SECOND,
  READY_TIMEOUT_MS,
  SNAPSHOT_EVERY,
  ME_DIGITS,
  TICK_RATE,
  fromNetInput,
  roundDeep,
  toNetInput,
} from "../net/protocol";
import type { NetEvent, NetInput, NetMe, NetRacer, NetSnapshot, PlayerId, ServerMessage } from "../net/protocol";
import type { RaceCarState } from "../race/RaceManager";
import { applyCarCommand } from "../sandbox/carCommands";
import type { DebugCommand, TargetCommand } from "../sandbox/scenario";
import { RaceSession } from "../race/RaceSession";
import type { NetWorld } from "../race/RaceSession";
import type { CarClassId } from "../vehicle/CarClass";
import type { InputState, RacerSpec } from "../types";
import type { CarState } from "../vehicle/CarState";

const TICK_MS = 1000 / TICK_RATE;
/** More than this many ticks behind (0.25 s): run this many and shift the schedule instead of spiralling. */
const MAX_CATCHUP_TICKS = 15;
/** Every this many snapshots carry the full race state of every racer (late-join / loss recovery). */
const FULL_RACE_EVERY = 30;
/** After the result is sent the race keeps running this long (cool-down laps on screen), then ends. */
export const FINISH_LINGER_MS = 1500;
/** Ticks of pose history kept in debug mode (10 s). */
const POSE_HISTORY_TICKS = 600;
/** A tick that starts this much later than the previous one counts as a gap (ms): 4 ticks. */
const TICK_GAP_MS = 4 * TICK_MS;

function errorText(e: unknown): string {
  return e instanceof Error ? (e.stack ?? e.message) : String(e);
}

/** The race build yields to the event loop about every this many ms (RaceSession `yieldMs`). */
export const BUILD_YIELD_MS = 25;

/** A client whose socket buffer grows past this is not keeping up and gets dropped. */
export const MAX_BUFFERED_BYTES = 1 << 20;

/** Linear paint albedo by grid slot (deep, saturated, like the sim's racer colours). */
export interface ServerRacePlayer {
  id: PlayerId;
  name: string;
  /** Validated lobby choice (GameServer). */
  carClass: CarClassId;
  color: [number, number, number];
  /** v37: the rest of the look (validated by the server before it gets here). */
  look?: CarLookWire;
  /** Avatar id (race/avatars.ts). */
  av?: string;
  /** Set for a server-side AI bot: driven by the session itself, no socket, no inputs, nothing sent, never waited on. */
  bot?: BotDifficulty;
  /** Delivers a server message to this player (GameServer encodes it); absent for bots. */
  send?(msg: ServerMessage): void;
}

export interface ServerRaceOptions {
  engine: AbstractEngine;
  wasmBinary: ArrayBuffer;
  mapId: string;
  laps: number;
  /** Humans first, then bots: the racer order (grid slots come from `gridSeed`). */
  players: readonly ServerRacePlayer[];
  /** Seed of the start-grid shuffle (sent in raceStart; the session uses it). */
  gridSeed: number;
  /** Seed of the item-roll rng (a fresh one per race; netsim replays pass the same). */
  rngSeed?: number;
  /** Keep a copy of the applied inputs of every tick (netsim replay). */
  recordInputs?: boolean;
  /** Debug server: keep a short per-tick pose history (poseAt) and accept applyDebug. */
  debug?: boolean;
  /** Called once when the race is over (result sent and lingered, or every player left). */
  onEnd(race: ServerRace): void;
  /** The server-measured latency code of a human player (ms, LAT_UNKNOWN, LAT_LEFT): the snapshot's `lat` list. Absent: all unknown. */
  latency?(playerId: PlayerId): number;
  /** Called after every sim tick with the tick number that just ran and performance.now(). */
  onTick?(tick: number, nowMs: number): void;
  log?(msg: string): void;
  /** Race build slice length in ms (default BUILD_YIELD_MS); 0 builds synchronously (measurements only). */
  buildYieldMs?: number;
  /** The activity rule's limits (RaceSessionOptions.idleRetire): an idle or stalled human is retired (DNF). Default
   *  TUNING.race.idle; tests pass short ones; null turns the rule off (sandbox scenarios with parked clients). */
  idleRetire?: IdleRetireLimits | null;
  /** v0.48: the race waits for the bots after the last human is done (RaceSessionOptions.waitForBots). Default true. */
  waitForBots?: boolean;
}

export interface InputStats {
  /** Newest input tick accepted from the player (-1: none yet). */
  lastInputTick: number;
  /** Inputs that arrived after their tick had already run (dropped by the queue). */
  late: number;
  /** Entries accepted into the queue. */
  accepted: number;
  /** Entries outside the tick window (dropped). */
  outOfWindow: number;
  /** Entries dropped by the rate limit. */
  rateLimited: number;
}

export interface PushResult {
  /** The message exceeded the rate limit (the caller counts a violation). */
  rateLimited: boolean;
}

interface PlayerSlot {
  player: ServerRacePlayer;
  index: number;
  gone: boolean;
  /** Reported ready (race loaded). */
  ready: boolean;
  stats: InputStats;
  /** Sliding 1 s window of accepted entry counts: [timeMs, entries]. */
  window: [number, number][];
  windowCount: number;
}

export class ServerRace {
  static async create(opts: ServerRaceOptions): Promise<ServerRace> {
    const map = getMap(opts.mapId);
    if (!map) throw new Error(`unknown map "${opts.mapId}"`);
    const racers: RacerSpec[] = opts.players.map((p) => ({
      name: p.name,
      control: p.bot ? "ai" : "external",
      ...(p.bot ? { ai: { difficulty: p.bot } } : {}),
      color: p.color,
      look: lookFromWire(p.color, p.look),
      ...(p.av ? { avatar: p.av } : {}),
      carClass: p.carClass,
    }));
    const t0 = performance.now();
    const session = await RaceSession.create({
      engine: opts.engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      // build time-sliced: a slow host (Raspberry Pi, a cold Fly machine) must keep answering pings meanwhile
      yieldMs: opts.buildYieldMs ?? BUILD_YIELD_MS,
      wasmBinary: opts.wasmBinary,
      laps: opts.laps,
      racers,
      dummies: false,
      gridSeed: opts.gridSeed,
      rngSeed: opts.rngSeed,
      botTimer: () => performance.now(),
      waitForBots: opts.waitForBots !== false,
      // an idle or stalled human cannot hold the race (and the lobby) open for everybody; one who drives can
      ...(opts.idleRetire === null ? {} : { idleRetire: opts.idleRetire ?? idleLimits(TUNING.race.idle) }),
    });
    session.restartRace({ countdown: true });
    opts.log?.(`race built in ${Math.round(performance.now() - t0)} ms (${opts.mapId})`);
    return new ServerRace(opts, session, racers);
  }

  readonly session: RaceSession;
  readonly mapId: string;
  readonly laps: number;
  readonly racers: NetRacer[];
  /** Applied inputs per ticks run (index = tick), when `recordInputs` is on. */
  readonly recorded: InputState[][] = [];
  /** Racer states at the moment the race stopped (netsim replay comparison). */
  finalStates: CarState[] = [];
  /** Number of sim ticks run. */
  ticksRun = 0;
  /** Largest number of ticks run back to back in one loop iteration (1 in normal operation). */
  maxBurst = 0;
  /** Times the schedule was shifted because the loop fell too far behind. */
  scheduleShifts = 0;
  /** Loop wake-ups that ran 3 or more ticks back to back (performance.now() ms the first tick was due / the loop ran;
   *  at most 100): netsim tells a host stall from the loop falling behind with them (debug/hostLoad.ts). */
  readonly lateWakes: { due: number; ran: number; burst: number }[] = [];
  /** Racers the activity rule retired, in order: racer index, why, and the server tick it was seen at (tests, log). */
  readonly idleRetired: { index: number; reason: "idle" | "stalled"; tick: number }[] = [];
  /** Set when the race ended because everybody left or it was stopped, not by finishing. */
  aborted = false;
  finished = false;
  /** Wall-clock ms spent in the bot brains so far, and how many bot inputs that was (see botMsPerTick). */
  get botMsTotal(): number {
    return this.session.botMsTotal;
  }
  get botCount(): number {
    return this.opts.players.filter((p) => p.bot).length;
  }
  /** The seed of this race's start grid (random per race): an offline replay needs it to start the cars in the same slots. */
  get rngSeed(): number | undefined {
    return this.opts.rngSeed;
  }
  get gridSeed(): number {
    return this.opts.gridSeed;
  }
  /** Average ms per tick all bots together cost (0 with no bots). */
  get botMsPerTick(): number {
    return this.ticksRun > 0 && this.botCount > 0 ? this.session.botMsTotal / this.ticksRun : 0;
  }
  /** Tick timing, always on: wall-clock ms one tick (sim step + snapshot) took, and gaps in the loop (a tick that
   *  started more than 4 tick intervals after the previous one, plus every schedule shift). */
  tickMsSum = 0;
  tickMsMax = 0;
  tickGaps = 0;

  private readonly slots: PlayerSlot[];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextTickAt = 0;
  private running = false;
  private stopped = false;
  private snapshotCount = 0;
  private prevSerial: number[];
  private lingerTimer: ReturnType<typeof setTimeout> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTickStart = 0;
  /** Late joiners watching (protocol `spectate`): not racers, see addSpectator. */
  private readonly spectators = new Map<PlayerId, { send(msg: ServerMessage): void }>();
  /** The state of the newest snapshot (a joining spectator's first snapshot repeats it, without its events). */
  private lastWorld: NetWorld | null = null;
  /** Debug: car positions after each tick, keyed by the snapshot tick number. */
  private readonly poses = new Map<number, [number, number, number][]>();

  private constructor(
    private readonly opts: ServerRaceOptions,
    session: RaceSession,
    specs: readonly RacerSpec[],
  ) {
    this.session = session;
    this.mapId = opts.mapId;
    this.laps = opts.laps;
    this.racers = opts.players.map((p, i) => ({
      index: i,
      playerId: p.id,
      name: p.name,
      color: specs[i]!.color!,
      ...(opts.players[i]!.look ? { look: opts.players[i]!.look } : {}),
      ...(p.av ? { av: p.av } : {}),
      carClass: specs[i]!.carClass!,
      ...(p.bot ? { bot: p.bot } : {}),
    }));
    this.slots = opts.players.map((player, index) => ({
      player,
      index,
      gone: false,
      ready: !!player.bot,
      stats: { lastInputTick: -1, late: 0, accepted: 0, outOfWindow: 0, rateLimited: 0 },
      window: [],
      windowCount: 0,
    }));
    this.prevSerial = this.racers.map(() => -1);
    session.onFinished.add(() => this.onFinished());
  }

  /** Sends raceStart and a grid snapshot to every player; the real-time loop (and so the countdown) starts once
   *  every player reported ready (markReady) or READY_TIMEOUT_MS passed. */
  start(): void {
    const msg: ServerMessage = {
      type: "raceStart",
      mapId: this.mapId,
      laps: this.laps,
      racers: this.racers,
      startTick: this.session.currentTick,
      gridSeed: this.opts.gridSeed,
      worldSeed: this.session.worldSeed,
    };
    this.opts.log?.(`race: ${this.racers.length} racers, ${this.botCount} bots, grid seed ${this.opts.gridSeed}`);
    for (const s of this.slots) if (!s.gone) s.player.send?.(msg);
    this.recordPoses();
    this.broadcastSnapshot();
    this.readyTimer = setTimeout(() => this.beginLoop(), READY_TIMEOUT_MS);
  }

  /** A player's client finished loading the race. */
  markReady(playerId: PlayerId): void {
    const slot = this.slots.find((s) => s.player.id === playerId);
    if (slot) slot.ready = true;
    this.maybeBegin();
  }

  private maybeBegin(): void {
    if (!this.running && !this.stopped && this.slots.every((s) => s.gone || s.ready)) this.beginLoop();
  }

  private beginLoop(): void {
    if (this.running || this.stopped) return;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.running = true;
    this.nextTickAt = performance.now() + TICK_MS;
    this.schedule();
  }

  /** Connected human players (bots do not count). */
  get playerCount(): number {
    return this.slots.filter((s) => !s.gone && !s.player.bot).length;
  }

  statsFor(playerId: PlayerId): InputStats | null {
    return this.slots.find((s) => s.player.id === playerId)?.stats ?? null;
  }

  /** The server tick right now, fractional between ticks (for pongs). */
  serverTickNow(): number {
    const base = this.session.currentTick;
    if (!this.running) return base;
    const frac = 1 - (this.nextTickAt - performance.now()) / TICK_MS;
    return base + Math.min(1, Math.max(0, frac));
  }

  /** Validated input entries from a player. Returns whether the rate limit was exceeded. */
  pushInputs(playerId: PlayerId, inputs: readonly NetInput[]): PushResult {
    const slot = this.slots.find((s) => s.player.id === playerId);
    if (!slot || slot.gone || slot.player.bot || this.stopped) return { rateLimited: false };
    const now = performance.now();
    while (slot.window.length > 0 && now - slot.window[0]![0] > 1000) slot.windowCount -= slot.window.shift()![1];
    let room = Math.max(0, MAX_INPUTS_PER_SECOND - slot.windowCount);
    let taken = 0;
    let rateLimited = false;
    const cur = this.session.currentTick;
    for (const e of inputs) {
      // an entry outside the window costs nothing (it is skipped below), so it takes no part in the budget: an honest
      // client's backlog after a stall is a pile of stale ticks and must not read as a flood
      if (e.tick < cur - INPUT_PAST_WINDOW || e.tick > cur + INPUT_FUTURE_WINDOW) {
        slot.stats.outOfWindow++;
        continue;
      }
      if (room <= 0) {
        rateLimited = true;
        slot.stats.rateLimited++;
        continue;
      }
      room--;
      taken++;
      const isNew = e.tick > slot.stats.lastInputTick;
      if (isNew) {
        // the queue drops ticks already taken; count only first sightings (redundant repeats are not "late")
        if (e.tick < cur) slot.stats.late++;
        slot.stats.lastInputTick = e.tick;
      }
      this.session.pushInput(slot.index, e.tick, fromNetInput(e));
      slot.stats.accepted++;
    }
    if (taken > 0) {
      slot.window.push([now, taken]);
      slot.windowCount += taken;
    }
    return { rateLimited };
  }

  // ------------------------------------------------------------------ spectators (late joiners watching)

  /** Connected non-racers watching the race (protocol `spectate`), by player id. */
  get spectatorCount(): number {
    return this.spectators.size;
  }
  isSpectator(playerId: PlayerId): boolean {
    return this.spectators.has(playerId);
  }
  /** Whether a spectator may still join: the race runs (or waits for its racers) and has not sent its result. */
  get watchable(): boolean {
    return !this.stopped && !this.finished;
  }

  /**
   * A connected player who is no racer starts watching: it gets the race's start data (`raceStart` with
   * `spectate: true`, `startTick` = now) and at once the newest state as a full snapshot (every racer's race state,
   * stats, latency; no events: those already happened), then every snapshot and the result like a racer. Nothing of
   * the race changes: a spectator is never waited for, retired, counted or put in the standings. False when the race
   * is over (or already sent its result) or `playerId` is a racer.
   */
  addSpectator(playerId: PlayerId, send: (msg: ServerMessage) => void): boolean {
    if (!this.watchable || this.slots.some((s) => s.player.id === playerId)) return false;
    this.spectators.set(playerId, { send });
    send({
      type: "raceStart",
      mapId: this.mapId,
      laps: this.laps,
      racers: this.racers,
      startTick: this.session.currentTick,
      gridSeed: this.opts.gridSeed,
      worldSeed: this.session.worldSeed,
      spectate: true,
    });
    const w = this.lastWorld;
    if (w) {
      send({
        type: "snapshot",
        tick: w.tick,
        ack: { lastInputTick: -1, late: 0 },
        clock: w.clock,
        cars: w.cars,
        racers: w.racers,
        race: w.raceStates,
        pickups: w.pickups,
        repairs: w.repairs,
        projectiles: w.projectiles,
        hazards: w.hazards,
        holes: w.holes,
        ...(w.rocks ? { rocks: w.rocks } : {}),
        ...(w.tethers ? { tethers: w.tethers } : {}),
        ...(w.smoke ? { smoke: w.smoke } : {}),
        ...(w.chains ? { chains: w.chains } : {}),
        ...(w.phases ? { phases: w.phases } : {}),
        events: [],
        stats: this.liveStats(),
        lat: this.latencies(),
      });
    }
    return true;
  }

  /** A spectator stopped watching (or left): it receives nothing more of this race. */
  removeSpectator(playerId: PlayerId): boolean {
    return this.spectators.delete(playerId);
  }

  /** A player left: their racer retires (DNF) and receives nothing more. */
  removePlayer(playerId: PlayerId): void {
    this.spectators.delete(playerId);
    const slot = this.slots.find((s) => s.player.id === playerId);
    if (!slot || slot.gone || slot.player.bot) return;
    slot.gone = true;
    if (!this.stopped) this.session.retireRacer(slot.index);
    if (this.playerCount === 0) this.stop(true);
    else this.maybeBegin();
  }

  /** v0.48: ends the race now when only bots are still racing (RaceSession.endRace); false: humans still race. */
  endRace(): boolean {
    if (this.stopped || this.finished) return false;
    return this.session.endRace();
  }

  /** Stops the loop, captures the final car states and disposes the session. Idempotent. */
  stop(aborted = false): void {
    if (this.stopped) return;
    this.stopped = true;
    this.running = false;
    this.aborted = aborted && !this.finished;
    if (this.timer) clearTimeout(this.timer);
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    if (this.readyTimer) clearTimeout(this.readyTimer);
    // the end must always reach onEnd (the lobby waits for it): a session in a bad state may throw here
    try {
      this.finalStates = this.session.racers.map((c) => c.getState());
    } catch (e) {
      this.opts.log?.(`race: final states unavailable: ${errorText(e)}`);
    }
    try {
      this.session.dispose();
    } catch (e) {
      this.opts.log?.(`race: dispose threw: ${errorText(e)}`);
    }
    this.opts.onEnd(this);
  }

  // ------------------------------------------------------------------ loop

  private schedule(): void {
    if (this.stopped) return;
    const delay = Math.max(0, this.nextTickAt - performance.now());
    this.timer = setTimeout(() => this.loop(), delay);
  }

  private loop(): void {
    if (this.stopped) return;
    let now = performance.now();
    const due = this.nextTickAt;
    const ran = now;
    let burst = 0;
    try {
      while (this.nextTickAt <= now && !this.stopped) {
        if (burst >= MAX_CATCHUP_TICKS) {
          // too far behind: do not spiral, shift the schedule to "now"
          this.nextTickAt = now;
          this.scheduleShifts++;
          this.tickGaps++;
          break;
        }
        this.runTick();
        burst++;
        this.nextTickAt += TICK_MS;
        now = performance.now();
      }
    } catch (e) {
      // a throw in the sim must end this race, not the process (and so every other session): log it, stop the loop and
      // finish through the normal end path (everybody back to the lobby, session disposed, timers cleared)
      this.opts.log?.(`race: tick ${this.session.currentTick} threw, race aborted: ${errorText(e)}`);
      this.stop(true);
      return;
    }
    if (burst > this.maxBurst) this.maxBurst = burst;
    if (burst >= 3 && this.lateWakes.length < 100) this.lateWakes.push({ due, ran, burst });
    this.schedule();
  }

  private runTick(): void {
    const t0 = performance.now();
    if (this.lastTickStart > 0 && t0 - this.lastTickStart > TICK_GAP_MS) this.tickGaps++;
    this.lastTickStart = t0;
    const tick = this.session.currentTick;
    this.session.stepTick();
    this.ticksRun++;
    this.recordPoses();
    if (this.opts.recordInputs) this.recorded.push(this.session.appliedInputs.map((i) => ({ ...i })));
    this.opts.onTick?.(tick, performance.now());
    if (this.stopped) return;
    this.noteIdleRetired();
    if (this.session.currentTick % SNAPSHOT_EVERY === 0) this.broadcastSnapshot();
    const ms = performance.now() - t0;
    this.tickMsSum += ms;
    if (ms > this.tickMsMax) this.tickMsMax = ms;
  }

  private recordPoses(): void {
    if (!this.opts.debug) return;
    const tick = this.session.currentTick;
    this.poses.set(
      tick,
      this.session.racers.map((c) => [c.position.x, c.position.y, c.position.z] as [number, number, number]),
    );
    this.poses.delete(tick - POSE_HISTORY_TICKS);
  }

  // ------------------------------------------------------------------ debug (sandbox/tests; --debug servers only)

  /** Debug: every car's position after tick `tick` (the snapshot tick numbering), or null when not kept. */
  poseAt(tick: number): readonly [number, number, number][] | null {
    return this.poses.get(tick) ?? null;
  }

  /** Debug: applies a car command to the running session through its DebugApi. Returns an error text or null. */
  applyDebug(cmd: TargetCommand): string | null {
    if (this.stopped) return "the race is over";
    return applyCarCommand(this.session.debug, cmd);
  }

  /** v23 debug commands on the server's session (tether / untether / smokeAt): tests and scenarios. */
  applyWorldDebug(cmd: Extract<DebugCommand, { do: "tether" | "untether" | "smokeAt" }>): string | null {
    if (this.stopped) return "the race is over";
    const d = this.session.debug;
    try {
      if (cmd.do === "tether") {
        const { do: _do, a, b, ...opts } = cmd;
        return d.tether(a, b, opts) < 0 ? "the tether pool is full or a racer index is out of range" : null;
      }
      if (cmd.do === "untether") {
        d.untether(cmd.id);
        return null;
      }
      d.smokeAt(cmd.x, cmd.z, cmd.r);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  /** Players the activity rule retired for giving no input ("stalled" ones did drive, so they are not listed). */
  get awayPlayers(): PlayerId[] {
    return this.idleRetired.filter((r) => r.reason === "idle").map((r) => this.slots[r.index]!.player.id);
  }

  /** Logs (once) each racer the activity rule has just retired. Its player stays connected and gets the result (DNF). */
  private noteIdleRetired(): void {
    for (const s of this.slots) {
      if (s.player.bot) continue;
      const reason = this.session.idleRetiredFor(s.index);
      if (!reason || this.idleRetired.some((r) => r.index === s.index)) continue;
      this.idleRetired.push({ index: s.index, reason, tick: this.session.currentTick });
      this.opts.log?.(`#${s.player.id} ${s.player.name} retired (${reason === "idle" ? "no input" : "no progress"})`);
    }
  }

  /** Average wall-clock ms per tick so far. */
  get tickMsAvg(): number {
    return this.ticksRun > 0 ? this.tickMsSum / this.ticksRun : 0;
  }

  private broadcastSnapshot(): void {
    const world = this.session.captureNet();
    const first = this.snapshotCount === 0;
    const full = first || this.snapshotCount % FULL_RACE_EVERY === 0;
    this.snapshotCount++;
    const race: (RaceCarState | null)[] = world.raceStates.map((st, i) => {
      const serial = world.racers[i]!.serial;
      const changed = serial !== this.prevSerial[i];
      this.prevSerial[i] = serial;
      return full || changed ? st : null;
    });
    const hasRace = race.some((r) => r !== null);
    // live damage board [dealt, wrecks] per racer: with the full race states only (never taken: that would hint at HP)
    const stats: [number, number][] | null = full ? this.liveStats() : null;
    // server-measured latency per racer, with the stats: -1 bot, -2 left the race, -3 no fresh measurement
    const lat: number[] | null = full ? this.latencies() : null;
    this.lastWorld = world;
    if (this.spectators.size > 0) {
      // spectators: the same state, no input ack and no `dmg` events (those go to the two racers involved only)
      const snap: NetSnapshot = {
        type: "snapshot",
        tick: world.tick,
        ack: { lastInputTick: -1, late: 0 },
        clock: world.clock,
        cars: world.cars,
        racers: world.racers,
        pickups: world.pickups,
        repairs: world.repairs,
        projectiles: world.projectiles,
        hazards: world.hazards,
        holes: world.holes,
        events: world.events.some((e) => e.type === "dmg")
          ? world.events.filter((e) => e.type !== "dmg")
          : world.events,
      };
      if (world.tethers) snap.tethers = world.tethers;
      if (world.smoke) snap.smoke = world.smoke;
      if (world.chains) snap.chains = world.chains;
      if (world.rocks) snap.rocks = world.rocks;
      if (world.phases) snap.phases = world.phases;
      if (hasRace) snap.race = race;
      if (stats) snap.stats = stats;
      if (lat) snap.lat = lat;
      for (const sp of [...this.spectators.values()]) sp.send(snap);
    }
    for (const s of this.slots) {
      if (s.gone || !s.player.send) continue;
      const snap: NetSnapshot = {
        type: "snapshot",
        tick: world.tick,
        ack: { lastInputTick: s.stats.lastInputTick, late: s.stats.late },
        clock: world.clock,
        cars: world.cars,
        racers: world.racers,
        pickups: world.pickups,
        repairs: world.repairs,
        projectiles: world.projectiles,
        hazards: world.hazards,
        holes: world.holes,
        events: filterDmgEvents(world.events, s.index) as NetEvent[],
      };
      if (world.tethers) snap.tethers = world.tethers;
      if (world.smoke) snap.smoke = world.smoke;
      if (world.chains) snap.chains = world.chains;
      if (world.rocks) snap.rocks = world.rocks;
      if (world.phases) snap.phases = world.phases;
      if (hasRace) snap.race = race;
      if (stats) snap.stats = stats;
      if (lat) snap.lat = lat;
      const me = s.player.bot ? null : this.meFor(world, s.index);
      if (me) snap.me = me;
      s.player.send(snap);
    }
  }

  /** Number of `me` fields sent so far (tests). */
  meSent = 0;

  /**
   * The receiving racer's own car for its prediction (protocol v9 `me`): its full state at the snapshot tick, the input
   * the server applied on that tick and its gate state. Only while the racer races: not before the first tick ran, not
   * once it finished or was retired (then the client only watches).
   */
  private meFor(world: NetWorld, index: number): NetMe | null {
    const st = world.states[index];
    const raw = world.applied[index];
    const live = world.racers[index];
    const rm = world.raceStates[index];
    if (!st || !raw || !live || !rm || world.tick <= 0) return null;
    if (live.retired || live.finishTime !== null) return null;
    const s = roundDeep(st, ME_DIGITS);
    delete s.hp.body; // v35: body damage travels as NetCar.bd only (the client never predicts it)
    const me: NetMe = { s, in: toNetInput(world.tick - 1, raw), rm };
    this.meSent++;
    return me;
  }

  /** Live damage board `[dealt, wrecks]` per racer (snapshot `stats`). */
  private liveStats(): [number, number][] {
    return this.session.racers.map((_, i) => {
      const l = this.session.liveDamage(i);
      return [l.dealt, l.wrecks] as [number, number];
    });
  }

  /** Server-measured latency code per racer (snapshot `lat`). */
  private latencies(): number[] {
    return this.slots.map((s) =>
      s.player.bot ? LAT_BOT : s.gone ? LAT_LEFT : (this.opts.latency?.(s.player.id) ?? LAT_UNKNOWN),
    );
  }

  private onFinished(): void {
    if (this.finished || this.stopped) return;
    this.finished = true;
    for (const s of this.slots) {
      if (s.gone || !s.player.send) continue;
      const result = this.session.resultFor(s.index);
      if (result) s.player.send({ type: "result", result });
    }
    if (this.spectators.size > 0) {
      const result = this.session.spectatorResult();
      if (result) for (const sp of [...this.spectators.values()]) sp.send({ type: "result", result });
    }
    this.opts.log?.(`race finished after ${this.ticksRun} ticks`);
    this.lingerTimer = setTimeout(() => this.stop(false), FINISH_LINGER_MS);
  }
}

/** The race-relevant part of TUNING.race.idle (the neutral-input rule is read by the session itself). */
function idleLimits(t: IdleRetireLimits): IdleRetireLimits {
  return { idleS: t.idleS, noProgressS: t.noProgressS, graceAfterGoS: t.graceAfterGoS };
}
