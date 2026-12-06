// Start grid order (pure, deterministic): which grid slot each racer starts in.
import { mulberry32 } from "../core/rng";

/**
 * Grid order for `count` racers: `order[racer] = slot`. Without a seed it is the identity (racer i in slot i); with
 * one it is a Fisher-Yates shuffle driven by mulberry32(seed), so the same seed always gives the same grid.
 */
export function gridOrder(count: number, seed?: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  if (seed === undefined) return order;
  const rng = mulberry32(seed);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}
