// Drives the real MusicPlayer in headless Chromium (Playwright): prepare / play / intensity / final lap / sting / abort,
// measured through an AnalyserNode. node scripts/run-ts.mjs scripts/probes/musicPlayerProbe.ts
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { build } from "vite";

const PW = [process.env.PLAYWRIGHT_DIR].filter((x): x is string => !!x);

export default async function (): Promise<void> {
  const dir = PW.find((d) => existsSync(d + "/playwright") || existsSync(d + "/playwright-core"));
  if (!dir) throw new Error("playwright not found; set PLAYWRIGHT_DIR");
  const { chromium } = createRequire(dir + "/")(existsSync(dir + "/playwright") ? "playwright" : "playwright-core");
  const built = await build({ configFile: false, logLevel: "silent", build: { write: false, minify: false, lib: { entry: "scripts/probes/musicPlayerEntry.ts", formats: ["iife"], name: "PlayerBundle", fileName: "p" } } });
  const code = ((Array.isArray(built) ? built : [built])[0] as { output: { code?: string }[] }).output[0]!.code!;
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage();
  page.on("pageerror", (e: Error) => console.log("PAGE ERROR", e.message));
  page.on("console", (m: { text: () => string }) => console.log("console:", m.text()));
  await page.setContent("<html><body></body></html>");
  await page.addScriptTag({ content: code });
  const log = (await page.evaluate(() => (window as unknown as { __run: () => Promise<string[]> }).__run())) as string[];
  for (const l of log) console.log(l);
  await browser.close();
}
