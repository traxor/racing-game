// Prints the RMS envelope (20 ms) of a class's full-throttle run around its first shifts.
import { EngineModel } from "../../src/audio/engine/EngineModel";
import { ENGINE_PROFILES, engineProfileFor } from "../../src/audio/engine/profiles";
import { TestDrive } from "../../src/audio/engine/testDrive";
export default async function (ctx: { args: string[] }): Promise<void> {
  const prof = engineProfileFor(ctx.args[0] ?? "striker");
  void ENGINE_PROFILES;
  const SR = 48000;
  const d = new TestDrive(prof);
  const m = new EngineModel(prof, SR, 3);
  const out: number[] = [];
  let cutSeen = false;
  const row: string[] = [];
  for (let f = 0; f < 60 * 7; f++) {
    const t = f / 60;
    const fr = d.step(1 / 60, t > 0.3 ? 1 : 0);
    m.setParams({ rpm: fr.rpm, load: fr.load, throttle: fr.throttle, ignitionCut: fr.shifting && fr.shiftDir > 0 });
    const b = new Float32Array(800);
    m.render(b, 0, 800);
    let s = 0;
    for (const v of b) s += v * v;
    out.push(10 * Math.log10(s / 800 + 1e-12));
    if (fr.shifting) cutSeen = true;
    row.push(`${t.toFixed(2)} g${fr.gear} ${Math.round(fr.rpm)} ${fr.shifting ? "CUT" : "   "} ${out[out.length - 1]!.toFixed(1)}`);
  }
  void cutSeen;
  console.log(row.filter((_, i) => i % 3 === 0 || row[i]!.includes("CUT")).slice(0, 70).join("\n"));
}
