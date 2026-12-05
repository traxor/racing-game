// Pure helpers of the class balance checks (debug/carScenarios.ts): spreads, ranks, Pareto dominance. No Babylon.

/** One axis of a class comparison: `lowerIsBetter` for times and distances, false for health, speed and the like. */
export interface BalanceMetric {
  readonly key: string;
  readonly lowerIsBetter: boolean;
}

/**
 * True when `a` Pareto-dominates `b`: at least as good on every metric and strictly better on at least one
 * (lower-is-better metrics are compared the other way round). Equal vectors do not dominate each other.
 */
export function dominates(
  a: Readonly<Record<string, number>>,
  b: Readonly<Record<string, number>>,
  metrics: readonly BalanceMetric[],
): boolean {
  let strictly = false;
  for (const m of metrics) {
    const x = a[m.key];
    const y = b[m.key];
    if (x === undefined || y === undefined || Number.isNaN(x) || Number.isNaN(y)) return false;
    const diff = m.lowerIsBetter ? y - x : x - y; // > 0: a is better
    if (diff < 0) return false;
    if (diff > 0) strictly = true;
  }
  return strictly;
}

/** Every ordered pair (a, b) of `items` where a dominates b, as "a > b" strings. */
export function dominatedPairs(
  items: Readonly<Record<string, Readonly<Record<string, number>>>>,
  metrics: readonly BalanceMetric[],
): string[] {
  const out: string[] = [];
  const names = Object.keys(items);
  for (const a of names)
    for (const b of names) if (a !== b && dominates(items[a]!, items[b]!, metrics)) out.push(`${a} > ${b}`);
  return out;
}

/** (max - min) / min of a list of positive values. */
export function relativeSpread(values: readonly number[]): number {
  const lo = Math.min(...values);
  return (Math.max(...values) - lo) / lo;
}

/** Names ordered best (lowest value) to worst; ties keep input order. */
export function rankLowToHigh(values: Readonly<Record<string, number>>): string[] {
  return Object.keys(values).sort((a, b) => values[a]! - values[b]!);
}

/**
 * Expected lap time under fire, a smooth expected-cost model: `hits` direct missile hits per lap, each costing
 * `meanHpPerHit` of the car's `health` pool, so `hits * meanHpPerHit / health` wrecks are expected (fractional on
 * purpose: no step when a class crosses a whole number of hits), each costing `wreckCost` seconds (wreck time, respawn
 * and the distance lost). `meanHpPerHit` is the HP actually lost (armor already applied) and `health` the pool, which
 * is the same ratio as raw HP over effective HP.
 */
export function expectedUnderFire(
  clean: number,
  hits: number,
  meanHpPerHit: number,
  health: number,
  wreckCost: number,
): number {
  return clean + ((hits * meanHpPerHit) / health) * wreckCost;
}
