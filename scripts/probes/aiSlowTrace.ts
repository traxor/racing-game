// Traces the `slow` case at one start arc: node scripts/run-ts.mjs scripts/probes/aiSlowTrace.ts <map> <difficulty> <k 0..11> [seconds]
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { DT, ai, arcOf, f, lineOffsetFn, makeSession, placeRacer, posOf, wrapHalf } from "./aiBlockedLib";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "skyline-loop", diff = "hard", ks = "0", secs = "20"] = args;
  const ctx = { wasmBinary, engine: new NullEngine() };
  const s = await makeSession(ctx, map, { racers: [ai("bot", diff as never), { name: "slow", control: "autopilot", carClass: "striker", autopilotSpeedKmh: 60 }] });
  const L = s.track.length;
  const lineOff = await lineOffsetFn(s.track);
  const k = Number(ks);
  const d = s.debug;
  d.reset({ laps: 3 });
  (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
  const a0 = (k + 0.5) * (L / 12);
  placeRacer(s, 1, a0 + 60, lineOff(a0 + 60), 60 / 3.6);
  placeRacer(s, 0, a0, lineOff(a0), 20);
  const n = Math.round(Number(secs) / DT);
  for (let i = 0; i < n; i++) {
    const sn = d.advance(DT);
    if (i % 30 !== 0) continue;
    const A = arcOf(s.track, posOf(sn.racers[0]!));
    const B = arcOf(s.track, posOf(sn.racers[1]!));
    const hw = s.track.halfWidthAt(A.index);
    const st = (s.botOf(0) as any).tactics;
    console.log(`t${f(i * DT)} arc ${f(A.arc, 0)} gap ${f(wrapHalf(B.arc - A.arc, L))} v ${f(sn.racers[0]!.speedKmh, 0)}/${f(sn.racers[1]!.speedKmh, 0)} lat ${f(A.lateral)}/${f(B.lateral)} hw ${f(hw)} line ${f(lineOff(A.arc))} mode ${st.name} followT ${f(st.followT)} pat ${f(st.followPatienceS)} corr ${st.corrActive} T ${f(st.T)} Tc ${f(st.Tc)} lo ${f(st.bounds.lo)} hi ${f(st.bounds.hi)} side ${st.side}`);
  }
  s.dispose();
}
