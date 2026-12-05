/// <reference types="node" />
// Test networking (Node only): a latency wrapper over a real WebSocket. Delay/jitter/stalls on both directions with
// in-order delivery (TCP semantics), a settable link, and pause/resume of the read path. Moved out of
// src/debug/netScenarios.ts; used by BotClient (netsim, the sandbox's online target and the server's debug bots).
import type { LinkSpec } from "../../sandbox/scenario";
import { RawWebSocket } from "./RawWebSocket";

export interface LinkOpts {
  /** One-way base delay, ms. */
  oneWayMs: number;
  /** Extra uniform random delay 0..jitterMs per message. */
  jitterMs: number;
  /** Probability per message of a stall (a reliable stream's retransmit): the message and everything behind it wait. */
  stallProb: number;
  stallMs: number;
}
export const CLEAN_LINK: LinkOpts = { oneWayMs: 0, jitterMs: 0, stallProb: 0, stallMs: 0 };
export const LAN_LINK: LinkOpts = { oneWayMs: 10, jitterMs: 4, stallProb: 0, stallMs: 0 };

/** A scenario LinkSpec as socket options (undefined: no added delay). */
export function linkOptsFrom(l: LinkSpec | undefined): LinkOpts {
  return l
    ? { oneWayMs: l.lagMs, jitterMs: l.jitterMs, stallProb: l.stallProb ?? 0, stallMs: l.stallMs ?? 0 }
    : { ...CLEAN_LINK };
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One direction of a link: delivers in order (TCP semantics) after delay + jitter (+ occasional stall). */
export class Pipe {
  private queue: { at: number; fn: () => void }[] = [];
  private last = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  stalls = 0;
  constructor(
    public link: LinkOpts,
    private readonly rng: () => number,
  ) {}
  push(fn: () => void): void {
    let d = this.link.oneWayMs + this.rng() * this.link.jitterMs;
    if (this.rng() < this.link.stallProb) {
      d += this.link.stallMs;
      this.stalls++;
    }
    const at = Math.max(performance.now() + d, this.last);
    this.last = at;
    this.queue.push({ at, fn });
    this.arm();
  }
  clear(): void {
    this.queue = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private arm(): void {
    if (this.timer || this.queue.length === 0) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        const now = performance.now();
        while (this.queue.length > 0 && this.queue[0]!.at <= now) this.queue.shift()!.fn();
        this.arm();
      },
      Math.max(0, this.queue[0]!.at - performance.now()),
    );
  }
}

/** A real WebSocket client with delay/jitter/stalls on both directions. */
export class LatentSocket {
  readonly up: Pipe;
  readonly down: Pipe;
  private readonly ws: RawWebSocket;
  onOpen: () => void = () => {};
  onText: (text: string) => void = () => {};
  onClose: (code: number) => void = () => {};
  constructor(url: string, link: LinkOpts, seed: number) {
    const rng = mulberry32(seed);
    this.up = new Pipe({ ...link }, rng);
    this.down = new Pipe({ ...link }, rng);
    this.ws = new RawWebSocket(url);
    this.ws.onopen = () => this.onOpen();
    this.ws.onmessage = (text) => this.down.push(() => this.onText(text));
    this.ws.onclose = (code) => this.down.push(() => this.onClose(code));
  }
  /** Changes the link for messages sent/received from now on. */
  setLink(link: LinkOpts): void {
    this.up.link = { ...link };
    this.down.link = { ...link };
  }
  /** Stops reading from the socket (the peer's send buffer fills up) until resume(). */
  pause(): void {
    this.ws.pause();
  }
  resume(): void {
    this.ws.resume();
  }
  send(data: string | Uint8Array): void {
    this.up.push(() => {
      if (this.ws.readyState === 1) this.ws.send(data);
    });
  }
  /** Closes after everything queued has been sent. */
  close(): void {
    this.up.push(() => {
      if (this.ws.readyState === 1) this.ws.close(1000);
    });
  }
  kill(): void {
    this.up.clear();
    this.down.clear();
    this.ws.destroy();
  }
}
