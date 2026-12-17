// Unit suites: the light shaft maths (effects/lightShaftMath.ts). Pure logic.
import { TUNING } from "../config/tuning";
import {
  SHAFT_SCENE_GAIN,
  SHAFT_TAP_GAIN,
  newShaftMap,
  rayToSpriteUv,
  shaftMap,
  shaftsActive,
  spriteAB,
  spriteCore,
  spriteCorona,
  spriteHalfTan,
  spriteRadiance,
} from "../effects/lightShaftMath";
import type { SpriteProfile } from "../effects/lightShaftMath";
import { newSunScreenState, projectSun } from "../effects/sunGlareMath";
import type { SunScreenState } from "../effects/sunGlareMath";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

const TAN_Y = Math.tan(0.4);
const TAN_X = TAN_Y * (16 / 9);
const SP = TUNING.graphics.sun.sprite;
const HALF = spriteHalfTan(SP.quadAngle, 1);
const PROFILE: SpriteProfile = {
  coreRadius: SP.coreRadius,
  limb: SP.limb,
  coronaTight: SP.coronaTight,
  coronaWide: SP.coronaWide,
  coreGain: SP.coreGain,
  coronaGain: SP.coronaGain,
  coreWhite: SP.coreWhite,
};

/** Camera looking down +z (right +x, up +y); the sun `ang` radians right of the axis and `elev` above it. */
function project(ang: number, elev = 0): SunScreenState {
  const out = newSunScreenState();
  const sx = Math.sin(ang) * Math.cos(elev);
  const sy = Math.sin(elev);
  const sz = Math.cos(ang) * Math.cos(elev);
  projectSun(out, 0, 0, 1, 1, 0, 0, 0, 1, 0, sx, sy, sz, TAN_X, TAN_Y);
  return out;
}

/** The sprite fragment shader of SunGlare.ts, retyped (smoothstep and all), for one channel. */
function reference(r: number, sun: number): number {
  const ss = (a: number, b: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const core = 1 - ss(SP.coreRadius - SP.limb, SP.coreRadius + SP.limb, r);
  const win = 1 - ss(0.55, 1.0, r);
  const rt = r / SP.coronaTight;
  const corona = (0.62 / (1 + rt * rt) + 0.38 * Math.exp(-r * SP.coronaWide)) * win;
  const coreCol = sun * (1 - SP.coreWhite) + SP.coreWhite;
  return coreCol * (core * SP.coreGain) + sun * (corona * SP.coronaGain);
}

function profileChecks(r: UnitRecorder): void {
  let worst = 0;
  for (const rad of [0, 0.02, 0.05, 0.1, 0.13, 0.2, 0.4, 0.55, 0.7, 0.9, 0.999, 1]) {
    for (const sun of [0.3, 0.8, 1]) {
      const a = spriteRadiance(rad, PROFILE, sun);
      const b = reference(rad, sun);
      worst = Math.max(worst, Math.abs(a - b) / Math.max(1, Math.abs(b)));
    }
  }
  r.ok("shafts: the profile equals the sprite shader's formula", worst < 1e-12, `${worst}`);
  r.ok("shafts: the profile is 0 at the quad's border", spriteRadiance(1, PROFILE, 0.9) < 1e-9);
  r.ok(
    "shafts: the core is hot and the corona weaker",
    spriteCore(0, PROFILE) === 1 && spriteCorona(0.5, PROFILE) < 0.2,
  );
  r.ok(
    "shafts: the profile falls with the radius",
    spriteRadiance(0.05, PROFILE, 0.9) > spriteRadiance(0.3, PROFILE, 0.9) &&
      spriteRadiance(0.3, PROFILE, 0.9) > spriteRadiance(0.8, PROFILE, 0.9),
  );
  r.ok("shafts: Babylon's composite constants", Math.abs(SHAFT_SCENE_GAIN - 1.1) < 1e-12 && SHAFT_TAP_GAIN === 0.4);
}

function uvChecks(r: UnitRecorder): void {
  const m = newShaftMap();
  const ab = { a: 0, b: 0 };
  const uv = { u: 0, v: 0 };

  // sun straight ahead: the sun's own pixel is the sprite centre, the border is quadAngle / 2 away
  const s0 = project(0);
  shaftMap(m, s0, TAN_X, TAN_Y, HALF);
  spriteAB(ab, m, s0.u, s0.v);
  r.ok("shafts: uv is the centre at the sun direction", Math.abs(ab.a) < 1e-12 && Math.abs(ab.b) < 1e-12);
  const half = SP.quadAngle / 2;
  const ndc = Math.tan(half) / TAN_X; // ndc.x of a ray quadAngle / 2 off the axis
  spriteAB(ab, m, 0.5 + ndc * 0.5, 0.5);
  r.ok("shafts: uv reaches the border at quadAngle / 2", Math.abs(ab.a - 1) < 1e-9, `${ab.a}`);
  const ndcY = Math.tan(half) / TAN_Y;
  spriteAB(ab, m, 0.5, 0.5 - ndcY * 0.5);
  r.ok("shafts: the border is symmetric in v", Math.abs(ab.b + 1) < 1e-9, `${ab.b}`);

  // the shader's shortcut against the geometric ray / plane intersection, with a rotated camera and an off axis sun
  const yaw = 0.7;
  const pitch = -0.25;
  const norm = (v: number[]): number[] => {
    const l = Math.hypot(v[0]!, v[1]!, v[2]!);
    return [v[0]! / l, v[1]! / l, v[2]! / l];
  };
  const cross = (a: number[], b: number[]): number[] => [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
  const fwd = norm([Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)]);
  const right = norm(cross([0, 1, 0], fwd));
  const up = norm(cross(fwd, right));
  const toward = norm([
    fwd[0]! + 0.18 * right[0]! + 0.09 * up[0]!,
    fwd[1]! + 0.18 * right[1]! + 0.09 * up[1]!,
    fwd[2]! + 0.18 * right[2]! + 0.09 * up[2]!,
  ]);
  const s = newSunScreenState();
  projectSun(
    s,
    fwd[0]!,
    fwd[1]!,
    fwd[2]!,
    right[0]!,
    right[1]!,
    right[2]!,
    up[0]!,
    up[1]!,
    up[2]!,
    toward[0]!,
    toward[1]!,
    toward[2]!,
    TAN_X,
    TAN_Y,
  );
  shaftMap(m, s, TAN_X, TAN_Y, HALF);
  let worst = 0;
  for (let i = 0; i < 25; i++) {
    const px = 0.04 + (i % 5) * 0.23;
    const py = 0.06 + Math.floor(i / 5) * 0.22;
    const nx = px * 2 - 1;
    const ny = py * 2 - 1;
    const d = [0, 1, 2].map((k) => fwd[k]! + right[k]! * nx * TAN_X + up[k]! * ny * TAN_Y);
    rayToSpriteUv(uv, d, fwd, right, up, toward, HALF);
    spriteAB(ab, m, px, py);
    worst = Math.max(worst, Math.abs(ab.a - (uv.u - 0.5) * 2), Math.abs(ab.b - (uv.v - 0.5) * 2));
  }
  r.ok("shafts: the shader's uv equals the ray / quad intersection", worst < 1e-9, `${worst}`);
  rayToSpriteUv(uv, toward, fwd, right, up, toward, HALF);
  r.ok("shafts: the sun ray maps to 0.5, 0.5", Math.abs(uv.u - 0.5) < 1e-12 && Math.abs(uv.v - 0.5) < 1e-12);
  r.ok(
    "shafts: the quad's half angle follows the disc scale",
    spriteHalfTan(0.34, 2) > spriteHalfTan(0.34, 1) && spriteHalfTan(0.34, 99) === spriteHalfTan(0.34, 2),
  );
}

function activeChecks(r: UnitRecorder): void {
  const on = (s: SunScreenState): boolean => shaftsActive(s, TAN_X, TAN_Y, HALF);
  r.ok("shafts: active with the sun ahead", on(project(0)));
  r.ok("shafts: active with the sun on screen near the edge", on(project(Math.atan(0.95 * TAN_X))));
  // the quad's half width in ndc.x at the sun is HALF / (cf * TAN_X): just inside / outside the edge of its reach
  const reach = HALF / TAN_X;
  r.ok(
    "shafts: active with the sun just off the edge, the quad still touching",
    on(project(Math.atan((1 + reach * 0.7) * TAN_X))),
  );
  r.ok("shafts: inactive with the sun far enough off the edge", !on(project(Math.atan((1 + reach * 1.6) * TAN_X))));
  r.ok("shafts: inactive with the sun behind the camera", !on(project(Math.PI)));
  r.ok("shafts: inactive with the sun beside the camera", !on(project(Math.PI / 2)));
  const bad = newSunScreenState();
  bad.u = NaN;
  bad.facing = 1;
  r.ok("shafts: inactive for non-finite input", !on(bad));
  r.ok("shafts: inactive for a degenerate lens", !shaftsActive(project(0), 0, 0, HALF));
  // continuity: sliding the sun off the screen, the profile is 0 where the test turns false
  const m = newShaftMap();
  let lastActive = true;
  let flips = 0;
  let edgeMax = 0;
  for (let i = 0; i <= 200; i++) {
    const nd = 0.9 + (i / 200) * 0.6;
    const s = project(Math.atan(nd * TAN_X));
    shaftMap(m, s, TAN_X, TAN_Y, HALF);
    const a = on(s);
    if (a !== lastActive) {
      flips++;
      // at the flip the nearest screen pixel (u = 1) must read radius ~ 1: no visible pop
      const rr = Math.hypot(m.kx * (1 - m.u), m.ky * (0.5 - m.v));
      edgeMax = Math.max(edgeMax, Math.abs(rr - 1));
      r.ok(
        "shafts: the radiance is ~0 where the test flips",
        spriteRadiance(rr, PROFILE, 0.9) < 0.05,
        `${spriteRadiance(rr, PROFILE, 0.9)}`,
      );
    }
    lastActive = a;
  }
  r.ok("shafts: one on -> off flip while the sun leaves the screen", flips === 1, `${flips}`);
  r.ok("shafts: the flip sits at the sprite's rim", edgeMax < 0.02, `${edgeMax}`);
}

export function shaftSuites(): UnitSuite[] {
  return [
    { name: "unit: light shaft profile", run: profileChecks },
    { name: "unit: light shaft quad mapping", run: uvChecks },
    { name: "unit: light shaft active", run: activeChecks },
  ];
}
