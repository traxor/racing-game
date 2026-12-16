// Which client address a connection counts against (pure apart from net.isIP): the per-address connection cap.
import { isIP } from "node:net";

/** True for 127.0.0.0/8, ::1 and IPv4-mapped loopback. (Behind a reverse proxy every peer looks like loopback: never
 *  run --debug behind one.) */
export function isLoopback(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  return a === "::1" || a.startsWith("127.");
}

/** One key per household: IPv4-mapped IPv6 becomes the IPv4 address, and an IPv6 address is cut to its /64 (one
 *  subscriber owns a whole /64 and can rotate through it). Null when `raw` is no IP address. */
export function normaliseAddress(raw: string): string | null {
  let a = raw.trim().toLowerCase();
  const zone = a.indexOf("%");
  if (zone >= 0) a = a.slice(0, zone);
  if (a.startsWith("::ffff:") && isIP(a.slice(7)) === 4) a = a.slice(7);
  const kind = isIP(a);
  if (kind === 4) return a;
  if (kind !== 6) return null;
  // expand "::" and keep the first four groups
  const [head = "", tail] = a.split("::");
  const h = head === "" ? [] : head.split(":");
  const t = tail === undefined || tail === "" ? [] : tail.split(":");
  let groups = h;
  if (tail !== undefined) groups = [...h, ...new Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  if (groups.length < 4) return null;
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/**
 * The key a connection is counted under, or null when it is not counted (exempt).
 * - `trustHeader` (the server runs behind Fly's proxy, whose address every socket shows): the `fly-client-ip` header
 *   names the client. Without the setting the header is ignored whatever it says: on a directly exposed server a client
 *   could write anything into it.
 * - Otherwise, or when the trusted header is missing or no address: the socket's address. Loopback is exempt (the
 *   server's own debug bots, netsim, a local dev server); an unknown address is not counted either.
 */
export function clientKey(
  remoteAddress: string | undefined,
  flyClientIp: string | string[] | undefined,
  trustHeader: boolean,
): string | null {
  if (trustHeader && typeof flyClientIp === "string") {
    const k = normaliseAddress(flyClientIp);
    if (k !== null) return k;
  }
  if (!remoteAddress || isLoopback(remoteAddress)) return null;
  return normaliseAddress(remoteAddress);
}

/** Open connections per key against a cap (0 = no cap). */
export class AddressCounter {
  private readonly counts = new Map<string, number>();
  constructor(readonly cap: number) {}

  /** Counts one more connection of `key` unless that would pass the cap; false = refuse. A null key always passes. */
  tryAdd(key: string | null): boolean {
    if (key === null || this.cap <= 0) return true;
    const n = this.counts.get(key) ?? 0;
    if (n >= this.cap) return false;
    this.counts.set(key, n + 1);
    return true;
  }

  remove(key: string | null): void {
    if (key === null || this.cap <= 0) return;
    const n = (this.counts.get(key) ?? 0) - 1;
    if (n > 0) this.counts.set(key, n);
    else this.counts.delete(key);
  }

  count(key: string): number {
    return this.counts.get(key) ?? 0;
  }
}
