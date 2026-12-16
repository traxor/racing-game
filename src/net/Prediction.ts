// Prediction: the pure bookkeeping of own-car prediction (v20 WP2, docs/PLAN-v20-netcode-prediction.md part B). DOM-free,
// no Babylon, no physics: the RaceSession steps the car, this class remembers what it stepped and decides what a
// server state means.
//
// Ticks. The input of key T runs in the tick that takes the car from state tick T to state tick T + 1 (the server's
// snapshot `tick` is the number of ticks run, so a snapshot of tick S holds the state after the input of key S - 1 ran,
// and `me.in` is that input). History: every input the client sampled (by key) and, on the snapshot stride, the state
// after it (by state tick).
//
// On a server state (tick S, the car's CarState, the input applied for key S - 1):
//   - no state of ours at S (not stepped yet / too old): `stale`;
//   - equal to ours within the tolerances: `match` (history before S is dropped, nothing else happens);
//   - else `replay`: put the car at the server's state, run the stored inputs of the keys S .. next - 1 again. A replay
//     that is long (maxReplayTicks), that came with a teleport (the car is now somewhere else: respawn, reset) or a wreck
//     is `hard`: the drawn car snaps instead of blending.
import { TUNING } from "../config/tuning";
import type { InputState } from "../types";
import type { CarState } from "../vehicle/CarState";
import { SNAPSHOT_EVERY } from "./protocol";

type Num = number;

export interface PredictionConfig {
  epsPos: Num;
  epsVel: Num;
  epsAngVel: Num;
  epsRot: Num;
  epsOther: Num;
  maxReplayTicks: Num;
  historyTicks: Num;
  /** Position difference (m) between the server state and ours that counts as a teleport (hard replay). */
  teleportM: Num;
  /** Only states whose tick is a multiple of this are kept (the server sends every SNAPSHOT_EVERY ticks). */
  stride: Num;
}

export function defaultPredictionConfig(): PredictionConfig {
  const P = TUNING.net.prediction;
  return {
    epsPos: P.epsPos,
    epsVel: P.epsVel,
    epsAngVel: P.epsAngVel,
    epsRot: P.epsRot,
    epsOther: P.epsOther,
    maxReplayTicks: P.maxReplayTicks,
    historyTicks: P.historyTicks,
    teleportM: 12,
    stride: SNAPSHOT_EVERY,
  };
}

/**
 * The first field in which two car states differ by more than the tolerance, as a path ("pos", "vehicle.driftPhase"), or
 * null when they agree: numbers within a per-field tolerance (position, velocities, rotation have their own; everything
 * else `epsOther`), booleans / strings / null exactly. A key one side lacks counts as equal when the other side's value
 * is false, 0 or null (absent = default, as in CarState). Floats are NOT compared with Object.is: the server's state is
 * rounded for the wire, and a restore + replay loses a few float32 ulps.
 */
export function stateMismatch(a: CarState, b: CarState, c: PredictionConfig = defaultPredictionConfig()): string | null {
  const eps = (path: string): number => {
    switch (path) {
      case "pos":
        return c.epsPos;
      case "linVel":
      case "prevVel":
        return c.epsVel;
      case "angVel":
        return c.epsAngVel;
      case "rot":
        return c.epsRot;
      default:
        return c.epsOther;
    }
  };
  const walk = (x: unknown, y: unknown, path: string, tol: number): string | null => {
    if (typeof x === "number" && typeof y === "number") return Math.abs(x - y) <= tol ? null : path;
    const falsy = (v: unknown): boolean => v === undefined || v === null || v === false || v === 0;
    if (x === undefined || y === undefined) return falsy(x) && falsy(y) ? null : path;
    if (x === null || y === null || typeof x !== "object" || typeof y !== "object") return x === y ? null : path;
    if (Array.isArray(x) !== Array.isArray(y)) return path;
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) return path;
      for (let i = 0; i < x.length; i++) {
        const d = walk(x[i], y[i], `${path}.${i}`, tol);
        if (d) return d;
      }
      return null;
    }
    const ox = x as Record<string, unknown>;
    const oy = y as Record<string, unknown>;
    // The gatling's rounds and heat run on the server only (a predicted tick does not fire it): the server's value is
    // authoritative and the session copies it into the predicted car (RaceSession.syncGatlingAmmo), so they are not compared.
    const gatling = path === "loadout.roof" && ox.id === "gatling" && oy.id === "gatling";
    // The smoke's hold state (`hp` = held this tick, `heat` = seconds held) follows the button, never the forces (v23): not compared;
    // the fuel (`charges`) is.
    const smoke = path === "loadout.rear" && ox.id === "smoke" && oy.id === "smoke";
    for (const k of Object.keys(ox)) {
      if (path === "" && k === "gearbox") continue; // cosmetic: never feeds the forces, restarted per replica
      if (path === "hp" && k === "body") continue; // v35 body damage zones: presentation only, shown from the server's `bd`, never predicted
      if (gatling && (k === "charges" || k === "heat")) continue;
      if (smoke && (k === "hp" || k === "heat")) continue;
      const sub = path === "" ? k : `${path}.${k}`;
      const d = walk(ox[k], oy[k], sub, path === "" ? eps(k) : tol);
      if (d) return d;
    }
    for (const k of Object.keys(oy)) {
      if (k in ox || (path === "" && k === "gearbox") || (path === "hp" && k === "body") || (gatling && (k === "charges" || k === "heat")) || (smoke && (k === "hp" || k === "heat"))) continue;
      const sub = path === "" ? k : `${path}.${k}`;
      const d = walk(undefined, oy[k], sub, path === "" ? eps(k) : tol);
      if (d) return d;
    }
    return null;
  };
  return walk(a, b, "", c.epsOther);
}

/**
 * The first input key a message sent now can still reach the server in time for (v20 WP5): the server is at about
 * `serverTick`, the message needs half the round trip. A key below it is already run (on the server's repeat of the last input
 * it got) when the message arrives, so the client steps that repeat for it instead of a fresh sample. In normal driving the
 * sampler is `lead` ticks ahead of this and the bound is never reached; after a stall it covers the keys the server ran alone.
 */
export function firstReachableKey(serverTick: number, rttMs: number, tickRate: number): number {
  return Math.ceil(serverTick + ((rttMs / 2) * tickRate) / 1000);
}

/**
 * Whether the jump of an "ahead" replay (the client was stalled and the server state is past our newest tick) snaps the drawn
 * car instead of blending it: the car did not drift from the truth, the client lost time, and a slide only shows the lost metres.
 */
export function aheadJumpSnaps(
  reason: string,
  jumpM: number,
  snapM: number = TUNING.net.prediction.aheadSnapM,
): boolean {
  return reason === "ahead" && jumpM > snapM;
}

export type PredictionDecision =
  /** Nothing to compare (older than the history, or not on a stored tick). */
  | { kind: "stale" }
  /** The prediction agrees with the server at that tick. */
  | { kind: "match" }
  /**
   * Put the car at the server's state of tick `from` and run the stored inputs of the keys `from` .. `to - 1` again.
   * `hard`: the drawn car snaps (no blending). `reason`: the field that differed, "start" (no history yet),
   * "ahead" (the server is at or past our newest tick), "teleport", "wreck" or "long".
   */
  | { kind: "replay"; from: number; to: number; hard: boolean; reason: string };

export interface PredictionStats {
  matches: number;
  replays: number;
  hardReplays: number;
  replayTicks: number;
  stale: number;
  /** Replays by the field that triggered them (first path, up to 40 distinct). */
  reasons: Record<string, number>;
}

export class Prediction {
  readonly cfg: PredictionConfig;
  readonly stats: PredictionStats = {
    matches: 0,
    replays: 0,
    hardReplays: 0,
    replayTicks: 0,
    stale: 0,
    reasons: {},
  };
  /** Sampled inputs by key. */
  private readonly inputs = new Map<number, InputState>();
  /** States by state tick (only on the stride). */
  private readonly states = new Map<number, CarState>();
  private next = -1;
  private anchoredAt = -1;
  /** Newest input logged (the fallback for a key that was skipped). */
  private lastInput: InputState | null = null;

  constructor(cfg: Partial<PredictionConfig> = {}) {
    this.cfg = { ...defaultPredictionConfig(), ...cfg };
  }

  /** The key of the next input to step = the state tick the car is at. -1 while nothing is anchored. */
  get nextKey(): number {
    return this.next;
  }

  get anchored(): boolean {
    return this.next >= 0;
  }

  /** Remembers the input sampled for `key` (every sampled tick, whether or not the car is predicted yet). */
  logInput(key: number, input: InputState): void {
    this.inputs.set(key, input);
    this.lastInput = input;
    const drop = key - this.cfg.historyTicks;
    // inputs are logged in key order: the oldest are the first entries
    for (const k of this.inputs.keys()) {
      if (k >= drop) break;
      this.inputs.delete(k);
    }
  }

  /** The input of `key`: the logged one, else the newest older one (the server repeats the last input), else null. */
  inputFor(key: number): InputState | null {
    const got = this.inputs.get(key);
    if (got) return got;
    for (let k = key - 1; k > key - this.cfg.historyTicks; k--) {
      const i = this.inputs.get(k);
      if (i) return i;
    }
    return this.lastInput;
  }

  /** Starts (or restarts) the history at the server's state of tick `tick`: the car is at `tick`, its next key is `tick`. */
  anchor(tick: number, state: CarState): void {
    this.states.clear();
    this.states.set(tick, state);
    this.next = tick;
    this.anchoredAt = tick;
  }

  /** Records the state the car is at after stepping the input of key `nextKey` (the key advances). */
  record(state: CarState | null): void {
    const tick = this.next + 1;
    this.next = tick;
    if (state && tick % this.cfg.stride === 0) this.states.set(tick, state);
    this.trim(tick - this.cfg.historyTicks);
  }

  /** Whether the state after the step to `nextKey + 1` would be stored (the caller skips the getState otherwise). */
  wantsStateAfterStep(): boolean {
    return (this.next + 1) % this.cfg.stride === 0;
  }

  /** The state stored for state tick `tick`, if any. */
  stateAt(tick: number): CarState | undefined {
    return this.states.get(tick);
  }

  private trim(before: number): void {
    for (const k of this.states.keys()) {
      if (k >= before) break;
      this.states.delete(k);
    }
  }

  /** Forgets everything (prediction off). The input log stays: it is cheap and the next anchor replays from it. */
  unanchor(): void {
    this.states.clear();
    this.next = -1;
    this.anchoredAt = -1;
  }

  /** Clears the input log too (a new race). */
  clear(): void {
    this.unanchor();
    this.inputs.clear();
    this.lastInput = null;
  }

  /** What a server state of tick `tick` means (see the file header). */
  decide(tick: number, server: CarState): PredictionDecision {
    if (!this.anchored) return this.replayDecision(tick, "start", true);
    if (tick >= this.next) return this.replayDecision(tick, "ahead", false);
    const mine = this.states.get(tick);
    if (!mine) {
      this.stats.stale++;
      return { kind: "stale" };
    }
    const diff = stateMismatch(mine, server, this.cfg);
    if (diff === null) {
      this.stats.matches++;
      // everything before this tick is settled: the server confirmed it
      this.trim(tick);
      for (const k of this.inputs.keys()) {
        if (k >= tick - 2) break;
        this.inputs.delete(k);
      }
      return { kind: "match" };
    }
    const dist = Math.hypot(mine.pos[0] - server.pos[0], mine.pos[1] - server.pos[1], mine.pos[2] - server.pos[2]);
    if (dist > this.cfg.teleportM) return this.replayDecision(tick, "teleport", true);
    if (mine.hp.wrecked !== server.hp.wrecked) return this.replayDecision(tick, "wreck", true);
    if (this.next - tick > this.cfg.maxReplayTicks) return this.replayDecision(tick, "long", true);
    return this.replayDecision(tick, diff, false);
  }

  /**
   * A replay from the stored state of tick `tick` although nothing disagrees (near cars are simulated with the own car, so
   * every server state re-runs them: v20 WP3), or null when there is no state of ours for that tick. `afterMatch`: the
   * `decide` call that returned `match` for this tick is taken back (its match is not counted).
   */
  replayAt(tick: number, reason: string, afterMatch = false): PredictionDecision | null {
    if (!this.anchored || !this.states.has(tick)) return null;
    if (afterMatch) this.stats.matches--;
    return this.replayDecision(tick, reason, false);
  }

  private replayDecision(from: number, reason: string, hard: boolean): PredictionDecision {
    const to = Math.max(from, this.next);
    this.stats.replays++;
    if (hard) this.stats.hardReplays++;
    this.stats.replayTicks += to - from;
    const r = this.stats.reasons;
    const key = reason.length > 40 ? reason.slice(0, 40) : reason;
    if (key in r || Object.keys(r).length < 40) r[key] = (r[key] ?? 0) + 1;
    return { kind: "replay", from, to, hard, reason };
  }

  /** Called when the caller restores the server's state of `from` and replays: the history restarts there. */
  rebase(from: number, server: CarState): void {
    this.anchor(from, server);
  }

  /** The tick the history is anchored at (tests). */
  get anchorTick(): number {
    return this.anchoredAt;
  }
}
