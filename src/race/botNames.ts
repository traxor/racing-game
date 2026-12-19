// Offline bot names known at setup and kept in the race: the App shuffles DRIVER_NAMES once per app start (Math.random
// there, never in the sim) and the setup rows show the active names; the race uses the same names (buildBotRacers).
// Pure and DOM-free.
import { DRIVER_NAMES } from "./drivers";

/** A shuffle of the driver names (Fisher-Yates over `rnd` in [0, 1)). */
export function shuffleDriverNames(rnd: () => number): string[] {
  const a = [...DRIVER_NAMES];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * The active names for `count` bots: the current ones kept in place (trimmed from the end when the count drops),
 * new ones taken from `order` (the first not in use, numbered once the list is used up).
 */
export function syncBotNames(active: readonly string[], order: readonly string[], count: number): string[] {
  const out = active.slice(0, Math.max(0, count));
  while (out.length < count) {
    const next = order.find((n) => !out.includes(n));
    if (next !== undefined) out.push(next);
    else {
      let k = out.length + 1;
      while (out.includes(`Driver ${k}`)) k++;
      out.push(`Driver ${k}`);
    }
  }
  return out;
}

/** The names without the bot at `index`: the others keep theirs. */
export function removeBotNameAt(active: readonly string[], index: number): string[] {
  return active.filter((_, i) => i !== index);
}
