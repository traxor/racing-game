// Engine sound profiles, one per car class. Plain data (structured-cloneable: it is posted to the AudioWorklet).
// The numbers shape `EngineModel`: firing order and bank layout, exhaust pipe lengths and muffler voicing, combustion
// pulse width and noise, intake roar, mechanical noise and turbo. Original voicings: none imitates a real engine.
import type { CarClassId } from "../../vehicle/CarClass";

/** One cylinder firing: angle as a fraction of the 720 degree four-stroke cycle, and the exhaust bank it feeds. */
export interface FireSlot {
  readonly angle: number;
  readonly bank: 0 | 1;
}

/** A peaking filter of the muffler / exhaust body: frequency stays put while the RPM changes. */
export interface BodyPeak {
  readonly f: number;
  readonly q: number;
  readonly db: number;
}

export interface TurboSpec {
  readonly whistleLowHz: number;
  readonly whistleHighHz: number;
  readonly whistleGain: number;
  /** Spool time constants (s) up and down. */
  readonly spoolUp: number;
  readonly spoolDown: number;
  /** Blow-off loudness (0..1). */
  readonly blow: number;
}

export interface EngineProfile {
  readonly id: string;
  readonly cylinders: number;
  readonly fire: readonly FireSlot[];
  readonly idleRpm: number;
  readonly redlineRpm: number;
  readonly limiterRpm: number;
  /** Exhaust pipe length per bank (m): quarter-wave resonances at c / (4 L), fixed in frequency. */
  readonly pipeLen: readonly [number, number];
  /** Pipe end reflection (negative: open end), and the damping lowpass inside the loop (Hz). */
  readonly pipeReflect: number;
  readonly pipeDamp: number;
  /** 0 = both banks equal in both ears, 1 = each bank fully in its own ear. */
  readonly bankSpread: number;
  readonly body: { readonly peaks: readonly BodyPeak[]; readonly lowpass: number; readonly lowpassQ: number };
  readonly pulse: {
    /** Combustion pulse lowpass at idle and at redline (Hz): the pulse narrows with RPM. */
    readonly lowHz: number;
    readonly highHz: number;
    /** Noise burst per firing (0..1.5). */
    readonly noise: number;
    /** Random per-firing amplitude variation, per-cylinder fixed offset, firing time jitter (cycle fraction). */
    readonly spread: number;
    readonly cylSpread: number;
    readonly jitter: number;
  };
  readonly intake: {
    readonly gain: number;
    readonly lowHz: number;
    readonly highHz: number;
    readonly q: number;
    readonly am: number;
  };
  readonly mech: { readonly tick: number; readonly whine: number; readonly whineRatio: number };
  readonly turbo: TurboSpec | null;
  /** Afterfire tendency on lift-off, 0..1. */
  readonly crackle: number;
  /** Chance of a spit on each limiter cut, 0..1. */
  readonly limiterSpit: number;
  /** Relative RPM wobble at idle (hunting idle). */
  readonly idleWobble: number;
  readonly clunk: { readonly gain: number; readonly pitch: number };
  /** Level at idle relative to redline on throttle, dB (negative). */
  readonly idleDb: number;
}

const even = (n: number, banks: readonly (0 | 1)[]): FireSlot[] =>
  Array.from({ length: n }, (_, i) => ({ angle: i / n, bank: banks[i % banks.length]! }));
const slots = (banks: readonly (0 | 1)[]): FireSlot[] => banks.map((bank, i) => ({ angle: i / banks.length, bank }));

/** Striker: naturally aspirated straight six. Smooth, punchy mid-range, a clean howl up high. Dual pipes, even fire. */
const STRIKER: EngineProfile = {
  id: "striker",
  cylinders: 6,
  fire: even(6, [0, 1]),
  idleRpm: 850,
  redlineRpm: 7200,
  limiterRpm: 7400,
  pipeLen: [1.55, 1.7],
  pipeReflect: -0.6,
  pipeDamp: 2800,
  bankSpread: 0.45,
  body: {
    peaks: [
      { f: 95, q: 1.3, db: 7 },
      { f: 190, q: 1.4, db: 4.5 },
      { f: 430, q: 1.6, db: 3.5 },
      { f: 980, q: 1.8, db: 3 },
      { f: 2100, q: 1.5, db: 1.5 },
    ],
    lowpass: 3400,
    lowpassQ: 0.8,
  },
  pulse: { lowHz: 420, highHz: 1500, noise: 0.42, spread: 0.08, cylSpread: 0.05, jitter: 0.0012 },
  intake: { gain: 0.22, lowHz: 380, highHz: 1500, q: 1.1, am: 0.45 },
  mech: { tick: 0.02, whine: 0.012, whineRatio: 11.3 },
  turbo: null,
  crackle: 0.35,
  limiterSpit: 0.25,
  idleWobble: 0.006,
  clunk: { gain: 0.5, pitch: 78 },
  idleDb: -12,
};

/** Bulwark: big crossplane V8. Deep burble from the uneven per-bank firing, low revs, long pipes, a lot of thump. */
const BULWARK: EngineProfile = {
  id: "bulwark",
  cylinders: 8,
  // firing order 1-8-4-3-6-5-7-2: banks R L R R L L L R, so each bank fires unevenly (2, 1, 4, 1 slots apart)
  fire: slots([0, 1, 0, 0, 1, 1, 1, 0]),
  idleRpm: 700,
  redlineRpm: 6200,
  limiterRpm: 6400,
  pipeLen: [2.15, 2.4],
  pipeReflect: -0.64,
  pipeDamp: 2200,
  bankSpread: 0.85,
  body: {
    peaks: [
      { f: 62, q: 1.5, db: 9 },
      { f: 118, q: 1.4, db: 6.5 },
      { f: 235, q: 1.5, db: 3.5 },
      { f: 560, q: 1.6, db: 2 },
      { f: 1150, q: 1.8, db: 1.5 },
    ],
    lowpass: 1900,
    lowpassQ: 0.8,
  },
  pulse: { lowHz: 330, highHz: 950, noise: 0.5, spread: 0.1, cylSpread: 0.07, jitter: 0.0018 },
  intake: { gain: 0.2, lowHz: 260, highHz: 900, q: 0.9, am: 0.5 },
  mech: { tick: 0.012, whine: 0.008, whineRatio: 9.4 },
  turbo: null,
  crackle: 0.75,
  limiterSpit: 0.5,
  idleWobble: 0.009,
  clunk: { gain: 0.6, pitch: 58 },
  idleDb: -10,
};

/** Wasp: high-revving turbo four. Raspy induction, thin and busy, turbo whistle and blow-off. One pipe, short. */
const WASP: EngineProfile = {
  id: "wasp",
  cylinders: 4,
  fire: slots([0, 0, 0, 0]),
  idleRpm: 1000,
  redlineRpm: 8800,
  limiterRpm: 9000,
  pipeLen: [1.05, 1.05],
  pipeReflect: -0.46,
  pipeDamp: 3600,
  bankSpread: 0,
  body: {
    peaks: [
      { f: 150, q: 1.4, db: 4.5 },
      { f: 330, q: 1.6, db: 2.5 },
      { f: 820, q: 2.2, db: 5.5 },
      { f: 1650, q: 2, db: 4.5 },
      { f: 3000, q: 1.6, db: 3 },
    ],
    lowpass: 5200,
    lowpassQ: 0.8,
  },
  pulse: { lowHz: 430, highHz: 2400, noise: 1.05, spread: 0.09, cylSpread: 0.06, jitter: 0.0015 },
  intake: { gain: 0.5, lowHz: 700, highHz: 3000, q: 1.3, am: 0.35 },
  mech: { tick: 0.03, whine: 0.016, whineRatio: 12.6 },
  turbo: { whistleLowHz: 2600, whistleHighHz: 7600, whistleGain: 0.03, spoolUp: 0.32, spoolDown: 0.55, blow: 0.9 },
  crackle: 0.9,
  limiterSpit: 0.7,
  idleWobble: 0.007,
  clunk: { gain: 0.4, pitch: 92 },
  idleDb: -13,
};

/** Lance: screaming V10, even fire, short pipes, huge top end and very fast revs. */
const LANCE: EngineProfile = {
  id: "lance",
  cylinders: 10,
  fire: even(10, [0, 1]),
  idleRpm: 1100,
  redlineRpm: 9000,
  limiterRpm: 9200,
  pipeLen: [0.85, 0.9],
  pipeReflect: -0.55,
  pipeDamp: 4200,
  bankSpread: 0.35,
  body: {
    peaks: [
      { f: 210, q: 1.4, db: 4 },
      { f: 520, q: 1.8, db: 3 },
      { f: 1050, q: 2, db: 6 },
      { f: 2000, q: 2, db: 6 },
      { f: 3500, q: 1.6, db: 3.5 },
    ],
    lowpass: 7000,
    lowpassQ: 0.8,
  },
  pulse: { lowHz: 650, highHz: 3300, noise: 0.7, spread: 0.06, cylSpread: 0.035, jitter: 0.001 },
  intake: { gain: 0.36, lowHz: 900, highHz: 3600, q: 1.5, am: 0.3 },
  mech: { tick: 0.025, whine: 0.016, whineRatio: 13.4 },
  turbo: null,
  crackle: 0.55,
  limiterSpit: 0.4,
  idleWobble: 0.004,
  clunk: { gain: 0.35, pitch: 110 },
  idleDb: -12,
};

/** Hauler: big turbo straight six for a pickup. Gruff and low, heavy mechanical noise, a slow-spooling turbo, long pipes. */
const HAULER: EngineProfile = {
  id: "hauler",
  cylinders: 6,
  fire: even(6, [0]),
  idleRpm: 700,
  redlineRpm: 6000,
  limiterRpm: 6200,
  pipeLen: [2.0, 2.0],
  pipeReflect: -0.6,
  pipeDamp: 2000,
  bankSpread: 0,
  body: {
    peaks: [
      { f: 70, q: 1.4, db: 8 },
      { f: 140, q: 1.5, db: 5.5 },
      { f: 300, q: 1.6, db: 4 },
      { f: 720, q: 1.8, db: 2.5 },
      { f: 1500, q: 1.6, db: 1.5 },
    ],
    lowpass: 2200,
    lowpassQ: 0.8,
  },
  pulse: { lowHz: 340, highHz: 1100, noise: 0.62, spread: 0.1, cylSpread: 0.06, jitter: 0.0016 },
  intake: { gain: 0.3, lowHz: 300, highHz: 1100, q: 1.0, am: 0.4 },
  mech: { tick: 0.03, whine: 0.01, whineRatio: 9.8 },
  turbo: { whistleLowHz: 1900, whistleHighHz: 5200, whistleGain: 0.035, spoolUp: 0.55, spoolDown: 0.8, blow: 0.6 },
  crackle: 0.3,
  limiterSpit: 0.2,
  idleWobble: 0.008,
  clunk: { gain: 0.65, pitch: 55 },
  idleDb: -10,
};

/** Torque: crossplane V8 with a long-duration cam. Loping idle, side pipes (shorter and brighter than the Bulwark's), lots
 *  of crackle on lift-off. */
const TORQUE: EngineProfile = {
  id: "torque",
  cylinders: 8,
  fire: slots([0, 1, 0, 0, 1, 1, 1, 0]),
  idleRpm: 750,
  redlineRpm: 6800,
  limiterRpm: 7000,
  pipeLen: [1.35, 1.5],
  pipeReflect: -0.66,
  pipeDamp: 2900,
  bankSpread: 0.9,
  body: {
    peaks: [
      { f: 75, q: 1.4, db: 8.5 },
      { f: 150, q: 1.4, db: 6 },
      { f: 310, q: 1.6, db: 4 },
      { f: 760, q: 1.7, db: 3 },
      { f: 1600, q: 1.6, db: 2 },
    ],
    lowpass: 2800,
    lowpassQ: 0.85,
  },
  pulse: { lowHz: 360, highHz: 1250, noise: 0.6, spread: 0.13, cylSpread: 0.09, jitter: 0.0022 },
  intake: { gain: 0.28, lowHz: 280, highHz: 1100, q: 1.0, am: 0.55 },
  mech: { tick: 0.015, whine: 0.008, whineRatio: 9.1 },
  turbo: null,
  crackle: 0.95,
  limiterSpit: 0.75,
  idleWobble: 0.016,
  clunk: { gain: 0.6, pitch: 62 },
  idleDb: -10.5,
};

/** Interceptor: twin-turbo V6. Even fire, a smooth bank-split hum, two whistles' worth of turbo, a firm blow-off. */
const INTERCEPTOR: EngineProfile = {
  id: "interceptor",
  cylinders: 6,
  fire: even(6, [0, 1]),
  idleRpm: 800,
  redlineRpm: 7400,
  limiterRpm: 7600,
  pipeLen: [1.4, 1.45],
  pipeReflect: -0.56,
  pipeDamp: 3200,
  bankSpread: 0.6,
  body: {
    peaks: [
      { f: 110, q: 1.3, db: 6 },
      { f: 230, q: 1.5, db: 4 },
      { f: 520, q: 1.7, db: 3.5 },
      { f: 1150, q: 1.8, db: 3.5 },
      { f: 2400, q: 1.6, db: 2 },
    ],
    lowpass: 3800,
    lowpassQ: 0.8,
  },
  pulse: { lowHz: 450, highHz: 1800, noise: 0.5, spread: 0.07, cylSpread: 0.045, jitter: 0.0011 },
  intake: { gain: 0.3, lowHz: 450, highHz: 1900, q: 1.2, am: 0.4 },
  mech: { tick: 0.018, whine: 0.013, whineRatio: 11.8 },
  turbo: { whistleLowHz: 2300, whistleHighHz: 6800, whistleGain: 0.04, spoolUp: 0.3, spoolDown: 0.5, blow: 1.0 },
  crackle: 0.4,
  limiterSpit: 0.3,
  idleWobble: 0.005,
  clunk: { gain: 0.45, pitch: 80 },
  idleDb: -12,
};

/** Courier: turbo five for a van. The odd cylinder count gives a warble, a rattly idle, a coarse, muffled bark. */
const COURIER: EngineProfile = {
  id: "courier",
  cylinders: 5,
  fire: even(5, [0]),
  idleRpm: 750,
  redlineRpm: 6000,
  limiterRpm: 6200,
  pipeLen: [1.8, 1.8],
  pipeReflect: -0.55,
  pipeDamp: 2400,
  bankSpread: 0,
  body: {
    peaks: [
      { f: 85, q: 1.4, db: 6.5 },
      { f: 180, q: 1.5, db: 5 },
      { f: 400, q: 1.6, db: 4 },
      { f: 900, q: 1.9, db: 3 },
      { f: 1900, q: 1.6, db: 1.5 },
    ],
    lowpass: 2500,
    lowpassQ: 0.8,
  },
  pulse: { lowHz: 380, highHz: 1300, noise: 0.75, spread: 0.12, cylSpread: 0.08, jitter: 0.002 },
  intake: { gain: 0.26, lowHz: 350, highHz: 1300, q: 1.0, am: 0.4 },
  mech: { tick: 0.04, whine: 0.011, whineRatio: 10.2 },
  turbo: { whistleLowHz: 2000, whistleHighHz: 5600, whistleGain: 0.03, spoolUp: 0.45, spoolDown: 0.7, blow: 0.5 },
  crackle: 0.2,
  limiterSpit: 0.15,
  idleWobble: 0.011,
  clunk: { gain: 0.6, pitch: 60 },
  idleDb: -11,
};

export const ENGINE_PROFILES: Readonly<Record<CarClassId, EngineProfile>> = {
  striker: STRIKER,
  bulwark: BULWARK,
  wasp: WASP,
  lance: LANCE,
  hauler: HAULER,
  torque: TORQUE,
  interceptor: INTERCEPTOR,
  courier: COURIER,
};

export function engineProfileFor(id: string): EngineProfile {
  return (ENGINE_PROFILES as Record<string, EngineProfile>)[id] ?? STRIKER;
}

/** Firing frequency (Hz) for an RPM: every cylinder fires once per two revolutions. */
export const firingHz = (p: EngineProfile, rpm: number): number => (rpm / 60) * (p.cylinders / 2);
