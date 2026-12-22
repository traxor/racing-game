// unit: procedural music (docs/PLAN-v6-audio.md, WP8): the composer is deterministic and musically sane (in key, sane
// ranges, voice leading, bar counts, section order, fills and risers), every map has its own track, the adaptive mix
// maths, and the pure parts of the renderer (impulse response, sidechain curve, drum samples).
import { ALL_MAPS, MAPS } from "../maps";
import { composeCue, composeSong, composeSting, loopSamples, sectionEnergy } from "../audio/music/composer";
import {
  cymbalSample,
  hatSample,
  kickSample,
  snareSample,
  tomSample,
  clapSample,
  percSample,
} from "../audio/music/drumSamples";
import { FINAL_LAP_FLOOR, nextBeat, stemTargets } from "../audio/music/intensity";
import { duckCurve, kickTimes, makeImpulse } from "../audio/music/render";
import { ALL_TRACKS, MUSIC_SAMPLE_RATE, RACE_TRACKS, STING_STYLE, STYLES, trackIdForMap } from "../audio/music/styles";
import { inKey, stepToMidi, voiceLead, chordNotes } from "../audio/music/theory";
import type { Song } from "../audio/music/types";
import { MusicPlayer } from "../audio/music/MusicPlayer";
import { AppAudio } from "../audio/AppAudio";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const TONAL = new Set(["bass", "pad", "arp", "lead", "power"]);
const sig = (s: Song): string =>
  JSON.stringify([s.bpm, s.bars, s.events.map((e) => [e.t, e.d, e.inst, e.p, e.v, e.stem])]);

function composerChecks(r: UnitRecorder): void {
  const songs = ALL_TRACKS.map((id) => ({ id, style: STYLES[id], song: composeSong(STYLES[id]) }));
  const tonalRange: Record<string, [number, number]> = {
    bass: [26, 44],
    pad: [52, 76],
    arp: [60, 90],
    power: [40, 66],
  };

  for (const { id, style, song } of songs) {
    const tag = `music ${id}`;
    r.ok(`${tag}: deterministic (same style, same song)`, sig(song) === sig(composeSong(style)));
    r.ok(`${tag}: another seed gives another song`, sig(song) !== sig(composeSong({ ...style, seed: style.seed + 1 })));

    // timing: events sorted, inside the loop, bars consistent
    let sorted = true;
    let inside = true;
    let barsOk = true;
    let finite = true;
    for (let i = 0; i < song.events.length; i++) {
      const e = song.events[i]!;
      if (i > 0 && e.t < song.events[i - 1]!.t) sorted = false;
      if (e.t < 0 || e.t >= song.beats || e.d <= 0 || e.t + e.d > song.beats + 1e-9) inside = false;
      if (e.bar !== Math.floor(e.t / 4) || e.bar >= song.bars) barsOk = false;
      if (!Number.isFinite(e.p) || !Number.isFinite(e.v) || e.v <= 0 || e.v > 1) finite = false;
    }
    r.ok(
      `${tag}: ${song.events.length} events sorted, inside the loop, valid velocities`,
      sorted && inside && barsOk && finite,
    );

    // the loop is an exact number of bars at the tempo
    const sumBars = song.sections.reduce((a, s) => a + s.bars, 0);
    let contiguous = true;
    let at = 0;
    for (const s of song.sections) {
      if (s.startBar !== at) contiguous = false;
      at += s.bars;
    }
    r.ok(
      `${tag}: ${song.bars} bars = sections (${sumBars}), contiguous, whole 4-bar phrases`,
      sumBars === song.bars && contiguous && song.bars % 4 === 0,
    );
    r.near(
      `${tag}: ${song.seconds.toFixed(2)} s = ${song.bars} bars x 4 beats at ${song.bpm} bpm`,
      song.seconds,
      (song.bars * 4 * 60) / song.bpm,
      1e-9,
    );
    const sr = MUSIC_SAMPLE_RATE;
    r.ok(
      `${tag}: loop is ${loopSamples(song, sr)} samples at ${sr} Hz (within half a sample of the bars)`,
      Math.abs(loopSamples(song, sr) / sr - song.seconds) <= 0.5 / sr,
    );
    r.range(`${tag}: loop length 52-66 s`, song.seconds, id === "menu" ? 55 : 52, 66);

    // chords cover every bar exactly once; voicings sorted, in range, voice-led
    const cover = new Array<number>(song.bars).fill(0);
    for (const c of song.chords) for (let b = c.startBar; b < c.startBar + c.bars; b++) cover[b]!++;
    r.ok(
      `${tag}: chord slots cover each bar once`,
      cover.every((n) => n === 1),
    );
    let voicingsOk = true;
    let maxMove = 0;
    song.chords.forEach((c, i) => {
      const n = c.notes;
      if (n.some((m, k) => k > 0 && m <= n[k - 1]!) || n[0]! < 52 || n[n.length - 1]! > 76) voicingsOk = false;
      if (i > 0) {
        const p = song.chords[i - 1]!.notes;
        let mv = 0;
        for (let k = 0; k < Math.min(n.length, p.length); k++) mv += Math.abs(n[k]! - p[k]!);
        maxMove = Math.max(maxMove, mv);
      }
    });
    r.ok(`${tag}: pad voicings ascending and within E3..E5`, voicingsOk);
    r.ok(`${tag}: voice leading: largest total movement between chords is ${maxMove} semitones (<= 20)`, maxMove <= 20);

    // in key (flagged chromatic tones excepted, bass only) and ranges
    let outOfKey = 0;
    let chrom = 0;
    let chromElsewhere = 0;
    const bad: string[] = [];
    for (const e of song.events) {
      if (!TONAL.has(e.inst)) continue;
      if (e.chrom) {
        chrom++;
        if (e.inst !== "bass") chromElsewhere++;
        continue;
      }
      if (!inKey(style, e.p)) outOfKey++;
      const rg =
        e.inst === "lead" ? ([style.leadLow - 3, style.leadHigh + 10] as [number, number]) : tonalRange[e.inst]!;
      if (e.p < rg[0] || e.p > rg[1]) bad.push(`${e.inst}${e.p}`);
      if (e.glideFrom !== undefined && !inKey(style, e.glideFrom)) outOfKey++;
    }
    r.eq(
      `${tag}: every note in key (${style.mode} on pitch class ${style.tonic}); ${chrom} flagged chromatic bass approach tones`,
      outOfKey,
      0,
    );
    r.eq(
      `${tag}: chromatic tones are bass-only and at most one per bar`,
      chromElsewhere === 0 && chrom <= song.bars,
      true,
    );
    r.eq(`${tag}: note ranges (bass, pad, arp, lead, power) sane`, bad.slice(0, 4), []);

    // every bar has bass and a kick; drums and pad present
    const has = (inst: string, bar: number): boolean => song.events.some((e) => e.inst === inst && e.bar === bar);
    let barsFilled = true;
    for (let b = 0; b < song.bars; b++) if (!has("bass", b) || !has("kick", b)) barsFilled = false;
    r.ok(`${tag}: every bar has bass and kick`, barsFilled);

    // section order and stems (race tracks)
    if (style.kind === "race") {
      const kinds = song.sections.map((s) => s.kind);
      r.ok(
        `${tag}: sections start intro, then a, drop before final, end on final (${kinds.join(">")})`,
        kinds[0] === "intro" &&
          kinds[1] === "a" &&
          kinds.indexOf("drop") > 0 &&
          kinds.indexOf("drop") < kinds.lastIndexOf("final") &&
          kinds[kinds.length - 1] === "final" &&
          kinds.includes("breakdown"),
      );
      r.eq(`${tag}: three stems`, song.stems, ["base", "drive", "peak"]);
      for (let s = 0; s < 3; s++)
        r.ok(
          `${tag}: stem ${s} has events`,
          song.events.some((e) => e.stem === s),
        );
      const intro = song.sections[0]!;
      r.ok(
        `${tag}: nothing in the peak stem during the intro`,
        !song.events.some((e) => e.stem === 2 && e.bar < intro.startBar + intro.bars),
      );
      // fills at the end of every section, a riser before each drop, an impact on it
      let fills = true;
      for (const sec of song.sections) {
        const last = sec.startBar + sec.bars - 1;
        const n = song.events.filter(
          (e) => e.bar === last && e.stem === 1 && (e.inst === "snare" || e.inst === "tom"),
        ).length;
        if (n < 3) fills = false;
      }
      r.ok(`${tag}: a drum fill (>= 3 snare / tom hits) in the last bar of every section`, fills);
      let lifts = true;
      song.sections.forEach((sec, i) => {
        if (sec.kind !== "drop" && sec.kind !== "final") return;
        const before = song.sections[(i + song.sections.length - 1) % song.sections.length]!;
        const riser = song.events.some(
          (e) => e.inst === "riser" && e.bar >= before.startBar && e.bar < before.startBar + before.bars,
        );
        const impact = song.events.some(
          (e) => e.inst === "impact" && e.bar === sec.startBar && e.t === sec.startBar * 4,
        );
        if (sec.kind === "drop" && !(riser && impact)) lifts = false;
        if (sec.kind === "final" && !riser) lifts = false;
      });
      r.ok(`${tag}: riser into the drop, impact on it, riser into the final`, lifts);
      // call and response in the hook: bars 0 and 1 of the drop share a rhythm, the response (bar 2) differs
      const drop = song.sections.find((s) => s.kind === "drop")!;
      const rhythm = (bar: number): string =>
        song.events
          .filter((e) => e.inst === "lead" && e.bar === drop.startBar + bar)
          .map((e) => (e.t % 4).toFixed(2))
          .join(",");
      r.ok(
        `${tag}: lead call (bar 1) repeats its rhythm (bar 2) and the response (bar 3) answers with another`,
        rhythm(0) !== "" && rhythm(0) === rhythm(1) && rhythm(2) !== "" && rhythm(2) !== rhythm(0),
      );
      const leadSteps = song.events.filter(
        (e) => e.inst === "lead" && e.bar >= drop.startBar && e.bar < drop.startBar + 4,
      );
      const leaps = leadSteps.slice(1).filter((e, i) => Math.abs(e.p - leadSteps[i]!.p) > 5).length;
      r.ok(
        `${tag}: the hook moves mostly by step (${leaps} leaps over a fifth in ${leadSteps.length} notes)`,
        leaps <= leadSteps.length * 0.25,
      );
    }
    r.ok(
      `${tag}: section energy stays in 0..1.2`,
      song.sections.every((s) => {
        const e = sectionEnergy(song.sections, s.startBar * 4 + 0.1);
        return e >= 0 && e <= 1.2;
      }),
    );
  }

  // tracks differ
  const race = songs.filter((s) => s.style.kind === "race");
  const nRace = RACE_TRACKS.length;
  r.eq(`music: ${nRace} race tracks`, race.length, nRace);
  r.eq(`music: ${nRace} race tracks with ${nRace} different tempos`, new Set(race.map((s) => s.style.bpm)).size, nRace);
  r.eq(
    `music: ${nRace} race tracks in ${nRace} different keys / modes`,
    new Set(race.map((s) => `${s.style.tonic}-${s.style.mode}`)).size,
    nRace,
  );
  r.eq(
    `music: ${nRace} different drum feels or bass styles`,
    new Set(race.map((s) => `${s.style.drums}-${s.style.bass}`)).size,
    nRace,
  );
  r.eq(
    `music: ${nRace} different hook melodies`,
    new Set(
      race.map((s) =>
        s.song.events
          .filter((e) => e.inst === "lead")
          .slice(0, 8)
          .map((e) => e.p - s.style.tonic)
          .join(","),
      ),
    ).size,
    nRace,
  );
  const menu = songs.find((s) => s.id === "menu")!;
  r.ok(
    "music: the menu theme is calmer (slower than every race track) with one stem",
    menu.song.stems.length === 1 && race.every((s) => s.style.bpm > menu.style.bpm + 20),
  );

  // every map plays a track; the menu maps are all distinct
  r.ok(
    "music: every map (menu and dev) resolves to a race track",
    ALL_MAPS.every((m) => (RACE_TRACKS as string[]).includes(trackIdForMap(m.id))),
  );
  r.eq(
    "music: the menu maps all have their own track",
    new Set(MAPS.map((m) => trackIdForMap(m.id))).size,
    MAPS.length,
  );
  r.eq(
    "music: dev maps follow their sibling (city-test, city-test-night)",
    [trackIdForMap("city-test"), trackIdForMap("city-test-night")],
    ["canal-quarter", "skyline-loop"],
  );
  r.eq(
    "music: the snow map has its own cold track (frostline-pass)",
    trackIdForMap("frostline-pass"),
    "frostline-pass",
  );
}

function oneShotChecks(r: UnitRecorder): void {
  const sting = composeSting(STING_STYLE);
  r.ok("music sting: deterministic", sig(sting) === sig(composeSting(STING_STYLE)));
  r.ok(
    `music sting: ${sting.seconds.toFixed(1)} s, one shot, in key (G major), every event inside`,
    !sting.loop &&
      sting.seconds > 6 &&
      sting.seconds < 9 &&
      sting.events.every((e) => e.t + e.d <= sting.beats + 1e-9) &&
      sting.events.filter((e) => TONAL.has(e.inst)).every((e) => inKey(STING_STYLE, e.p)),
  );
  r.ok(
    "music sting: ends on the tonic (last bass note is G)",
    ((sting.events.filter((e) => e.inst === "bass").pop()?.p ?? -1) - STING_STYLE.tonic + 120) % 12 === 0,
  );
  r.ok(
    "music sting: roll, hit (crash + impact on bar 2) and fanfare",
    sting.events.filter((e) => e.inst === "snare").length >= 16 &&
      sting.events.some((e) => e.inst === "crash" && e.t === 4) &&
      sting.events.some((e) => e.inst === "impact" && e.t === 4) &&
      sting.events.filter((e) => e.inst === "lead").length >= 10,
  );
  for (const id of RACE_TRACKS) {
    const cue = composeCue(STYLES[id]);
    r.ok(
      `music cue ${id}: ${cue.seconds.toFixed(1)} s, riser then a tonic hit in key`,
      !cue.loop &&
        cue.seconds < 5 &&
        cue.events.some((e) => e.inst === "riser") &&
        cue.events.some((e) => e.inst === "impact" && e.t === 4) &&
        cue.events.filter((e) => TONAL.has(e.inst)).every((e) => inKey(STYLES[id], e.p)),
    );
  }
}

function theoryChecks(r: UnitRecorder): void {
  const cMajor = { tonic: 0, mode: "major" as const };
  r.eq(
    "theory: C major scale steps 0..7 -> C D E F G A B C",
    [0, 1, 2, 3, 4, 5, 6, 7].map((s) => stepToMidi(cMajor, s) % 12),
    [0, 2, 4, 5, 7, 9, 11, 0],
  );
  r.eq(
    "theory: a diatonic triad on degree 5 of C major is A minor (A C E)",
    chordNotes(cMajor, 5, false).map((m) => m % 12),
    [9, 0, 4],
  );
  r.eq(
    "theory: the triad on the 7th degree is diminished (B D F)",
    chordNotes(cMajor, 6, false).map((m) => m % 12),
    [11, 2, 5],
  );
  r.ok("theory: inKey", inKey(cMajor, 64) && !inKey(cMajor, 66) && inKey({ tonic: 9, mode: "minor" }, 67));
  const v1 = voiceLead(chordNotes(cMajor, 0, false), null, 52, 68);
  const v2 = voiceLead(chordNotes(cMajor, 4, false), v1, 52, 68);
  const move = v2.reduce((a, m, i) => a + Math.abs(m - v1[i]!), 0);
  r.ok(
    `theory: C -> G voice leading moves ${move} semitones in total (<= 8) inside the range`,
    move <= 8 && v2[0]! >= 52 && v2[2]! <= 68,
  );
}

function mixChecks(r: UnitRecorder): void {
  const at = (x: number): number[] => stemTargets(x);
  r.eq(
    "intensity: base is always on",
    [0, 0.3, 1].map((x) => at(x)[0]),
    [1, 1, 1],
  );
  r.eq("intensity: drive off at 0.2, on from 0.4", [at(0.2)[1], at(0.4)[1], at(1)[1]], [0, 1, 1]);
  r.eq("intensity: peak off at 0.6, on from 0.8", [at(0.6)[2], at(0.8)[2], at(1)[2]], [0, 1, 1]);
  let mono = true;
  let prev = [0, 0, 0];
  for (let i = 0; i <= 100; i++) {
    const t = at(i / 100);
    if (t[1]! < prev[1]! || t[2]! < prev[2]!) mono = false;
    prev = t;
  }
  r.ok("intensity: drive and peak rise monotonically with intensity", mono);
  r.eq(
    "intensity: the final lap forces the drive stem even at intensity 0, never the peak",
    [stemTargets(0, true)[1], stemTargets(0, true)[2], FINAL_LAP_FLOOR >= 0.4 && FINAL_LAP_FLOOR < 0.62],
    [1, 0, true],
  );
  r.eq(
    "intensity: out of range is clamped",
    [stemTargets(-3), stemTargets(9)],
    [
      [1, 0, 0],
      [1, 1, 1],
    ],
  );
  const beat = 0.5;
  const nb = nextBeat(10.12, 8, beat);
  r.ok(
    `intensity: next beat after 10.12 s on an 8 s grid of 0.5 s is ${nb}`,
    Math.abs(nb - 10.5) < 1e-9 && nextBeat(10, 8, beat) === 10 && nextBeat(7, 8, beat) === 8,
  );
}

function rendererPureChecks(r: UnitRecorder): void {
  const sr = 32000;
  const ir = makeImpulse(sr, 1.8, 0.5, 5);
  const again = makeImpulse(sr, 1.8, 0.5, 5);
  const energy = (a: Float32Array, from: number, to: number): number => {
    let s = 0;
    for (let i = Math.floor(from * a.length); i < Math.floor(to * a.length); i++) s += a[i]! * a[i]!;
    return s;
  };
  r.ok(
    "reverb IR: deterministic stereo, finite, decorrelated channels",
    ir.length === 2 &&
      ir[0]!.every((v, i) => v === again[0]![i]) &&
      ir[0]!.every(Number.isFinite) &&
      ir[0]!.some((v, i) => v !== ir[1]![i]),
  );
  r.ok("reverb IR: tail energy is < 1% of the head energy", energy(ir[0]!, 0.8, 1) < energy(ir[0]!, 0, 0.2) * 0.01);
  r.near("reverb IR: length", ir[0]!.length, Math.round(1.8 * sr), 0);

  const dc = duckCurve([1], 0.8, 0.2, 3);
  const min = dc.reduce((a, v) => Math.min(a, v), 1);
  r.range("sidechain: dips by the depth at the kick", min, 0.19, 0.22);
  r.ok(
    "sidechain: open before the kick and recovered after the release",
    dc[900]! === 1 && dc[1000 + 480]! > 0.97 && dc[2900]! === 1,
  );
  const kt = kickTimes({ ...composeSong(STYLES["test-oval"]) }, 63.2);
  const base = composeSong(STYLES["test-oval"]).events.filter((e) => e.inst === "kick").length;
  r.ok(
    `sidechain: head kicks repeat after the loop end so the folded tail ducks too (${kt.length} > ${base})`,
    kt.length > base,
  );

  const peak = (a: Float32Array): number => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const sd = STYLES["test-oval"].sound;
  const kit: [string, Float32Array][] = [
    ["kick", kickSample(sr, sd, 1)],
    ["snare", snareSample(sr, sd, 1, 0)],
    ["clap", clapSample(sr, 1, 0)],
    ["hat closed", hatSample(sr, false, 1, 0)],
    ["hat open", hatSample(sr, true, 1, 0)],
    ["crash", cymbalSample(sr, true, 1)],
    ["ride", cymbalSample(sr, false, 1)],
    ["tom", tomSample(sr, 57, 1)],
    ["perc", percSample(sr, 1, 0)],
  ];
  for (const [name, d] of kit)
    r.ok(
      `drum ${name}: finite, audible, peak <= 1, ends silent`,
      d.every(Number.isFinite) && peak(d) > 0.1 && peak(d) <= 1.0001 && Math.abs(d[d.length - 1]!) < 1e-3,
    );
  const k = kit[0]![1];
  r.ok(
    "drum kick: phase-exact start (first sample ~0) and its energy is in the first 120 ms",
    Math.abs(k[0]!) < 0.05 && energy(k, 0, 0.5) > energy(k, 0.5, 1) * 20,
  );
  r.ok(
    "drum samples are deterministic",
    kickSample(sr, sd, 1).every((v, i) => v === k[i]) &&
      snareSample(sr, sd, 1, 1).every((v, i) => v === snareSample(sr, sd, 1, 1)[i]),
  );
  r.ok(
    "drum variants differ (no machine-gun)",
    snareSample(sr, sd, 1, 0).some((v, i) => v !== snareSample(sr, sd, 1, 1)[i]),
  );
}

/** A Restart during the final lap takes the running track back off the final-lap mix. */
function restartChecks(r: UnitRecorder): void {
  const param = () => {
    const p = {
      value: 0,
      setValueAtTime(v: number) {
        p.value = v;
      },
      linearRampToValueAtTime(v: number) {
        p.value = v;
      },
      setTargetAtTime() {},
      cancelScheduledValues() {},
    };
    return p;
  };
  const gains: ReturnType<typeof param>[] = [];
  const node = (extra: object = {}): object => ({ connect: (to: unknown) => to, disconnect() {}, ...extra });
  const ctx = {
    currentTime: 1,
    createGain: () => {
      const gain = param();
      gains.push(gain);
      return node({ gain });
    },
    createDynamicsCompressor: () =>
      node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createBufferSource: () => node({ start() {}, stop() {} }),
  };
  const m = new MusicPlayer(ctx as never, node() as never);
  (m as unknown as { cache: Map<string, object> }).cache.set("menu", { id: "menu", stems: [{}, {}, {}], bpm: 120 });
  m.play("menu", { intensity: 0.3 });
  const stems = gains.slice(-3);
  const mix = (): number[] => stems.map((g) => g.value);
  const before = mix();
  r.eq("the mix is the plain one", before, stemTargets(0.3, false));
  m.finalLap();
  r.eq("the final lap lifts it", mix(), stemTargets(FINAL_LAP_FLOOR, true));
  const app = { finalLapPending: true, finalLapSent: true, raceIntensity: FINAL_LAP_FLOOR, musicPlayer: m };
  AppAudio.prototype.resetFinalLap.call(app as never);
  r.eq("a restart puts the plain mix back", mix(), before);
  r.eq("and the flags are clear", [app.finalLapPending, app.finalLapSent], [false, false]);
  m.setIntensity(0.3);
  r.eq("it stays plain", mix(), before);
}

export function musicSuites(): UnitSuite[] {
  return [
    { name: "unit: music theory", run: theoryChecks },
    { name: "unit: music composer", run: composerChecks },
    { name: "unit: music sting and cues", run: oneShotChecks },
    { name: "unit: music adaptive mix", run: mixChecks },
    { name: "unit: music restart", run: restartChecks },
    { name: "unit: music renderer (pure parts)", run: rendererPureChecks },
  ];
}
