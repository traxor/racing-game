// Scenario file format (scenarios/offline/*.json, scenarios/online/*.json): the contract between the sandbox UI
// (records and saves them), the ScenarioRunner (plays them) and the headless runners (npm run sim / netsim).
// JSON-serializable and DOM-free. Owned by the lead: implementers code against it, they do not change it.
import { BOT_DIFFICULTIES, isBotDifficulty } from "../ai/types";
import type { BotDifficulty } from "../ai/types";
import { ITEM_IDS } from "../types";
import type { DebugSnapshot, InputState, ItemId } from "../types";
import { isCarClassId } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { DAMAGE_PARTS } from "../vehicle/Damage";
import type { DamagePart } from "../vehicle/Damage";

/** A one-way network link of an online client (applied to both directions, TCP semantics: in order). */
export interface LinkSpec {
  /** One-way base delay, ms. */
  lagMs: number;
  /** Extra uniform random delay 0..jitterMs per message. */
  jitterMs: number;
  /** Probability per message of a stall (a retransmit): that message and everything behind it wait stallMs. */
  stallProb?: number;
  stallMs?: number;
}

/**
 * How a racer is driven.
 * - viewer: the person in the browser (keyboard/gamepad). Headless runs treat it as idle. At most one.
 * - autopilot: the waypoint autopilot at speedKmh.
 * - ai: the racing-line bot (src/ai) at `difficulty` (default medium). Online it is a server bot (setBots): all online
 *   ai racers share one difficulty, come last, and keep only their count (name/class/paint/grid slot are the server's).
 * - idle: neutral input (parked on the grid unless a step moves it).
 * - script: neutral until "input" steps drive it.
 * Online, every racer is a protocol client: the viewer is the browser, the others are bot clients.
 */
export type DriverKind = "viewer" | "autopilot" | "ai" | "idle" | "script";

export interface ScenarioRacer {
  name: string;
  driver: DriverKind;
  /** autopilot only. Default TUNING.autopilot.targetSpeedKmh. */
  speedKmh?: number;
  /** ai only. Default "medium". */
  difficulty?: BotDifficulty;
  /** The car class (src/vehicle/CarClass.ts). Absent = Striker. */
  carClass?: CarClassId;
  /** online only: this client's link. Default: no added delay. */
  link?: LinkSpec;
}

/** Where a teleport puts a car: a world point, or a checkpoint gate (index into track().checkpoints) and metres
 *  past it along the track, facing the driving direction. */
export type TeleportTarget = { x: number; z: number; heading: number } | { checkpoint: number; offset?: number };

/**
 * Timed actions. `car` indexes cars (racers in grid order, then the map's dummies, as in DebugApi); `racer` indexes
 * racers only (online client actions). `at` is seconds of race time since GO.
 */
export type StepAction =
  | { do: "teleport"; car: number; to: TeleportTarget; speedKmh?: number }
  /** hp 0 wrecks the car on the next tick. */
  | { do: "health"; car: number; hp: number }
  /** Sets one part's damage (0..100) or all of them; engine 100 wrecks the car. */
  | { do: "damage"; car: number; part: DamagePart | "all"; value: number }
  /** Applies hp of impact damage as if the car were struck from `angle` degrees (0 = front, +90 = right side). */
  | { do: "impact"; car: number; angle: number; hp: number }
  | { do: "item"; car: number; item: ItemId | null }
  /** Presses Primary fire (default) or Secondary fire for one tick (a rising edge). */
  | { do: "useItem"; car: number; button?: "primary" | "secondary" | "front" }
  /** Holds this input for `seconds`, overriding the racer's driver; then the driver resumes. */
  | { do: "input"; car: number; input: Partial<InputState>; seconds: number }
  | { do: "autopilot"; car: number; on: boolean; speedKmh?: number }
  /** online: change a client's link (the viewer's too, through LagTransport). */
  | { do: "link"; racer: number; link: LinkSpec }
  /** online: the client sends nothing for `seconds` (a hidden browser tab). */
  | { do: "silence"; racer: number; seconds: number }
  /** online: the client stops reading its socket for `seconds` (its server-side send buffer fills up). */
  | { do: "stall"; racer: number; seconds: number }
  /** online: the client's socket is closed. */
  | { do: "disconnect"; racer: number }
  /** A label on the timeline; no effect. */
  | { do: "mark"; label: string };

export type ScenarioStep = { at: number } & StepAction;

export type CheckOp = "<" | "<=" | ">" | ">=" | "==" | "!=" | "between";

export interface ScenarioCheck {
  /** Shown in results. Default: `${path} ${op} ${value} @ ${at}`. */
  name?: string;
  /** A race time (evaluated once, on the first update at or after it), "end" (when the run ends) or "always"
   *  (every update; fails on the first violation and reports it). */
  at: number | "end" | "always";
  /** Dot path into ScenarioProbe, numeric segments index arrays: "racers.1.health", "net.0.replicaErrorM",
   *  "weapons", "phase". */
  path: string;
  op: CheckOp;
  /** "between": [min, max] inclusive. Booleans/strings only with == and !=. */
  value: number | boolean | string | [number, number];
}

export interface ScenarioDef {
  format?: number;
  name: string;
  description?: string;
  mode: "offline" | "online";
  /** Map id (src/maps registry). */
  map: string;
  /** Default 1. */
  laps?: number;
  /** true: the 3-2-1 countdown runs first (race time 0 = GO). Default false: racing from the start. */
  countdown?: boolean;
  /** offline: include the map's parked dummy cars. Default false. (Online sessions never have dummies.) */
  dummies?: boolean;
  /** offline: rng seed for reset(). Default the session's. */
  seed?: number;
  /** seed of the start-grid order (2+ racers). Absent: offline racer i starts in slot i, online the grid is random. */
  gridSeed?: number;
  /** 1..8 racers, grid order. */
  racers: ScenarioRacer[];
  /** Seconds of race time. The run ends here, or earlier once every racer has finished. */
  duration: number;
  /** Sorted by `at` when loaded. */
  steps: ScenarioStep[];
  checks: ScenarioCheck[];
}

// ------------------------------------------------------------------ what checks read

/** Per online client, as that client measured it (index = racer index). */
export interface NetProbe {
  name: string;
  connected: boolean;
  /** The server dropped it (violations, or its send buffer overflowed). */
  kicked: boolean;
  rttMs: number;
  /** Snapshots received in the last second. */
  snapshotsPerSec: number;
  /** Missing snapshot ticks seen so far (gaps in the 2-tick sequence). */
  snapshotGaps: number;
  /** Inputs the server reported as late (ack.late), total. */
  lateInputs: number;
  /** Explosion events received. */
  explosionsSeen: number;
  /** Max distance (m) seen so far between this client's interpolated pose of a car and the server's pose of the same
   *  car at the same tick, over all cars. Only measured where a replica runs (headless: the first non-viewer bot
   *  keeps an interpolation buffer). -1 = not measured (the browser sandbox): checks on it are skipped, not failed. */
  replicaErrorM: number;
  /** Max interpolation delay (ticks) the measuring replica applied so far (absent where not measured). */
  interpDelayMax?: number;
  /** Per-part damage (`dm`, 7 ints in DAMAGE_PARTS order) of every car in this client's latest snapshot: what the
   *  client sees ("net.0.replicaDm.1.0" = car 1's fl). Absent where not measured. */
  replicaDm?: number[][];
  /** Events received so far by type ("shieldHit", "shieldBreak", "deploy", "puncture", "flare", "explosion"); bulletHit
   *  counts the rounds (hits in each batch), not the batches. Absent where not measured. */
  eventsSeen?: Record<string, number>;
  /** Per car of the latest snapshot: hit points, flag bits (CAR_FLAG_*), the loadout array ("net.0.replicaLoadout.1.2" =
   *  car 1's front item id, ".3" its shield hit points), shield seconds left in tenths [front, rear] and gatling heat %. */
  replicaHp?: number[];
  replicaFlags?: number[];
  replicaLoadout?: (string | number | null)[][];
  replicaShieldLeft?: number[][];
  replicaHeat?: number[];
  /** Gatling firing flag and the racer index it aims at (-1 = along the nose / tail), per car of the latest snapshot. */
  replicaFiring?: boolean[];
  replicaGunTarget?: number[];
  /** Hazards in the latest snapshot by kind ("oil", "spikes", "mine", "barrier"; kinds not present read 0) and the
   *  furthest (m) any barrier has been seen from where this client first saw it. */
  replicaHazards?: Record<string, number>;
  replicaBarrierMoveM?: number;
}

/** Server-side extras of an online run. */
export interface ServerProbe {
  /** Missing server ticks (the loop fell behind and skipped). Should stay 0. */
  tickGaps: number;
  /** Average / max wall-clock ms one server tick took. */
  tickMsAvg: number;
  tickMsMax: number;
  /** Average ms per tick all AI bots' brains cost together (0 without bots). */
  botMsPerTick?: number;
  /** Bytes of the last snapshot message. */
  snapshotBytes: number;
  /** Clients currently connected. */
  clients: number;
}

/** Everything a check path can read: the authoritative DebugSnapshot (online: the server's), plus net stats. */
export interface ScenarioProbe extends DebugSnapshot {
  /** online only, else empty. */
  net: NetProbe[];
  /** online only, else null. */
  server: ServerProbe | null;
}

// ------------------------------------------------------------------ the target a runner plays against

/** A step the runner sends a target: the scenario's own actions, plus the release at the end of an "input" step. */
export type TargetCommand = StepAction | { do: "release"; car: number };

/**
 * What a ScenarioRunner plays against: OfflineTarget (a local RaceSession's DebugApi) or OnlineTarget (an in-process
 * server + bot clients, or in the browser the debug channel of a `--debug` server). The runner is passive: the
 * owner advances time (advance() headless, the render loop in the browser) and calls runner.update() after.
 */
export interface ScenarioTarget {
  readonly mode: "offline" | "online";
  /** Race time, seconds since GO (negative during the countdown). */
  now(): number;
  /** `at`: the race time the command is scheduled for. A target with leadSeconds receives commands that early and
   *  must apply them at `at` (the browser's online target: the server schedules them); others apply immediately. */
  apply(cmd: TargetCommand, at?: number): void;
  probe(): ScenarioProbe;
  /** Seconds before their time steps are handed to apply() (default 0). */
  readonly leadSeconds?: number;
  /** The race time a probe was taken at, when it differs from now() (the browser: the server's clock in the polled
   *  probe, while now() is the replicated clock behind it). Checks and the end of the run go by this time. */
  probeTime?(probe: ScenarioProbe): number;
}

/** Race time of a probe: negative countdown seconds during the countdown, else raceTime. */
export function probeRaceTime(p: ScenarioProbe): number {
  return p.phase === "countdown" ? -p.countdown : p.raceTime;
}

// ------------------------------------------------------------------ the online debug channel (protocol "debug")

/** Commands a client may send a server started with --debug, from a loopback address only. */
export type DebugCommand =
  | TargetCommand
  /** Spawn an in-process protocol test client (it joins the lobby, or waits for the next race). Not the server-side AI bots (protocol "setBots"). */
  | {
      do: "addClientBot";
      name: string;
      driver: Exclude<DriverKind, "viewer" | "ai">;
      speedKmh?: number;
      carClass?: CarClassId;
      link?: LinkSpec;
    }
  | { do: "removeClientBot"; name: string }
  /** v23 tests (netsim `tetherNet`): ties racer `a` to racer `b` (their front / rear bumpers) with the given numbers (all optional),
   *  releases tether `id` (every tether without one), drops a smoke burst at ground (x, z). Online only; the server's own debug channel. */
  | { do: "tether"; a: number; b: number; restM?: number; reelMps?: number; breakSlipDeg?: number; ttlS?: number }
  | { do: "untether"; id?: number }
  | { do: "smokeAt"; x: number; z: number; r?: number }
  /** Reply carries the server's ScenarioProbe (net: the bots' own probes; the asking client fills its own). */
  | { do: "probe" };

// ------------------------------------------------------------------ helpers

export function checkName(c: ScenarioCheck): string {
  return c.name ?? `${c.path} ${c.op} ${JSON.stringify(c.value)} @ ${c.at}`;
}

/** Reads a dot path ("racers.1.health") from a probe; undefined if any segment is missing. */
export function resolvePath(probe: unknown, path: string): unknown {
  let cur: unknown = probe;
  for (const seg of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Evaluates one check against a value read from the probe. */
export function evalCheck(c: ScenarioCheck, v: unknown): boolean {
  if (c.op === "between") {
    if (!Array.isArray(c.value) || typeof v !== "number" || !Number.isFinite(v)) return false;
    return v >= c.value[0] && v <= c.value[1];
  }
  if (c.op === "==") return v === c.value;
  if (c.op === "!=") return v !== c.value;
  if (typeof v !== "number" || typeof c.value !== "number" || !Number.isFinite(v)) return false;
  switch (c.op) {
    case "<":
      return v < c.value;
    case "<=":
      return v <= c.value;
    case ">":
      return v > c.value;
    case ">=":
      return v >= c.value;
  }
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const DRIVERS: readonly DriverKind[] = ["viewer", "autopilot", "ai", "idle", "script"];
const OPS: readonly CheckOp[] = ["<", "<=", ">", ">=", "==", "!=", "between"];
const ONLINE_ONLY = new Set(["link", "silence", "stall", "disconnect"]);
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** True for a valid scenario file name (also the `name` field): lowercase letters, digits, dashes. */
export function isScenarioName(name: string): boolean {
  return NAME_RE.test(name);
}

function validLink(l: unknown): boolean {
  return (
    isObj(l) &&
    isNum(l.lagMs) &&
    l.lagMs >= 0 &&
    isNum(l.jitterMs) &&
    l.jitterMs >= 0 &&
    (l.stallProb === undefined || (isNum(l.stallProb) && l.stallProb >= 0 && l.stallProb <= 1)) &&
    (l.stallMs === undefined || (isNum(l.stallMs) && l.stallMs >= 0))
  );
}

/**
 * Validates parsed JSON as a ScenarioDef (structure and ranges; the map id is checked by the runner). Returns the
 * scenario with steps sorted by time, or throws an Error listing every problem.
 */
export function validateScenario(json: unknown): ScenarioDef {
  const errs: string[] = [];
  const err = (m: string): void => void errs.push(m);
  if (!isObj(json)) throw new Error("scenario: not an object");
  const d = json;
  if (typeof d.name !== "string" || !isScenarioName(d.name)) err("name: lowercase letters, digits and dashes");
  if (d.mode !== "offline" && d.mode !== "online") err('mode: "offline" or "online"');
  if (typeof d.map !== "string") err("map: a map id");
  if (d.laps !== undefined && !(isNum(d.laps) && Number.isInteger(d.laps) && d.laps >= 1 && d.laps <= 20))
    err("laps: 1..20");
  if (d.gridSeed !== undefined && !(isNum(d.gridSeed) && Number.isInteger(d.gridSeed) && d.gridSeed >= 0))
    err("gridSeed: a non-negative integer");
  if (!isNum(d.duration) || d.duration <= 0 || d.duration > 1800) err("duration: 0..1800 s");
  const racers = Array.isArray(d.racers) ? d.racers : [];
  if (!Array.isArray(d.racers) || racers.length < 1 || racers.length > 8) err("racers: 1..8");
  let viewers = 0;
  racers.forEach((r, i) => {
    if (!isObj(r) || typeof r.name !== "string" || !DRIVERS.includes(r.driver as DriverKind)) {
      err(`racers.${i}: { name, driver: ${DRIVERS.join("|")} }`);
      return;
    }
    if (r.driver === "viewer") viewers++;
    if (r.difficulty !== undefined && !(r.driver === "ai" && isBotDifficulty(r.difficulty)))
      err(`racers.${i}.difficulty: ${BOT_DIFFICULTIES.join("|")}, ai drivers only`);
    if (r.speedKmh !== undefined && !(isNum(r.speedKmh) && r.speedKmh > 0 && r.speedKmh <= 400))
      err(`racers.${i}.speedKmh`);
    if (r.carClass !== undefined && !isCarClassId(r.carClass)) err(`racers.${i}.carClass: unknown car class`);
    if (r.link !== undefined && !validLink(r.link)) err(`racers.${i}.link`);
  });
  if (viewers > 1) err("racers: at most one viewer");
  if (d.mode === "online") {
    // Online, ai racers are the server's bots (protocol setBots): one count and one difficulty for all of them, seated
    // after the protocol clients. Their names, classes and paints are the server's picks and their start-grid slots
    // are shuffled by the server, so racer indices follow the server order: clients first, then bots.
    const isAi = (r: unknown): boolean => isObj(r) && r.driver === "ai";
    const firstAi = racers.findIndex(isAi);
    if (firstAi === 0) err('racers.0: online, the first racer is the browser/host and cannot be an "ai" bot');
    else if (firstAi > 0) {
      if (racers.slice(firstAi).some((r) => !isAi(r)))
        err('racers: online "ai" racers must come after all other racers');
      const diffs = new Set(
        racers.filter(isAi).map((r) => (isObj(r) && isBotDifficulty(r.difficulty) ? r.difficulty : "medium")),
      );
      if (diffs.size > 1)
        err('racers: online "ai" racers share one difficulty (the server has a single setBots difficulty)');
    }
  }
  const steps = Array.isArray(d.steps) ? d.steps : [];
  if (!Array.isArray(d.steps)) err("steps: an array");
  steps.forEach((s, i) => {
    if (!isObj(s) || !isNum(s.at) || typeof s.do !== "string") {
      err(`steps.${i}: { at, do }`);
      return;
    }
    if (d.mode === "offline" && ONLINE_ONLY.has(s.do)) err(`steps.${i}: "${s.do}" is online only`);
    const carOk = isNum(s.car) && Number.isInteger(s.car) && s.car >= 0;
    const racerOk = isNum(s.racer) && Number.isInteger(s.racer) && s.racer >= 0 && s.racer < racers.length;
    switch (s.do) {
      case "teleport": {
        const t = s.to;
        const ok =
          isObj(t) &&
          ((isNum(t.x) && isNum(t.z) && isNum(t.heading)) ||
            (isNum(t.checkpoint) && (t.offset === undefined || isNum(t.offset))));
        if (!carOk || !ok) err(`steps.${i}: teleport { car, to }`);
        break;
      }
      case "health":
        if (!carOk || !isNum(s.hp) || s.hp < 0) err(`steps.${i}: health { car, hp >= 0 }`);
        break;
      case "damage":
        if (
          !carOk ||
          !(s.part === "all" || DAMAGE_PARTS.includes(s.part as DamagePart)) ||
          !isNum(s.value) ||
          s.value < 0 ||
          s.value > 100
        )
          err(`steps.${i}: damage { car, part: ${DAMAGE_PARTS.join("|")}|all, value 0..100 }`);
        break;
      case "impact":
        if (!carOk || !isNum(s.angle) || Math.abs(s.angle) > 360 || !isNum(s.hp) || s.hp <= 0 || s.hp > 1000)
          err(`steps.${i}: impact { car, angle -360..360, hp in (0, 1000] }`);
        break;
      case "item":
        if (
          !carOk ||
          (s.item !== null && !(typeof s.item === "string" && (ITEM_IDS as readonly string[]).includes(s.item)))
        )
          err(`steps.${i}: item { car, item: ${ITEM_IDS.map((x) => `"${x}"`).join(" | ")} | null }`);
        break;
      case "useItem":
        if (!carOk || (s.button !== undefined && s.button !== "primary" && s.button !== "secondary" && s.button !== "front"))
          err(`steps.${i}: useItem { car, button?: "primary" | "secondary" | "front" }`);
        break;
      case "input":
        if (!carOk || !isObj(s.input) || !isNum(s.seconds) || s.seconds <= 0)
          err(`steps.${i}: input { car, input, seconds > 0 }`);
        break;
      case "autopilot":
        if (!carOk || typeof s.on !== "boolean") err(`steps.${i}: autopilot { car, on }`);
        break;
      case "link":
        if (!racerOk || !validLink(s.link)) err(`steps.${i}: link { racer, link }`);
        break;
      case "silence":
      case "stall":
        if (!racerOk || !isNum(s.seconds) || s.seconds <= 0) err(`steps.${i}: ${s.do} { racer, seconds > 0 }`);
        break;
      case "disconnect":
        if (!racerOk) err(`steps.${i}: disconnect { racer }`);
        break;
      case "mark":
        if (typeof s.label !== "string") err(`steps.${i}: mark { label }`);
        break;
      default:
        err(`steps.${i}: unknown action "${String(s.do)}"`);
    }
  });
  const checks = Array.isArray(d.checks) ? d.checks : [];
  if (!Array.isArray(d.checks)) err("checks: an array");
  checks.forEach((c, i) => {
    if (!isObj(c) || typeof c.path !== "string" || !OPS.includes(c.op as CheckOp)) {
      err(`checks.${i}: { at, path, op, value }`);
      return;
    }
    if (!(isNum(c.at) || c.at === "end" || c.at === "always")) err(`checks.${i}.at: seconds, "end" or "always"`);
    if (c.op === "between") {
      if (!Array.isArray(c.value) || c.value.length !== 2 || !isNum(c.value[0]) || !isNum(c.value[1]))
        err(`checks.${i}.value: [min, max]`);
    } else if (c.op === "==" || c.op === "!=") {
      if (!["number", "boolean", "string"].includes(typeof c.value)) err(`checks.${i}.value`);
    } else if (!isNum(c.value)) err(`checks.${i}.value: a number`);
  });
  if (errs.length > 0) throw new Error(`scenario "${String(d.name)}": ${errs.join("; ")}`);
  const def = json as unknown as ScenarioDef;
  return { ...def, steps: [...def.steps].sort((a, b) => a.at - b.at) };
}
