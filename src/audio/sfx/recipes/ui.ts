// Race flow and menu recipes: countdown, lap and finish stings, warnings, and the menu sounds. Soft bells and clean
// tones with a small room, never chip-tune: sine / bell partials with a noise tick as the transient.
import {
  attDecay,
  bell,
  click,
  drive,
  env,
  expSweep,
  filt,
  finish,
  harmonics,
  osc,
  reverb,
  seconds,
  sum,
  toneBurst,
  whiteNoise,
} from "./kit";

const NOTE = (semisFromA4: number): number => 440 * Math.pow(2, semisFromA4 / 12);

/** Countdown beep (3, 2, 1): a clean mid tone, short. */
export function countdownBeep(seed: number): Float32Array {
  const n = seconds(0.5);
  const tone = toneBurst(0.3, 880, [1, 0.3, 0.1], 0.005, 0.12);
  const body = toneBurst(0.3, 440, [1], 0.005, 0.12);
  const tick = click(seed, 0.5, 0.002, "bandpass", 3500, 1);
  return finish(reverb(sum(n, [tone, 0.8], [body, 0.35], [tick, 0.25]), 0.12, 0.35, 6000), 0.85, 0.08);
}

/** GO: an octave up, longer and fuller with a rising air swell under it. */
export function countdownGo(seed: number): Float32Array {
  const n = seconds(1.2);
  const tone = toneBurst(0.8, 1320, [1, 0.35, 0.15], 0.005, 0.35);
  const fifth = toneBurst(0.8, 1980, [1, 0.2], 0.005, 0.35);
  const low = toneBurst(0.8, 660, [1, 0.3], 0.005, 0.35);
  const swell = env(
    filt(whiteNoise(n, seed), "bandpass", expSweep(600, 5000, 0.5), 0.9, 0, 24),
    (t) => Math.min(1, t / 0.4) * Math.exp(-Math.max(0, t - 0.4) * 3),
  );
  const tick = click(seed + 1, 0.2, 0.003, "bandpass", 3000, 1);
  return finish(
    reverb(sum(n, [tone, 0.7], [fifth, 0.3], [low, 0.4], [swell, 0.35], [tick, 0.3]), 0.2, 0.6, 7000),
    0.88,
    0.2,
  );
}

export function lapComplete(): Float32Array {
  const n = seconds(1.0);
  const a = bell(0.8, NOTE(7), { decay: 0.3 }); // E5
  const b = bell(0.8, NOTE(14), { decay: 0.4 }); // B5
  return finish(reverb(sum(n, [a, 0.7], [b, 0.75, 0.13]), 0.2, 0.7, 6500), 0.85, 0.15);
}

export function bestLap(): Float32Array {
  const n = seconds(1.5);
  const notes = [7, 11, 14, 19];
  const parts: [Float32Array, number, number?][] = notes.map((s, i) => [
    bell(1.0, NOTE(s), { decay: 0.36 + i * 0.04 }),
    0.6 + i * 0.05,
    i * 0.1,
  ]);
  return finish(reverb(sum(n, ...parts), 0.25, 0.9, 7000), 0.85, 0.2);
}

/** Final lap: urgent, biting two-tone, repeated. */
export function finalLap(): Float32Array {
  const n = seconds(1.0);
  const stab = (f: number): Float32Array => drive(toneBurst(0.12, f, [1, 0.5, 0.35, 0.25, 0.15], 0.003, 0.03), 1.6);
  const layers: [Float32Array, number, number?][] = [];
  [0, 0.26].forEach((t) => {
    layers.push([stab(988), 0.8, t], [stab(1319), 0.8, t + 0.13]);
  });
  const thud = env(osc(n, expSweep(120, 60, 0.08)), attDecay(0.002, 0.06));
  layers.push([thud, 0.5], [env(osc(n, expSweep(120, 60, 0.08)), attDecay(0.002, 0.06)), 0.4, 0.26]);
  return finish(reverb(sum(n, ...layers), 0.1, 0.4, 6000), 0.9, 0.12);
}

/** Race finished: a rising four-note fanfare of bells over a low boom. */
export function raceFinish(): Float32Array {
  const n = seconds(2.4);
  const notes = [0, 4, 7, 12];
  const parts: [Float32Array, number, number?][] = notes.map((s, i) => [
    bell(1.6, NOTE(s - 5), { decay: 0.55 }),
    0.55,
    i * 0.16,
  ]);
  const chord = [0, 4, 7, 12].map((s): [Float32Array, number, number] => [
    bell(1.9, NOTE(s - 5), { decay: 0.8 }),
    0.35,
    0.7,
  ]);
  const boom = env(osc(n, expSweep(90, 45, 0.25)), attDecay(0.004, 0.3));
  return finish(reverb(sum(n, ...parts, ...chord, [boom, 0.5]), 0.3, 1.3, 6000), 0.88, 0.3);
}

/** Position gained: a quiet rising pair. */
export function placeGained(): Float32Array {
  const n = seconds(0.4);
  return finish(
    sum(n, [toneBurst(0.12, 880, [1, 0.2], 0.01, 0.06), 0.6], [toneBurst(0.2, 1175, [1, 0.2], 0.01, 0.12), 0.7, 0.09]),
    0.55,
    0.06,
  );
}

export function placeLost(): Float32Array {
  const n = seconds(0.4);
  return finish(
    sum(n, [toneBurst(0.12, 784, [1, 0.2], 0.01, 0.06), 0.6], [toneBurst(0.2, 587, [1, 0.2], 0.01, 0.12), 0.7, 0.09]),
    0.5,
    0.06,
  );
}

/** Wrong way: a low, insistent two-pulse buzz. */
export function wrongWay(): Float32Array {
  const n = seconds(0.9);
  const pulse = (): Float32Array => {
    const m = seconds(0.22);
    const x = harmonics(m, () => 330, [1, 0.0, 0.4, 0.0, 0.25, 0, 0.15]);
    return env(
      x,
      (t) => Math.min(1, t / 0.012) * Math.min(1, (0.22 - t) / 0.03) * (0.85 + 0.15 * Math.sin(t * 2 * Math.PI * 30)),
    );
  };
  return finish(sum(n, [pulse(), 0.8], [pulse(), 0.8, 0.3]), 0.85, 0.06);
}

/** Missed checkpoint: a falling "bwomp". */
export function missedGate(seed: number): Float32Array {
  const n = seconds(0.6);
  const tone = env(
    harmonics(n, expSweep(520, 240, 0.4), [1, 0.35, 0.15]),
    (t) => Math.min(1, t / 0.01) * Math.exp(-t * 4.5),
  );
  const nz = env(filt(whiteNoise(n, seed), "lowpass", 1200), attDecay(0.001, 0.04));
  return finish(sum(n, [tone, 0.8], [nz, 0.25]), 0.8, 0.1);
}

/** Arena zone warning (ZONE CLOSING IN starts): three rising alert beeps, the last one held. */
export function zoneWarn(): Float32Array {
  const n = seconds(1.3);
  const a = toneBurst(0.14, 740, [1, 0.3], 0.004, 0.05);
  const b = toneBurst(0.14, 880, [1, 0.3], 0.004, 0.05);
  const c = toneBurst(0.5, 1040, [1, 0.35, 0.1], 0.005, 0.25);
  return finish(sum(n, [a, 0.7], [b, 0.7, 0.28], [c, 0.8, 0.56]), 0.75, 0.1);
}

/** Arena zone starts to close: a low falling horn with a rumble under it. */
export function zoneClose(seed: number): Float32Array {
  const n = seconds(1.5);
  const horn = env(
    harmonics(n, expSweep(330, 150, 1.2), [1, 0.5, 0.3, 0.12]),
    (t) => Math.min(1, t / 0.03) * Math.exp(-t * 1.6),
  );
  const rumble = env(filt(whiteNoise(n, seed), "lowpass", 260), attDecay(0.05, 0.9));
  return finish(sum(n, [horn, 0.8], [rumble, 0.5]), 0.8, 0.15);
}

/** Outside the arena zone: one short harsh two-tone pulse, repeated while the car takes the zone's damage. */
export function zoneAlarm(): Float32Array {
  const n = seconds(0.34);
  const a = toneBurst(0.14, 520, [1, 0.6, 0.35], 0.004, 0.04);
  const b = toneBurst(0.14, 390, [1, 0.6, 0.35], 0.004, 0.06);
  return finish(sum(n, [a, 0.8], [b, 0.8, 0.16]), 0.6, 0.06);
}

/** Stuck hint: a sonar ping with an echo. */
export function stuckPing(): Float32Array {
  const n = seconds(1.2);
  const ping = env(
    osc(n, () => 1250),
    attDecay(0.004, 0.16),
  );
  const harm = env(
    osc(n, () => 2500),
    attDecay(0.004, 0.08),
  );
  return finish(sum(n, [ping, 0.8], [harm, 0.2], [ping, 0.3, 0.32], [harm, 0.08, 0.32]), 0.7, 0.2);
}

/** Reset armed (first press, v28): a soft two-note "are you sure" blip, rising. */
export function resetArm(): Float32Array {
  const n = seconds(0.3);
  const a = toneBurst(0.1, 620, [1, 0.2], 0.004, 0.06);
  const b = toneBurst(0.14, 830, [1, 0.2], 0.004, 0.09);
  return finish(sum(n, [a, 0.6], [b, 0.55, 0.09]), 0.6, 0.08);
}

/** Spawn protection ends (v28): one subtle, falling tick. */
export function shieldEnd(): Float32Array {
  const n = seconds(0.2);
  const a = toneBurst(0.12, 700, [1, 0.15], 0.003, 0.06);
  return finish(sum(n, [a, 0.5]), 0.5, 0.05);
}

// ---------------------------------------------------------------- menu

export function uiHover(seed: number): Float32Array {
  const n = seconds(0.08);
  const tone = toneBurst(0.05, 1650, [1, 0.15], 0.003, 0.03);
  const tick = click(seed, 0.08, 0.002, "bandpass", 4200, 1);
  return finish(sum(n, [tone, 0.5], [tick, 0.5]), 0.45, 0.03);
}

export function uiSelect(seed: number): Float32Array {
  const n = seconds(0.3);
  const low = env(osc(n, expSweep(150, 90, 0.05)), attDecay(0.002, 0.04));
  const a = toneBurst(0.1, 700, [1, 0.25], 0.004, 0.05);
  const b = toneBurst(0.16, 1050, [1, 0.25], 0.004, 0.09);
  const tick = click(seed, 0.3, 0.002, "bandpass", 3000, 1);
  return finish(sum(n, [low, 0.5], [a, 0.55], [b, 0.65, 0.07], [tick, 0.3]), 0.7, 0.08);
}

export function uiBack(seed: number): Float32Array {
  const n = seconds(0.25);
  const a = toneBurst(0.09, 800, [1, 0.2], 0.004, 0.045);
  const b = toneBurst(0.14, 520, [1, 0.2], 0.004, 0.08);
  const tick = click(seed, 0.25, 0.002, "bandpass", 2400, 1);
  return finish(sum(n, [a, 0.55], [b, 0.6, 0.06], [tick, 0.3]), 0.65, 0.08);
}

/** Slider tick: a tiny dry click. */
export function uiTick(seed: number): Float32Array {
  const n = seconds(0.04);
  const tone = toneBurst(0.025, 1100, [1], 0.002, 0.015);
  return finish(sum(n, [tone, 0.6], [click(seed, 0.04, 0.001, "bandpass", 2500, 1), 0.5]), 0.4, 0.01);
}

/** Garage class change: a swept air whoosh and a soft mechanical thunk. */
export function garageClass(seed: number): Float32Array {
  const n = seconds(0.6);
  const whoosh = env(
    filt(
      whiteNoise(n, seed),
      "bandpass",
      (t) => 400 * Math.pow(8, Math.min(1, t / 0.28)) * (t > 0.28 ? Math.exp(-(t - 0.28) * 2) : 1),
      0.9,
      0,
      24,
    ),
    (t) => Math.sin(Math.PI * Math.min(1, t / 0.45)) * 0.9,
  );
  const thunk = env(osc(n, expSweep(140, 60, 0.06)), attDecay(0.002, 0.05));
  const metal = env(filt(whiteNoise(n, seed + 1), "bandpass", 1800, 1.5), attDecay(0.0005, 0.01));
  return finish(sum(n, [whoosh, 0.75], [thunk, 0.7, 0.26], [metal, 0.4, 0.26]), 0.75, 0.18);
}

/** Paint change: a glossy tick with a short spray. */
export function garagePaint(seed: number): Float32Array {
  const n = seconds(0.25);
  const spray = env(filt(whiteNoise(n, seed), "highpass", 3500), (t) => Math.min(1, t / 0.01) * Math.exp(-t * 14));
  const tick = bell(0.2, 1800, {
    decay: 0.04,
    partials: [
      [1, 1, 1],
      [2.7, 0.4, 0.6],
    ],
  });
  return finish(sum(n, [spray, 0.45], [tick, 0.6]), 0.6, 0.06);
}

/** Start race: a long rising whoosh into a hit. */
export function startRace(seed: number): Float32Array {
  const n = seconds(1.6);
  const rise = env(
    filt(whiteNoise(n, seed), "bandpass", (t) => 250 * Math.pow(20, Math.min(1, t / 0.9)), 0.9, 0, 24),
    (t) => (t < 0.9 ? Math.pow(t / 0.9, 2) : Math.exp(-(t - 0.9) * 5)),
  );
  const tone = env(
    harmonics(n, expSweep(110, 440, 0.9), [1, 0.4, 0.2]),
    (t) => (t < 0.9 ? Math.pow(t / 0.9, 2.5) : Math.exp(-(t - 0.9) * 8)) * 0.6,
  );
  const hit = env(osc(n, expSweep(100, 48, 0.12)), attDecay(0.003, 0.18));
  const crack = env(filt(whiteNoise(n, seed + 1), "highpass", 2000), attDecay(0.0005, 0.03));
  return finish(drive(sum(n, [rise, 0.8], [tone, 0.5], [hit, 0.8, 0.92], [crack, 0.5, 0.92]), 1.2), 0.85, 0.25);
}

export function lobbyJoin(): Float32Array {
  const n = seconds(0.6);
  return finish(
    reverb(
      sum(n, [bell(0.4, NOTE(3), { decay: 0.12 }), 0.7], [bell(0.5, NOTE(10), { decay: 0.16 }), 0.7, 0.09]),
      0.12,
      0.4,
      6000,
    ),
    0.7,
    0.12,
  );
}

export function lobbyReady(): Float32Array {
  const n = seconds(0.7);
  const parts: [Float32Array, number, number?][] = [0, 4, 9].map((s, i) => [
    bell(0.4, NOTE(s + 3), { decay: 0.12 }),
    0.7,
    i * 0.07,
  ]);
  return finish(reverb(sum(n, ...parts), 0.12, 0.4, 6000), 0.72, 0.15);
}
