// Transport: the text pipe under NetClient. WebSocketTransport is the browser implementation; LagTransport wraps any
// transport to simulate latency/jitter/stalls for testing (?lag=&jitter=&loss=). DOM-free apart from WebSocket.

export interface Transport {
  send(text: string): void;
  close(): void;
  onMessage(cb: (text: string) => void): void;
  onOpen(cb: () => void): void;
  onClose(cb: () => void): void;
}

export class WebSocketTransport implements Transport {
  private readonly ws: WebSocket;
  private readonly openCbs: (() => void)[] = [];
  private readonly closeCbs: (() => void)[] = [];
  private readonly msgCbs: ((t: string) => void)[] = [];
  private closed = false;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("open", () => this.openCbs.forEach((cb) => cb()));
    this.ws.addEventListener("message", (e: MessageEvent) => {
      if (typeof e.data === "string") this.msgCbs.forEach((cb) => cb(e.data as string));
    });
    const onEnd = (): void => {
      if (this.closed) return;
      this.closed = true;
      this.closeCbs.forEach((cb) => cb());
    };
    this.ws.addEventListener("close", onEnd);
    this.ws.addEventListener("error", onEnd);
  }

  send(text: string): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(text);
  }
  close(): void {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
  onMessage(cb: (text: string) => void): void {
    this.msgCbs.push(cb);
  }
  onOpen(cb: () => void): void {
    this.openCbs.push(cb);
  }
  onClose(cb: () => void): void {
    this.closeCbs.push(cb);
  }
}

export interface LagOptions {
  /** One-way delay added in each direction, ms. */
  lagMs: number;
  /** Extra random one-way delay in [0, jitterMs]. */
  jitterMs: number;
  /** Percent (0..100) of messages that hit a TCP-like retransmission stall (~2x lag, holds back later messages). */
  lossPercent: number;
}

/** In-order delay line: items are released at their due time, never before an earlier item. */
class DelayLine<T> {
  private readonly queue: { due: number; item: T }[] = [];
  private lastDue = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly opts: LagOptions,
    private readonly deliver: (item: T) => void,
  ) {}

  /** Nothing queued now or pushed before `ms` from now is delivered earlier than that (a stalled reader). */
  hold(ms: number): void {
    const until = Date.now() + ms;
    for (const q of this.queue) q.due = Math.max(q.due, until);
    this.lastDue = Math.max(this.lastDue, until);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.arm();
  }

  push(item: T): void {
    const { lagMs, jitterMs, lossPercent } = this.opts;
    let delay = lagMs + Math.random() * jitterMs;
    if (Math.random() * 100 < lossPercent) delay += Math.max(20, 2 * lagMs);
    const due = Math.max(Date.now() + delay, this.lastDue);
    this.lastDue = due;
    this.queue.push({ due, item });
    this.arm();
  }

  /** Time at which everything queued so far has been delivered. */
  get drainedAt(): number {
    return this.lastDue;
  }

  clear(): void {
    this.queue.length = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private arm(): void {
    if (this.timer || !this.queue.length) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        const now = Date.now();
        while (this.queue.length && this.queue[0]!.due <= now) this.deliver(this.queue.shift()!.item);
        this.arm();
      },
      Math.max(0, this.queue[0]!.due - Date.now()),
    );
  }
}

export class LagTransport implements Transport {
  private readonly opts: LagOptions;
  private muteUntil = 0;
  private readonly up: DelayLine<string>;
  private readonly down: DelayLine<string>;
  private readonly msgCbs: ((t: string) => void)[] = [];
  private closeCbs: (() => void)[] = [];
  private readonly closeLine: DelayLine<null>;

  constructor(
    private readonly inner: Transport,
    opts: LagOptions,
  ) {
    this.opts = { ...opts }; // shared by both delay lines: setLink() changes the link live
    opts = this.opts;
    this.up = new DelayLine(opts, (t) => this.inner.send(t));
    this.down = new DelayLine(opts, (t) => this.msgCbs.forEach((cb) => cb(t)));
    this.closeLine = new DelayLine<null>({ lagMs: 0, jitterMs: 0, lossPercent: 0 }, () =>
      this.closeCbs.forEach((cb) => cb()),
    );
    inner.onMessage((t) => this.down.push(t));
    inner.onClose(() => {
      // deliver the close after the messages still in flight
      const wait = Math.max(0, this.down.drainedAt - Date.now());
      setTimeout(() => this.closeLine.push(null), wait);
    });
  }

  /** Changes the simulated link live (sandbox); affects messages sent/received from now on. */
  setLink(link: Partial<LagOptions>): void {
    Object.assign(this.opts, link);
  }
  get link(): Readonly<LagOptions> {
    return this.opts;
  }
  /** Sandbox: sends nothing for `ms` (a hidden browser tab); the messages are dropped. */
  silence(ms: number): void {
    this.muteUntil = Date.now() + ms;
  }
  /** Sandbox: stops delivering received messages for `ms` (a client that stopped reading its socket). */
  stall(ms: number): void {
    this.down.hold(ms);
  }

  send(text: string): void {
    if (Date.now() < this.muteUntil) return;
    this.up.push(text);
  }
  close(): void {
    this.up.clear();
    this.inner.close();
  }
  onMessage(cb: (text: string) => void): void {
    this.msgCbs.push(cb);
  }
  onOpen(cb: () => void): void {
    this.inner.onOpen(cb);
  }
  onClose(cb: () => void): void {
    this.closeCbs.push(cb);
  }
}
