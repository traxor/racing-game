// Smoke volumes on the wire (v23 WP5): the server's concealment pool -> the snapshot's `smoke` list and back into the client's pool
// (weapons/concealment.ts `syncReplica`). DOM-free, Node-safe.
import type { ReplicaSmoke, SmokeVolume } from "../weapons/concealment";
import { isNetSmoke, round } from "./protocol";
import type { NetSmoke } from "./protocol";

/** The live volumes as the wire list (centres to the cm, velocities to the mm/s); `[]` when none. */
export function encodeSmoke(list: readonly SmokeVolume[]): NetSmoke[] {
  const out: NetSmoke[] = [];
  for (const v of list) {
    if (!v.active) continue;
    out.push([
      v.id,
      v.owner,
      round(v.x, 2),
      round(v.y, 2),
      round(v.z, 2),
      round(v.vx, 3),
      round(v.vz, 3),
      round(v.age, 2),
      round(v.ttl, 2),
      round(v.r1, 2),
      v.puff ? 1 : 0,
    ]);
  }
  return out;
}

/** A whole wire list as client records (anything that is not a list, and malformed entries, are dropped). */
export function decodeSmoke(list: unknown): ReplicaSmoke[] {
  if (!Array.isArray(list)) return [];
  const out: ReplicaSmoke[] = [];
  for (const x of list) {
    if (!isNetSmoke(x)) continue;
    out.push({
      id: x[0],
      owner: x[1],
      x: x[2],
      y: x[3],
      z: x[4],
      vx: x[5],
      vz: x[6],
      age: x[7],
      ttl: x[8],
      r1: x[9],
      puff: x[10] === 1,
    });
  }
  return out;
}
