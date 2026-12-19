// node scripts/slice-avatars.mjs <grid.png> <outDir> <cols> <rows>: one 192 px round webp per avatar (p01, p02, ... row by row).
// Slices a grid of round avatars on a flat background into one round, transparent image per avatar.
import sharp from "sharp";
const [src, outDir, cols, rows] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5]];
const img = sharp(src).removeAlpha();
const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height, C = info.channels;
const px = (x, y) => { const o = (y * W + x) * C; return [data[o], data[o + 1], data[o + 2]]; };
const bg = px(3, 3);
const isFg = (x, y) => { const p = px(x, y); return Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]) > 60; };
const colFg = new Array(W).fill(0), rowFg = new Array(H).fill(0);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (isFg(x, y)) { colFg[x]++; rowFg[y]++; }
const bands = (prof, n, len) => {
  const thr = Math.max(...prof) * 0.08;
  const out = []; let s = -1;
  for (let i = 0; i <= len; i++) { const on = i < len && prof[i] > thr; if (on && s < 0) s = i; if (!on && s >= 0) { if (i - s > 40) out.push([s, i - 1]); s = -1; } }
  if (out.length !== n) throw new Error(`found ${out.length} bands, want ${n}: ${JSON.stringify(out)}`);
  return out;
};
const xs = bands(colFg, cols, W), ys = bands(rowFg, rows, H);
console.log("cols", JSON.stringify(xs), "rows", JSON.stringify(ys));
const SIZE = 192;
let k = 0;
for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
  k++;
  const cx = (xs[c][0] + xs[c][1]) / 2, cy = (ys[r][0] + ys[r][1]) / 2;
  const rad = Math.min(xs[c][1] - xs[c][0], ys[r][1] - ys[r][0]) / 2 - 3; // just inside the rim
  const left = Math.round(cx - rad), top = Math.round(cy - rad), side = Math.round(2 * rad);
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"><circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${SIZE / 2 - 0.5}" fill="#fff"/></svg>`);
  const id = `p${String(k).padStart(2, "0")}`;
  await sharp(src).extract({ left, top, width: side, height: side }).resize(SIZE, SIZE, { kernel: "lanczos3" })
    .composite([{ input: mask, blend: "dest-in" }]).webp({ quality: 86, alphaQuality: 90 }).toFile(`${outDir}/${id}.webp`);
}
console.log("wrote", k);
