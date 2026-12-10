// Frame sanity (pure): is a downsampled copy of the final image the white / yellowish wash of a broken renderer?
// Only that wash is "broken": dark frames (night, loading black, tunnels) are legitimate and never flagged.
// The sample includes the HUD and anything that stays black under a blown-out exposure (car tyres, black walls), so
// besides the classic "bright and uniform" test a frame also counts as washed when the large majority of its pixels sit
// in one saturated white band.
export interface FrameSanity {
  broken: boolean;
  /** Mean luminance 0..1 and its standard deviation. */
  mean: number;
  stddev: number;
  /** Share of pixels with luminance above WASH_LUMA (0..1). */
  washShare: number;
}

export const SANITY_MEAN_MIN = 0.6;
export const SANITY_STDDEV_MAX = 0.03;
/** A pixel is "washed" above this luminance; broken when WASH_SHARE of the pixels are and they barely differ. */
export const WASH_LUMA = 0.9;
export const WASH_SHARE = 0.8;
export const WASH_STDDEV_MAX = 0.05;

/** @param rgba RGBA bytes, width * height * 4 */
export function classifyFrame(rgba: ArrayLike<number>, width: number, height: number): FrameSanity {
  const n = width * height;
  if (n <= 0 || rgba.length < n * 4) return { broken: false, mean: 0, stddev: 0, washShare: 0 };
  let sum = 0;
  let sum2 = 0;
  let washed = 0;
  let wSum = 0;
  let wSum2 = 0;
  let identical = true;
  const r0 = rgba[0]!;
  const g0 = rgba[1]!;
  const b0 = rgba[2]!;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4]!;
    const g = rgba[i * 4 + 1]!;
    const b = rgba[i * 4 + 2]!;
    if (r !== r0 || g !== g0 || b !== b0) identical = false;
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    sum += l;
    sum2 += l * l;
    if (l > WASH_LUMA) {
      washed++;
      wSum += l;
      wSum2 += l * l;
    }
  }
  const mean = sum / n;
  const stddev = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  const washShare = washed / n;
  const wMean = washed > 0 ? wSum / washed : 0;
  const washSd = washed > 0 ? Math.sqrt(Math.max(0, wSum2 / washed - wMean * wMean)) : 1;
  // identical pixels only count when bright: a black frame is a legitimate loading / night frame
  const broken =
    (mean > SANITY_MEAN_MIN && stddev < SANITY_STDDEV_MAX) ||
    (identical && mean > 0.25) ||
    (washShare >= WASH_SHARE && washSd < WASH_STDDEV_MAX);
  return { broken, mean, stddev, washShare };
}

/**
 * Box-downsamples a full-size RGBA (or BGRA when `bgra`) image to outW x outH RGBA by averaging a few samples per cell.
 * A full-resolution read-back (a phone's 2400 x 1080) never needs a per-pixel pass: each cell takes a 4 x 4 grid of samples.
 */
export function downsampleRgba(
  src: ArrayLike<number>,
  w: number,
  h: number,
  outW: number,
  outH: number,
  bgra = false,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(outW * outH * 4);
  const N = 4;
  const ri = bgra ? 2 : 0;
  const bi = bgra ? 0 : 2;
  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < N; sy++) {
        const y = Math.min(h - 1, Math.floor(((oy + (sy + 0.5) / N) * h) / outH));
        for (let sx = 0; sx < N; sx++) {
          const x = Math.min(w - 1, Math.floor(((ox + (sx + 0.5) / N) * w) / outW));
          const i = (y * w + x) * 4;
          r += src[i + ri]!;
          g += src[i + 1]!;
          b += src[i + bi]!;
        }
      }
      const o = (oy * outW + ox) * 4;
      out[o] = r / (N * N);
      out[o + 1] = g / (N * N);
      out[o + 2] = b / (N * N);
      out[o + 3] = 255;
    }
  }
  return out;
}
