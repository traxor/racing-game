// v32 WP6 measurement: do bots in a pack stand on a lethal crossing (queued behind a stopped car) and get wrecked there?
//   node scripts/run-ts.mjs scripts/probes/aiCrossQueue.ts [mapId ...]
// 8 hard bots, grid seeds 1-3, up to 240 s: seconds a bot stands (< 10 km/h) within the crossing zone, and wrecks there.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { DT, SAMPLE_TICKS, SAMPLE_DT, arcOf, botRecoveryState, makeSession, packSpec, posOf } from "./aiBlockedLib";

const ZONE_M = 10; // m either side of the crossing's lap distance
const NEAR_M = 30;

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const ctx = { wasmBinary, engine: new NullEngine() };
  const maps = args.filter((a) => a !== "-v").length ? args.filter((a) => a !== "-v") : ["iron-gorge", "five-boroughs", "meridian-international", "long-haul"];
  for (const map of maps) {
    for (const seed of [1, 2, 3]) {
      const racers = packSpec("hard");
      const s = await makeSession(ctx, map, { racers, gridSeed: seed });
      const d = s.debug;
      d.reset({ laps: Math.min(s.laps, 3) });
      const L = s.track.length;
      const wh = s.worldHazards as unknown as { events: { kind: string; lethal: boolean; crossings: { distance: number }[] }[] } | null;
      const xs = (wh?.events ?? []).filter((e) => e.lethal).flatMap((e) => e.crossings.map((c) => c.distance));
      const N = racers.length;
      let standOn = 0;
      let standNear = 0;
      let wrecksOn = 0;
      let wrecks = 0;
      let passes = 0;
      const prevW = new Uint8Array(N);
      const prevIn = new Uint8Array(N);
      let sn = d.snapshot();
      const t0 = sn.tick;
      while (true) {
        sn = d.advance(SAMPLE_TICKS * DT);
        const t = (sn.tick - t0) * DT;
        for (let i = 0; i < N; i++) {
          const r = sn.racers[i]!;
          if (r.finished) continue;
          const a = arcOf(s.track, posOf(r)).arc;
          let dMin = Infinity;
          for (const x of xs) {
            let dd = Math.abs(a - x) % L;
            if (dd > L / 2) dd = L - dd;
            if (dd < dMin) dMin = dd;
          }
          const on = dMin < ZONE_M;
          if (on && !prevIn[i]) passes++;
          prevIn[i] = on ? 1 : 0;
          if (r.wrecked && !prevW[i]) {
            wrecks++;
            if (on) wrecksOn++;
          }
          prevW[i] = r.wrecked ? 1 : 0;
          if (r.wrecked || t < 3) continue;
          if (r.speedKmh < 10) {
            if (on) {
              standOn += SAMPLE_DT;
              if (args.includes("-v") && Math.round(t * 10) % 10 === 0) console.log(`  t ${t.toFixed(0)} bot ${i} arc ${a.toFixed(0)} lat ${arcOf(s.track, posOf(r)).lateral.toFixed(1)} ${r.speedKmh.toFixed(0)} km/h rec ${botRecoveryState(s, i)} tac ${r.ai?.state} hp ${r.health?.toFixed?.(0)}`);
            }
            else if (dMin < NEAR_M) standNear += SAMPLE_DT;
          }
        }
        if (sn.racers.every((r) => r.finished) || t >= 240) break;
      }
      console.log(`${map.padEnd(24)} seed ${seed}: crossings ${xs.length} passes ${passes} standing on a crossing ${standOn.toFixed(1)} s, within ${NEAR_M} m ${standNear.toFixed(1)} s, wrecks on a crossing ${wrecksOn} of ${wrecks}`);
      s.dispose();
    }
  }
}
