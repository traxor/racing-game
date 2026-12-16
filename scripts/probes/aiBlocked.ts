// WP0 of docs/PLAN-v32-bot-brains.md: how bots cope with blocked roads, stuck cars and dynamic maps.
//   node scripts/run-ts.mjs scripts/probes/aiBlocked.ts <case|all> [--json <file>] [--map <id>] [--diff <d>] [--seed <n>]
// Cases: pack, parked, parked2, parkedAcross, wall, container, tide, zones, slow, carriers; `all` runs them as child processes.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { spawn } from "node:child_process";
import { cpus, tmpdir } from "node:os";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { parkedMap, PARKED_MAPS, type ParkMode } from "./aiBlockedParked";
import { wallMap, WALL_MAPS } from "./aiBlockedWall";
import { carriersCase, slowCase, tideCase, zonesCase } from "./aiBlockedWorld";
import { containerForced, containerNatural } from "./aiBlockedContainer";
import { packRace, packLine, MENU_MAP_IDS } from "./aiBlockedPack";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const opt = (k: string): string | undefined => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const which = args[0] ?? "pack";
  if (which === "all") {
    await runAll(opt("--json"), Number(opt("-j") ?? Math.max(2, Math.min(6, Math.floor(cpus().length / 2)))));
    return;
  }
  const ctx = { wasmBinary, engine: new NullEngine() };
  const out: Record<string, unknown> = {};
  if (which === "pack") {
    const maps = opt("--map") ? opt("--map")!.split(",") : MENU_MAP_IDS;
    const runs = [];
    // --seeds 4,5,6: other grid seeds for the hard races (more races = less noise in an A/B); the easy race then is left out
    const seeds = opt("--seeds") ? opt("--seeds")!.split(",").map(Number) : [1, 2, 3];
    for (const m of maps) {
      for (const seed of seeds) {
        const p = await packRace(ctx, m, "hard", seed);
        console.log(packLine(p));
        runs.push(p);
      }
      if (opt("--seeds")) continue;
      const p = await packRace(ctx, m, "easy", 1);
      console.log(packLine(p));
      runs.push(p);
    }
    out.pack = runs;
  }
  if (which === "parked" || which === "parked2" || which === "parkedAcross") {
    const modes: ParkMode[] = which === "parked" ? ["single"] : which === "parked2" ? ["double-gapL", "double-gapR", "double-gapMid"] : ["across"];
    const maps = opt("--map") ? opt("--map")!.split(",") : PARKED_MAPS;
    const diffs = opt("--diff") ? opt("--diff")!.split(",") : ["hard", "easy"];
    const res: unknown[] = [];
    for (const m of maps) for (const df of diffs) res.push(await parkedMap(ctx, m, df as never, modes, console.log, opt("--spot") ? Number(opt("--spot")) : -1));
    out[which] = res;
  }
  if (which === "wall") {
    const maps = opt("--map") ? opt("--map")!.split(",") : WALL_MAPS;
    out.wall = [];
    for (const m of maps) (out.wall as unknown[]).push(...(await wallMap(ctx, m, console.log)));
  }
  if (which === "slow") {
    const maps = opt("--map") ? opt("--map")!.split(",") : ["skyline-loop", "pinewood-ridge"];
    const diffs = opt("--diff") ? opt("--diff")!.split(",") : ["hard", "medium"];
    out.slow = [];
    for (const m of maps) for (const df of diffs) (out.slow as unknown[]).push(...(await slowCase(ctx, m, df as never, console.log)));
  }
  if (which === "carriers") {
    out.carriers = [];
    for (const seed of [1, 2, 3]) (out.carriers as unknown[]).push(await carriersCase(ctx, seed, console.log));
  }
  if (which === "tide") {
    const maps = opt("--map") ? opt("--map")!.split(",") : ["long-haul", "thames-reach"];
    out.tide = [];
    for (const m of maps) (out.tide as unknown[]).push(...(await tideCase(ctx, m, console.log)));
  }
  if (which === "zones") {
    const maps = opt("--map") ? opt("--map")!.split(",") : ["meridian-international", "five-boroughs"];
    const diffs = opt("--diff") ? opt("--diff")!.split(",") : ["expert", "easy"];
    out.zones = [];
    for (const m of maps) for (const df of diffs) (out.zones as unknown[]).push(...(await zonesCase(ctx, m, df as never, console.log, opt("--zone"))));
  }
  if (which === "container") {
    const forced = await containerForced(ctx, console.log);
    const natural = [];
    for (const ws of [1, 2, 3, 4]) natural.push(await containerNatural(ctx, ws, "hard", console.log));
    natural.push(await containerNatural(ctx, 1, "easy", console.log));
    out.container = { forced, natural };
  }
  if (opt("--json")) writeFileSync(opt("--json")!, JSON.stringify(out, null, 1));
}

/** `all`: every case as a child process of this probe (one job per map where a case has maps), merged into one JSON. */
async function runAll(jsonFile: string | undefined, jobsN: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "aiBlocked-"));
  const jobs: { name: string; caseName: string; args: string[] }[] = [];
  for (const m of MENU_MAP_IDS) jobs.push({ name: `pack ${m}`, caseName: "pack", args: ["pack", "--map", m] });
  for (const c of ["parked", "parked2", "parkedAcross"]) for (const m of PARKED_MAPS) jobs.push({ name: `${c} ${m}`, caseName: c, args: [c, "--map", m] });
  for (const m of WALL_MAPS) jobs.push({ name: `wall ${m}`, caseName: "wall", args: ["wall", "--map", m] });
  jobs.push({ name: "container", caseName: "container", args: ["container"] });
  for (const m of ["long-haul", "thames-reach"]) jobs.push({ name: `tide ${m}`, caseName: "tide", args: ["tide", "--map", m] });
  for (const m of ["meridian-international", "five-boroughs"]) for (const df of ["expert", "easy"]) jobs.push({ name: `zones ${m} ${df}`, caseName: "zones", args: ["zones", "--map", m, "--diff", df] });
  for (const m of ["skyline-loop", "pinewood-ridge"]) jobs.push({ name: `slow ${m}`, caseName: "slow", args: ["slow", "--map", m] });
  jobs.push({ name: "carriers", caseName: "carriers", args: ["carriers"] });
  // longest first
  const weight = (j: { caseName: string }): number => ({ container: 5, tide: 8, zones: 6, pack: 4, parked: 3, parked2: 3, parkedAcross: 3, wall: 2, slow: 2, carriers: 3 })[j.caseName] ?? 1;
  jobs.sort((a, b) => weight(b) - weight(a));
  const merged: Record<string, unknown> = {};
  const timing: Record<string, number> = {};
  let next = 0;
  const t0 = Date.now();
  const runJob = (j: (typeof jobs)[number], i: number): Promise<void> =>
    new Promise((resolve) => {
      const file = join(dir, `${i}.json`);
      const t1 = Date.now();
      const child = spawn(process.execPath, ["scripts/run-ts.mjs", "scripts/probes/aiBlocked.ts", ...j.args, "--json", file], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (b) => (out += b));
      child.stderr.on("data", (b) => (out += b));
      child.on("close", () => {
        const secs = (Date.now() - t1) / 1000;
        timing[j.caseName] = (timing[j.caseName] ?? 0) + secs;
        console.log(`### ${j.name} (${secs.toFixed(0)} s)\n${out.trimEnd()}`);
        try {
          const part = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
          for (const [k, v] of Object.entries(part)) {
            if (Array.isArray(v)) merged[k] = [...((merged[k] as unknown[]) ?? []), ...v];
            else merged[k] = v;
          }
        } catch {
          console.log(`!!! ${j.name}: no result file`);
        }
        resolve();
      });
    });
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const i = next++;
      await runJob(jobs[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: jobsN }, worker));
  merged._meta = { wallClockS: (Date.now() - t0) / 1000, cpuSecondsPerCase: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, Math.round(v)])), jobs: jobsN };
  console.log("timing (summed job seconds per case):", JSON.stringify((merged._meta as { cpuSecondsPerCase: unknown }).cpuSecondsPerCase), "wall", ((Date.now() - t0) / 1000).toFixed(0), "s");
  if (jsonFile) writeFileSync(jsonFile, JSON.stringify(merged, null, 1));
}
