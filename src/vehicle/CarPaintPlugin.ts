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
// One anisotropic scratch layer. a = metres along the scratches, b = metres across, fb = pixel footprint across (m).
// Lines of a cell row, each a run of short segments with tapered ends and a slight drift; coverage shrinks as a line goes sub-pixel.
float cwScr(float a,float b,float freq,float len,float dens,float seed,float fb){
  float bb=b*freq; float ci=floor(bb);
  float h1=cwH2(vec2(ci,seed)); float h2=cwH2(vec2(ci+17.0,seed));
  float aa=a/len+h1*13.1; float si=floor(aa); float u=aa-si;
  float key=ci*1.7+si;
  float hs=cwH2(vec2(key,seed+3.0));
  float off=0.25+0.5*h2+(h1-0.5)*0.12*(u-0.5)*len*freq;
  float across=abs(fract(bb)-off);
  float th=0.07+0.1*h1;
  float wpx=max(fb*freq,1e-4);
  float cov=clamp((th+0.5*wpx-across)/wpx,0.0,1.0)*min(1.0,th/wpx);
  float st=cwH2(vec2(key,seed+9.0))*0.35;
  float en=st+0.3+0.6*cwH2(vec2(key,seed+5.0));
  float tap=smoothstep(st,st+0.18,u)*(1.0-smoothstep(en-0.25,en,u));
  return cov*step(1.0-dens,hs)*tap;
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
fn cwScr(a: f32, b: f32, freq: f32, len: f32, dens: f32, seed: f32, fb: f32) -> f32 {
  let bb = b*freq; let ci = floor(bb);
  let h1 = cwH2(vec2f(ci,seed)); let h2 = cwH2(vec2f(ci+17.0,seed));
  let aa = a/len+h1*13.1; let si = floor(aa); let u = aa-si;
  let key = ci*1.7+si;
  let hs = cwH2(vec2f(key,seed+3.0));
  let off = 0.25+0.5*h2+(h1-0.5)*0.12*(u-0.5)*len*freq;
  let across = abs(fract(bb)-off);
  let th = 0.07+0.1*h1;
  let wpx = max(fb*freq,1e-4);
  let cov = clamp((th+0.5*wpx-across)/wpx,0.0,1.0)*min(1.0,th/wpx);
  let st = cwH2(vec2f(key,seed+9.0))*0.35;
  let en = st+0.3+0.6*cwH2(vec2f(key,seed+5.0));
  let tap = smoothstep(st,st+0.18,u)*(1.0-smoothstep(en-0.25,en,u));
  return cov*step(1.0-dens,hs)*tap;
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
    // ---- how near a fold line or a dent
    float cwDm = 9.0;
    float cwDent = 0.0;
    for (int s = 0; s < 2; s++) {
      float sec = s == 0 ? cwI0 : cwI1;
      int base = 4 + int(sec) * 3;
      cwDm = min(cwDm, abs(dot(carWear[base].xyz, cwP) - carWear[base].w));
      cwDm = min(cwDm, abs(dot(carWear[base + 1].xyz, cwP) - carWear[base + 1].w));
      cwDm = min(cwDm, abs(dot(carWear[base + 2].xyz, cwP) - carWear[base + 2].w));
      for (int j = 0; j < 2; j++) {
        vec4 dn = carWear[28 + int(sec) * 2 + j];
        if (dn.w > 0.01) {
          float r = length(cwP - dn.xyz);
          float rim = (r - dn.w * 0.85) / (0.2 * dn.w + 0.02);
          cwDent = max(cwDent, exp(-rim * rim) * 0.9 + (r < dn.w * 0.85 ? 0.12 : 0.0));
        }
      }
    }
    if (cwRoof > 0.01) {
      for (int j = 0; j < 4; j++) {
        bool side = (j % 2 == 0) ? cwP.x > 0.0 : cwP.x < 0.0;
        if (side) cwDm = min(cwDm, abs(dot(carWear[44 + j].xyz, cwP) - carWear[44 + j].w) + (1.0 - cwRoof) * 0.3);
      }
    }
    float cwRid = clamp(max(exp(-(cwDm * cwDm) / 0.0072), cwDent), 0.0, 1.0);
    // ---- scratches: in the plane the surface faces, along the direction of the hit (the flank: along the car; an end: fanning out from the struck corner)
    vec3 cwW = pow(abs(cwNo), vec3(4.0));
    cwW /= (cwW.x + cwW.y + cwW.z);
    float cwHx = carWear[3].z;
    float cwHz = carWear[3].w;
    float cwL1 = 0.0; float cwL2 = 0.0; float cwL3 = 0.0; float cwWs = 0.0; float cwSn = 0.0;
    float cwK2 = smoothstep(1.4, 2.6, cwLv);
    float cwK3 = smoothstep(3.3, 4.6, cwLv);
    for (int pl = 0; pl < 3; pl++) {
      float w = pl == 0 ? cwW.x : (pl == 1 ? cwW.y : cwW.z);
      if (w > 0.15) {
        float a; float b; float fb = cwFp;
        if (pl == 0) { a = cwP.z; b = cwP.y - 0.05 * cwP.z; }
        else if (pl == 1) { float dz = max(abs(cwP.z - cwHz), 0.3); a = dz; b = 1.4 * (cwP.x - cwHx) / dz; fb = cwFp * 1.4 / dz; }
        else { vec2 dd = vec2(cwP.x - cwHx, cwP.y - 0.12); a = length(dd); b = 1.4 * atan(dd.x, dd.y); fb = cwFp * 1.4 / max(a, 0.2); }
        float pm = smoothstep(0.3, 0.7, cwN(vec3(a * 6.0, b * 6.0, 3.7)));
        float pm2 = smoothstep(0.35, 0.75, cwN(vec3(a * 9.0, b * 9.0, 8.1)));
        cwL1 += w * pm * cwScr(a, b, 34.0, 0.16, 0.34, 1.0, fb);
        cwL2 += w * pm2 * cwScr(a, b + 0.37, 71.0, 0.07, 0.3, 5.0, fb);
        if (cwK2 > 0.01) cwL3 += w * pm * cwScr(a, b + 0.11, 24.0, 0.22, 0.3, 9.0, fb);
        if (cwK3 > 0.01) cwSn += w * (cwN(vec3(a * 8.0, b * 36.0, 1.7)) * 0.6 + cwN(vec3(a * 21.0, b * 90.0, 5.3)) * 0.4);
        cwWs += w;
      }
    }
    cwWs = max(cwWs, 0.001);
    float cwAmp = 1.0 - smoothstep(0.012, 0.03, cwFp);
    cwL1 = mix(0.05, cwL1 / cwWs, cwAmp);
    cwL2 = mix(0.03, cwL2 / cwWs, cwAmp);
    cwL3 = mix(0.03, cwL3 / cwWs, cwAmp);
    cwSn = cwSn / cwWs;
    // ---- levels
    float cwK1 = smoothstep(0.05, 1.0, cwLv);
    float cwK4 = smoothstep(5.8, 6.9, cwLv);
    vec3 cwAlb = surfaceAlbedo;
    cwAlb = mix(cwAlb, vec3(0.46, 0.47, 0.49), clamp(cwL1 * cwK1 * (0.55 + 0.9 * cwRid * cwK2), 0.0, 0.85));
    cwAlb = mix(cwAlb, vec3(0.5, 0.51, 0.53), clamp(cwL2 * cwK1 * 0.4, 0.0, 0.5));
    float cwPrimer = clamp(cwL3 * cwK2 * (0.25 + 0.9 * cwRid) * 1.3, 0.0, 0.92);
    float cwBand = cwK3 * cwRid * cwSn * 0.8;
    float cwPr2 = smoothstep(0.3, 0.42, cwBand);
    float cwBare = smoothstep(0.5, 0.58, cwBand);
    float cwChip = smoothstep(0.74, 0.8, cwN(cwP * 70.0 + 7.0)) * cwK3 * (0.1 + 0.9 * cwRid) * (1.0 - smoothstep(0.008, 0.02, cwFp));
    cwBare = max(cwBare, cwChip);
    cwPrimer = max(cwPrimer, cwPr2);
    vec3 cwPrimerCol = vec3(0.17, 0.175, 0.19);
    vec3 cwMetal = vec3(0.42, 0.43, 0.45);
    cwAlb = mix(cwAlb, cwPrimerCol, cwPrimer * 0.9);
    float cwDull = cwK3 * 0.8;
    cwAlb = mix(cwAlb, cwAlb * 0.82 + vec3(0.05), cwDull * 0.5 * (0.5 + 0.5 * cwN(cwP * 5.0)));
    cwAlb = mix(cwAlb, cwMetal * (0.8 + 0.4 * cwN(cwP * 40.0)), cwBare);
    float cwPat = cwSn * 0.55 + cwN(cwP * 7.0) * 0.45;
    float cwBare7 = cwK4 * smoothstep(0.6, 0.68, cwPat + 0.1 * (cwLv - 6.5)) * (0.3 + 0.7 * cwRid);
    cwAlb = mix(cwAlb, cwMetal * (0.75 + 0.5 * cwN(cwP * 33.0)), cwBare7);
    float cwSoot = cwK4 * smoothstep(0.3, 0.75, cwN(cwP * 3.5 + 2.0) * 0.7 + cwN(cwP * 11.0) * 0.3 + 0.2);
    cwSoot = max(cwSoot, cwWr * (0.55 + 0.45 * cwN(cwP * 5.0 + 4.0)));
    cwAlb *= 1.0 - 0.9 * cwSoot;
    surfaceAlbedo = max(cwAlb, vec3(0.0));
    float cwBareAll = max(cwBare, cwBare7);
    cwKClear = 1.0 - clamp(0.95 * cwBareAll + 0.8 * cwPrimer + 0.6 * cwDull + 0.9 * cwSoot, 0.0, 0.97);
    cwKBase = 1.0 - clamp(0.6 * cwPrimer + 0.5 * cwSoot + 0.3 * cwDull, 0.0, 0.8);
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
    var cwDent = 0.0;
    for (var s = 0; s < 2; s = s + 1) {
      let sec = select(cwI1, cwI0, s == 0);
      let base = 4 + i32(sec) * 3;
      cwDm = min(cwDm, abs(dot(uniforms.carWear[base].xyz, cwP) - uniforms.carWear[base].w));
      cwDm = min(cwDm, abs(dot(uniforms.carWear[base + 1].xyz, cwP) - uniforms.carWear[base + 1].w));
      cwDm = min(cwDm, abs(dot(uniforms.carWear[base + 2].xyz, cwP) - uniforms.carWear[base + 2].w));
      for (var j = 0; j < 2; j = j + 1) {
        let dn = uniforms.carWear[28 + i32(sec) * 2 + j];
        if (dn.w > 0.01) {
          let r = length(cwP - dn.xyz);
          let rim = (r - dn.w * 0.85) / (0.2 * dn.w + 0.02);
          cwDent = max(cwDent, exp(-rim * rim) * 0.9 + select(0.0, 0.12, r < dn.w * 0.85));
        }
      }
    }
    if (cwRoof > 0.01) {
      for (var j = 0; j < 4; j = j + 1) {
        let side = select((cwP.x < 0.0), (cwP.x > 0.0), (j % 2) == 0);
        if (side) { cwDm = min(cwDm, abs(dot(uniforms.carWear[44 + j].xyz, cwP) - uniforms.carWear[44 + j].w) + (1.0 - cwRoof) * 0.3); }
      }
    }
    let cwRid = clamp(max(exp(-(cwDm * cwDm) / 0.0072), cwDent), 0.0, 1.0);
    var cwW = pow(abs(cwNo), vec3f(4.0));
    cwW = cwW / (cwW.x + cwW.y + cwW.z);
    let cwHx = uniforms.carWear[3].z;
    let cwHz = uniforms.carWear[3].w;
    var cwL1 = 0.0; var cwL2 = 0.0; var cwL3 = 0.0; var cwWs = 0.0; var cwSn = 0.0;
    let cwK2 = smoothstep(1.4, 2.6, cwLv);
    let cwK3 = smoothstep(3.3, 4.6, cwLv);
    for (var pl = 0; pl < 3; pl = pl + 1) {
      let w = select(select(cwW.z, cwW.y, pl == 1), cwW.x, pl == 0);
      if (w > 0.15) {
        var a = 0.0; var b = 0.0; var fb = cwFp;
        if (pl == 0) { a = cwP.z; b = cwP.y - 0.05 * cwP.z; }
        else if (pl == 1) { let dz = max(abs(cwP.z - cwHz), 0.3); a = dz; b = 1.4 * (cwP.x - cwHx) / dz; fb = cwFp * 1.4 / dz; }
        else { let dd = vec2f(cwP.x - cwHx, cwP.y - 0.12); a = length(dd); b = 1.4 * atan2(dd.x, dd.y); fb = cwFp * 1.4 / max(a, 0.2); }
        let pm = smoothstep(0.3, 0.7, cwN(vec3f(a * 6.0, b * 6.0, 3.7)));
        let pm2 = smoothstep(0.35, 0.75, cwN(vec3f(a * 9.0, b * 9.0, 8.1)));
        cwL1 = cwL1 + w * pm * cwScr(a, b, 34.0, 0.16, 0.34, 1.0, fb);
        cwL2 = cwL2 + w * pm2 * cwScr(a, b + 0.37, 71.0, 0.07, 0.3, 5.0, fb);
        if (cwK2 > 0.01) { cwL3 = cwL3 + w * pm * cwScr(a, b + 0.11, 24.0, 0.22, 0.3, 9.0, fb); }
        if (cwK3 > 0.01) { cwSn = cwSn + w * (cwN(vec3f(a * 8.0, b * 36.0, 1.7)) * 0.6 + cwN(vec3f(a * 21.0, b * 90.0, 5.3)) * 0.4); }
        cwWs = cwWs + w;
      }
    }
    cwWs = max(cwWs, 0.001);
    let cwAmp = 1.0 - smoothstep(0.012, 0.03, cwFp);
    cwL1 = mix(0.05, cwL1 / cwWs, cwAmp);
    cwL2 = mix(0.03, cwL2 / cwWs, cwAmp);
    cwL3 = mix(0.03, cwL3 / cwWs, cwAmp);
    cwSn = cwSn / cwWs;
    let cwK1 = smoothstep(0.05, 1.0, cwLv);
    let cwK4 = smoothstep(5.8, 6.9, cwLv);
    var cwAlb = surfaceAlbedo;
    cwAlb = mix(cwAlb, vec3f(0.46, 0.47, 0.49), clamp(cwL1 * cwK1 * (0.55 + 0.9 * cwRid * cwK2), 0.0, 0.85));
    cwAlb = mix(cwAlb, vec3f(0.5, 0.51, 0.53), clamp(cwL2 * cwK1 * 0.4, 0.0, 0.5));
    var cwPrimer = clamp(cwL3 * cwK2 * (0.25 + 0.9 * cwRid) * 1.3, 0.0, 0.92);
    let cwBand = cwK3 * cwRid * cwSn * 0.8;
    let cwPr2 = smoothstep(0.3, 0.42, cwBand);
    var cwBare = smoothstep(0.5, 0.58, cwBand);
    let cwChip = smoothstep(0.74, 0.8, cwN(cwP * 70.0 + 7.0)) * cwK3 * (0.1 + 0.9 * cwRid) * (1.0 - smoothstep(0.008, 0.02, cwFp));
    cwBare = max(cwBare, cwChip);
    cwPrimer = max(cwPrimer, cwPr2);
    let cwPrimerCol = vec3f(0.17, 0.175, 0.19);
    let cwMetal = vec3f(0.42, 0.43, 0.45);
    cwAlb = mix(cwAlb, cwPrimerCol, cwPrimer * 0.9);
    let cwDull = cwK3 * 0.8;
    cwAlb = mix(cwAlb, cwAlb * 0.82 + vec3f(0.05), cwDull * 0.5 * (0.5 + 0.5 * cwN(cwP * 5.0)));
    cwAlb = mix(cwAlb, cwMetal * (0.8 + 0.4 * cwN(cwP * 40.0)), cwBare);
    let cwPat = cwSn * 0.55 + cwN(cwP * 7.0) * 0.45;
    let cwBare7 = cwK4 * smoothstep(0.6, 0.68, cwPat + 0.1 * (cwLv - 6.5)) * (0.3 + 0.7 * cwRid);
    cwAlb = mix(cwAlb, cwMetal * (0.75 + 0.5 * cwN(cwP * 33.0)), cwBare7);
    var cwSoot = cwK4 * smoothstep(0.3, 0.75, cwN(cwP * 3.5 + 2.0) * 0.7 + cwN(cwP * 11.0) * 0.3 + 0.2);
    cwSoot = max(cwSoot, cwWr * (0.55 + 0.45 * cwN(cwP * 5.0 + 4.0)));
    cwAlb = cwAlb * (1.0 - 0.9 * cwSoot);
    surfaceAlbedo = max(cwAlb, vec3f(0.0));
    let cwBareAll = max(cwBare, cwBare7);
    cwKClear = 1.0 - clamp(0.95 * cwBareAll + 0.8 * cwPrimer + 0.6 * cwDull + 0.9 * cwSoot, 0.0, 0.97);
    cwKBase = 1.0 - clamp(0.6 * cwPrimer + 0.5 * cwSoot + 0.3 * cwDull, 0.0, 0.8);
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
