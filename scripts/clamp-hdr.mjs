// Clamps the peak radiance of Radiance .hdr (RGBE) files in place. The sun disc in sky HDRs reaches
// tens of thousands, which overflows half-float cubemaps and turns the prefiltered IBL mips into NaN
// on WebGPU (all PBR lighting then renders black). The sun is a real light in the game, so the
// probe does not need its full radiance. Usage: node scripts/clamp-hdr.mjs [maxRadiance=16] file.hdr...
// Also importable: `import { clampHdrFile, DEFAULT_MAX_RADIANCE } from "./clamp-hdr.mjs"` (used by fetch-assets.mjs).
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const DEFAULT_MAX_RADIANCE = 16;

export function decode(buf) {
  let p = 0;
  const line = () => {
    let s = "";
    while (buf[p] !== 10) s += String.fromCharCode(buf[p++]);
    p++;
    return s;
  };
  const header = [];
  let l;
  while ((l = line()) !== "") header.push(l);
  const res = line();
  const m = /-Y (\d+) \+X (\d+)/.exec(res);
  if (!m) throw new Error("unsupported resolution line: " + res);
  const h = Number(m[1]);
  const w = Number(m[2]);
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    if (buf[p] !== 2 || buf[p + 1] !== 2 || ((buf[p + 2] << 8) | buf[p + 3]) !== w)
      throw new Error("only new-style RLE supported");
    p += 4;
    for (let c = 0; c < 4; c++) {
      let x = 0;
      while (x < w) {
        let n = buf[p++];
        if (n > 128) {
          n -= 128;
          const v = buf[p++];
          while (n--) px[(y * w + x++) * 4 + c] = v;
        } else {
          while (n--) px[(y * w + x++) * 4 + c] = buf[p++];
        }
      }
    }
  }
  return { header, res, w, h, px };
}

function encode({ header, res, w, h, px }) {
  const out = [Buffer.from(header.join("\n") + "\n\n" + res + "\n", "latin1")];
  for (let y = 0; y < h; y++) {
    const row = [Buffer.from([2, 2, w >> 8, w & 255])];
    for (let c = 0; c < 4; c++) {
      const ch = new Uint8Array(w);
      for (let x = 0; x < w; x++) ch[x] = px[(y * w + x) * 4 + c];
      let x = 0;
      const bytes = [];
      while (x < w) {
        let run = 1;
        while (x + run < w && run < 127 && ch[x + run] === ch[x]) run++;
        if (run >= 3) {
          bytes.push(128 + run, ch[x]);
          x += run;
        } else {
          let n = 0;
          while (x + n < w && n < 128 && !(x + n + 2 < w && ch[x + n] === ch[x + n + 1] && ch[x + n] === ch[x + n + 2]))
            n++;
          if (n === 0) n = 1;
          bytes.push(n, ...ch.subarray(x, x + n));
          x += n;
        }
      }
      row.push(Buffer.from(bytes));
    }
    out.push(...row);
  }
  return Buffer.concat(out);
}

/** Clamps one file in place; returns { peak, clamped }. */
export function clampHdrFile(file, max = DEFAULT_MAX_RADIANCE) {
  const img = decode(readFileSync(file));
  const { px } = img;
  let peak = 0;
  let clamped = 0;
  for (let i = 0; i < px.length; i += 4) {
    const e = px[i + 3];
    if (e === 0) continue;
    const f = Math.pow(2, e - 136); // value = mantissa(0..255) * 2^(e-136)
    const r = Math.max(px[i], px[i + 1], px[i + 2]) * f;
    peak = Math.max(peak, r);
    if (r > max) {
      const s = max / r;
      const vals = [px[i], px[i + 1], px[i + 2]].map((v) => v * f * s);
      const mx = Math.max(...vals);
      const exp = Math.floor(Math.log2(mx)) + 1;
      const k = 256 / Math.pow(2, exp);
      px[i] = Math.min(255, Math.round(vals[0] * k));
      px[i + 1] = Math.min(255, Math.round(vals[1] * k));
      px[i + 2] = Math.min(255, Math.round(vals[2] * k));
      px[i + 3] = exp + 128;
      clamped++;
    }
  }
  writeFileSync(file, encode(img));
  console.log(`${file}: peak ${peak.toFixed(0)} -> max ${max}, ${clamped} px clamped`);
  return { peak, clamped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let max = DEFAULT_MAX_RADIANCE;
  if (args.length && /^[\d.]+$/.test(args[0])) max = Number(args.shift());
  if (!args.length) {
    console.error("usage: node scripts/clamp-hdr.mjs [maxRadiance] file.hdr...");
    process.exit(1);
  }
  for (const file of args) clampHdrFile(file, max);
}
