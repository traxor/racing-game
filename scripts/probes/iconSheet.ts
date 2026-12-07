// Contact sheet of the HUD icons at 48 px and 120 px over a game-like and a dark backdrop, screenshotted with Playwright.
//   node scripts/run-ts.mjs scripts/probes/iconSheet.ts [out.png]
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { ITEM_ICONS, MOUNT_ICONS } from "../../src/ui/hud/icons";

const OUT_DEFAULT = "/private/tmp/claude-501/s/004941735158/scratchpad/icons.png";
const PANEL = "rgba(8,12,20,0.55)";
const url = (svg: string): string => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);

function row(bg: string, label: string): string {
  const entries: [string, string][] = [
    ...Object.entries(ITEM_ICONS),
    ...Object.entries(MOUNT_ICONS).map(([k, v]) => ["mount-" + k, v] as [string, string]),
  ];
  const cells = entries
    .map(
      ([name, svg]) => `<div class="cell"><div class="n">${name}</div>
<div class="p"><img src="${url(svg)}" width="48" height="48"></div>
<div class="p big"><img src="${url(svg)}" width="120" height="120"></div></div>`,
    )
    .join("");
  return `<div class="strip" style="background:${bg}"><div class="l">${label}</div><div class="cells">${cells}</div></div>`;
}

const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:11px sans-serif;color:#ddd;background:#222}
.strip{padding:10px}.l{margin-bottom:6px}
.cells{display:flex;flex-wrap:wrap;gap:10px}
.cell{width:140px}.n{margin-bottom:3px}
.p{background:${PANEL};border-radius:8px;padding:6px;margin-bottom:6px;display:inline-block;border:1px solid rgba(255,255,255,0.1)}
.p.big{padding:10px}
</style>
${row("linear-gradient(135deg,#5d6b4f,#7e8a6c 50%,#4b5640)", "game-like backdrop")}
${row("#0b0e14", "dark backdrop")}`;

export default async function (ctx: { args: string[] }): Promise<void> {
  const out = ctx.args[0] ?? OUT_DEFAULT;
  const htmlPath = out.replace(/\.png$/, ".html");
  writeFileSync(htmlPath, html);
  // PLAYWRIGHT_DIR: a directory whose node_modules holds playwright or playwright-core (not a repo dependency).
  const req = createRequire((process.env.PLAYWRIGHT_DIR ?? process.cwd()) + "/");
  let pw;
  try {
    pw = req("playwright");
  } catch {
    pw = req("playwright-core");
  }
  const { chromium } = pw;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await page.goto("file://" + htmlPath);
  await page.waitForTimeout(300);
  await page.screenshot({ path: out, fullPage: true });
  await browser.close();
  console.log("wrote", out);
}
