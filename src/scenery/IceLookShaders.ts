// IceLookShaders: the fragment code of TrackShadingPlugin's ice looks (docs/PLAN-v8-snow.md WP2), as GLSL + WGSL strings.
//  - the ice LANE (road mode, TRACK_ICE): the road ribbon over the lane's ice range turns into dark clear ice. The fragment
//    works out whether it is on the lane from its world xz against a chain of segments (trackIce uniform array, see
//    src/track/iceLane.ts), so the look adds no varyings (WebGPU allows only 16 and PBR + CSM + SSAO sit near that).
//    Look: dark ice with a depth tint, crack lines, frozen bubbles, polish streaks along the driving direction (low
//    roughness there), thin drifted snow at the lane edges. No lane lines (TrackBuilder leaves them out over the ice).
//  - the lake SHEET (TRACK_SHEET): wind-packed snow with scoured blue-grey ice patches, world-xz noise only.
// Shared globals: tIce (0..1 lane coverage) and tIceR (target roughness) feed the roughness override.
import { MAX_ICE_SEGMENTS } from "../track/iceLane";

export const ICE_DEFS_GLSL = `
#if defined(TRACK_ICE) || defined(TRACK_SHEET)
float tIce = 0.0;
float tIceR = 0.5;
#endif
`;
export const ICE_DEFS_WGSL = `
#if defined(TRACK_ICE) || defined(TRACK_SHEET)
var<private> tIce: f32 = 0.0;
var<private> tIceR: f32 = 0.5;
#endif
`;

/** Roughness override (CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS): the material's own roughness blends to tIceR by tIce. */
export const ICE_ROUGHNESS = `
#if defined(TRACK_ICE) || defined(TRACK_SHEET)
metallicRoughness.g = mix(metallicRoughness.g, tIceR, tIce);
#endif
`;

/** Saved before the road code runs (the asphalt normal map is undone on the ice). */
export const ICE_SAVE_GLSL = `
#ifdef TRACK_ICE
vec3 tN0 = normalW;
#endif
`;
export const ICE_SAVE_WGSL = `
#ifdef TRACK_ICE
var tN0 = normalW;
#endif
`;

export const GLSL_ICE_LANE = `
#ifdef TRACK_ICE
{
  vec2 ip = vPositionW.xz;
  if (ip.x > trackIceB.x && ip.x < trackIceB.z && ip.y > trackIceB.y && ip.y < trackIceB.w) {
    float bestEdge = -100.0;
    vec2 bestDir = vec2(0.0, 1.0);
    for (int ii = 0; ii < ${MAX_ICE_SEGMENTS}; ii++) {
      vec4 sA = trackIce[ii*2];
      vec4 sB = trackIce[ii*2+1];
      if (sB.x <= 0.0) { break; }
      vec2 ab = sA.zw - sA.xy;
      float l2 = dot(ab, ab);
      vec2 ap = ip - sA.xy;
      float t = dot(ap, ab) / l2;
      if (t < (sB.y > 0.5 ? 0.0 : -0.1) || t > (sB.z > 0.5 ? 1.0 : 1.1)) { continue; }
      vec2 dir = ab * inversesqrt(l2);
      float edge = sB.x - abs(dot(ap, vec2(dir.y, -dir.x)));
      if (edge > bestEdge) { bestEdge = edge; bestDir = dir; }
    }
    if (bestEdge > -0.02) {
      // road-aligned coordinates: x across the lane, y along the driving direction
      vec2 q = vec2(dot(ip, vec2(bestDir.y, -bestDir.x)), dot(ip, bestDir));
      float depthN = tFbm(ip * 0.09 + 13.0);
      vec3 ice = mix(vec3(0.02, 0.05, 0.075), vec3(0.07, 0.13, 0.18), depthN);
      // cracks: thin lines where a fbm crosses a level, a coarse set and a fine one
      float cr1 = 1.0 - smoothstep(0.0, 0.014, abs(tFbm(ip * 0.31 + 7.0) - 0.5));
      float cr2 = 1.0 - smoothstep(0.0, 0.01, abs(tNoise(ip * 1.9 + 3.0) - 0.5));
      float crack = max(cr1, cr2 * 0.6) * smoothstep(0.35, 0.6, tFbm(ip * 0.05 + 29.0));
      ice = mix(ice, vec3(0.5, 0.62, 0.7), crack * 0.55);
      // frozen bubbles: pale discs, a few per square metre
      vec2 bp = ip * 1.6;
      vec2 bc = floor(bp);
      float bh = tHash(bc);
      float bd = length(fract(bp) - (vec2(tHash(bc + 3.1), tHash(bc + 7.7)) * 0.6 + 0.2));
      float bubble = step(0.8, bh) * (1.0 - smoothstep(0.05, 0.12, bd));
      ice = mix(ice, vec3(0.3, 0.42, 0.5), bubble * 0.45);
      // polish: streaks stretched along the driving direction
      float streak = smoothstep(0.45, 0.75, tNoise(vec2(q.x * 1.3, q.y * 0.045) + 5.0));
      // thin drifted snow along the lane edge, ragged
      float snowW = 1.0 - smoothstep(0.1 + 0.9 * tNoise(vec2(q.y * 0.6, q.x * 0.3)), 1.4 + 1.8 * tFbm(ip * 0.4), max(bestEdge, 0.0));
      vec3 snow = vec3(0.78, 0.82, 0.88) * (0.9 + 0.15 * tNoise(ip * 3.0));
      float onLane = smoothstep(-0.02, 0.05, bestEdge);
      vec3 alb = mix(ice, snow, snowW);
      surfaceAlbedo = mix(surfaceAlbedo, alb, onLane);
      normalW = normalize(mix(normalW, tN0, onLane));
      tIce = onLane;
      tIceR = mix(mix(0.2, 0.06, streak), 0.8, snowW);
    }
  }
}
#endif
`;

export const WGSL_ICE_LANE = `
#ifdef TRACK_ICE
{
  let ip = input.vPositionW.xz;
  if (ip.x > uniforms.trackIceB.x && ip.x < uniforms.trackIceB.z && ip.y > uniforms.trackIceB.y && ip.y < uniforms.trackIceB.w) {
    var bestEdge = -100.0;
    var bestDir = vec2f(0.0, 1.0);
    for (var ii = 0; ii < ${MAX_ICE_SEGMENTS}; ii++) {
      let sA = uniforms.trackIce[ii*2];
      let sB = uniforms.trackIce[ii*2+1];
      if (sB.x <= 0.0) { break; }
      let ab = sA.zw - sA.xy;
      let l2 = dot(ab, ab);
      let ap = ip - sA.xy;
      let t = dot(ap, ab) / l2;
      if (t < select(-0.1, 0.0, sB.y > 0.5) || t > select(1.1, 1.0, sB.z > 0.5)) { continue; }
      let dir = ab * inverseSqrt(l2);
      let edge = sB.x - abs(dot(ap, vec2f(dir.y, -dir.x)));
      if (edge > bestEdge) { bestEdge = edge; bestDir = dir; }
    }
    if (bestEdge > -0.02) {
      let q = vec2f(dot(ip, vec2f(bestDir.y, -bestDir.x)), dot(ip, bestDir));
      let depthN = tFbm(ip * 0.09 + 13.0);
      var ice = mix(vec3f(0.02, 0.05, 0.075), vec3f(0.07, 0.13, 0.18), depthN);
      let cr1 = 1.0 - smoothstep(0.0, 0.014, abs(tFbm(ip * 0.31 + 7.0) - 0.5));
      let cr2 = 1.0 - smoothstep(0.0, 0.01, abs(tNoise(ip * 1.9 + 3.0) - 0.5));
      let crack = max(cr1, cr2 * 0.6) * smoothstep(0.35, 0.6, tFbm(ip * 0.05 + 29.0));
      ice = mix(ice, vec3f(0.5, 0.62, 0.7), crack * 0.55);
      let bp = ip * 1.6;
      let bc = floor(bp);
      let bh = tHash(bc);
      let bd = length(fract(bp) - (vec2f(tHash(bc + 3.1), tHash(bc + 7.7)) * 0.6 + 0.2));
      let bubble = step(0.8, bh) * (1.0 - smoothstep(0.05, 0.12, bd));
      ice = mix(ice, vec3f(0.3, 0.42, 0.5), bubble * 0.45);
      let streak = smoothstep(0.45, 0.75, tNoise(vec2f(q.x * 1.3, q.y * 0.045) + 5.0));
      let snowW = 1.0 - smoothstep(0.1 + 0.9 * tNoise(vec2f(q.y * 0.6, q.x * 0.3)), 1.4 + 1.8 * tFbm(ip * 0.4), max(bestEdge, 0.0));
      let snow = vec3f(0.78, 0.82, 0.88) * (0.9 + 0.15 * tNoise(ip * 3.0));
      let onLane = smoothstep(-0.02, 0.05, bestEdge);
      let alb = mix(ice, snow, snowW);
      surfaceAlbedo = mix(surfaceAlbedo, alb, onLane);
      normalW = normalize(mix(normalW, tN0, onLane));
      tIce = onLane;
      tIceR = mix(mix(0.2, 0.06, streak), 0.8, snowW);
    }
  }
}
#endif
`;

export const GLSL_SHEET = `
#ifdef TRACK_SHEET
{
  vec2 wp = vPositionW.xz;
  float packN = tFbm(wp * 0.045 + 5.0);
  float scour = smoothstep(0.5, 0.64, tFbm(wp * 0.021 + 71.0));
  float rip = tNoise(vec2(wp.x * 0.8 + wp.y * 0.2, wp.x * 0.1 - wp.y * 0.8) * vec2(1.0, 5.0));
  vec3 snow = vec3(0.84, 0.87, 0.92) * (0.88 + 0.2 * packN) * (0.97 + 0.05 * rip);
  vec3 ice = vec3(0.3, 0.4, 0.5) * (0.9 + 0.2 * tNoise(wp * 0.9));
  surfaceAlbedo = mix(snow, ice, scour * 0.85);
  normalW = normalize(normalW + vec3((rip - 0.5) * 0.14, 0.0, (tNoise(wp * 2.3) - 0.5) * 0.14));
  tIce = 1.0;
  tIceR = mix(0.85, 0.3, scour);
}
#endif
`;
export const WGSL_SHEET = `
#ifdef TRACK_SHEET
{
  let wp = input.vPositionW.xz;
  let packN = tFbm(wp * 0.045 + 5.0);
  let scour = smoothstep(0.5, 0.64, tFbm(wp * 0.021 + 71.0));
  let rip = tNoise(vec2f(wp.x * 0.8 + wp.y * 0.2, wp.x * 0.1 - wp.y * 0.8) * vec2f(1.0, 5.0));
  let snow = vec3f(0.84, 0.87, 0.92) * (0.88 + 0.2 * packN) * (0.97 + 0.05 * rip);
  let ice = vec3f(0.3, 0.4, 0.5) * (0.9 + 0.2 * tNoise(wp * 0.9));
  surfaceAlbedo = mix(snow, ice, scour * 0.85);
  normalW = normalize(normalW + vec3f((rip - 0.5) * 0.14, 0.0, (tNoise(wp * 2.3) - 0.5) * 0.14));
  tIce = 1.0;
  tIceR = mix(0.85, 0.3, scour);
}
#endif
`;
