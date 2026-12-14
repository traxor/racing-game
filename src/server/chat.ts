// Lobby chat rules (v30), pure and DOM-free: cleaning, the per-player rate limit and the history ring.
import { CHAT_HISTORY_LINES, CHAT_MAX_CHARS } from "../net/protocol";
import type { ChatLine } from "../net/protocol";

/** Raw text longer than this (UTF-16 units) is rejected by validate.ts before cleaning. */
export const CHAT_RAW_MAX = CHAT_MAX_CHARS * 4;

/** C0 / C1 controls (newlines and tabs too): become a space. */
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/** Bidi overrides / isolates and zero-width characters: removed. */
const INVISIBLE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/g;

/** The text a chat message shows, or null when nothing is left (or the input is no string). */
export function cleanChatText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.normalize("NFC").replace(CONTROLS, " ").replace(INVISIBLE, "");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length === 0) return null;
  const chars = Array.from(s);
  if (chars.length > CHAT_MAX_CHARS) s = chars.slice(0, CHAT_MAX_CHARS).join("").trimEnd();
  return s.length > 0 ? s : null;
}

/** Token bucket: a burst of `burst`, then one token per `refillMs`. Time going backwards never adds tokens. */
export class ChatRateLimiter {
  private tokens: number;
  private last: number | null = null;
  constructor(
    private readonly burst = 5,
    private readonly refillMs = 2000,
  ) {
    this.tokens = burst;
  }

  /** True (and a token spent) when a message may pass at `nowMs`. */
  tryTake(nowMs: number): boolean {
    if (this.last !== null && nowMs > this.last) {
      this.tokens = Math.min(this.burst, this.tokens + (nowMs - this.last) / this.refillMs);
    }
    if (this.last === null || nowMs > this.last) this.last = nowMs;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** The last `CHAT_HISTORY_LINES` lines and the id counter. */
export class ChatHistory {
  private lines: ChatLine[] = [];
  private nextId = 1;

  constructor(private readonly cap = CHAT_HISTORY_LINES) {}

  add(from: number, name: string, t: string, at: number): ChatLine {
    const line: ChatLine = { id: this.nextId++, from, name, t, at };
    this.lines.push(line);
    if (this.lines.length > this.cap) this.lines.splice(0, this.lines.length - this.cap);
    return line;
  }

  /** A copy, oldest first. */
  snapshot(): ChatLine[] {
    return this.lines.slice();
  }
}
