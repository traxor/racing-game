// Rebuilds the link preview picture (index.html og:image) from the game's own models.
//   node scripts/share-card/build.mjs [out.jpg] [--draft]
// Needs Blender (BLENDER=<path>, default the macOS app) and Chrome. about 7 min on an M4 Pro, --draft 1.5 min (under 1 once the fire is simulated).
// Work files (geometry, fire simulation, renders) stay in node_modules/.cache/share-card; the simulation is reused.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const draft = args.includes("--draft");
const cache = resolve("node_modules/.cache/share-card");
const out = args.find((a) => !a.startsWith("--")) ?? (draft ? `${cache}/draft.jpg` : "public/share/card-v1.jpg");
const blender = process.env.BLENDER ?? "/Applications/Blender.app/Contents/MacOS/Blender";
if (!existsSync(blender)) {
  console.error(`Blender not found at ${blender}: set BLENDER=<path to the executable>`);
  process.exit(2);
}
const run = (cmd, a, cwd) => execFileSync(cmd, a, { cwd, stdio: ["ignore", "ignore", "inherit"] });
// Blender runs in the cache folder: its fluid solver leaves a noise file in the working directory
const py = (file, ...a) =>
  run(
    blender,
    [
      "--background",
      "--factory-startup",
      "--python-exit-code",
      "1",
      "--python",
      resolve("scripts/share-card", file),
      "--",
      ...a,
    ],
    cache,
  );
const step = (s) => console.log(`share card: ${s}`);

mkdirSync(cache, { recursive: true });
const fire = `${cache}/fire/noise/fluid_noise_0014.vdb`;
step("geometry");
run(process.execPath, ["scripts/run-ts.mjs", "scripts/share-card/export.ts", `${cache}/geo.json`]);
if (!existsSync(fire)) {
  step("fire simulation");
  py("fire.py", `${cache}/fire`, "160", "22");
}
step(draft ? "render (draft)" : "render");
py("scene.py", `${cache}/geo.json`, fire, `${cache}/render.png`, draft ? "40" : "100", draft ? "48" : "256");
step("grade and logo");
py("grade.py", `${cache}/render.exr`, `${cache}/render.png`);
execFileSync(process.execPath, ["scripts/share-card/compose.mjs", `${cache}/render.png`, out], { stdio: "inherit" });
