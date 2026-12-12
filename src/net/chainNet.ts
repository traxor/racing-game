// Chain shot on the wire (v23 WP5 part 2): the wrap of a car (`NetCar.wr`) and the chains lying on the road (the snapshot's `chains`
// list). DOM-free, Node-safe.
import { isNetChain, isNetWrap, round } from "./protocol";
import type { NetChain } from "./protocol";

/** What a wrapped car carries: seconds left, the steering clamp and the lateral grip multiplier (CarHealth.wrap*). */
export interface WrapState {
  left: number;
  steer: number;
  grip: number;
}

/** A car's wrap as `NetCar.wr` (hundredths), or undefined while it is not wrapped. */
export function encodeWrap(left: number, steer: number, grip: number): [number, number, number] | undefined {
  if (!(left > 0)) return undefined;
  return [round(left, 2), round(steer, 2), round(grip, 2)];
}

/** The wrap of a wire value (anything malformed or absent = not wrapped: left 0, no clamp, full grip). */
export function decodeWrap(wr: unknown, out: WrapState): WrapState {
  if (isNetWrap(wr)) {
    out.left = wr[0];
    out.steer = wr[1];
    out.grip = wr[2];
  } else {
    out.left = 0;
    out.steer = 1;
    out.grip = 1;
  }
  return out;
}

/** One lying chain as the server holds it (weapons/ChainWeights.ts `LyingChain.net()`). */
export interface LyingChainNet {
  id: number;
  owner: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  age: number;
  ttl: number;
}

/** A client record of a lying chain (the same numbers). */
export type ReplicaChain = LyingChainNet;

/** The live chains as the wire list (centres to the cm); `[]` when none. */
export function encodeChains(list: readonly LyingChainNet[]): NetChain[] {
  const out: NetChain[] = [];
  for (const c of list)
    out.push([c.id, c.owner, round(c.x, 2), round(c.y, 2), round(c.z, 2), round(c.yaw, 3), round(c.age, 2), round(c.ttl, 2)]);
  return out;
}

/** A whole wire list as client records (anything that is not a list, and malformed entries, are dropped). */
export function decodeChains(list: unknown): ReplicaChain[] {
  if (!Array.isArray(list)) return [];
  const out: ReplicaChain[] = [];
  for (const x of list) {
    if (!isNetChain(x)) continue;
    out.push({ id: x[0], owner: x[1], x: x[2], y: x[3], z: x[4], yaw: x[5], age: x[6], ttl: x[7] });
  }
  return out;
}
