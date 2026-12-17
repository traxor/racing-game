// Per-connection message budget (pure, DOM-free): a token bucket in front of JSON parsing, so one socket cannot cost
// the event loop more than a real client ever does. Over-limit messages are dropped and counted as violations by the
// caller (MAX_VIOLATIONS then kicks a flooder).

/** Largest burst a connection may send at once. A real client sends about 60 input messages a second (one per sim
 *  tick, NetClient.flushInputs; up to ~63 with the input clock's 5% time dilation) plus 2 pings a second and a spong
 *  a second, and the server tolerates 20 s of silence (PING_TIMEOUT_MS), after which a stalled network or a hidden
 *  tab can deliver everything queued meanwhile at once: about 20 * 66 = 1300 messages. 3000 holds that more than twice over. */
export const MESSAGE_BURST = 3000;

/** Sustained messages per second: more than twice what a real client sends (~66), so jitter or a catch-up after a
 *  short stall never reaches it, while a flood is cut to a trickle. The burst refills in about 17 s. */
export const MESSAGES_PER_SECOND = 150;

export class MessageBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly clock: () => number = () => performance.now(),
    private readonly burst = MESSAGE_BURST,
    private readonly perSecond = MESSAGES_PER_SECOND,
  ) {
    this.tokens = burst;
    this.last = clock();
  }

  /** True (and a token spent) when one more message may be processed now. Time going backwards adds no tokens. */
  tryTake(): boolean {
    const now = this.clock();
    if (now > this.last) {
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) * this.perSecond) / 1000);
      this.last = now;
    }
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
