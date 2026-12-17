/* global document */
// Share card, step 5: the graded render + the Lane War logo (the game's own fonts) -> public/share/card-v<n>.jpg.
//   node scripts/share-card/compose.mjs <render.png> <out.jpg>
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright-core";
import sharp from "sharp";

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error("usage: node scripts/share-card/compose.mjs <render.png> <out.jpg>");
  process.exit(2);
}
const W = 1200;
const H = 630;
const MAX_BYTES = 300 * 1024; // WhatsApp drops bigger previews
// the last bit of grade, on the render only (the logo keeps its colours)
const graded = await sharp(src).linear(1.1, -11).modulate({ saturation: 1.14 }).png().toBuffer();
const uri = (file, type) => `data:${type};base64,${readFileSync(resolve(file)).toString("base64")}`;
const font = (f) => uri(`public/assets/fonts/${f}`, "font/woff2");
const html = `<!doctype html><style>
@font-face { font-family: Stencil; src: url(${font("saira-stencil-one-400-latin.woff2")}); }
@font-face { font-family: Condensed; font-weight: 700; src: url(${font("saira-condensed-700-latin.woff2")}); }
* { margin: 0; box-sizing: border-box; }
body { width: ${W}px; height: ${H}px; overflow: hidden; background: url(data:image/png;base64,${graded.toString("base64")}) center / cover; }
.shade { position: absolute; inset: 0; background: radial-gradient(ellipse 420px 250px at 744px 130px, rgba(4, 7, 14, .62), transparent 72%); }
.logo { position: absolute; left: 744px; top: 34px; transform: translateX(-50%); text-align: center; white-space: nowrap; }
h1 { font: 400 132px/.86 Stencil; text-transform: uppercase; letter-spacing: .02em; }
h1 span { display: block; }
.a { color: #eef3fb; text-shadow: 0 4px 0 rgba(0, 0, 0, .55), 0 0 34px rgba(0, 0, 0, .55); }
.b { background: linear-gradient(95deg, #ff5a2b, #ffb224); -webkit-background-clip: text; background-clip: text; color: transparent; filter: drop-shadow(0 4px 0 rgba(0, 0, 0, .55)) drop-shadow(0 0 22px rgba(255, 90, 43, .5)); }
p { margin-top: 14px; font: 700 29px/1 Condensed; letter-spacing: .3em; margin-right: -.3em; text-transform: uppercase; color: #ffb224; text-shadow: 0 2px 0 rgba(0, 0, 0, .7), 0 0 14px rgba(0, 0, 0, .8); }
</style><body><div class="shade"></div><div class="logo"><h1><span class="a">Lane</span><span class="b">War</span></h1><p>Hostile Overtake</p></div>`;

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot();
  mkdirSync(dirname(resolve(out)), { recursive: true });
  let quality = 90;
  for (; quality >= 60; quality -= 3) {
    await sharp(png)
      .resize(W, H, { kernel: "lanczos3" })
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toFile(out);
    if (statSync(out).size <= MAX_BYTES) break;
  }
  console.log(`${out}: ${W}x${H}, ${(statSync(out).size / 1024).toFixed(0)} KB, quality ${quality}`);
} finally {
  await browser.close();
}
