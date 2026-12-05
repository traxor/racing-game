// Strict validation of client messages: nothing the client sends is trusted beyond what is checked here.
import { getMap } from "../maps";
import { decode } from "../net/protocol";
import type { ClientMessage, NetInput } from "../net/protocol";

const MAX_NAME = 16;
const MAX_INPUT_ENTRIES = 8;
const MAX_LAPS = 5;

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
  const reset = flag(e.reset);
  if (drift === null || useItem === null || reset === null) return null;
  return {
    tick: e.tick,
    steer: clamp(e.steer, -1, 1),
    throttle: clamp(e.throttle, 0, 1),
    brake: clamp(e.brake, 0, 1),
    drift,
    useItem,
    reset,
  };
}

/** Parses and validates one raw client message; null for anything invalid (callers count a violation). */
export function parseClientMessage(raw: string): ClientMessage | null {
  const m = decode(raw);
  if (!m) return null;
  switch (m.type) {
    case "hello": {
      if (!isFiniteNumber(m.version) || !Number.isInteger(m.version)) return null;
      if (m.name !== undefined && typeof m.name !== "string") return null;
      return { type: "hello", version: m.version, name: sanitizeName(typeof m.name === "string" ? m.name : "") };
    }
    case "lobby": {
      if (typeof m.mapId !== "string" || !getMap(m.mapId)) return null;
      if (!isFiniteNumber(m.laps) || !Number.isInteger(m.laps) || m.laps < 1 || m.laps > MAX_LAPS) return null;
      return { type: "lobby", mapId: m.mapId, laps: m.laps };
    }
    case "start":
      return { type: "start" };
    case "ready":
      return { type: "ready" };
    case "leave":
      return { type: "leave" };
    case "ping":
      return isFiniteNumber(m.t) ? { type: "ping", t: m.t } : null;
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
    default:
      return null;
  }
}
