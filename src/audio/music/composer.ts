// The composer: MusicStyle -> Song (pure, deterministic, DOM-free). All the music theory lives here: diatonic chord
// progressions with voice leading, bass lines that follow the chord roots (passing tones from the scale, a flagged
// chromatic approach in funk), arps from chord tones, a lead motif with call and response, drum patterns per family with
// fills at phrase ends, risers and impacts at section changes. The renderer (render.ts) only turns events into sound.
import { rng } from "../dsp";
import { chordNotes, foldOctave, midiToStep, mod, stepToMidi, voiceLead } from "./theory";
import type { ArpStyle, ChordSlot, Ev, Inst, MusicStyle, Section, SectionKind, Song } from "./types";

export const BEATS_PER_BAR = 4;
export const STEPS_PER_BAR = 16;
export const PAD_RANGE: [number, number] = [52, 76];
export const BASS_RANGE: [number, number] = [28, 43];
export const POWER_RANGE: [number, number] = [40, 62];
export const ARP_RANGE: [number, number] = [60, 90];

// ------------------------------------------------------------------------------------------------ drum patterns

interface Pat {
  kickCore: number[];
  kickExtra: number[];
  baseSnare: number[];
  snare: number[];
  ghost: number[];
  clap: number[];
  hatC: number[];
  hatO: number[];
  perc: number[];
  ride: number[];
}
const odd = [1, 3, 5, 7, 9, 11, 13, 15];
const even = [0, 2, 4, 6, 8, 10, 12, 14];
const all16 = [...even, ...odd].sort((a, b) => a - b);
const PATTERNS: Record<MusicStyle["drums"], Pat> = {
  simple: {
    kickCore: [0, 4, 8, 12],
    kickExtra: [],
    baseSnare: [],
    snare: [],
    ghost: [],
    clap: [4, 12],
    hatC: [3, 7, 11, 15],
    hatO: [2, 6, 10, 14],
    perc: [],
    ride: even,
  },
  pop: {
    kickCore: [0, 4, 8, 12],
    kickExtra: [],
    baseSnare: [],
    snare: [4, 12],
    ghost: [],
    clap: [4, 12],
    hatC: odd,
    hatO: [2, 6, 10, 14],
    perc: all16,
    ride: [0, 4, 8, 12],
  },
  dnb: {
    kickCore: [0, 10],
    kickExtra: [2, 7],
    baseSnare: [4, 12],
    snare: [4, 12],
    ghost: [7, 9, 15],
    clap: [],
    hatC: [0, 2, 4, 8, 10, 12],
    hatO: [6, 14],
    perc: odd,
    ride: [0, 4, 8, 12],
  },
  rock: {
    kickCore: [0, 8],
    kickExtra: [6, 10],
    baseSnare: [4, 12],
    snare: [4, 12],
    ghost: [],
    clap: [],
    hatC: [0, 2, 4, 6, 8, 10, 12],
    hatO: [14],
    perc: [2, 6, 10, 14],
    ride: [0, 4, 8, 12],
  },
  funk: {
    kickCore: [0, 6, 10],
    kickExtra: [3, 14],
    baseSnare: [4, 12],
    snare: [4, 12],
    ghost: [7, 9, 15],
    clap: [],
    hatC: [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 15],
    hatO: [6, 14],
    perc: [2, 6, 10, 14],
    ride: [0, 8],
  },
  menu: {
    kickCore: [0, 8],
    kickExtra: [],
    baseSnare: [],
    snare: [],
    ghost: [],
    clap: [12],
    hatC: [2, 6, 10, 14],
    hatO: [],
    perc: odd,
    ride: [],
  },
};

// ------------------------------------------------------------------------------------------------ bass patterns

type BassRole = "r" | "o" | "f" | "s" | "a";
const BASS_PATTERNS: Record<MusicStyle["bass"], [step: number, len: number, role: BassRole][]> = {
  offbeat: [
    [0, 2, "r"],
    [2, 2, "r"],
    [6, 2, "r"],
    [10, 2, "r"],
    [14, 2, "a"],
  ],
  eighths: [
    [0, 2, "r"],
    [2, 2, "r"],
    [4, 2, "o"],
    [6, 2, "r"],
    [8, 2, "r"],
    [10, 2, "r"],
    [12, 2, "o"],
    [14, 2, "a"],
  ],
  rolling: [
    [0, 3, "r"],
    [3, 1, "r"],
    [6, 2, "o"],
    [8, 2, "r"],
    [10, 1, "f"],
    [12, 2, "r"],
    [14, 1, "s"],
    [15, 1, "a"],
  ],
  funk: [
    [0, 2, "r"],
    [3, 1, "r"],
    [5, 1, "o"],
    [6, 2, "r"],
    [8, 1, "f"],
    [10, 2, "r"],
    [12, 1, "s"],
    [13, 1, "r"],
    [14, 2, "a"],
  ],
  sub: [
    [0, 8, "r"],
    [8, 8, "f"],
  ],
};

const ARP_PATTERNS: Record<Exclude<ArpStyle, "none">, number[]> = {
  up16: [0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5],
  updown: [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1, 2, 3],
  gated: [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 1, 1, 1, 1],
  offbeat: [-1, -1, 2, -1, -1, -1, 3, -1, -1, -1, 2, -1, -1, -1, 4, -1],
  dnbStab: [0, -1, -1, 3, -1, -1, 4, -1, -1, 3, -1, -1, 2, -1, -1, -1],
  bounce: [0, -1, 2, 1, -1, 3, 2, -1, 0, -1, 2, 1, -1, 4, 3, -1],
};

// ------------------------------------------------------------------------------------------------ sections

/** Energy 0..1.2 over time (beats): used by the renderer for filter movement and by the player's UI. */
export function sectionEnergy(sections: readonly Section[], tBeat: number): number {
  const bar = tBeat / BEATS_PER_BAR;
  for (const s of sections) {
    if (bar < s.startBar + s.bars) {
      const f = Math.max(0, (bar - s.startBar) / s.bars);
      switch (s.kind) {
        case "intro":
          return 0.3 + 0.3 * f;
        case "a":
          return 0.6;
        case "b":
          return 0.6 + 0.45 * f;
        case "drop":
          return 1;
        case "breakdown":
          return 0.35 + 0.1 * f;
        case "final":
          return 1.1;
        case "outro":
          return 0.8 - 0.5 * f;
      }
    }
  }
  return 0.6;
}

const PROG_FOR: Record<SectionKind, number> = { intro: 0, a: 0, b: 1, drop: 1, breakdown: 0, final: 2, outro: 0 };

interface BarCtx {
  bar: number;
  sec: Section;
  secBar: number;
  slot: ChordSlot;
  nextSlot: ChordSlot;
  lastOfSection: boolean;
  nextKind: SectionKind | null;
  rnd: () => number;
}

const sub = (seed: number, a: number): (() => number) => rng((seed ^ Math.imul(a + 1, 0x9e3779b1)) >>> 0);

export function composeSong(style: MusicStyle): Song {
  const seed = style.seed;
  const sections: Section[] = [];
  let bars = 0;
  for (const [kind, n] of style.plan) {
    sections.push({ kind, startBar: bars, bars: n });
    bars += n;
  }
  const loop = style.kind === "race" || style.kind === "menu";
  const stems = style.kind === "race" ? ["base", "drive", "peak"] : style.kind === "menu" ? ["mix"] : ["mix"];
  const merged = style.kind !== "race";
  const events: Ev[] = [];
  const total = bars * BEATS_PER_BAR;
  const push = (inst: Inst, t: number, d: number, p: number, v: number, stem: number, extra?: Partial<Ev>): void => {
    if (t < 0 || t >= total - 1e-9) return;
    events.push({
      t,
      d: Math.min(d, total - t),
      inst,
      p,
      v: Math.min(1, Math.max(0.02, v)),
      stem: merged ? 0 : stem,
      bar: Math.floor(t / BEATS_PER_BAR),
      ...extra,
    });
  };

  // ---- harmony: one chord slot per `chordBars`, voice-led across the whole song
  const chords: ChordSlot[] = [];
  let prevVoicing: number[] | null = null;
  for (const sec of sections) {
    const prog = style.progressions[PROG_FOR[sec.kind] % style.progressions.length]!;
    for (let b = 0; b < sec.bars; b += style.chordBars) {
      const degree = prog[Math.floor(b / style.chordBars) % prog.length]!;
      const seventh = style.mode !== "major" || degree === 4;
      const notes = voiceLead(
        chordNotes(style, degree, seventh && style.kind !== "sting"),
        prevVoicing,
        PAD_RANGE[0],
        PAD_RANGE[1] - 8,
      );
      prevVoicing = notes;
      chords.push({ startBar: sec.startBar + b, bars: Math.min(style.chordBars, sec.bars - b), degree, notes });
    }
  }
  const slotAt = (bar: number): ChordSlot =>
    chords.find((c) => bar >= c.startBar && bar < c.startBar + c.bars) ?? chords[chords.length - 1]!;
  const loopedSlotAt = (bar: number): ChordSlot => slotAt(mod(bar, bars));
  const triadSteps = (slot: ChordSlot): number[] => [slot.degree, slot.degree + 2, slot.degree + 4];

  const swingT = (bar: number, step: number, swing: boolean): number =>
    bar * BEATS_PER_BAR + step * 0.25 + (swing && step % 2 === 1 ? style.swing * 0.16 : 0);

  // ---- lead motif (generated once: the song's hook)
  const mrnd = sub(seed, 9001);
  const cellA = style.leadCells[Math.floor(mrnd() * style.leadCells.length)]!;
  const cellB =
    style.leadCells[
      (style.leadCells.indexOf(cellA) + 1 + Math.floor(mrnd() * (style.leadCells.length - 1 || 1))) %
        style.leadCells.length
    ] ?? cellA;
  const pickInterval = (prev: number): number => {
    if (Math.abs(prev) >= 3) return -Math.sign(prev) * (mrnd() < 0.7 ? 1 : 2);
    const r = mrnd();
    if (r < 0.2) return 1;
    if (r < 0.4) return -1;
    if (r < 0.52) return 2;
    if (r < 0.64) return -2;
    if (r < 0.76) return 0;
    if (r < 0.84) return 3;
    if (r < 0.92) return -3;
    return mrnd() < 0.5 ? 4 : -4;
  };
  const genIntervals = (n: number): number[] => {
    const out = [0];
    for (let i = 1; i < n; i++) out.push(pickInterval(out[i - 1]!));
    return out;
  };
  const motifA = genIntervals(cellA.length);
  const motifB = genIntervals(cellB.length);
  const lowStep = midiToStep(style, style.leadLow);
  const highStep = midiToStep(style, style.leadHigh);

  /** Plays the 4-bar hook starting at `bar0`. `shift` raises it in scale steps, `stretch` slows it (2 = half speed). */
  function lead(bar0: number, shift: number, stretch: number, vel: number, lastLong: boolean): void {
    const segs = [
      { cell: cellA, iv: motifA, at: 0 },
      { cell: cellA, iv: motifA.map((x, i, a) => (i === a.length - 1 ? (x >= 0 ? -1 : 1) : x)), at: 1 },
      { cell: cellB, iv: motifB, at: 2 },
      { cell: cellB, iv: motifB.map((x) => -x), at: 3 },
    ];
    let prevStep = Math.round((lowStep + highStep) / 2) + shift;
    let prevEnd = -10;
    let prevMidi = 0;
    const order = stretch === 2 ? [0, 3] : [0, 1, 2, 3];
    for (let k = 0; k < order.length; k++) {
      const si = order[k]!;
      const seg = segs[si]!;
      const barAbs = bar0 + (stretch === 2 ? k * 2 : seg.at);
      if (barAbs >= bars) continue;
      const slot = loopedSlotAt(Math.floor(barAbs));
      const chordSet = triadSteps(slot).map((s) => mod(s, 7));
      const nearestChord = (st: number): number => {
        let best = st;
        let bd = 99;
        for (let k = -3; k <= 3; k++) {
          if (chordSet.includes(mod(st + k, 7)) && Math.abs(k) < bd) {
            bd = Math.abs(k);
            best = st + k;
          }
        }
        return best;
      };
      let cur = nearestChord(prevStep);
      for (let i = 0; i < seg.cell.length; i++) {
        const [stepPos, len] = seg.cell[i]!;
        if (i > 0) cur += seg.iv[i]!;
        cur = Math.min(highStep + shift, Math.max(lowStep, cur));
        const absStep = barAbs * STEPS_PER_BAR + stepPos * stretch;
        let note = cur;
        const lastNote = i === seg.cell.length - 1;
        if (stepPos % 8 === 0 || len * stretch >= 4 || (lastNote && si === 3)) note = nearestChord(cur);
        if (lastNote && si === 3) note = slot.degree + 7 * Math.round((cur - slot.degree) / 7);
        const tBeat = absStep * 0.25;
        let d = len * 0.25 * stretch * 0.92;
        if (lastNote && si === 3 && lastLong)
          d = Math.max(d, BEATS_PER_BAR - (tBeat - Math.floor(tBeat / 4) * 4) - 0.1);
        let midi = stepToMidi(style, note);
        // avoid a minor ninth over a chord tone and the tritone over the root: take the chord tone below instead
        const rootPc = slot.notes[0]! % 12;
        const clash =
          slot.notes.some((c) => mod(midi - c, 12) === 1) || (mod(midi - rootPc, 12) === 6 && slot.notes.length < 4);
        if (clash) {
          note = nearestChord(note - 1);
          midi = stepToMidi(style, note);
        }
        const glide = style.leadGlide && prevMidi > 0 && Math.abs(midi - prevMidi) >= 3 && tBeat - prevEnd < 0.3;
        push(
          "lead",
          tBeat,
          d,
          midi,
          vel * (stepPos % 4 === 0 ? 1 : 0.85),
          2,
          glide ? { glideFrom: prevMidi } : undefined,
        );
        prevMidi = midi;
        prevEnd = tBeat + d;
        cur = note;
      }
      prevStep = cur;
    }
  }

  // ---- per bar generation
  const barCtxs: BarCtx[] = [];
  for (const sec of sections) {
    for (let sb = 0; sb < sec.bars; sb++) {
      const bar = sec.startBar + sb;
      const si = sections.indexOf(sec);
      barCtxs.push({
        bar,
        sec,
        secBar: sb,
        slot: slotAt(bar),
        nextSlot: loopedSlotAt(bar + 1),
        lastOfSection: sb === sec.bars - 1,
        nextKind: sections[(si + 1) % sections.length]!.kind,
        rnd: sub(seed, 100 + bar),
      });
    }
  }
  const P = PATTERNS[style.drums];
  const rootMidiOf = (deg: number): number =>
    foldOctave(stepToMidi(style, deg), BASS_RANGE[0] + (style.tonic >= 6 ? 0 : 0));
  let lastFill = 0;

  for (const c of barCtxs) {
    const { bar, sec, secBar, rnd } = c;
    const kind = sec.kind;
    const t0 = bar * BEATS_PER_BAR;
    const dense = kind === "a" || kind === "b" || kind === "drop" || kind === "final";
    const hot = kind === "drop" || kind === "final";
    const hv = (v: number): number => v * (0.9 + 0.2 * rnd());

    // --- drums
    const fillBar = c.lastOfSection && kind !== "outro";
    const miniFill = !fillBar && dense && secBar % 4 === 3;
    const fillStart = fillBar ? (kind === "b" || kind === "breakdown" ? 4 : 8) : miniFill ? 12 : 99;
    const hush = fillBar && (kind === "b" || kind === "breakdown") && (c.nextKind === "drop" || c.nextKind === "final");
    const drum = (inst: Inst, step: number, v: number, stem: number, p = 0): void => {
      if (step >= fillStart && stem >= 1 && inst !== "hatC" && inst !== "hatO") return;
      if (hush && step >= 14) return;
      push(inst, swingT(bar, step, inst === "hatC" || inst === "hatO" || inst === "perc"), 0.25, p, hv(v), stem);
    };
    const kicks = kind === "breakdown" ? [0] : P.kickCore;
    for (const s of kicks) drum("kick", s, s % 4 === 0 ? 1 : 0.85, 0);
    if (kind === "breakdown") drum("kick", 8, 0.6, 0);
    if (kind !== "breakdown" && !(kind === "intro" && secBar < 2))
      for (const s of P.baseSnare) drum("snare", s, 0.5, 0);
    if (kind !== "breakdown") for (const s of P.hatO) drum("hatO", s, 0.5, 0);
    if (kind !== "intro" || secBar >= 2) {
      const hats =
        kind === "breakdown"
          ? P.hatC.filter((s) => s % 4 === 2)
          : kind === "intro"
            ? P.hatC.filter((s) => s % 2 === 0)
            : P.hatC;
      for (const s of hats) drum("hatC", s, s % 4 === 2 ? 0.5 : 0.38, 1);
    }
    if (kind !== "intro" && kind !== "breakdown") {
      for (const s of P.kickExtra) drum("kick", s, 0.8, 1);
      for (const s of P.snare) drum("snare", s, P.baseSnare.includes(s) ? 0.65 : 1, 1);
      for (const s of P.clap) drum("clap", s, 0.9, 1);
      for (const s of P.ghost) drum("snare", s, 0.28, 1);
    }
    if (style.kind === "menu") for (const s of P.clap) drum("clap", s, 0.5, 0);
    if (hot || kind === "b") {
      for (const s of P.perc) drum("perc", s, 0.35, 2);
      if (hot) for (const s of P.ride) drum("ride", s, 0.5, 2);
    } else if (kind === "a") for (const s of P.perc.filter((x) => x % 4 === 2)) drum("perc", s, 0.3, 2);

    // fills
    if (fillStart < 16 && style.kind === "race") {
      const kindOf = (lastFill + (bar & 1)) % 3;
      lastFill++;
      const n = 16 - fillStart;
      if (kindOf === 0 || kind === "b") {
        for (let i = 0; i < n; i++) {
          const s = fillStart + i;
          if (hush && s >= 14) continue;
          push("snare", bar * 4 + s * 0.25, 0.2, 0, hv(0.35 + (0.65 * i) / n), 1);
        }
      } else if (kindOf === 1) {
        const pitches = [64, 62, 59, 57, 55, 52];
        for (let i = 0; i < n; i += 2)
          push(
            "tom",
            bar * 4 + (fillStart + i) * 0.25,
            0.3,
            pitches[Math.min(pitches.length - 1, Math.floor((i / n) * pitches.length))]!,
            hv(0.85),
            1,
          );
        push("snare", bar * 4 + 15 * 0.25, 0.2, 0, 0.9, 1);
      } else {
        for (let i = 0; i < n - 1; i += 3)
          push("snare", bar * 4 + (fillStart + i) * 0.25, 0.2, 0, hv(0.6 + 0.3 * (i / n)), 1);
        push("tom", bar * 4 + 14 * 0.25, 0.3, 50, 0.9, 1);
        push("snare", bar * 4 + 15 * 0.25, 0.2, 0, 1, 1);
      }
    }
    if (secBar === 0 && style.kind === "race" && (hot || kind === "a")) {
      push("crash", t0, 3, 0, kind === "a" ? 0.7 : 0.95, 1);
      if (hot) push("impact", t0, 4, 0, 0.9, 0);
    }
    if (secBar === 0 && kind === "breakdown") push("down", t0, 4, 0, 0.7, 1);
    if (
      c.lastOfSection === false &&
      secBar === sec.bars - 2 &&
      (kind === "b" || (kind === "breakdown" && c.nextKind === "final"))
    )
      push("riser", t0, 8, 0, 0.9, 1);
    if (secBar === 0 && style.kind === "race" && kind === "intro" && bar === 0) push("crash", t0, 3, 0, 0.8, 1);

    // --- bass
    const rootStep = c.slot.degree;
    const rootM = rootMidiOf(rootStep);
    const nextRoot = rootMidiOf(c.nextSlot.degree);
    const slotEnd = c.slot.startBar + c.slot.bars - 1 === bar;
    const longBass = kind === "intro" || kind === "breakdown" || style.bass === "sub";
    const bassVel = kind === "intro" ? 0.8 : 1;
    if (longBass) {
      const pat = BASS_PATTERNS.sub;
      for (const [step, len, role] of pat) {
        let p = role === "f" ? rootM + (mod(stepToMidi(style, rootStep + 4) - rootM, 12) === 6 ? 6 : 7) : rootM;
        if (p > BASS_RANGE[1]) p -= 12;
        push("bass", swingT(bar, step, false), len * 0.25 * 0.97, p, bassVel * (role === "f" ? 0.8 : 1), 0);
      }
    } else {
      const pat = BASS_PATTERNS[style.bass];
      for (const [step, len, role] of pat) {
        let p = rootM;
        let chrom = false;
        if (role === "o") p = rootM + 12;
        else if (role === "f") p = rootM + (mod(stepToMidi(style, rootStep + 4) - rootM, 12) === 6 ? 6 : 7);
        else if (role === "s") p = foldOctave(stepToMidi(style, rootStep + 6), rootM + 8);
        else if (role === "a") {
          if (slotEnd) {
            const diatonic = foldOctave(stepToMidi(style, c.nextSlot.degree - 1), nextRoot - 5);
            // funk approaches by a semitone from below (flagged chromatic), the others by the scale step
            if (style.bass === "funk" && rnd() < 0.5) {
              p = nextRoot - 1;
              chrom = true;
            } else p = diatonic;
            if (p < BASS_RANGE[0]) p += 12;
          }
        }
        if (p > BASS_RANGE[1]) p -= 12;
        const ghost = step % 4 !== 0 && role !== "r" ? 0.8 : 1;
        push(
          "bass",
          swingT(bar, step, style.bass === "funk"),
          len * 0.25 * 0.92,
          p,
          bassVel * ghost,
          0,
          chrom ? { chrom: true } : undefined,
        );
      }
    }

    // --- pad (supersaw chords, base stem)
    const slotStart = c.slot.startBar === bar;
    if (slotStart) {
      for (const n of c.slot.notes)
        push("pad", t0, c.slot.bars * BEATS_PER_BAR - 0.08, n, kind === "breakdown" ? 0.8 : 0.7, 0);
    }
    if (style.padRhythm === "eighths" && hot) {
      for (const s of [2, 6, 10, 14])
        for (const n of c.slot.notes)
          push("pad", swingT(bar, s, false), 0.42, n + 12 > PAD_RANGE[1] ? n : n + 12, 0.55, 1);
    }

    // --- arp (drive stem)
    if (style.arp !== "none" && kind !== "outro") {
      let pattern = ARP_PATTERNS[style.arp];
      if (kind === "b") pattern = ARP_PATTERNS.up16;
      const half = kind === "breakdown" || (kind === "intro" && secBar >= sec.bars - 2);
      if (kind !== "intro" || secBar >= sec.bars - 2) {
        const tri = triadSteps(c.slot)
          .map((s) => foldOctave(stepToMidi(style, s), ARP_RANGE[0] + 2))
          .sort((a, b) => a - b);
        const tones = [...tri, ...tri.map((m) => m + 12), ...tri.map((m) => m + 24)];
        for (let s = 0; s < 16; s++) {
          const idx = pattern[s]!;
          if (idx < 0) continue;
          if (half && s % 2 === 1) continue;
          const midi = tones[Math.min(idx, tones.length - 1)]!;
          if (midi > ARP_RANGE[1]) continue;
          push("arp", swingT(bar, s, true), 0.3, midi, (s % 4 === 0 ? 0.95 : 0.7) * (half ? 0.7 : 1), 1);
        }
      }
    }

    // --- power chords (peak stem)
    if (style.power !== "none" && (kind === "a" || kind === "b" || hot)) {
      const pr = foldOctave(stepToMidi(style, rootStep), POWER_RANGE[0]);
      const fifth = pr + (mod(stepToMidi(style, rootStep + 4) - pr, 12) === 6 ? 6 : 7);
      const hit = (t: number, d: number, v: number): void => {
        push("power", t, d, pr, v, 2);
        push("power", t, d, fifth, v * 0.9, 2);
        push("power", t, d, pr + 12, v * 0.8, 2);
      };
      if (kind === "b") {
        hit(t0, 4 - 0.1, 0.45 + 0.1 * secBar);
      } else if (kind === "a") {
        for (const s of style.power === "stabs" ? [0, 6, 10] : [0, 8]) hit(swingT(bar, s, false), 0.9, 0.6);
      } else {
        const steps =
          style.power === "chug" ? even : style.power === "gallop" ? [0, 2, 3, 6, 8, 10, 11, 14] : [0, 6, 10, 12];
        const len = style.power === "stabs" ? 0.8 : 0.36;
        for (const s of steps) hit(swingT(bar, s, false), len, s === 0 ? 0.95 : 0.78);
      }
    }
  }

  // ---- lead
  for (const sec of sections) {
    if (style.kind === "menu") {
      if (sec.kind === "a" || sec.kind === "b")
        for (let b = 0; b + 4 <= sec.bars; b += 4) lead(sec.startBar + b, b === 4 ? 2 : 0, 2, 0.55, true);
      continue;
    }
    if (style.kind !== "race") continue;
    if (sec.kind === "drop") {
      lead(sec.startBar, 0, 1, 0.9, false);
      if (sec.bars >= 8) lead(sec.startBar + 4, 2, 1, 0.95, true);
    } else if (sec.kind === "final") {
      for (let b = 0; b + 4 <= sec.bars; b += 4) lead(sec.startBar + b, b % 8 === 0 ? 4 : 2, 1, 1, true);
    } else if (sec.kind === "breakdown") {
      lead(sec.startBar, -2, 2, 0.7, true);
    }
  }

  events.sort((a, b) => a.t - b.t || a.stem - b.stem);
  return {
    id: style.id,
    kind: style.kind,
    bpm: style.bpm,
    bars,
    loop,
    beats: total,
    seconds: (total * 60) / style.bpm,
    stems,
    sections,
    chords,
    events,
  };
}

// ------------------------------------------------------------------------------------------------ one-shots

/** Results sting: build, hit, fanfare, resolution (non-looping, 4 bars). */
export function composeSting(style: MusicStyle): Song {
  const bars = 4;
  const total = bars * BEATS_PER_BAR;
  const events: Ev[] = [];
  const push = (inst: Inst, t: number, d: number, p: number, v: number, extra?: Partial<Ev>): void => {
    if (t >= total) return;
    events.push({ t, d: Math.min(d, total - t), inst, p, v, stem: 0, bar: Math.floor(t / 4), ...extra });
  };
  const degs = [4, 0, 3, 0];
  let prev: number[] | null = null;
  const chords: ChordSlot[] = [];
  degs.forEach((deg, b) => {
    const notes = voiceLead(chordNotes(style, deg, false), prev, 55, 74);
    prev = notes;
    chords.push({ startBar: b, bars: 1, degree: deg, notes });
    const t0 = b * 4;
    const dLen = b >= 2 ? 3.9 : 3.9;
    for (const n of notes) push("pad", t0, dLen + (b === 3 ? 4 : 0), n, b === 0 ? 0.5 : 0.8);
    const pr = foldOctave(stepToMidi(style, deg), 40);
    for (const n of [pr, pr + (deg === 6 ? 6 : 7), pr + 12])
      if (b >= 1) push("power", t0, b === 3 ? 6 : 1.8, n, b === 1 ? 1 : 0.8);
    push("bass", t0, b === 3 ? 7 : 3.8, foldOctave(stepToMidi(style, deg), 28), 1);
  });
  // bar 0: snare roll into the hit
  for (let i = 0; i < 16; i++) push("snare", i * 0.25, 0.2, 0, 0.25 + (0.75 * i) / 16);
  push("riser", 0, 4, 0, 1);
  push("kick", 0, 0.2, 0, 0.8);
  for (const t of [2, 3]) push("kick", t, 0.2, 0, 0.8);
  // bar 1: the hit
  push("crash", 4, 4, 0, 1);
  push("impact", 4, 4, 0, 1);
  push("kick", 4, 0.2, 0, 1);
  for (const t of [6, 7, 8, 10, 11, 12, 14, 15]) push("kick", t, 0.2, 0, t < 8 ? 0.9 : 0.8);
  for (const t of [5, 7, 13, 15]) push("clap", t, 0.2, 0, 0.9);
  for (let s = 0; s < 32; s++) push("hatC", 4 + s * 0.5, 0.2, 0, s % 2 ? 0.5 : 0.35);
  // fanfare: the tonic triad climbing, then the dominant, then home
  const fan = [0, 2, 4, 7, 4, 7, 9, 11];
  fan.forEach((st, i) => push("lead", 4 + i * 0.5, i === 3 ? 1 : 0.45, stepToMidi(style, st + 7), 0.95));
  [4, 5, 6, 8, 7, 6].forEach((st, i) =>
    push("lead", 8 + i * 0.5, i === 3 ? 0.9 : 0.45, stepToMidi(style, st + 7), 0.9),
  );
  push("lead", 12, 4, stepToMidi(style, 14), 1);
  push("lead", 13.5, 2.4, stepToMidi(style, 11), 0.8);
  for (const t of [8, 12]) push("crash", t, 3, 0, t === 12 ? 1 : 0.7);
  push("impact", 12, 4, 0, 0.9);
  for (let s = 0; s < 8; s++) push("snare", 11 + s * 0.125, 0.15, 0, 0.4 + s * 0.08);
  events.sort((a, b) => a.t - b.t);
  return {
    id: style.id,
    kind: "sting",
    bpm: style.bpm,
    bars,
    loop: false,
    beats: total,
    seconds: (total * 60) / style.bpm,
    stems: ["mix"],
    sections: [{ kind: "outro", startBar: 0, bars }],
    chords,
    events,
  };
}

/** Final-lap cue: a riser and snare roll into a tonic power-chord hit with an octave-leap lead (2 bars, one-shot). */
export function composeCue(style: MusicStyle): Song {
  const bars = 2;
  const total = 8;
  const events: Ev[] = [];
  const push = (inst: Inst, t: number, d: number, p: number, v: number): void => {
    if (t < total) events.push({ t, d: Math.min(d, total - t), inst, p, v, stem: 0, bar: Math.floor(t / 4) });
  };
  push("riser", 0, 4, 0, 1);
  for (let i = 0; i < 16; i++) push("snare", i * 0.25, 0.2, 0, 0.2 + (0.8 * i) / 16);
  push("impact", 4, 4, 0, 1);
  push("crash", 4, 4, 0, 1);
  push("kick", 4, 0.2, 0, 1);
  const pr = foldOctave(stepToMidi(style, 0), 40);
  for (const n of [pr, pr + 7, pr + 12]) push("power", 4, 3.2, n, 1);
  push("bass", 4, 3.5, foldOctave(stepToMidi(style, 0), 28), 1);
  for (const n of voiceLead(chordNotes(style, 0, false), null, 55, 72)) push("pad", 4, 3.5, n, 0.8);
  push("lead", 4, 0.9, stepToMidi(style, 4), 0.95);
  push("lead", 5, 2.8, stepToMidi(style, 11), 1);
  push("kick", 6, 0.2, 0, 0.8);
  push("kick", 7, 0.2, 0, 0.8);
  events.sort((a, b) => a.t - b.t);
  return {
    id: style.id + "-cue",
    kind: "cue",
    bpm: style.bpm,
    bars,
    loop: false,
    beats: total,
    seconds: (total * 60) / style.bpm,
    stems: ["mix"],
    sections: [{ kind: "outro", startBar: 0, bars }],
    chords: [],
    events,
  };
}

/** Sample length of the loop at a sample rate (exact bars at the tempo, rounded to a whole sample). */
export const loopSamples = (song: Song, sr: number): number => Math.round(song.seconds * sr);
