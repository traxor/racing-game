// Finds the sun in an equirectangular Radiance .hdr: the luminance-weighted centroid of the pixels
// within 3% of the peak luminance (works on the peak-clamped files too: the clamped disc is a flat
// plateau). Prints longitude (degrees from the image centre, + to the right) and latitude (elevation).
// Environment.ts HDR_SUNS holds these numbers. Usage: node scripts/hdr-sun.mjs file.hdr...
import { readFileSync } from "node:fs";
import { decode } from "./clamp-hdr.mjs";

export function findSun(file) {
  const { w, h, px } = decode(readFileSync(file));
  const lum = new Float32Array(w * h);
  let peak = 0;
  for (let i = 0; i < w * h; i++) {
    const e = px[i * 4 + 3];
    if (e === 0) continue;
    const f = Math.pow(2, e - 136);
    lum[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) * f;
    peak = Math.max(peak, lum[i]);
  }
  // weight by cos(lat) is not needed for a compact disc; do the centroid on the unit sphere
  let sx = 0,
    sy = 0,
    sz = 0,
    sw = 0,
    n = 0;
  for (let y = 0; y < h; y++) {
    const lat = (0.5 - (y + 0.5) / h) * Math.PI;
    for (let x = 0; x < w; x++) {
      const l = lum[y * w + x];
      if (l < peak * 0.97) continue;
      const lon = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
      sx += l * Math.cos(lat) * Math.sin(lon);
      sy += l * Math.sin(lat);
      sz += l * Math.cos(lat) * Math.cos(lon);
      sw += l;
      n++;
    }
  }
  const lon = (Math.atan2(sx, sz) * 180) / Math.PI;
  const lat = (Math.atan2(sy, Math.hypot(sx, sz)) * 180) / Math.PI;
  return { lon, lat, peak, pixels: n, weight: sw };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  for (const f of process.argv.slice(2)) {
    const r = findSun(f);
    console.log(`${f}: lon ${r.lon.toFixed(2)} lat ${r.lat.toFixed(2)} (peak ${r.peak.toFixed(1)}, ${r.pixels} px)`);
  }
}
