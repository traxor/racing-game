// CarPaintPlugin: metallic-flake paint as a PBR material plugin (GLSL + WGSL).
// Flakes are cells of a 3D hash grid in the OBJECT space of the car mesh (so they stay on the body as the car
// moves). Each cell gets a random tangent-plane direction that jitters the BASE layer normal (`normalW`) and a
// random brightness. The clear coat reads `geometricNormalW`, which we leave alone, so the lacquer stays smooth
// over the glittering base: a real two-layer look. The flake amplitude fades out with the pixel footprint
// (fwidth of the cell coordinate) so far away paint averages to a plain metallic colour instead of shimmering.
// No new varyings: everything comes from vPositionW + two uniforms.
//
// v35 WP4 (CAR_WEAR, docs/PLAN-v35-car-damage.md): paint wear on a damaged car. Scratches, primer, bare metal, chips, dull paint and
// soot from the same object-space position, driven by one uniform array (`carWear`, src/vehicle/surfaceWear.ts: the 10 zone levels,
// the fold lines and dents of the fold model). No texture, no varying; compiled in for every race car built with damage geometry, so
// a hit never recompiles; an undamaged car (or the setting low / off) skips the block through a uniform branch. See WEAR_GLSL.
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { Scene } from "@babylonjs/core/scene";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { WEAR_COUNT, WEAR_FLOATS } from "./surfaceWear";

export interface FlakeParams {
  size: number; // m, cell edge
  normal: number; // normal jitter amplitude
  sparkle: number; // albedo modulation
  fadeStart: number; // cells per pixel where the fade begins
  fadeEnd: number; // ... and where no flakes are left
}

// One set of numbers for the GLSL and the WGSL text (v35 WP4 round 2): both shaders are built from these, so they cannot drift apart.
const WK = {
  spacing: 0.007, // m between the lines of a scrape cluster
  segLen: 0.5, // m, the cell length of a streak segment (a segment is 0.1 to 0.45 m)
  lineHw: 0.0008, // m, half width of the thinnest streak (the widest adds lineHwVar): 1 to 4 mm wide
  lineHwVar: 0.0012,
  inner: 0.7, // primer core share of a streak's width
  slopeA: 0.045, // the two layers' angles (radians, small): the lines cross at a shallow angle
  slopeB: -0.06,
  wave: 0.05, // m, the slow wander of a streak across the panel
  bandHw: 0.02, // m, half width of the contact band at the ridge (plus bandHwVar): 4 to 8 cm wide
  bandHwVar: 0.02,
  bandHw7: 0.075, // level 7: 15 cm wide
  zoneY: 0.52, // scrape zone height centre, times the roof height (bumper / door crease)
  zoneHalf: 0.125, // 25 cm high
  zoneSoft: 0.04,
  clusterFreq: 2.0, // clusters per metre along the car
  clusterLo: 0.36,
  clusterHi: 0.56,
  lift: 1.22, // a scuff: the paint 22 percent lighter
  liftAdd: 0.025,
  scuffGrey: 0.45, // how far a scuff goes toward a dull grey of the paint's own brightness
  primer: [0.34, 0.35, 0.37] as const,
  metal: [0.55, 0.56, 0.58] as const,
  chipCell: 0.025, // m
  chipShare: 0.1,
  chipR0: 0.0015, // m radius: 3 to 15 mm across
  chipRVar: 0.006,
  chipReach: 0.02, // chips only within 2 cm of a ridge
  grimeMin: 0.16,
  grimeMax: 0.44,
  grimeReach: 0.25, // m, the grime is stronger toward a crease
  sootMax: 0.72,
  sootLen: 0.8, // m, level 7 soot fades over 80 cm from the struck end
  wreckMax: 0.78,
  wreckLen: 2.4,
};
const F = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n));
const V3 = (a: readonly number[]): string => `${F(a[0]!)}, ${F(a[1]!)}, ${F(a[2]!)}`;

const GLSL_WEAR_DEFS = `
#ifdef CAR_WEAR
float cwH(vec3 p){ p=fract(p*0.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float cwH2(vec2 p){ vec3 q=fract(vec3(p.xyx)*0.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float cwN(vec3 p){
  vec3 i=floor(p); vec3 f=fract(p); f=f*f*(3.0-2.0*f);
  float a=cwH(i); float b=cwH(i+vec3(1.0,0.0,0.0)); float c=cwH(i+vec3(0.0,1.0,0.0)); float d=cwH(i+vec3(1.0,1.0,0.0));
  float e=cwH(i+vec3(0.0,0.0,1.0)); float g=cwH(i+vec3(1.0,0.0,1.0)); float h=cwH(i+vec3(0.0,1.0,1.0)); float k=cwH(i+vec3(1.0,1.0,1.0));
  return mix(mix(mix(a,b,f.x),mix(c,d,f.x),f.y),mix(mix(e,g,f.x),mix(h,k,f.x),f.y),f.z);
}
float cwLevel(float k){ int i=int(k); vec4 v=carWear[1+i/4]; return v[i-(i/4)*4]; }
// One layer of scrape lines. a = metres along the lines, b = across, fp = pixel footprint (m), dens = 0..1 share of the segments drawn.
// Returns (outer scuff, inner primer core). Each segment runs 10 to 45 cm, tapers at both ends; a line is 1 to 4 mm wide, a cell of lines
// is ${F(WK.spacing)} m. Beyond a pixel the size of the line spacing the lines blend to their mean coverage (no shimmer).
vec2 cwStk(float a,float b,float slope,float seed,float dens,float fp){
  float bb=(b+a*slope)/${F(WK.spacing)}; float ci=floor(bb);
  float h1=cwH2(vec2(ci,seed)); float h2=cwH2(vec2(ci+17.0,seed));
  float aa=a/${F(WK.segLen)}+h1*13.1; float si=floor(aa); float u=aa-si;
  float key=ci*1.7+si;
  float hs=cwH2(vec2(key,seed+3.0));
  float st=0.02+cwH2(vec2(key,seed+9.0))*0.3;
  float en=min(st+0.3+0.6*cwH2(vec2(key,seed+5.0)),0.98);
  float tap=smoothstep(st,st+0.22,u)*(1.0-smoothstep(en-0.25,en,u));
  float hw=(${F(WK.lineHw)}+${F(WK.lineHwVar)}*h1)*tap;
  float across=abs(fract(bb)-(0.25+0.5*h2))*${F(WK.spacing)};
  float wpx=max(fp,1e-4);
  float o=clamp((hw+0.5*wpx-across)/wpx,0.0,1.0)*min(1.0,hw/wpx);
  float hi=hw*${F(WK.inner)};
  float n=clamp((hi+0.5*wpx-across)/wpx,0.0,1.0)*min(1.0,hi/wpx);
  float pr=step(hs,dens);
  float amp=1.0-smoothstep(${F(WK.spacing * 0.4)},${F(WK.spacing * 1.4)},fp);
  return mix(vec2(0.2,${F(0.2 * WK.inner)})*dens,vec2(o,n)*pr,amp);
}
#endif
`;
const WGSL_WEAR_DEFS = `
#ifdef CAR_WEAR
fn cwH(p0: vec3f) -> f32 { var p = fract(p0*0.1031); p = p + dot(p, p.zyx+31.32); return fract((p.x+p.y)*p.z); }
fn cwH2(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx)*0.1031); q = q + dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
fn cwN(p: vec3f) -> f32 {
  let i = floor(p); var f = fract(p); f = f*f*(3.0-2.0*f);
  let a = cwH(i); let b = cwH(i+vec3f(1.0,0.0,0.0)); let c = cwH(i+vec3f(0.0,1.0,0.0)); let d = cwH(i+vec3f(1.0,1.0,0.0));
  let e = cwH(i+vec3f(0.0,0.0,1.0)); let g = cwH(i+vec3f(1.0,0.0,1.0)); let h = cwH(i+vec3f(0.0,1.0,1.0)); let k = cwH(i+vec3f(1.0,1.0,1.0));
  return mix(mix(mix(a,b,f.x),mix(c,d,f.x),f.y),mix(mix(e,g,f.x),mix(h,k,f.x),f.y),f.z);
}
fn cwLevel(k: f32) -> f32 { let i = i32(k); let v = uniforms.carWear[1+i/4]; return v[i-(i/4)*4]; }
fn cwStk(a: f32, b: f32, slope: f32, seed: f32, dens: f32, fp: f32) -> vec2f {
  let bb = (b+a*slope)/${F(WK.spacing)}; let ci = floor(bb);
  let h1 = cwH2(vec2f(ci,seed)); let h2 = cwH2(vec2f(ci+17.0,seed));
  let aa = a/${F(WK.segLen)}+h1*13.1; let si = floor(aa); let u = aa-si;
  let key = ci*1.7+si;
  let hs = cwH2(vec2f(key,seed+3.0));
  let st = 0.02+cwH2(vec2f(key,seed+9.0))*0.3;
  let en = min(st+0.3+0.6*cwH2(vec2f(key,seed+5.0)),0.98);
  let tap = smoothstep(st,st+0.22,u)*(1.0-smoothstep(en-0.25,en,u));
  let hw = (${F(WK.lineHw)}+${F(WK.lineHwVar)}*h1)*tap;
  let across = abs(fract(bb)-(0.25+0.5*h2))*${F(WK.spacing)};
  let wpx = max(fp,1e-4);
  let o = clamp((hw+0.5*wpx-across)/wpx,0.0,1.0)*min(1.0,hw/wpx);
  let hi = hw*${F(WK.inner)};
  let n = clamp((hi+0.5*wpx-across)/wpx,0.0,1.0)*min(1.0,hi/wpx);
  let pr = select(0.0, 1.0, hs <= dens);
  let amp = 1.0-smoothstep(${F(WK.spacing * 0.4)},${F(WK.spacing * 1.4)},fp);
  return mix(vec2f(0.2,${F(0.2 * WK.inner)})*dens,vec2f(o,n)*pr,amp);
}
#endif
`;

const GLSL_DEFS = `
#ifdef CAR_FLAKE
vec3 cpHash(vec3 p){ p=fract(p*vec3(0.1031,0.1030,0.0973)); p+=dot(p,p.yxz+33.33); return fract((p.xxy+p.yxx)*p.zyx); }
#endif
${GLSL_WEAR_DEFS}
`;
const WGSL_DEFS = `
#ifdef CAR_FLAKE
fn cpHash(p0: vec3f) -> vec3f { var p = fract(p0*vec3f(0.1031,0.1030,0.0973)); p = p + dot(p,p.yxz+33.33); return fract((p.xxy+p.yxx)*p.zyx); }
#endif
${WGSL_WEAR_DEFS}
`;

const GLSL_WEAR_BODY = `
#ifdef CAR_WEAR
float cwKClear = 1.0;
float cwKBase = 1.0;
if (carWear[0].x > 0.5) {
  vec3 cwP = (carFlakeInv * vec4(vPositionW, 1.0)).xyz;
  vec3 cwNo = normalize(mat3(carFlakeInv) * normalW);
  float cwFp = max(fwidth(cwP.x), max(fwidth(cwP.y), fwidth(cwP.z)));
  float cwAng = atan(cwP.x * carWear[0].z, cwP.z);
  if (cwAng < 0.0) cwAng += 6.2831853;
  float cwSec = cwAng * 1.2732395;
  float cwI0 = floor(cwSec);
  float cwFr = cwSec - cwI0;
  cwI0 = mod(cwI0, 8.0);
  float cwI1 = mod(cwI0 + 1.0, 8.0);
  float cwLv = mix(cwLevel(cwI0), cwLevel(cwI1), cwFr);
  float cwRoof = smoothstep(carWear[0].w - 0.08, carWear[0].w + 0.08, cwP.y) * smoothstep(0.1, 0.5, cwNo.y);
  cwLv = max(cwLv, carWear[3].x * cwRoof);
  cwLv = max(cwLv, carWear[3].y * smoothstep(0.3, 0.8, -cwNo.y));
  float cwWr = carWear[0].y;
  if (cwLv > 0.04 || cwWr > 0.01) {
    // ---- distance to the nearest fold line or dent rim: the contact lines of the hit
    float cwDm = 9.0;
    for (int s = 0; s < 2; s++) {
      float sec = s == 0 ? cwI0 : cwI1;
      int base = 4 + int(sec) * 3;
      cwDm = min(cwDm, abs(dot(carWear[base].xyz, cwP) - carWear[base].w));
      cwDm = min(cwDm, abs(dot(carWear[base + 1].xyz, cwP) - carWear[base + 1].w));
      cwDm = min(cwDm, abs(dot(carWear[base + 2].xyz, cwP) - carWear[base + 2].w));
      for (int j = 0; j < 2; j++) {
        vec4 dn = carWear[28 + int(sec) * 2 + j];
        if (dn.w > 0.01) cwDm = min(cwDm, abs(length(cwP - dn.xyz) - dn.w * 0.85));
      }
    }
    if (cwRoof > 0.01) {
      for (int j = 0; j < 4; j++) {
        bool side = (j % 2 == 0) ? cwP.x > 0.0 : cwP.x < 0.0;
        if (side) cwDm = min(cwDm, abs(dot(carWear[44 + j].xyz, cwP) - carWear[44 + j].w) + (1.0 - cwRoof) * 0.3);
      }
    }
    float cwLf = cwN(cwP * 3.0 + 1.3);
    float cwK1 = smoothstep(0.05, 1.0, cwLv);
    float cwKp = smoothstep(1.8, 4.0, cwLv);
    float cwKm = smoothstep(4.0, 6.2, cwLv);
    float cwKg = smoothstep(2.0, 3.4, cwLv);
    float cwK7 = smoothstep(5.8, 6.9, cwLv);
    // ---- contact mask: a narrow band along the ridges (and dent rims), a scrape zone on the flank / end at bumper height
    float cwHw = mix(${F(WK.bandHw)} + ${F(WK.bandHwVar)} * cwLf, ${F(WK.bandHw7)}, cwK7);
    float cwRb = (1.0 - smoothstep(cwHw * 0.55, cwHw * 1.45, cwDm)) * cwK1;
    vec3 cwW = pow(abs(cwNo), vec3(4.0));
    cwW /= (cwW.x + cwW.y + cwW.z);
    float cwDens = mix(0.7, 1.0, clamp((cwLv - 1.0) / 6.0, 0.0, 1.0));
    float cwOA = 0.0; float cwOB = 0.0; float cwIA = 0.0; float cwIB = 0.0; float cwWs = 0.0;
    for (int pl = 0; pl < 3; pl++) {
      float w = pl == 0 ? cwW.x : (pl == 1 ? cwW.z : cwW.y);
      if (w > 0.15) {
        float a = pl == 1 ? cwP.x : cwP.z;
        float b = pl == 2 ? cwP.x : cwP.y;
        float zone = 0.0;
        if (pl < 2) {
          float zc = ${F(WK.zoneY)} * carWear[0].w + 0.04 * (cwN(vec3(a * 1.3, 0.5, 6.1)) - 0.5);
          zone = 1.0 - smoothstep(${F(WK.zoneHalf)}, ${F(WK.zoneHalf + WK.zoneSoft)}, abs(b - zc));
        }
        float cl = smoothstep(${F(WK.clusterLo)} - 0.12 * cwKm, ${F(WK.clusterHi)} - 0.12 * cwKm, cwN(vec3(a * ${F(WK.clusterFreq)}, b * ${F(WK.clusterFreq * 0.8)}, 2.3 + float(pl))));
        float mask = max(zone * cl, cwRb) * cwK1;
        float wv = ${F(WK.wave)} * (cwN(vec3(a * 1.7, 0.5, 4.1 + float(pl))) - 0.5);
        vec2 sA = cwStk(a, b + wv, ${F(WK.slopeA)}, 1.0 + float(pl), cwDens * mask, cwFp);
        vec2 sB = cwStk(a, b + wv + 0.003, ${F(WK.slopeB)}, 7.0 + float(pl), cwDens * mask * 0.9, cwFp);
        cwOA += w * sA.x; cwIA += w * sA.y; cwOB += w * sB.x; cwIB += w * sB.y;
        cwWs += w;
      }
    }
    cwWs = max(cwWs, 0.001);
    cwOA /= cwWs; cwOB /= cwWs; cwIA /= cwWs; cwIB /= cwWs;
    float cwScuff = clamp(max(cwOA, cwOB) + cwRb * 0.12, 0.0, 1.0);
    float cwIn = clamp(max(cwIA, cwIB) * cwKp * mix(1.6, 3.4, clamp((cwLv - 3.0) / 3.0, 0.0, 1.0)), 0.0, 1.0);
    float cwMetal = clamp(cwIA * cwIB * 6.0 * cwKm + cwKm * cwIn * (1.0 - smoothstep(0.0, cwHw * 0.5, cwDm)) + cwK7 * cwIn * 0.45, 0.0, 1.0);
    vec3 cwAlb = surfaceAlbedo;
    cwAlb = mix(cwAlb, mix(cwAlb * ${F(WK.lift)} + vec3(${F(WK.liftAdd)}), vec3(dot(cwAlb, vec3(0.3, 0.59, 0.11)) * ${F(WK.lift)} + 0.06), ${F(WK.scuffGrey)}), cwScuff * 0.9);
    cwAlb = mix(cwAlb, vec3(${V3(WK.primer)}), cwIn * (1.0 - cwMetal));
    cwAlb = mix(cwAlb, vec3(${V3(WK.metal)}) * (0.85 + 0.3 * cwN(cwP * 60.0)), cwMetal);
    // ---- chips: a few, only within 2 cm of a ridge
    vec3 cwCc = cwP / ${F(WK.chipCell)};
    vec3 cwCi = floor(cwCc);
    vec3 cwCtr = cwCi + vec3(cwH(cwCi + 7.7), cwH(cwCi + 9.9), cwH(cwCi + 1.3));
    float cwCr = ${F(WK.chipR0)} + ${F(WK.chipRVar)} * cwH(cwCi + 5.5);
    float cwCd = length(cwCc - cwCtr) * ${F(WK.chipCell)};
    float cwChip = step(cwH(cwCi + 3.1), ${F(WK.chipShare)}) * (1.0 - smoothstep(cwCr - 0.5 * cwFp, cwCr + 0.5 * cwFp, cwCd));
    cwChip *= (1.0 - smoothstep(${F(WK.chipReach * 0.5)}, ${F(WK.chipReach)}, cwDm)) * cwKp * (1.0 - smoothstep(0.004, 0.012, cwFp));
    cwAlb = mix(cwAlb, vec3(${V3(WK.primer)}), cwChip);
    cwAlb = mix(cwAlb, vec3(${V3(WK.metal)}), cwChip * (1.0 - smoothstep(cwCr * 0.3, cwCr * 0.6, cwCd)) * cwKm);
    // ---- grime: smooth darkening and desaturation from level 3, stronger toward the creases
    float cwG = cwKg * mix(${F(WK.grimeMin)}, ${F(WK.grimeMax)}, clamp((cwLv - 3.0) / 4.0, 0.0, 1.0));
    float cwNear = exp(-(cwDm * cwDm) / ${F(WK.grimeReach * WK.grimeReach)});
    cwG = clamp(cwG * (0.7 + 0.3 * cwN(cwP * vec3(1.5, 5.0, 0.9) + 3.0)) * (1.35 - 0.75 * smoothstep(0.3, 0.8, cwP.y / carWear[0].w)) * (1.0 + 0.5 * cwNear), 0.0, 0.5);
    float cwLum = dot(cwAlb, vec3(0.3, 0.59, 0.11));
    cwAlb = mix(cwAlb, vec3(cwLum), cwG * 0.7);
    cwAlb = cwAlb * (1.0 - cwG) + vec3(0.03) * cwG;
    // ---- soot (level 7) and the burnt wreck: smooth clouds fading from the struck end
    float cwCloud = cwN(cwP * vec3(2.0, 3.0, 1.1) + 5.0) * 0.7 + cwN(cwP * vec3(4.0, 8.0, 2.2)) * 0.3;
    float cwU = max(abs(cwP.z - carWear[3].w) - 1.4, 0.0) + (cwCloud - 0.5) * 0.35;
    float cwEnd = 1.0 - smoothstep(0.0, ${F(WK.sootLen)}, cwU);
    float cwSootV = cwK7 * ${F(WK.sootMax)} * (0.7 + 0.3 * cwCloud) * max(cwEnd, (1.0 - smoothstep(0.0, 0.35, cwDm)) * 0.3);
    float cwWreck = cwWr * ${F(WK.wreckMax)} * (0.65 + 0.35 * cwCloud) * (0.35 + 0.65 * (1.0 - smoothstep(0.0, ${F(WK.wreckLen)}, cwU)));
    float cwSoot = clamp(max(cwSootV, cwWreck), 0.0, 0.85);
    cwAlb *= 1.0 - cwSoot;
    surfaceAlbedo = max(cwAlb, vec3(0.0));
    cwKClear = 1.0 - clamp(0.6 * cwScuff + 0.9 * cwIn + 0.95 * cwMetal + 0.5 * cwG + 0.8 * cwSoot, 0.0, 0.97);
    cwKBase = 1.0 - clamp(0.5 * cwIn + 0.4 * cwG + 0.5 * cwSoot, 0.0, 0.8);
  }
}
#endif
`;
const WGSL_WEAR_BODY = `
#ifdef CAR_WEAR
var cwKClear: f32 = 1.0;
var cwKBase: f32 = 1.0;
if (uniforms.carWear[0].x > 0.5) {
  let cwInv3 = mat3x3f(uniforms.carFlakeInv[0].xyz, uniforms.carFlakeInv[1].xyz, uniforms.carFlakeInv[2].xyz);
  let cwP = (uniforms.carFlakeInv * vec4f(fragmentInputs.vPositionW, 1.0)).xyz;
  let cwNo = normalize(cwInv3 * normalW);
  let cwFp = max(fwidth(cwP.x), max(fwidth(cwP.y), fwidth(cwP.z)));
  var cwAng = atan2(cwP.x * uniforms.carWear[0].z, cwP.z);
  if (cwAng < 0.0) { cwAng = cwAng + 6.2831853; }
  let cwSec = cwAng * 1.2732395;
  var cwI0 = floor(cwSec);
  let cwFr = cwSec - cwI0;
  cwI0 = cwI0 - floor(cwI0 / 8.0) * 8.0;
  let cwI1 = (cwI0 + 1.0) - floor((cwI0 + 1.0) / 8.0) * 8.0;
  var cwLv = mix(cwLevel(cwI0), cwLevel(cwI1), cwFr);
  let cwRoof = smoothstep(uniforms.carWear[0].w - 0.08, uniforms.carWear[0].w + 0.08, cwP.y) * smoothstep(0.1, 0.5, cwNo.y);
  cwLv = max(cwLv, uniforms.carWear[3].x * cwRoof);
  cwLv = max(cwLv, uniforms.carWear[3].y * smoothstep(0.3, 0.8, -cwNo.y));
  let cwWr = uniforms.carWear[0].y;
  if (cwLv > 0.04 || cwWr > 0.01) {
    var cwDm = 9.0;
    for (var s = 0; s < 2; s = s + 1) {
      let sec = select(cwI1, cwI0, s == 0);
      let base = 4 + i32(sec) * 3;
      cwDm = min(cwDm, abs(dot(uniforms.carWear[base].xyz, cwP) - uniforms.carWear[base].w));
      cwDm = min(cwDm, abs(dot(uniforms.carWear[base + 1].xyz, cwP) - uniforms.carWear[base + 1].w));
      cwDm = min(cwDm, abs(dot(uniforms.carWear[base + 2].xyz, cwP) - uniforms.carWear[base + 2].w));
      for (var j = 0; j < 2; j = j + 1) {
        let dn = uniforms.carWear[28 + i32(sec) * 2 + j];
        if (dn.w > 0.01) { cwDm = min(cwDm, abs(length(cwP - dn.xyz) - dn.w * 0.85)); }
      }
    }
    if (cwRoof > 0.01) {
      for (var j = 0; j < 4; j = j + 1) {
        let side = select((cwP.x < 0.0), (cwP.x > 0.0), (j % 2) == 0);
        if (side) { cwDm = min(cwDm, abs(dot(uniforms.carWear[44 + j].xyz, cwP) - uniforms.carWear[44 + j].w) + (1.0 - cwRoof) * 0.3); }
      }
    }
    let cwLf = cwN(cwP * 3.0 + 1.3);
    let cwK1 = smoothstep(0.05, 1.0, cwLv);
    let cwKp = smoothstep(1.8, 4.0, cwLv);
    let cwKm = smoothstep(4.0, 6.2, cwLv);
    let cwKg = smoothstep(2.0, 3.4, cwLv);
    let cwK7 = smoothstep(5.8, 6.9, cwLv);
    let cwHw = mix(${F(WK.bandHw)} + ${F(WK.bandHwVar)} * cwLf, ${F(WK.bandHw7)}, cwK7);
    let cwRb = (1.0 - smoothstep(cwHw * 0.55, cwHw * 1.45, cwDm)) * cwK1;
    var cwW = pow(abs(cwNo), vec3f(4.0));
    cwW = cwW / (cwW.x + cwW.y + cwW.z);
    let cwDens = mix(0.7, 1.0, clamp((cwLv - 1.0) / 6.0, 0.0, 1.0));
    var cwOA = 0.0; var cwOB = 0.0; var cwIA = 0.0; var cwIB = 0.0; var cwWs = 0.0;
    for (var pl = 0; pl < 3; pl = pl + 1) {
      let w = select(select(cwW.y, cwW.z, pl == 1), cwW.x, pl == 0);
      if (w > 0.15) {
        let a = select(cwP.z, cwP.x, pl == 1);
        let b = select(cwP.y, cwP.x, pl == 2);
        var zone = 0.0;
        if (pl < 2) {
          let zc = ${F(WK.zoneY)} * uniforms.carWear[0].w + 0.04 * (cwN(vec3f(a * 1.3, 0.5, 6.1)) - 0.5);
          zone = 1.0 - smoothstep(${F(WK.zoneHalf)}, ${F(WK.zoneHalf + WK.zoneSoft)}, abs(b - zc));
        }
        let cl = smoothstep(${F(WK.clusterLo)} - 0.12 * cwKm, ${F(WK.clusterHi)} - 0.12 * cwKm, cwN(vec3f(a * ${F(WK.clusterFreq)}, b * ${F(WK.clusterFreq * 0.8)}, 2.3 + f32(pl))));
        let mask = max(zone * cl, cwRb) * cwK1;
        let wv = ${F(WK.wave)} * (cwN(vec3f(a * 1.7, 0.5, 4.1 + f32(pl))) - 0.5);
        let sA = cwStk(a, b + wv, ${F(WK.slopeA)}, 1.0 + f32(pl), cwDens * mask, cwFp);
        let sB = cwStk(a, b + wv + 0.003, ${F(WK.slopeB)}, 7.0 + f32(pl), cwDens * mask * 0.9, cwFp);
        cwOA = cwOA + w * sA.x; cwIA = cwIA + w * sA.y; cwOB = cwOB + w * sB.x; cwIB = cwIB + w * sB.y;
        cwWs = cwWs + w;
      }
    }
    cwWs = max(cwWs, 0.001);
    cwOA = cwOA / cwWs; cwOB = cwOB / cwWs; cwIA = cwIA / cwWs; cwIB = cwIB / cwWs;
    let cwScuff = clamp(max(cwOA, cwOB) + cwRb * 0.12, 0.0, 1.0);
    let cwIn = clamp(max(cwIA, cwIB) * cwKp * mix(1.6, 3.4, clamp((cwLv - 3.0) / 3.0, 0.0, 1.0)), 0.0, 1.0);
    let cwMetal = clamp(cwIA * cwIB * 6.0 * cwKm + cwKm * cwIn * (1.0 - smoothstep(0.0, cwHw * 0.5, cwDm)) + cwK7 * cwIn * 0.45, 0.0, 1.0);
    var cwAlb = surfaceAlbedo;
    cwAlb = mix(cwAlb, mix(cwAlb * ${F(WK.lift)} + vec3f(${F(WK.liftAdd)}), vec3f(dot(cwAlb, vec3f(0.3, 0.59, 0.11)) * ${F(WK.lift)} + 0.06), ${F(WK.scuffGrey)}), cwScuff * 0.9);
    cwAlb = mix(cwAlb, vec3f(${V3(WK.primer)}), cwIn * (1.0 - cwMetal));
    cwAlb = mix(cwAlb, vec3f(${V3(WK.metal)}) * (0.85 + 0.3 * cwN(cwP * 60.0)), cwMetal);
    let cwCc = cwP / ${F(WK.chipCell)};
    let cwCi = floor(cwCc);
    let cwCtr = cwCi + vec3f(cwH(cwCi + 7.7), cwH(cwCi + 9.9), cwH(cwCi + 1.3));
    let cwCr = ${F(WK.chipR0)} + ${F(WK.chipRVar)} * cwH(cwCi + 5.5);
    let cwCd = length(cwCc - cwCtr) * ${F(WK.chipCell)};
    var cwChip = select(0.0, 1.0, cwH(cwCi + 3.1) <= ${F(WK.chipShare)}) * (1.0 - smoothstep(cwCr - 0.5 * cwFp, cwCr + 0.5 * cwFp, cwCd));
    cwChip = cwChip * (1.0 - smoothstep(${F(WK.chipReach * 0.5)}, ${F(WK.chipReach)}, cwDm)) * cwKp * (1.0 - smoothstep(0.004, 0.012, cwFp));
    cwAlb = mix(cwAlb, vec3f(${V3(WK.primer)}), cwChip);
    cwAlb = mix(cwAlb, vec3f(${V3(WK.metal)}), cwChip * (1.0 - smoothstep(cwCr * 0.3, cwCr * 0.6, cwCd)) * cwKm);
    var cwG = cwKg * mix(${F(WK.grimeMin)}, ${F(WK.grimeMax)}, clamp((cwLv - 3.0) / 4.0, 0.0, 1.0));
    let cwNear = exp(-(cwDm * cwDm) / ${F(WK.grimeReach * WK.grimeReach)});
    cwG = clamp(cwG * (0.7 + 0.3 * cwN(cwP * vec3f(1.5, 5.0, 0.9) + 3.0)) * (1.35 - 0.75 * smoothstep(0.3, 0.8, cwP.y / uniforms.carWear[0].w)) * (1.0 + 0.5 * cwNear), 0.0, 0.5);
    let cwLum = dot(cwAlb, vec3f(0.3, 0.59, 0.11));
    cwAlb = mix(cwAlb, vec3f(cwLum), cwG * 0.7);
    cwAlb = cwAlb * (1.0 - cwG) + vec3f(0.03) * cwG;
    let cwCloud = cwN(cwP * vec3f(2.0, 3.0, 1.1) + 5.0) * 0.7 + cwN(cwP * vec3f(4.0, 8.0, 2.2)) * 0.3;
    let cwU = max(abs(cwP.z - uniforms.carWear[3].w) - 1.4, 0.0) + (cwCloud - 0.5) * 0.35;
    let cwEnd = 1.0 - smoothstep(0.0, ${F(WK.sootLen)}, cwU);
    let cwSootV = cwK7 * ${F(WK.sootMax)} * (0.7 + 0.3 * cwCloud) * max(cwEnd, (1.0 - smoothstep(0.0, 0.35, cwDm)) * 0.3);
    let cwWreck = cwWr * ${F(WK.wreckMax)} * (0.65 + 0.35 * cwCloud) * (0.35 + 0.65 * (1.0 - smoothstep(0.0, ${F(WK.wreckLen)}, cwU)));
    let cwSoot = clamp(max(cwSootV, cwWreck), 0.0, 0.85);
    cwAlb = cwAlb * (1.0 - cwSoot);
    surfaceAlbedo = max(cwAlb, vec3f(0.0));
    cwKClear = 1.0 - clamp(0.6 * cwScuff + 0.9 * cwIn + 0.95 * cwMetal + 0.5 * cwG + 0.8 * cwSoot, 0.0, 0.97);
    cwKBase = 1.0 - clamp(0.5 * cwIn + 0.4 * cwG + 0.5 * cwSoot, 0.0, 0.8);
  }
}
#endif
`;
const GLSL_WEAR_FINAL = `
#ifdef CAR_WEAR
if (carWear[0].x > 0.5) {
#ifdef SPECULARTERM
  finalSpecularScaled *= cwKClear;
#endif
#ifdef CLEARCOAT
  finalClearCoatScaled *= cwKClear;
#endif
#ifdef REFLECTION
  finalRadianceScaled *= cwKBase;
#ifdef CLEARCOAT
  clearcoatOut.finalClearCoatRadianceScaled *= cwKClear;
#endif
#endif
}
#endif
`;
const WGSL_WEAR_FINAL = `
#ifdef CAR_WEAR
if (uniforms.carWear[0].x > 0.5) {
#ifdef SPECULARTERM
  finalSpecularScaled = finalSpecularScaled * cwKClear;
#endif
#ifdef CLEARCOAT
  finalClearCoatScaled = finalClearCoatScaled * cwKClear;
#endif
#ifdef REFLECTION
  finalRadianceScaled = finalRadianceScaled * cwKBase;
#ifdef CLEARCOAT
  clearcoatOut.finalClearCoatRadianceScaled = clearcoatOut.finalClearCoatRadianceScaled * cwKClear;
#endif
#endif
}
#endif
`;

// Spawn-protection shimmer (v28): a cool blue-white fresnel emissive added to the emissive term (before the final composition). One uniform (carShield.x
// = strength 0..1, 0 = off), no varyings, always compiled (CAR_SHIELD) so a value change never recompiles.
const GLSL_SHIELD = `
#ifdef CAR_SHIELD
if (carShield.x > 0.001) {
  float csF = pow(1.0 - clamp(abs(dot(normalize(vEyePosition.xyz - vPositionW), normalW)), 0.0, 1.0), 2.0);
  finalEmissive += vec3(0.35, 0.65, 1.0) * carShield.x * (0.25 + 0.75 * csF) * 0.7;
}
#endif
${GLSL_WEAR_FINAL}
`;
const WGSL_SHIELD = `
#ifdef CAR_SHIELD
if (uniforms.carShield.x > 0.001) {
  let csF = pow(1.0 - clamp(abs(dot(normalize(scene.vEyePosition.xyz - fragmentInputs.vPositionW), normalW)), 0.0, 1.0), 2.0);
  finalEmissive = finalEmissive + vec3f(0.35, 0.65, 1.0) * uniforms.carShield.x * (0.25 + 0.75 * csF) * 0.7;
}
#endif
${WGSL_WEAR_FINAL}
`;

const GLSL_BODY = `
${GLSL_WEAR_BODY}
#ifdef CAR_FLAKE
{
  vec3 cpP = (carFlakeInv * vec4(vPositionW, 1.0)).xyz / carFlake.x;
  vec3 cpFw = fwidth(cpP);
  float cpAmp = 1.0 - smoothstep(carFlake2.x, carFlake2.y, max(cpFw.x, max(cpFw.y, cpFw.z)));
  vec3 cpH = cpHash(floor(cpP));
  vec3 cpDirO = cpH * 2.0 - 1.0;
  vec3 cpDirW = cpDirO * mat3(carFlakeInv); // object -> world direction (rigid transform: transpose of the inverse)
  cpDirW -= normalW * dot(cpDirW, normalW);
  normalW = normalize(normalW + cpDirW * (carFlake.y * cpAmp));
  surfaceAlbedo *= 1.0 + carFlake.z * cpAmp * (cpH.z * 2.0 - 1.0);
}
#endif
`;
const WGSL_BODY = `
${WGSL_WEAR_BODY}
#ifdef CAR_FLAKE
{
  let cpP = (uniforms.carFlakeInv * vec4f(fragmentInputs.vPositionW, 1.0)).xyz / uniforms.carFlake.x;
  let cpFw = fwidth(cpP);
  let cpAmp = 1.0 - smoothstep(uniforms.carFlake2.x, uniforms.carFlake2.y, max(cpFw.x, max(cpFw.y, cpFw.z)));
  let cpH = cpHash(floor(cpP));
  let cpDirO = cpH * 2.0 - 1.0;
  let cpInv3 = mat3x3f(uniforms.carFlakeInv[0].xyz, uniforms.carFlakeInv[1].xyz, uniforms.carFlakeInv[2].xyz);
  var cpDirW = cpDirO * cpInv3;
  cpDirW = cpDirW - normalW * dot(cpDirW, normalW);
  normalW = normalize(normalW + cpDirW * (uniforms.carFlake.y * cpAmp));
  surfaceAlbedo = surfaceAlbedo * (1.0 + uniforms.carFlake.z * cpAmp * (cpH.z * 2.0 - 1.0));
}
#endif
`;

export class CarPaintPlugin extends MaterialPluginBase {
  private readonly inv = new Matrix();
  /** Spawn-protection shimmer strength 0..1 (uniform only: changing it never recompiles). */
  shield = 0;
  /** The wear uniform array (surfaceWear.ts packWear), WEAR_COUNT vec4. Written only by `setWear`; an inactive car has [0].x = 0. */
  private readonly wear = new Float32Array(WEAR_FLOATS);
  private wearSet = false;

  constructor(
    material: Material,
    private readonly params: FlakeParams,
    /** Compile the wear block in (race cars built with damage geometry). It stays compiled: damage and the setting only change uniforms. */
    private readonly withWear = false,
  ) {
    super(material, "CarPaint", 220, { CAR_FLAKE: false, CAR_SHIELD: true, CAR_WEAR: false });
    this.registerForExtraEvents = true; // hardBindForSubMesh
    this._enable(true);
  }

  override getClassName(): string {
    return "CarPaintPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    const d = defines as unknown as Record<string, unknown>;
    d.CAR_FLAKE = this.params.normal > 0 || this.params.sparkle > 0;
    d.CAR_SHIELD = true;
    d.CAR_WEAR = this.withWear;
  }

  /** Sets the wear uniforms (a pack from surfaceWear.ts); takes effect on the next draw, never recompiles. */
  setWear(packed: Float32Array): void {
    this.wear.set(packed);
    this.wearSet = true;
  }

  /** Turns the wear block off (uniform branch). */
  clearWear(): void {
    this.wear[0] = 0;
  }

  override getUniforms(): {
    ubo: { name: string; size: number; type: string; arraySize?: number }[];
    fragment: string;
  } {
    const ubo: { name: string; size: number; type: string; arraySize?: number }[] = [
      { name: "carFlakeInv", size: 16, type: "mat4" },
      { name: "carFlake", size: 4, type: "vec4" },
      { name: "carFlake2", size: 4, type: "vec4" },
      { name: "carShield", size: 4, type: "vec4" },
    ];
    if (this.withWear) ubo.push({ name: "carWear", size: 4, type: "vec4", arraySize: WEAR_COUNT });
    return {
      ubo,
      fragment:
        "#if defined(CAR_FLAKE) || defined(CAR_WEAR)\nuniform mat4 carFlakeInv;\n#endif\n#ifdef CAR_FLAKE\nuniform vec4 carFlake;\nuniform vec4 carFlake2;\n#endif\nuniform vec4 carShield;" +
        (this.withWear ? `\n#ifdef CAR_WEAR\nuniform vec4 carWear[${WEAR_COUNT}];\n#endif` : ""),
    };
  }

  /** Runs on every bind (the mesh moves every frame; the regular bindForSubMesh is skipped for a cached material). */
  override hardBindForSubMesh(
    uniformBuffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    subMesh.getRenderingMesh().getWorldMatrix().invertToRef(this.inv);
    const p = this.params;
    uniformBuffer.updateMatrix("carFlakeInv", this.inv);
    uniformBuffer.updateFloat4("carFlake", p.size, p.normal, p.sparkle, 0);
    uniformBuffer.updateFloat4("carFlake2", p.fadeStart, p.fadeEnd, 0, 0);
    uniformBuffer.updateFloat4("carShield", this.shield, 0, 0, 0);
    // a car that was never damaged writes nothing (the buffer starts at zero: the block is off); after that the whole array (a static
    // buffer compares and uploads only a change)
    if (this.withWear && this.wearSet) uniformBuffer.updateFloatArray("carWear", this.wear);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFS : GLSL_DEFS,
      CUSTOM_FRAGMENT_UPDATE_ALPHA: wgsl ? WGSL_BODY : GLSL_BODY,
      CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: wgsl ? WGSL_SHIELD : GLSL_SHIELD,
    };
  }
}
