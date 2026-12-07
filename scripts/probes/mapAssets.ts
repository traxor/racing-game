// Prints each map's prefetch manifest (src/assets/mapAssets.ts) and checks every file exists under public/.
//   node scripts/run-ts.mjs scripts/probes/mapAssets.ts
import { existsSync, statSync } from "node:fs";
import { GRAPHICS_PRESETS } from "../../src/app/GraphicsConfig";
import { checkMapAssets, commonAssets, mapAssets, prefetchMode } from "../../src/assets/mapAssets";
import { ALL_MAPS } from "../../src/maps";

export default async function (): Promise<void> {
  const g = GRAPHICS_PRESETS.high;
  let bad = 0;
  const all = new Set<string>();
  const size = (u: string): number => {
    const f = `public${u}`;
    if (!existsSync(f)) {
      bad++;
      console.log(`  MISSING ${u}`);
      return 0;
    }
    return statSync(f).size;
  };
  for (const map of ALL_MAPS) {
    const list = mapAssets(map, g);
    let total = 0;
    for (const u of list) {
      total += size(u);
      all.add(u);
    }
    const buf = list.filter((u) => prefetchMode(u) === "buffer");
    const bufBytes = buf.reduce((n, u) => n + (existsSync(`public${u}`) ? statSync(`public${u}`).size : 0), 0);
    console.log(`${map.id}: ${list.length} files, ${(total / 1048576).toFixed(1)} MB (${buf.length} kept as bytes = ${(bufBytes / 1048576).toFixed(1)} MB)`);
    for (const u of list) console.log(`  [${prefetchMode(u)}] ${u}`);
  }
  for (const u of commonAssets()) size(u);
  const sum = [...all].reduce((n, u) => n + (existsSync(`public${u}`) ? statSync(`public${u}`).size : 0), 0);
  console.log(`all maps: ${all.size} distinct files, ${(sum / 1048576).toFixed(1)} MB`);
  const problems = checkMapAssets(ALL_MAPS, g);
  for (const p of problems) console.log(`PROBLEM ${p}`);
  if (bad || problems.length) process.exitCode = 1;
  else console.log("ok");
}
