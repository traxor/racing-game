// Strict validation of client messages: nothing the client sends is trusted beyond what is checked here.
import { getMap } from "../maps";
import { parseLookWire } from "../vehicle/carLook";
import { isAvatarId } from "../race/avatars";
import { isBotDifficulty } from "../ai/types";
import { isCarClassId } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { DAMAGE_PARTS } from "../vehicle/Damage";
import type { DamagePart } from "../vehicle/Damage";
import { decode } from "../net/protocol";
import { CHAT_RAW_MAX } from "./chat";
import { ITEM_IDS } from "../types";
import type { ItemId } from "../types";
import { MAX_LAPS } from "../net/protocol";
import type { ClientMessage, NetInput } from "../net/protocol";
import type { DebugCommand, LinkSpec } from "../sandbox/scenario";

const MAX_NAME = 16;
const MAX_INPUT_ENTRIES = 8;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Printable display name: control characters removed, trimmed, at most 16 characters ("Player" when empty). */
export function sanitizeName(raw: string): string {
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
  const name = Array.from(cleaned.trim()).slice(0, MAX_NAME).join("").trim();
  return name === "" ? "Player" : name;
}

/** Paint colour limits (linear albedo): no emissive white, no pitch black. */
export const CAR_COLOR_MIN = 0.01; // the darkest channel of the shipped swatches (paintSwatches.ts) passes unchanged
export const CAR_COLOR_MAX = 0.9;

/** A client-supplied paint colour: exactly three finite numbers, each clamped to [CAR_COLOR_MIN, CAR_COLOR_MAX]; null otherwise. */
export function parseCarColor(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!v.every(isFiniteNumber)) return null;
  const c = (x: number): number => clamp(x, CAR_COLOR_MIN, CAR_COLOR_MAX);
  return [c(v[0] as number), c(v[1] as number), c(v[2] as number)];
}

function flag(v: unknown): 0 | 1 | null {
  if (v === undefined) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isFiniteNumber(v)) return v !== 0 ? 1 : 0;
  return null;
}

function parseInputEntry(v: unknown): NetInput | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (!isFiniteNumber(e.tick) || !Number.isInteger(e.tick) || e.tick < 0 || e.tick > Number.MAX_SAFE_INTEGER)
    return null;
  if (!isFiniteNumber(e.steer) || !isFiniteNumber(e.throttle) || !isFiniteNumber(e.brake)) return null;
  const drift = flag(e.drift);
  const useItem = flag(e.useItem);
  const useSecondary = flag(e.useSecondary);
  const useFront = flag(e.useFront);
  const lookBack = flag(e.lookBack);
  const reset = flag(e.reset);
  if (
    drift === null ||
    useItem === null ||
    useSecondary === null ||
    useFront === null ||
    lookBack === null ||
    reset === null
  )
    return null;
  return {
    tick: e.tick,
    steer: clamp(e.steer, -1, 1),
    throttle: clamp(e.throttle, 0, 1),
    brake: clamp(e.brake, 0, 1),
    drift,
    useItem,
    useSecondary,
    useFront,
    lookBack,
    reset,
  };
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const intIn = (x: unknown, lo: number, hi: number): x is number =>
  isFiniteNumber(x) && Number.isInteger(x) && x >= lo && x <= hi;
const numIn = (x: unknown, lo: number, hi: number): x is number => isFiniteNumber(x) && x >= lo && x <= hi;

function parseLink(l: unknown): LinkSpec | null {
  if (!isObj(l) || !numIn(l.lagMs, 0, 5000) || !numIn(l.jitterMs, 0, 5000)) return null;
  if (l.stallProb !== undefined && !numIn(l.stallProb, 0, 1)) return null;
  if (l.stallMs !== undefined && !numIn(l.stallMs, 0, 10000)) return null;
  const out: LinkSpec = { lagMs: l.lagMs, jitterMs: l.jitterMs };
  if (l.stallProb !== undefined) out.stallProb = l.stallProb as number;
  if (l.stallMs !== undefined) out.stallMs = l.stallMs as number;
  return out;
}

const MAX_CAR = 63;
const MAX_STEP_SECONDS = 3600;

/** Validates a debug command (bounded numbers, known `do`, names at most 16 characters); null when invalid. */
export function parseDebugCommand(c: unknown): DebugCommand | null {
  if (!isObj(c) || typeof c.do !== "string") return null;
  switch (c.do) {
    case "teleport": {
      if (!intIn(c.car, 0, MAX_CAR) || !isObj(c.to)) return null;
      if (c.speedKmh !== undefined && !numIn(c.speedKmh, 0, 500)) return null;
      const t = c.to;
      const speed = c.speedKmh === undefined ? {} : { speedKmh: c.speedKmh as number };
      if (numIn(t.x, -1e5, 1e5) && numIn(t.z, -1e5, 1e5) && numIn(t.heading, -1e3, 1e3))
        return { do: "teleport", car: c.car, to: { x: t.x, z: t.z, heading: t.heading }, ...speed };
      if (intIn(t.checkpoint, 0, 999) && (t.offset === undefined || numIn(t.offset, -1e4, 1e4)))
        return {
          do: "teleport",
          car: c.car,
          to:
            t.offset === undefined
              ? { checkpoint: t.checkpoint }
              : { checkpoint: t.checkpoint, offset: t.offset as number },
          ...speed,
        };
      return null;
    }
    case "health":
      return intIn(c.car, 0, MAX_CAR) && numIn(c.hp, 0, 1000) ? { do: "health", car: c.car, hp: c.hp } : null;
    case "damage":
      return intIn(c.car, 0, MAX_CAR) &&
        typeof c.part === "string" &&
        (c.part === "all" || (DAMAGE_PARTS as readonly string[]).includes(c.part)) &&
        numIn(c.value, 0, 100)
        ? { do: "damage", car: c.car, part: c.part as DamagePart | "all", value: c.value }
        : null;
    case "impact":
      return intIn(c.car, 0, MAX_CAR) && numIn(c.angle, -360, 360) && numIn(c.hp, 0.001, 1000)
        ? { do: "impact", car: c.car, angle: c.angle, hp: c.hp }
        : null;
    case "item":
      if (!intIn(c.car, 0, MAX_CAR)) return null;
      if (c.item === null) return { do: "item", car: c.car, item: null };
      return typeof c.item === "string" && (ITEM_IDS as readonly string[]).includes(c.item)
        ? { do: "item", car: c.car, item: c.item as ItemId }
        : null;
    case "useItem":
      if (!intIn(c.car, 0, MAX_CAR)) return null;
      if (c.button === undefined) return { do: "useItem", car: c.car };
      return c.button === "primary" || c.button === "secondary" || c.button === "front"
        ? { do: "useItem", car: c.car, button: c.button }
        : null;
    case "release":
      return intIn(c.car, 0, MAX_CAR) ? { do: "release", car: c.car } : null;
    case "tether": {
      if (!intIn(c.a, 0, MAX_CAR) || !intIn(c.b, 0, MAX_CAR)) return null;
      const out: DebugCommand = { do: "tether", a: c.a, b: c.b };
      for (const [k, lo, hi] of [
        ["restM", 0, 500],
        ["reelMps", 0, 100],
        ["breakSlipDeg", 0, 90],
        ["ttlS", 0, 600],
      ] as const) {
        if (c[k] === undefined) continue;
        if (!numIn(c[k], lo, hi)) return null;
        out[k] = c[k] as number;
      }
      return out;
    }
    case "untether":
      if (c.id === undefined) return { do: "untether" };
      return intIn(c.id, 0, 1e9) ? { do: "untether", id: c.id } : null;
    case "smokeAt":
      if (!numIn(c.x, -1e5, 1e5) || !numIn(c.z, -1e5, 1e5)) return null;
      if (c.r !== undefined && !numIn(c.r, 0.5, 40)) return null;
      return c.r === undefined
        ? { do: "smokeAt", x: c.x, z: c.z }
        : { do: "smokeAt", x: c.x, z: c.z, r: c.r as number };
    case "input": {
      if (!intIn(c.car, 0, MAX_CAR) || !isObj(c.input) || !numIn(c.seconds, 0.01, MAX_STEP_SECONDS)) return null;
      const i = c.input;
      const out: Record<string, number | boolean> = {};
      for (const [k, lo, hi] of [
        ["throttle", 0, 1],
        ["brake", 0, 1],
        ["steer", -1, 1],
      ] as const) {
        if (i[k] === undefined) continue;
        if (!numIn(i[k], lo, hi)) return null;
        out[k] = i[k] as number;
      }
      for (const k of ["drift", "useItem", "useSecondary", "useFront", "lookBack", "reset"] as const) {
        if (i[k] === undefined) continue;
        if (typeof i[k] !== "boolean") return null;
        out[k] = i[k] as boolean;
      }
      return { do: "input", car: c.car, input: out, seconds: c.seconds };
    }
    case "autopilot":
      if (!intIn(c.car, 0, MAX_CAR) || typeof c.on !== "boolean") return null;
      if (c.speedKmh !== undefined && !numIn(c.speedKmh, 1, 400)) return null;
      return c.speedKmh === undefined
        ? { do: "autopilot", car: c.car, on: c.on }
        : { do: "autopilot", car: c.car, on: c.on, speedKmh: c.speedKmh as number };
    case "link": {
      const link = parseLink(c.link);
      return intIn(c.racer, 0, MAX_CAR) && link ? { do: "link", racer: c.racer, link } : null;
    }
    case "silence":
    case "stall":
      return intIn(c.racer, 0, MAX_CAR) && numIn(c.seconds, 0.01, MAX_STEP_SECONDS)
        ? { do: c.do, racer: c.racer, seconds: c.seconds }
        : null;
    case "disconnect":
      return intIn(c.racer, 0, MAX_CAR) ? { do: "disconnect", racer: c.racer } : null;
    case "mark":
      return typeof c.label === "string" && c.label.length <= 64 ? { do: "mark", label: c.label } : null;
    case "addClientBot": {
      if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > MAX_NAME) return null;
      if (c.driver !== "autopilot" && c.driver !== "idle" && c.driver !== "script") return null;
      if (c.speedKmh !== undefined && !numIn(c.speedKmh, 1, 400)) return null;
      let link: LinkSpec | undefined;
      if (c.link !== undefined) {
        link = parseLink(c.link) ?? undefined;
        if (!link) return null;
      }
      if (c.carClass !== undefined && !isCarClassId(c.carClass)) return null;
      const out: DebugCommand = { do: "addClientBot", name: sanitizeName(c.name), driver: c.driver };
      if (c.carClass !== undefined) out.carClass = c.carClass as CarClassId;
      if (c.speedKmh !== undefined) out.speedKmh = c.speedKmh as number;
      if (link) out.link = link;
      return out;
    }
    case "removeClientBot":
      return typeof c.name === "string" && c.name.length > 0 && c.name.length <= MAX_NAME
        ? { do: "removeClientBot", name: sanitizeName(c.name) }
        : null;
    case "probe":
      return { do: "probe" };
    default:
      return null;
  }
}

/** Parses and validates one raw client message; null for anything invalid (callers count a violation). */
export function parseClientMessage(raw: string): ClientMessage | null {
  const m = decode(raw);
  if (!m) return null;
  switch (m.type) {
    case "hello": {
      if (!isFiniteNumber(m.version) || !Number.isInteger(m.version)) return null;
      if (m.name !== undefined && typeof m.name !== "string") return null;
      const out: ClientMessage & { type: "hello" } = {
        type: "hello",
        version: m.version,
        name: sanitizeName(typeof m.name === "string" ? m.name : ""),
      };
      if (m.carClass !== undefined) {
        if (!isCarClassId(m.carClass)) return null;
        out.carClass = m.carClass;
      }
      if (m.color !== undefined) {
        const color = parseCarColor(m.color);
        if (!color) return null;
        out.color = color;
      }
      const look = m.look === undefined ? null : parseLookWire(m.look);
      if (isAvatarId(m.av)) out.av = m.av; // additive: an unknown avatar is dropped
      if (look) out.look = look; // v37: a malformed look is dropped, not a violation (the paint colour above still counts)
      return out;
    }
    case "car": {
      const color = parseCarColor(m.color);
      if (!isCarClassId(m.carClass) || !color) return null;
      const look = m.look === undefined ? null : parseLookWire(m.look);
      return { type: "car", carClass: m.carClass, color, ...(look ? { look } : {}) };
    }
    case "setAvatar":
      // unknown ids are not a violation (a newer client may know more avatars): the server ignores them
      return typeof m.av === "string" && m.av.length <= 16 ? { type: "setAvatar", av: m.av } : null;
    case "lobby": {
      if (typeof m.mapId !== "string" || !getMap(m.mapId)) return null;
      if (!isFiniteNumber(m.laps) || !Number.isInteger(m.laps) || m.laps < 1 || m.laps > MAX_LAPS) return null;
      return { type: "lobby", mapId: m.mapId, laps: m.laps };
    }
    case "setBots": {
      // count: any integer (the server clamps it to the free seats); difficulty: a known id
      if (!isFiniteNumber(m.count) || !Number.isInteger(m.count)) return null;
      if (!isBotDifficulty(m.difficulty)) return null;
      return { type: "setBots", count: m.count, difficulty: m.difficulty };
    }
    case "start":
      return { type: "start" };
    case "endRace":
      return { type: "endRace" };
    case "cancelNextRace":
      return { type: "cancelNextRace" };
    case "giveHost":
      // a positive integer id; whether it names a connected human is the server's call (GameServer.onGiveHost)
      return intIn(m.playerId, 1, Number.MAX_SAFE_INTEGER) ? { type: "giveHost", playerId: m.playerId } : null;
    case "spectate":
      // on: a boolean only (extra fields dropped); whether the sender may watch is the server's call (GameServer.onSpectate)
      return typeof m.on === "boolean" ? { type: "spectate", on: m.on } : null;
    case "chat":
      // text only; cleaning and the rate limit are the server's call (chat.ts); a huge raw text is junk
      return typeof m.t === "string" && m.t.length <= CHAT_RAW_MAX ? { type: "chat", t: m.t } : null;
    case "vote":
      // a map id or null; whether the lobby accepts the id is GameServer.onVote's call (error badVote)
      if (m.mapId === null) return { type: "vote", mapId: null };
      return typeof m.mapId === "string" && m.mapId.length >= 1 && m.mapId.length <= 64
        ? { type: "vote", mapId: m.mapId }
        : null;
    case "ready":
      return { type: "ready" };
    case "leave":
      return { type: "leave" };
    case "ping":
      return isFiniteNumber(m.t) ? { type: "ping", t: m.t } : null;
    case "spong":
      return isFiniteNumber(m.t) ? { type: "spong", t: m.t } : null;
    case "input": {
      if (!Array.isArray(m.inputs) || m.inputs.length > MAX_INPUT_ENTRIES) return null;
      const inputs: NetInput[] = [];
      for (const e of m.inputs as unknown[]) {
        const parsed = parseInputEntry(e);
        if (parsed) inputs.push(parsed);
      }
      if (inputs.length === 0 && m.inputs.length > 0) return null;
      inputs.sort((a, b) => a.tick - b.tick);
      return { type: "input", inputs };
    }
    case "debug": {
      if (!intIn(m.id, 0, Number.MAX_SAFE_INTEGER)) return null;
      const cmd = parseDebugCommand(m.cmd);
      if (!cmd) return null;
      if (m.at === undefined) return { type: "debug", id: m.id, cmd };
      if (!numIn(m.at, -10, 3600)) return null;
      return { type: "debug", id: m.id, cmd, at: m.at };
    }
    default:
      return null;
  }
}
