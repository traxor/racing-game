// Server-side latency bookkeeping for one client (pure, DOM-free; unit-tested): the `sping` times in flight, which
// `spong` echoes count, the per-client RttFilter, and when the number is too old to show (docs/PLAN-v15 section 6).
import { RttFilter } from "../net/RttFilter";

/** A `sping` goes to every client this often (ms). */
export const SPING_INTERVAL_MS = 1000;
/** At most this many pings wait for an echo; a fifth is not sent. */
export const MAX_PINGS_IN_FLIGHT = 4;
/** An echo older than this is stale: its ping is forgotten, and with no fresh sample for this long the latency reads "unknown". */
export const PING_STALE_MS = 5000;
/** Unknown echoes inside this window are counted ... */
export const BOGUS_WINDOW_MS = 10_000;
/** ... and the third one inside it (and every one after) is a violation; one or two are ignored (a legitimate echo can
 *  arrive after its ping was dropped as stale). */
export const BOGUS_LIMIT = 3;

/** Latency codes in the snapshot's `lat` list (any value >= 0 is a measured round trip in ms). */
export const LAT_BOT = -1;
export const LAT_LEFT = -2;
export const LAT_UNKNOWN = -3;

export class PingTracker {
  private readonly outstanding: number[] = [];
  private readonly filter = new RttFilter();
  private lastSampleAt = Number.NEGATIVE_INFINITY;
  private bogus: number[] = [];

  /** Number of pings waiting for an echo. */
  get inFlight(): number {
    return this.outstanding.length;
  }

  /** The `t` of the next `sping` to send at server time `now`, or null when too many are in flight. */
  issue(now: number): number | null {
    while (this.outstanding.length > 0 && now - this.outstanding[0]! >= PING_STALE_MS) this.outstanding.shift();
    if (this.outstanding.length >= MAX_PINGS_IN_FLIGHT) return null;
    if (this.outstanding.includes(now)) return null;
    this.outstanding.push(now);
    return now;
  }

  /** An echo of `t` arrived at `now`: its round trip in ms when it answers a ping in flight, else null (unknown, stale or repeated). */
  accept(t: number, now: number): number | null {
    const i = this.outstanding.indexOf(t);
    if (i < 0) {
      this.bogus.push(now);
      this.bogus = this.bogus.filter((b) => now - b <= BOGUS_WINDOW_MS);
      return null;
    }
    this.outstanding.splice(i, 1);
    const rtt = Math.max(0, now - t);
    this.filter.add(rtt, now);
    this.lastSampleAt = now;
    return rtt;
  }

  /** Whether the unknown echoes so far are enough to count a violation (call right after `accept` returned null). */
  flagged(): boolean {
    return this.bogus.length >= BOGUS_LIMIT;
  }

  /** The filtered round trip in ms, or null before the first sample or when the last one is older than PING_STALE_MS. */
  rtt(now: number): number | null {
    if (!this.filter.ready || now - this.lastSampleAt > PING_STALE_MS) return null;
    return this.filter.value();
  }

  /** The value for the snapshot's `lat` list: rounded ms, or LAT_UNKNOWN. */
  latency(now: number): number {
    const r = this.rtt(now);
    return r === null ? LAT_UNKNOWN : Math.round(r);
  }
}
