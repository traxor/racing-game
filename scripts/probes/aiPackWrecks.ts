// Pack race wreck / flip count (docs/PLAN-v22-weapons-punch.md): 8 AI bots, 3 laps, items on.
//   node scripts/run-ts.mjs scripts/probes/aiPackWrecks.ts <map> [seed] [laps]
// Prints one line: wrecks, flips (a car's up.y below 0.3 after a hit), weapon hits, race time.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "pinewood-ridge", seed = "4242", lapsArg = "3"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: packSpecs(),
    gridSeed: Number(seed),
  });
  const d = s.debug;
  d.reset({ laps: Number(lapsArg) });
  const N = s.racers.length;
  const prevW = new Array<boolean>(N).fill(false);
  const flipped = new Array<boolean>(N).fill(false);
  let wrecks = 0;
  let flips = 0;
  let snap = d.snapshot();
  while (snap.phase !== "finished" && snap.raceTime < 420 && !snap.racers.every((r) => r.finished)) {
    snap = d.advance(0.05);
    // TRACE_SLOW=1: once a second, every racer below 20 km/h (state, position, health, up)
    if (process.env.TRACE_SLOW && Math.abs(snap.raceTime - Math.round(snap.raceTime)) < 0.026) {
      const slow = snap.racers
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => !r.finished && r.speedKmh < 20)
        .map(({ r, i }) => `${i}:${r.ai?.state ?? "?"} (${r.pos[0].toFixed(0)},${r.pos[2].toFixed(0)}) h${r.health.toFixed(0)} up${r.upY.toFixed(1)}${r.wrecked ? " W" : ""}`);
      if (slow.length) console.log(`t ${snap.raceTime.toFixed(0)} ${slow.join(" | ")}`);
    }
    snap.racers.forEach((r, i) => {
      if (r.wrecked && !prevW[i]) { wrecks++; if (process.env.WRECKLOG) console.log("wreck", i, snap.raceTime.toFixed(1), "piece", s.botOf(i)?.routePiece, "v", r.speedKmh.toFixed(0), "hp", r.health.toFixed(0), r.pos[0].toFixed(0), r.pos[2].toFixed(0)); }
      prevW[i] = r.wrecked;
      const down = !r.wrecked && r.upY < 0.3;
      if (down && !flipped[i]) flips++;
      flipped[i] = down;
    });
  }
  const hits = snap.racers.reduce((a, r) => a + r.hitCount, 0);
  // HP dealt per weapon, all racers (PROBE_WEAPONS=1)
  if (process.env.PROBE_WEAPONS) {
    const ledger = (s as unknown as { ledger: { stats(i: number): { byWeapon: Record<string, number>; taken: number } } }).ledger;
    const by: Record<string, number> = {};
    let taken = 0;
    for (let i = 0; i < N; i++) {
      const st = ledger.stats(i);
      taken += st.taken;
      for (const [k, v] of Object.entries(st.byWeapon)) by[k] = (by[k] ?? 0) + v;
    }
    const parts = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(0)}`);
    console.log(`${map} seed ${seed} dealt: ${parts.join(", ")}; taken (all causes) ${taken.toFixed(0)}`);
  }
  const finished = snap.racers.filter((r) => r.finished).length;
  console.log(
    `${map} seed ${seed}: wrecks ${wrecks}, flips ${flips}, hits ${hits}, finished ${finished}/${N}, time ${snap.raceTime.toFixed(0)} s`,
  );
  s.dispose();
}
