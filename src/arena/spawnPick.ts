// Arena spawn choice (docs/PLAN-v40-battle-arena.md decision 6): the free spawn farthest from the enemies. Pure.
import { TUNING } from "../config/tuning";

export interface ArenaSpawn {
  x: number;
  z: number;
  /** Heading in radians (the direction the car faces: sin = x, cos = z). */
  heading: number;
}

export interface Point {
  x: number;
  z: number;
}

/**
 * The index of the spawn to use. Spawns closer than `clearM` to any car in `occupied` (every car, wrecks included) are not
 * free; of the free ones the spawn whose nearest enemy (`enemies`: the other live racers) is farthest wins. Ties (and an
 * arena with no free spawn: the one with the most room) are broken deterministically from `tick` and `racer`.
 */
export function pickSpawn(
  spawns: readonly ArenaSpawn[],
  enemies: readonly Point[],
  occupied: readonly Point[],
  tick: number,
  racer: number,
  clearM: number = TUNING.arena.spawnClearM,
): number {
  if (spawns.length === 0) return -1;
  const nearest = (s: ArenaSpawn, pts: readonly Point[]): number => {
    let d = Infinity;
    for (const p of pts) d = Math.min(d, Math.hypot(p.x - s.x, p.z - s.z));
    return d;
  };
  let best = -1;
  let bestKey = -Infinity;
  const start = (tick + racer * 7) % spawns.length; // the tie-break: which spawn is looked at first
  for (let k = 0; k < spawns.length; k++) {
    const i = (start + k) % spawns.length;
    const s = spawns[i]!;
    const room = nearest(s, occupied);
    const free = room >= clearM;
    const enemy = Math.min(nearest(s, enemies), 1e6);
    // a free spot beats any blocked one; then the farthest from the enemies; a blocked spot: the one with the most room
    const key = free ? 1e7 + enemy : room;
    if (key > bestKey) {
      bestKey = key;
      best = i;
    }
  }
  return best;
}
