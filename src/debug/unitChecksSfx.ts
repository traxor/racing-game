// Unit suites: the procedural effect recipes (finite, non-silent, no clipping, no clicks at the edges, loops seamless,
// deterministic, render budget), the voice policy, the ambience detail scheduler and the small audio maths.
import { SAMPLE_RATE, levels, seamJump } from "../audio/dsp";
import { dopplerRatio } from "../audio/Listener";
import { volumeToGain } from "../audio/AudioSystem";
import { AmbiencePlayer, MAX_EMITTER_LOOPS, emitterFade, pickEmitters } from "../audio/ambience/AmbiencePlayer";
import type { EmitterPick } from "../audio/ambience/AmbiencePlayer";
import { DetailScheduler } from "../audio/ambience/detailScheduler";
import { ambienceThemeForMap, EMITTER_CUE, THEME_BED, THEME_DETAILS } from "../audio/ambience/themes";
import type { AmbienceTheme } from "../audio/ambience/themes";
import { CUES, SFX_CUE_IDS, cueSeed, renderCue } from "../audio/sfx/cues";
import { tunnelImpulse } from "../audio/tunnelIr";
import { chooseVoice, distanceCutoff, estimateLoudness } from "../audio/sfx/voicePolicy";
import type { VoiceInfo } from "../audio/sfx/voicePolicy";
import { ALL_MAPS } from "../maps";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";
import { workMs } from "./hostLoad";
import { timeBudget } from "./timeBudget";

const light = SFX_CUE_IDS.filter((id) => !CUES[id].heavy);

function rmsOf(x: Float32Array, from: number, to: number): number {
  let s = 0;
  const a = Math.max(0, Math.round(from));
  const b = Math.min(x.length, Math.round(to));
  for (let i = a; i < b; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, b - a));
}

function recipeChecks(r: UnitRecorder): void {
  const bad: string[] = [];
  const clip: string[] = [];
  const silent: string[] = [];
  const dc: string[] = [];
  const edge: string[] = [];
  const tail: string[] = [];
  const seam: string[] = [];
  const long: string[] = [];
  let variants = 0;
  // CPU time of this thread, not wall time: a busy host (other workers) delays the process but not what the work costs
  const t0 = workMs();
  const w0 = performance.now();
  const rendered = new Map<string, Float32Array[]>();
  for (const id of light) {
    for (let v = 0; v < CUES[id].variants; v++) {
      const chans = renderCue(id, v);
      variants++;
      if (v === 0) rendered.set(id, chans);
      for (const x of chans) {
        const lv = levels(x);
        if (!lv.finite) bad.push(`${id}#${v}`);
        if (lv.peak > 0.98) clip.push(`${id}#${v}:${lv.peak.toFixed(2)}`);
        if (lv.rms < 0.005) silent.push(`${id}#${v}`);
        let mean = 0;
        for (let i = 0; i < x.length; i++) mean += x[i]!;
        mean /= x.length;
        if (Math.abs(mean) > 0.01) dc.push(`${id}#${v}:${mean.toFixed(3)}`);
        if (!CUES[id].loop) {
          if (Math.abs(x[0]!) > 0.02 || Math.abs(x[x.length - 1]!) > 0.02) edge.push(`${id}#${v}`);
          // the last 40 ms (a quarter of a short cue) must be quiet; spin-up deliberately ends on a sustained whine
          const nTail = Math.round(Math.min(0.04, (0.25 * x.length) / SAMPLE_RATE) * SAMPLE_RATE);
          if (id !== "gatlingSpinUp" && rmsOf(x, x.length - nTail, x.length) > 0.03 * lv.peak + 0.002)
            tail.push(`${id}#${v}`);
        } else {
          const sj = seamJump(x);
          if (sj.seam > Math.max(sj.maxInside, 0.05))
            seam.push(`${id}#${v}:${sj.seam.toFixed(3)}>${sj.maxInside.toFixed(3)}`);
        }
        if (x.length / SAMPLE_RATE > 8) long.push(id);
      }
    }
  }
  const ms = workMs() - t0;
  const wallMs = performance.now() - w0;
  r.eq("every effect recipe renders finite audio", bad, []);
  r.eq("no effect clips (peak <= 0.98)", clip, []);
  r.eq("no effect is silent", silent, []);
  r.eq("no effect has a DC offset", dc, []);
  r.eq("one-shots start and end at zero (no clicks)", edge, []);
  r.eq("one-shot tails decay to silence", tail, []);
  r.eq("loops are seamless (seam jump <= in-buffer jump)", seam, []);
  r.eq("non-heavy cues stay under 8 s", long, []);
  // the browser renders cues lazily in time slices (SfxPlayer.preload), so this is a total-cost guard, not a frame budget;
  // it scales with the roster (~18 ms per cue when it was 2000 ms for 109 cues, v23 added tether / smoke / chain cues)
  const budgetMs = timeBudget(Math.max(2000, 20 * light.length));
  r.ok(
    `all ${light.length} cues x ${variants} variants render in under ${budgetMs} ms`,
    ms < budgetMs,
    `${ms.toFixed(0)} ms CPU (${wallMs.toFixed(0)} ms wall)`,
    `< ${budgetMs} ms`,
  );

  // determinism and variation
  const again = renderCue("explosionMedium", 0)[0]!;
  const first = rendered.get("explosionMedium")![0]!;
  let same = again.length === first.length;
  for (let i = 0; same && i < first.length; i++) if (again[i] !== first[i]) same = false;
  r.ok("same seed renders the same samples", same);
  const other = renderCue("explosionMedium", 1)[0]!;
  let differs = false;
  for (let i = 0; i < Math.min(other.length, first.length); i++)
    if (other[i] !== first[i]) {
      differs = true;
      break;
    }
  r.ok("variants differ", differs);
  r.ok(
    "cueSeed differs per id and variant",
    cueSeed("a", 0) !== cueSeed("b", 0) && cueSeed("a", 0) !== cueSeed("a", 1),
  );

  // shape checks
  const ex = rendered.get("explosionBig")![0]!;
  const win = (a: number, b: number): number => rmsOf(ex, Math.round(a * SAMPLE_RATE), Math.round(b * SAMPLE_RATE));
  r.ok(
    "explosion: loudest in the first 150 ms, then decays",
    win(0, 0.15) > win(0.5, 0.65) && win(0.5, 0.65) > win(2.0, 2.15),
    `${win(0, 0.15).toFixed(3)} / ${win(0.5, 0.65).toFixed(3)} / ${win(2, 2.15).toFixed(3)}`,
  );
  const far = renderCue("explosionBigFar", 0)[0]!;
  const near = rendered.get("explosionBig")![0]!;
  const hf = (x: Float32Array): number => {
    let d = 0,
      s = 0;
    for (let i = 1; i < x.length; i++) {
      d += (x[i]! - x[i - 1]!) ** 2;
      s += x[i]! ** 2;
    }
    return d / Math.max(1e-9, s);
  };
  r.ok(
    "distant explosion has less top end than the near one",
    hf(far) < hf(near) * 0.5,
    `${hf(far).toFixed(4)} vs ${hf(near).toFixed(4)}`,
  );
  const g = rendered.get("gatlingSpinUp")![0]!;
  r.ok(
    "gatling spin-up gets louder (last third > first third)",
    rmsOf(g, g.length * 0.66, g.length) > rmsOf(g, 0, g.length * 0.33),
  );
  const wk = rendered.get("missileWarning")![0]!;
  r.ok(
    "missile warning pulses (four beeps: energy gaps between them)",
    rmsOf(wk, 0.14 * SAMPLE_RATE, 0.24 * SAMPLE_RATE) < rmsOf(wk, 0, 0.12 * SAMPLE_RATE) * 0.2,
  );
  const ticks = [renderCue("impactSmall", 0)[0]!, renderCue("impactMedium", 0)[0]!, renderCue("impactHeavy", 0)[0]!];
  r.ok("impacts get longer with size", ticks[0]!.length < ticks[1]!.length && ticks[1]!.length < ticks[2]!.length);

  // table integrity
  const issues: string[] = [];
  for (const id of SFX_CUE_IDS) {
    const c = CUES[id];
    if (c.variants < 1 || c.variants > 4) issues.push(`${id}: variants`);
    if (c.priority < 0 || c.priority > 10) issues.push(`${id}: priority`);
    if (!(c.ref > 0 && c.max > c.ref)) issues.push(`${id}: distances`);
    if (!(c.gain > 0 && c.gain <= 1.2)) issues.push(`${id}: gain`);
    if (c.maxInstances < 1) issues.push(`${id}: instances`);
    if (!c.spatial && c.bus === "sfx") issues.push(`${id}: flat cue on the sfx bus`);
  }
  r.eq("cue table is consistent", issues, []);
  const pri = (id: keyof typeof CUES): number => CUES[id].priority;
  r.ok(
    "priorities: warnings > explosions > impacts > tyres > ambience",
    pri("missileWarning") > pri("explosionBig") &&
      pri("explosionBig") > pri("impactMedium") &&
      pri("impactMedium") > pri("tyreSqueal") &&
      pri("tyreSqueal") > pri("birdTweet"),
  );
}

/** Top-end share of a signal: first-difference energy over total energy (a cheap highpass proxy). */
function brightness(x: Float32Array): number {
  let d = 0;
  let e = 0;
  for (let i = 1; i < x.length; i++) {
    d += (x[i]! - x[i - 1]!) ** 2;
    e += x[i]! ** 2;
  }
  return d / Math.max(1e-12, e);
}

function snowChecks(r: UnitRecorder): void {
  const sec = (x: Float32Array, a: number, b: number): number => rmsOf(x, a * SAMPLE_RATE, b * SAMPLE_RATE);
  const first = (id: Parameters<typeof renderCue>[0]): Float32Array => renderCue(id, 0)[0]!;
  // the new cues are in the table and the lab can show them
  const ids = [
    "iceCrack",
    "iceOpen",
    "iceSplash",
    "iceBubbles",
    "iceRefreeze",
    "rimBoom",
    "sunk",
    "iceHiss",
    "rollIce",
    "rollSnow",
    "iceCreak",
    "iceBoom",
    "ravenCall",
    "snowSlide",
    "emitterIce",
    "bedAlpine",
  ] as const;
  r.ok(
    "snow: every ice / snow cue is in the cue table",
    ids.every((id) => id in CUES),
  );
  r.ok(
    "snow: sunk is a flat (player) cue, the other ice events are positional",
    !CUES.sunk.spatial &&
      CUES.iceCrack.spatial &&
      CUES.iceOpen.spatial &&
      CUES.iceSplash.spatial &&
      CUES.rimBoom.spatial,
  );
  // crack: a sharp start, then a long rumble that spreads (still audible at 2 s, gone at the end), the rumble is low
  const crack = first("iceCrack");
  r.ok(
    "iceCrack: loudest in the first 100 ms, a long rumble after (still audible at 1.5-2.0 s)",
    sec(crack, 0, 0.1) > sec(crack, 0.5, 0.6) && sec(crack, 1.5, 2.0) > 0.01,
    `${sec(crack, 0, 0.1).toFixed(3)} / ${sec(crack, 0.5, 0.6).toFixed(3)} / ${sec(crack, 1.5, 2).toFixed(3)}`,
  );
  r.ok("iceCrack: lasts 3.5-5 s", crack.length / SAMPLE_RATE >= 3.5 && crack.length / SAMPLE_RATE <= 5);
  r.ok(
    "iceCrack: the opening snap is bright, the late rumble dull",
    brightness(crack.subarray(0, 2400)) >
      brightness(crack.subarray(Math.round(1.5 * SAMPLE_RATE), Math.round(2.0 * SAMPLE_RATE))) * 4,
  );
  // open: a break then a slosh that carries on
  const open = first("iceOpen");
  r.ok(
    "iceOpen: a loud break, then a slosh that carries on (0.5-1.0 s above the last 0.4 s)",
    sec(open, 0, 0.12) > sec(open, 0.5, 1.0) &&
      sec(open, 0.5, 1.0) > sec(open, open.length / SAMPLE_RATE - 0.4, open.length / SAMPLE_RATE) * 3,
  );
  const splash = first("iceSplash");
  r.ok(
    "iceSplash: a car-size splash is longer and heavier than the water splash",
    splash.length > renderCue("waterSplash", 0)[0]!.length &&
      brightness(splash) < brightness(renderCue("waterSplash", 0)[0]!) * 1.2,
  );
  // bubbles thin out
  const bub = first("iceBubbles");
  r.ok(
    "iceBubbles: busy early, sparse late",
    sec(bub, 0.1, 1.0) > sec(bub, 2.2, 3.0),
    `${sec(bub, 0.1, 1).toFixed(3)} vs ${sec(bub, 2.2, 3).toFixed(3)}`,
  );
  // refreeze: swells in the middle (a freezing hole is quiet at both ends)
  const rf = first("iceRefreeze");
  const rl = rf.length / SAMPLE_RATE;
  r.ok(
    "iceRefreeze: soft, swells to the middle and fades",
    sec(rf, rl * 0.4, rl * 0.6) > sec(rf, 0, 0.5) * 1.5 && sec(rf, rl * 0.4, rl * 0.6) > sec(rf, rl - 0.5, rl) * 1.5,
  );
  // rim boom: low
  const boom = first("rimBoom");
  r.ok("rimBoom: a low boom (top-end share far below a crack's)", brightness(boom) < brightness(crack) * 0.2);
  // sunk: muffled behind water (no top end)
  const sunk = first("sunk");
  r.ok(
    "sunk: muffled (far less top end than the splash)",
    brightness(sunk) < brightness(splash) * 0.25,
    `${brightness(sunk).toFixed(4)} vs ${brightness(splash).toFixed(4)}`,
  );
  // tyres: the ice hiss is brighter than the asphalt squeal, snow is duller than ice
  r.ok(
    "iceHiss: brighter than the asphalt squeal",
    brightness(first("iceHiss")) > brightness(first("tyreSqueal")) * 1.5,
  );
  r.ok(
    "rollSnow: duller than rollIce, rollIce brighter than rollAsphalt",
    brightness(first("rollSnow")) < brightness(first("rollIce")) &&
      brightness(first("rollIce")) > brightness(first("rollAsphalt")),
  );
  // alpine bed: stereo and quiet; the details exist and are bounded
  const bed = renderCue("bedAlpine", 0);
  r.eq("bedAlpine: stereo, 24 s", [bed.length, bed[0]!.length / SAMPLE_RATE], [2, 24]);
  r.ok(
    "alpine theme: ice creaks, a far call, a snow slide",
    ["iceCreak", "iceBoom", "ravenCall", "snowSlide"].every((c) => THEME_DETAILS.alpine.some((d) => d.cue === c)),
  );
  // the tunnel impulse response: stereo, 1.2-2 s, strong early reflections, an RT60 of 1.2-1.8 s, deterministic
  const ir = tunnelImpulse();
  const e = (x: Float32Array, a: number, b: number): number => rmsOf(x, a * SAMPLE_RATE, b * SAMPLE_RATE);
  r.ok(
    "tunnel IR: stereo, 1.2-2 s, finite",
    ir.length === 2 &&
      ir.every((x) => x.length / SAMPLE_RATE >= 1.2 && x.length / SAMPLE_RATE <= 2 && x.every(Number.isFinite)),
  );
  const peakEarly = Math.max(...Array.from(ir[0]!.subarray(0, Math.round(0.08 * SAMPLE_RATE))).map(Math.abs));
  r.ok(
    "tunnel IR: strong early reflections (peak in the first 80 ms >> the tail's level)",
    peakEarly > 5 * e(ir[0]!, 0.5, 0.8),
    `${peakEarly.toFixed(2)} vs ${e(ir[0]!, 0.5, 0.8).toFixed(3)}`,
  );
  const decayDb = 20 * Math.log10(e(ir[0]!, 0.05, 0.15) / e(ir[0]!, 1.0, 1.1));
  r.range(
    `tunnel IR: energy falls ${decayDb.toFixed(0)} dB between 0.1 s and 1.05 s (RT60 ~1.5 s: 40 dB a second plus the damping)`,
    decayDb,
    30,
    48,
  );
  r.ok(
    "tunnel IR: the channels differ (wide)",
    ir[0]!.some((v, i) => v !== ir[1]![i]),
  );
  r.eq(
    "tunnel IR: deterministic",
    Array.from(tunnelImpulse()[1]!.subarray(0, 5000)),
    Array.from(ir[1]!.subarray(0, 5000)),
  );
}

function bedChecks(r: UnitRecorder): void {
  const t0 = workMs();
  const w0 = performance.now();
  const chans = renderCue("bedCityNight", 0);
  const ms = workMs() - t0;
  const wallMs = performance.now() - w0;
  const [l, rr] = [chans[0]!, chans[1]!];
  r.eq("bed is stereo and 24 s", [chans.length, l.length / SAMPLE_RATE], [2, 24]);
  const lv = levels(l);
  r.ok(
    "bed is finite, quiet and not clipping",
    lv.finite && lv.peak < 0.9 && lv.rms > 0.02,
    `peak ${lv.peak.toFixed(2)} rms ${lv.rms.toFixed(3)}`,
  );
  const sj = seamJump(l);
  r.ok(
    "bed loops seamlessly",
    sj.seam <= Math.max(sj.maxInside, 0.05),
    `${sj.seam.toFixed(4)} vs ${sj.maxInside.toFixed(4)}`,
  );
  let diff = 0;
  for (let i = 0; i < l.length; i += 97) diff += Math.abs(l[i]! - rr[i]!);
  r.ok("bed channels are decorrelated (wide)", diff > 1, diff.toFixed(1));
  // loop balance: first and last 3 s have a similar level (the crossfade has no dip)
  const a = rmsOf(l, 0, 3 * SAMPLE_RATE);
  const b = rmsOf(l, l.length - 3 * SAMPLE_RATE, l.length);
  r.ok(
    "bed level at the seam matches the body",
    Math.abs(20 * Math.log10(a / b)) < 3,
    `${(20 * Math.log10(a / b)).toFixed(1)} dB`,
  );
  r.ok(
    `one bed channel pair renders in under ${timeBudget(1500)} ms`,
    ms < timeBudget(1500),
    `${ms.toFixed(0)} ms CPU (${wallMs.toFixed(0)} ms wall)`,
    `< ${timeBudget(1500)} ms`,
  );
}

function mk(
  id: number,
  cue: string,
  priority: number,
  startedAt: number,
  loudness: number,
  endsAt = Infinity,
): VoiceInfo {
  return { id, cue, priority, startedAt, endsAt, loudness };
}

function policyChecks(r: UnitRecorder): void {
  const req = (cue: string, priority: number, loudness = 0.5, maxInstances = 4, cooldown = 0) => ({
    cue,
    priority,
    loudness,
    maxInstances,
    cooldown,
  });
  r.eq("free pool plays without stealing", chooseVoice([mk(1, "a", 5, 0, 0.5)], req("b", 5), 1, -1e9, 4), {
    action: "play",
    steal: null,
    reason: "free",
  });
  r.eq("cooldown drops a repeat", chooseVoice([], req("a", 5, 0.5, 4, 0.1), 1.05, 1.0, 4), {
    action: "drop",
    reason: "cooldown",
  });
  r.eq("cooldown allows after the gap", chooseVoice([], req("a", 5, 0.5, 4, 0.1), 1.2, 1.0, 4), {
    action: "play",
    steal: null,
    reason: "free",
  });
  const three = [mk(1, "a", 5, 0, 0.4), mk(2, "a", 5, 0.5, 0.4), mk(3, "a", 5, 1, 0.4)];
  r.eq("instance cap replaces the oldest instance", chooseVoice(three, req("a", 5, 0.4, 3), 2, -1e9, 8), {
    action: "play",
    steal: 1,
    reason: "instances",
  });
  r.eq("instance cap drops a much quieter retrigger", chooseVoice(three, req("a", 5, 0.01, 3), 2, -1e9, 8), {
    action: "drop",
    reason: "quiet",
  });
  const full = [
    mk(1, "tyre", 3, 0, 0.3),
    mk(2, "tyre2", 3, 1, 0.1),
    mk(3, "expl", 9, 0.5, 0.9),
    mk(4, "imp", 6, 0.2, 0.2),
  ];
  r.eq("full pool steals the lowest priority, quietest first", chooseVoice(full, req("new", 7, 0.5), 2, -1e9, 4), {
    action: "play",
    steal: 2,
    reason: "priority",
  });
  const same = [mk(1, "x", 3, 0, 0.3), mk(2, "y", 3, 1, 0.3), mk(3, "z", 5, 0, 0.3)];
  r.eq("equal priority and loudness: the oldest goes", chooseVoice(same, req("new", 3, 0.3), 2, -1e9, 3), {
    action: "play",
    steal: 1,
    reason: "priority",
  });
  r.eq(
    "a low-priority request cannot steal a higher one",
    chooseVoice([mk(1, "w", 8, 0, 0.5), mk(2, "w2", 9, 0, 0.5)], req("new", 4), 2, -1e9, 2),
    { action: "drop", reason: "priority" },
  );
  r.eq(
    "equal priority but much quieter request is dropped",
    chooseVoice([mk(1, "w", 5, 0, 0.9)], req("new", 5, 0.1), 2, -1e9, 1),
    { action: "drop", reason: "quiet" },
  );
  r.eq(
    "finished-voice list shrinks the pool (caller filters), a loop never ends",
    mk(9, "l", 1, 0, 0.1).endsAt,
    Infinity,
  );
  r.near("loudness inside the reference distance is the gain", estimateLoudness(0.8, 3, 8), 0.8);
  r.near("loudness falls as ref / distance", estimateLoudness(1, 40, 8), 0.2);
  r.ok(
    "distance lowpass falls with distance and has a floor",
    distanceCutoff(10) > distanceCutoff(100) &&
      distanceCutoff(100) > distanceCutoff(300) &&
      distanceCutoff(5000) === 1100,
  );
  r.eq("air = 0 disables the distance lowpass", distanceCutoff(500, 0), 20000);
}

function ambienceChecks(r: UnitRecorder): void {
  const themes: AmbienceTheme[] = ["forest", "canyon", "cityDay", "cityNight", "alpine", "test"];
  for (const t of themes) {
    r.ok(`theme ${t}: bed cue exists`, THEME_BED[t] in CUES);
    r.ok(
      `theme ${t}: detail cues exist`,
      THEME_DETAILS[t].every((d) => d.cue in CUES && d.minGap > 0 && d.dist[0] < d.dist[1]),
    );
  }
  r.ok(
    "emitter cues exist",
    Object.values(EMITTER_CUE).every((c) => c in CUES),
  );
  r.eq(
    "every map has a theme (forest, canyon, cityDay, cityNight, alpine, test)",
    ALL_MAPS.map((m) => [m.id, ambienceThemeForMap(m.id)]).sort((a, b) => a[0]!.localeCompare(b[0]!)),
    [
      ["pinewood-ridge", "forest"],
      ["sunset-canyon", "canyon"],
      ["canal-quarter", "cityDay"],
      ["skyline-loop", "cityNight"],
      ["frostline-pass", "alpine"],
      ["stockholm", "cityDay"],
      ["container-port", "cityDay"],
      ["iron-gorge", "canyon"],
      ["long-haul", "forest"],
      ["meridian-international", "cityDay"],
      ["thames-reach", "cityDay"],
      ["five-boroughs", "cityNight"],
      ["test-oval", "test"],
      ["city-test", "cityDay"],
      ["city-test-night", "cityNight"],
      ["nyc-landmarks", "cityDay"],
      ["jump-test", "test"],
      ["rain-test", "cityDay"],
      ["long-test", "forest"],
      ["events-test", "test"],
      ["branch-test", "test"],
      ["training-grounds", "test"],
      ["arena-test", "test"],
      ["scrapyard", "test"],
    ]
      .filter(([id]) => ALL_MAPS.some((m) => m.id === id))
      .sort((a, b) => a[0]!.localeCompare(b[0]!)), // by id: the check is the theme per map, not the menu order
  );
  r.eq("unknown map falls back to the test bed", ambienceThemeForMap("nope"), "test");

  const run = (seed: number): string[] => {
    const s = new DetailScheduler(THEME_DETAILS.forest, seed);
    const ev: string[] = [];
    for (let i = 0; i < 60 * 60 * 5; i++) {
      for (const e of s.step(1 / 60))
        ev.push(`${(i / 60).toFixed(2)}:${e.spec.cue}:${e.azimuth.toFixed(2)}:${e.distance.toFixed(0)}`);
    }
    return ev;
  };
  const a = run(5);
  r.eq("detail scheduler is deterministic per seed", a, run(5));
  r.ok("detail scheduler differs between seeds", a.join() !== run(6).join());
  const times = a.map((e) => Number(e.split(":")[0]));
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  r.ok(
    "details never fire closer than the global gap",
    gaps.every((g) => g >= 1.4),
    `min ${Math.min(...gaps).toFixed(2)} s`,
  );
  r.range("forest: a few details a minute over five minutes", a.length, 20, 160);
  const e = (d: number): number => emitterFade(d, 100);
  r.ok("emitter fade: 1 near, 0 at range, monotone", e(10) === 1 && e(100) === 0 && e(60) > e(80) && e(80) > e(95));
}

function mathChecks(r: UnitRecorder): void {
  r.near("volume 0 is silent", volumeToGain(0), 0);
  r.near("volume 1 is unity", volumeToGain(1), 1);
  r.near("volume curve is a square law", volumeToGain(0.5), 0.25);
  r.near("volume clamps and survives NaN", volumeToGain(NaN) + volumeToGain(7), 1);
  const o = { x: 0, y: 0, z: 0 };
  const src = { x: 100, y: 0, z: 0 };
  r.near("Doppler: nothing moves, ratio 1", dopplerRatio(o, o, src, o), 1);
  r.ok("Doppler: source approaching raises the pitch", dopplerRatio(o, o, src, { x: -30, y: 0, z: 0 }) > 1.05);
  r.ok("Doppler: source receding lowers the pitch", dopplerRatio(o, o, src, { x: 30, y: 0, z: 0 }) < 0.95);
  r.ok(
    "Doppler: listener driving toward the source raises the pitch",
    dopplerRatio(o, { x: 30, y: 0, z: 0 }, src, o) > 1.05,
  );
  r.ok(
    "Doppler is clamped",
    dopplerRatio(o, o, src, { x: -300, y: 0, z: 0 }) <= 1.4 && dopplerRatio(o, o, src, { x: 300, y: 0, z: 0 }) >= 0.7,
  );
}

function emitterPickChecks(r: UnitRecorder): void {
  const e = (d: number, playing = false): EmitterPick => ({ d, range: 100, playing, want: false });
  const picked = (list: EmitterPick[], max: number): number[] => {
    pickEmitters(list, max);
    return list.filter((x) => x.want).map((x) => x.d);
  };
  r.eq("the nearest ones, up to the cap", picked([e(80), e(10), e(50), e(30)], 2), [10, 30]);
  r.eq("out of range stays off", picked([e(100), e(130)], 4), []);
  r.eq("a running loop holds on a little past its range", picked([e(110, true), e(116, true)], 4), [110]);
  r.eq("a slightly nearer car does not take a running loop's place", picked([e(50, true), e(45)], 1), [50]);
  r.eq("a clearly nearer one does", picked([e(50, true), e(30)], 1), [30]);
}

/** The player against a stand-in for the Web Audio context: which emitter loops are alive as the listener moves. */
async function emitterLoopChecks(r: UnitRecorder): Promise<void> {
  const param = (): object => ({
    value: 0,
    setTargetAtTime() {},
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    cancelScheduledValues() {},
  });
  const sources: { stopped: boolean; loop: boolean; buffer: { length: number } | null }[] = [];
  const node = (extra: object = {}): object => ({ connect: (to: unknown) => to, disconnect() {}, ...extra });
  const ctx = {
    currentTime: 0,
    sampleRate: 44100,
    createBuffer: (channels: number, length: number, rate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        length,
        duration: length / rate,
        numberOfChannels: channels,
        getChannelData: (c: number) => data[c],
        copyToChannel: (x: Float32Array, c: number) => data[c]!.set(x),
      };
    },
    createBufferSource: () => {
      const s = {
        ...node(),
        stopped: false,
        loop: false,
        buffer: null,
        playbackRate: param(),
        start() {},
        stop() {
          s.stopped = true;
        },
        onended: null,
      };
      sources.push(s);
      return s;
    },
    createGain: () => node({ gain: param() }),
    createBiquadFilter: () => node({ frequency: param(), Q: param(), type: "" }),
    createPanner: () => node({ positionX: param(), positionY: param(), positionZ: param() }),
    listener: {},
  };
  const system = {
    context: ctx,
    running: true,
    bus: () => node(),
    counters: { voices: 0, buffers: 0, dropped: 0, stolen: 0 },
  };
  const amb = new AmbiencePlayer(system as never, "test");
  // 40 fountains 30 m apart along x
  for (let i = 0; i < 40; i++) amb.addEmitter("fountain", { x: i * 30, y: 0, z: 0 });
  await amb.start();
  const live = (): number => sources.filter((s) => s.loop && !s.stopped).length;
  const at = (x: number): void => amb.update({ x, y: 0, z: 0 }, 0.016);
  at(0);
  // fountain range 90 m: those at 0, 30, 60 are in; plus the bed
  r.eq("only the emitters in range play, and the bed", live(), 4);
  at(600);
  r.eq("moving on: the old ones stop, the new ones start", live(), 6);
  r.ok("never more than the cap", live() <= MAX_EMITTER_LOOPS + 1);
  // back and forth across the range of the emitters at 510 and 690 m
  const edge = (): void => {
    at(601);
    at(599);
  };
  edge();
  const started = sources.length;
  const running = live();
  edge();
  edge();
  r.eq("a car on the edge restarts nothing", sources.length, started);
  // steal every voice of the emitter player
  (amb as unknown as { sfx: { stopAll(): void } }).sfx.stopAll();
  r.eq("the bed is not the emitters' to lose", live(), 1);
  at(599);
  r.eq("stolen loops restart", live(), running);
}

export function sfxSuites(): UnitSuite[] {
  return [
    { name: "unit: ambience emitter selection", run: emitterPickChecks },
    { name: "unit: ambience emitter loops", run: emitterLoopChecks },
    { name: "unit: sfx recipes", run: recipeChecks },
    { name: "unit: sfx ambience bed", run: bedChecks },
    { name: "unit: sfx snow and ice", run: snowChecks },
    { name: "unit: sfx voice policy", run: policyChecks },
    { name: "unit: sfx ambience scheduler and themes", run: ambienceChecks },
    { name: "unit: sfx audio maths", run: mathChecks },
  ];
}
