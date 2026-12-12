// Tethers on the wire (v23 WP5, docs/PLAN-v23-tether-shadow.md "5. Online"): the server's pool -> the snapshot's `tethers` list
// and back into the client's pool. Generic by tether kind and ends: an item (Grapple, Chain shot) only asks the pool for a
// tether, so its cables replicate with no change here. DOM-free, Node-safe.
import type { Tether, TetherBreakCause, TetherKind } from "../weapons/tether";
import type { ReplicaTether } from "../race/Tethers";
import { NET_TETHER_CAUSES, NET_TETHER_KINDS, isNetTether, round } from "./protocol";
import type { NetTether, NetTetherEnd } from "./protocol";

/** Wire code of a tether kind (an unknown kind from a newer item reads as the first). */
export function tetherKindCode(kind: TetherKind): number {
  const i = (NET_TETHER_KINDS as readonly string[]).indexOf(kind);
  return i < 0 ? 0 : i;
}

/** Wire code of a break cause. */
export function tetherCauseCode(cause: TetherBreakCause | null): number {
  const i = cause === null ? -1 : (NET_TETHER_CAUSES as readonly string[]).indexOf(cause);
  return i < 0 ? NET_TETHER_CAUSES.length - 1 : i;
}

const end = (e: Tether["a"]): NetTetherEnd => [e.car, round(e.x, 2), round(e.y, 2), round(e.z, 2)];

/** The pool's live tethers and the ones that broke (still in the pool for the whip) as the wire list; `[]` when there are none. */
export function encodeTethers(slots: readonly Tether[]): NetTether[] {
  const out: NetTether[] = [];
  for (const t of slots) {
    if (t.state === "free") continue;
    const n: NetTether = {
      id: t.id,
      k: tetherKindCode(t.kind),
      s: t.state === "broken" ? 1 : 0,
      o: t.owner,
      a: end(t.a),
      b: end(t.b),
      r: round(t.rest, 3),
      ag: round(t.age, 2),
      tt: round(t.ttl, 2),
    };
    if (t.state === "broken") n.c = tetherCauseCode(t.cause);
    else
      n.p = [
        round(t.minLen, 2),
        round(t.maxLen, 2),
        round(t.reelSpeed, 3),
        round(t.stiffness, 1),
        round(t.damping, 1),
        round(t.maxForceN, 0),
        round(t.breakN, 0),
        round(t.slipN, 0),
      ];
    out.push(n);
  }
  return out;
}

/** One wire tether as the client pool's record; null when it is malformed. */
export function decodeTether(x: unknown): ReplicaTether | null {
  if (!isNetTether(x)) return null;
  const p = x.p ?? [0, 0, 0, 0, 0, 0, 0, 0];
  return {
    id: x.id,
    kind: NET_TETHER_KINDS[x.k]!,
    owner: x.o,
    a: { car: x.a[0], x: x.a[1], y: x.a[2], z: x.a[3] },
    b: { car: x.b[0], x: x.b[1], y: x.b[2], z: x.b[3] },
    rest: x.r,
    age: x.ag,
    ttl: x.tt,
    broken: x.s === 1,
    cause: x.s === 1 ? (NET_TETHER_CAUSES[x.c ?? NET_TETHER_CAUSES.length - 1] ?? "manual") : null,
    minLen: p[0],
    maxLen: p[1],
    reelSpeed: p[2],
    stiffness: p[3],
    damping: p[4],
    maxForceN: p[5],
    breakN: p[6],
    slipN: p[7] ?? 0,
  };
}

/** A whole wire list as client records (anything that is not a list, and malformed entries, are dropped). */
export function decodeTethers(list: unknown): ReplicaTether[] {
  if (!Array.isArray(list)) return [];
  const out: ReplicaTether[] = [];
  for (const x of list) {
    const t = decodeTether(x);
    if (t) out.push(t);
  }
  return out;
}

/** The break cause of a wire code (unknown codes read as "manual"). */
export function causeFromCode(c: unknown): TetherBreakCause {
  return typeof c === "number" ? (NET_TETHER_CAUSES[c] ?? "manual") : "manual";
}
