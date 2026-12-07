// Browser-side entry for scripts/probes/musicWav.ts: bundled by Vite and injected into headless Chromium, where the
// real OfflineAudioContext renderer runs. Exposes window.__music.render(id) -> stems as base64 int16 (x0.5) per channel.
import { composeCue, composeSong, composeSting } from "../../src/audio/music/composer";
import { renderSong } from "../../src/audio/music/render";
import { MUSIC_SAMPLE_RATE, STING_STYLE, STYLES } from "../../src/audio/music/styles";
import type { TrackId } from "../../src/audio/music/styles";

function b64(f: Float32Array): string {
  const i16 = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) i16[i] = Math.max(-32767, Math.min(32767, Math.round(f[i]! * 0.5 * 32767)));
  const u8 = new Uint8Array(i16.buffer);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function render(id: string, sr?: number, only?: string[]): Promise<unknown> {
  const rate = sr ?? MUSIC_SAMPLE_RATE;
  let song;
  let style;
  if (id === "results") {
    style = STING_STYLE;
    song = composeSting(style);
  } else if (id.endsWith("-cue")) {
    style = STYLES[id.slice(0, -4) as TrackId];
    song = composeCue(style);
  } else {
    style = STYLES[id as TrackId];
    song = composeSong(style);
  }
  if (only) song = { ...song, events: song.events.filter((e) => only.includes(e.inst)) };
  const r = await renderSong(song, style, { sr: rate, yieldToMain: false });
  const peaks = r.stems.map((ch) => Math.max(...ch.map((c) => c.reduce((m, x) => Math.max(m, Math.abs(x)), 0))));
  return {
    id,
    sr: r.sr,
    length: r.length,
    ms: r.renderMs,
    buildMs: r.buildMs,
    audioMs: r.audioMs,
    bpm: song.bpm,
    bars: song.bars,
    seconds: song.seconds,
    loop: song.loop,
    stemNames: r.stemNames,
    peaks,
    sections: song.sections,
    stems: r.stems.map((ch) => ch.map(b64)),
  };
}
(window as unknown as { __music: unknown }).__music = { render };
