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

/**
 * One way a car gets hurt in a race (weapons v3): `hp` the raw HP one landing attack costs (before armour), `partPoints` the raw
 * part damage it does (before the class's partResist), `share` the chance that a landing attack is this one (the shares sum to 1).
 */
export interface DamageSource {
  readonly id: string;
  readonly hp: number;
  readonly partPoints: number;
  readonly share: number;
}

/** Share of each item among `weights` (id -> roll weight), averaged over the race positions: `weightAt(id, position)`. */
export function meanRollShares(
  ids: readonly string[],
  weightAt: (id: string, position: number) => number,
  positions: number,
): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));
  for (let p = 1; p <= positions; p++) {
    const total = ids.reduce((a, id) => a + weightAt(id, p), 0);
    for (const id of ids) out[id]! += weightAt(id, p) / total / positions;
  }
  return out;
}

/**
 * Expected cost of one landing attack on a class, in HP equivalents: the sources' mean of `hp * armor` plus the part damage
 * (`partPoints * partResist`) at `partHp` HP per part point (a wheel or the engine at 45 points handles badly, which costs time like
 * lost HP does). `hpOverride` replaces a source's HP term for this class (the Seeker's is measured, not computed).
 */
export function classAttackCost(
  sources: readonly DamageSource[],
  armor: number,
  partResist: number,
  partHp: number,
  hpOverride?: Readonly<Record<string, number>>,
): number {
  let sum = 0;
  for (const s of sources) {
    const hp = hpOverride?.[s.id] ?? s.hp * armor;
    sum += s.share * (hp + s.partPoints * partResist * partHp);
  }
  return sum;
}

/**
 * Landing attacks per lap: the raw HP-equivalent a lap brings is held at `seekerHits` Seeker hits' worth (the model's old
 * "3 hits per lap"), spread over the mix of sources, so a mix of weaker items means more but smaller attacks.
 */
export function attacksPerLap(
  sources: readonly DamageSource[],
  seekerRaw: number,
  seekerHits: number,
  partHp: number,
): number {
  let mean = 0;
  for (const s of sources) mean += s.share * (s.hp + s.partPoints * partHp);
  return (seekerHits * seekerRaw) / Math.max(mean, 1e-9);
}
