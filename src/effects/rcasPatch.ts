// rcasPatch: makes Babylon's FSR1 sharpen (RCAS) shader NaN-safe. Pure string maths, DOM- and Babylon-free.
//
// Babylon's RCAS computes the lobe limits with exact divisions where AMD's original used approximate reciprocals that
// stay finite:
//   hitMin = min(mn4, e) * (1 / (4 * mx4))          mx4 = 0 (a black neighbourhood in a channel): 0 * Inf = NaN
//   hitMax = (1 - max(mx4, e)) * (1 / (4 * mn4 - 4))  mn4 = 1 (a channel at exactly 1.0): 0 * Inf = NaN
// and min()/max() with a NaN operand are implementation-defined in WGSL (and GLSL): Apple GPUs drop the NaN, others
// pass it on, and one NaN in the sharpen output spreads through FXAA / sharpen into the frame. Our FSR stages also run
// on half-float HDR (PostProcessing.ts), where mn4 > 1 makes the second denominator positive.
// The patch clamps both denominators away from zero on their own side: 4*mx4 >= 1e-4 and 4*mn4 - 4 <= -1e-4. In
// HDR-bright neighbourhoods (mn4 > 1) the clamped hitMax becomes a large positive number, so the lobe is 0 there:
// no sharpening of highlights, which is what RCAS (written for 0..1 input) should do with them anyway.

const CHANNELS = ["R", "G", "B"] as const;

export interface RcasPatchResult {
  source: string;
  /** Denominators replaced (6 when the shader is the one this was written against). */
  replaced: number;
}

/** Patches the RCAS source (`wgsl`: Babylon's ShadersWGSL version, else the GLSL one). */
export function patchRcasSource(src: string, wgsl: boolean): RcasPatchResult {
  const four = wgsl ? "f32(4.0)" : "4.0";
  let out = src;
  let replaced = 0;
  const swap = (from: string, to: string): void => {
    const parts = out.split(from);
    replaced += parts.length - 1;
    out = parts.join(to);
  };
  for (const c of CHANNELS) {
    swap(`(1.0/(${four}*mx4${c}))`, `(1.0/max(${four}*mx4${c},1e-4))`);
    swap(`(1.0/(${four}*mn4${c}+peakC.y))`, `(1.0/min(${four}*mn4${c}+peakC.y,-1e-4))`);
  }
  return { source: out, replaced };
}

/** Number of denominators a full patch replaces. */
export const RCAS_PATCH_COUNT = 6;
