// Prints a track's score as text (chords per bar, bass / lead / arp note names per bar) to eyeball the composition.
//   node scripts/run-ts.mjs scripts/probes/musicScore.ts <trackId> [fromBar] [bars]
import { composeSong } from "../../src/audio/music/composer";
import { STYLES } from "../../src/audio/music/styles";
import type { TrackId } from "../../src/audio/music/styles";

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const nm = (m: number): string => NAMES[((m % 12) + 12) % 12]! + (Math.floor(m / 12) - 1);

export default async function (ctx: { args: string[] }): Promise<void> {
  const id = (ctx.args[0] ?? "test-oval") as TrackId;
  const from = Number(ctx.args[1] ?? 0);
  const n = Number(ctx.args[2] ?? 8);
  const style = STYLES[id];
  const song = composeSong(style);
  console.log(`${id}: ${song.bpm} bpm, ${song.bars} bars, sections ${song.sections.map((s) => `${s.kind}@${s.startBar}x${s.bars}`).join(" ")}`);
  for (let b = from; b < Math.min(song.bars, from + n); b++) {
    const sec = song.sections.find((s) => b >= s.startBar && b < s.startBar + s.bars)!;
    const chord = song.chords.find((c) => b >= c.startBar && b < c.startBar + c.bars)!;
    const list = (inst: string): string =>
      song.events.filter((e) => e.bar === b && e.inst === inst && e.stem !== undefined).map((e) => `${nm(e.p)}${e.chrom ? "*" : ""}@${((e.t % 4) * 4).toFixed(0)}`).join(" ");
    console.log(`bar ${String(b).padStart(2)} [${sec.kind}] chord ${chord.notes.map(nm).join("-")}`);
    for (const inst of ["bass", "arp", "lead", "power"]) {
      const l = list(inst);
      if (l) console.log(`   ${inst.padEnd(5)} ${l}`);
    }
    const drums = (inst: string): string => song.events.filter((e) => e.bar === b && e.inst === inst).map((e) => ((e.t % 4) * 4).toFixed(0)).join(",");
    console.log(`   kick ${drums("kick")} | snare ${drums("snare")} | tom ${drums("tom")}`);
  }
}
