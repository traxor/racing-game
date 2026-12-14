// Top-speed RPM wander (audio only, pure): at top speed the gearbox pins the RPM, which drones as one fixed tone. While
// the car holds its top speed this gives the voice a small, slow, irregular RPM drift (three incommensurate sines plus a
// little smoothed seeded value noise), faded in over ~0.8 s and out over ~0.25 s. Never touches the cosmetic gearbox,
// the HUD or the sim: RaceAudio multiplies the rpm it hands to an engine voice. Deterministic from (seed, time).

export const RPM_WANDER = {
  /** Total depth: the multiplier wanders in [1 - depth, 1] (never above the gearbox's RPM, so the limiter is not exceeded). */
  depth: 0.035,
  /** Sine rates (Hz, incommensurate) and weights. */
  rates: [0.31, 0.83, 1.37] as readonly number[],
  weights: [0.4, 0.3, 0.14] as readonly number[],
  /** Smoothed value noise: lattice rate (Hz) and weight. */
  noiseHz: 1.7,
  noiseWeight: 0.16,
  /** Fade in / out (s). */
  fadeInS: 0.8,
  fadeOutS: 0.25,
  /** Speed share of the class's top speed that counts as "at top speed", and the throttle needed. */
  speedShare: 0.95,
  minThrottle: 0.8,
};

export interface RpmWander {
  readonly seed: number;
  t: number;
  /** 0..1 fade. */
  amount: number;
  /** Phase offsets (turns) of the sines. */
  readonly phase: number[];
}

function hash01(seed: number, i: number): number {
  let h = (Math.imul(i | 0, 0x9e3779b1) ^ Math.imul(seed | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export function createRpmWander(seed: number): RpmWander {
  return { seed, t: hash01(seed, 99) * 100, amount: 0, phase: RPM_WANDER.rates.map((_, k) => hash01(seed, k + 1)) };
}

/** The wander signal at the state's time, in [-1, 1] (deterministic). */
export function wanderSignal(s: RpmWander): number {
  const c = RPM_WANDER;
  let v = 0;
  for (let k = 0; k < c.rates.length; k++)
    v += c.weights[k]! * Math.sin((s.t * c.rates[k]! + s.phase[k]!) * 2 * Math.PI);
  const x = s.t * c.noiseHz;
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const n = (hash01(s.seed, i) * (1 - u) + hash01(s.seed, i + 1) * u) * 2 - 1;
  v += c.noiseWeight * n;
  const norm = c.weights.reduce((a, b) => a + b, 0) + c.noiseWeight;
  return Math.max(-1, Math.min(1, v / norm));
}

export interface WanderInput {
  speedKmh: number;
  maxSpeedKmh: number;
  throttle: number;
  /** Wheels on the ground, 0..4. */
  grounded: number;
  shifting: boolean;
  running: boolean;
}

export function atTopSpeed(i: WanderInput): boolean {
  const c = RPM_WANDER;
  return (
    i.running &&
    !i.shifting &&
    i.grounded >= 3 &&
    i.throttle >= c.minThrottle &&
    i.speedKmh >= c.speedShare * i.maxSpeedKmh
  );
}

/** Advances the state by dt and returns the RPM multiplier (1 = unchanged, lowest 1 - depth). */
export function stepRpmWander(s: RpmWander, dt: number, active: boolean): number {
  const c = RPM_WANDER;
  s.t += dt;
  const rate = active ? 1 / c.fadeInS : -1 / c.fadeOutS;
  s.amount = Math.max(0, Math.min(1, s.amount + rate * dt));
  if (s.amount <= 0) return 1;
  const k = s.amount * s.amount * (3 - 2 * s.amount);
  return 1 - c.depth * k * (0.5 - 0.5 * wanderSignal(s));
}
