// Unit suites: the gatling impact maths (effects/gunFxMath.ts). Pure logic.
import {
  GROUND_SPREAD,
  MIN_BOUNCE_Y,
  PUFF_ALPHA,
  PUFF_END,
  PUFF_START,
  coneDir,
  flashAlpha,
  puffAlpha,
  puffSize,
  reflectDir,
  sparkAlpha,
  sparkColor,
  sparkSpeed,
  streakLength,
} from "../effects/gunFxMath";
import type { Vec3 } from "../effects/gunFxMath";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

function ricochetChecks(r: UnitRecorder): void {
  const ref: Vec3 = [0, 0, 0];
  const out: Vec3 = [0, 0, 0];
  let seed = 7;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let allUp = true;
  let maxAng = 0;
  let unit = true;
  let keepsHeading = true;
  for (let i = 0; i < 400; i++) {
    const a = rnd() * Math.PI * 2;
    const el = 0.05 + rnd() * 1.4; // incoming elevation below the horizon
    const dx = Math.cos(a) * Math.cos(el);
    const dz = Math.sin(a) * Math.cos(el);
    const dy = -Math.sin(el);
    reflectDir(dx, dy, dz, ref);
    if (!(ref[1] > 0)) allUp = false;
    if (Math.abs(Math.hypot(ref[0], ref[1], ref[2]) - 1) > 1e-9) unit = false;
    if (ref[0] * dx + ref[2] * dz < 0) keepsHeading = false;
    for (let k = 0; k < 5; k++) {
      coneDir(ref[0], ref[1], ref[2], GROUND_SPREAD, rnd(), rnd(), out);
      if (!(out[1] > 0)) allUp = false;
      if (Math.abs(Math.hypot(out[0], out[1], out[2]) - 1) > 1e-9) unit = false;
      const dot = Math.min(1, ref[0] * out[0] + ref[1] * out[1] + ref[2] * out[2]);
      maxAng = Math.max(maxAng, Math.acos(dot));
    }
  }
  r.ok("gunfx: reflected sparks always go up", allUp);
  r.ok("gunfx: directions are unit vectors", unit);
  r.ok("gunfx: a ricochet keeps the horizontal heading", keepsHeading);
  r.ok("gunfx: sparks stay inside the spread cone", maxAng <= GROUND_SPREAD + 1e-6, `${maxAng}`);
  r.ok("gunfx: the cone is actually used", maxAng > GROUND_SPREAD * 0.9, `${maxAng}`);
  reflectDir(1, -0.2, 0, ref);
  r.ok("gunfx: a shallow ray is lifted to the minimum elevation", ref[1] >= MIN_BOUNCE_Y - 1e-9, `${ref[1]}`);
  reflectDir(0, -1, 0, ref);
  r.ok("gunfx: a vertical ray bounces straight up", Math.abs(ref[1] - 1) < 1e-9);
  let finite = true;
  for (const v of [
    [0, 0, 0],
    [0, 1, 0],
    [1e-12, 0, 0],
  ] as const) {
    reflectDir(v[0], v[1], v[2], ref);
    coneDir(ref[0], ref[1], ref[2], GROUND_SPREAD, 0.5, 0.5, out);
    if (![...ref, ...out].every(Number.isFinite)) finite = false;
  }
  r.ok("gunfx: zero-length and degenerate incoming directions give no NaN", finite);
}

function lookChecks(r: UnitRecorder): void {
  const c0: Vec3 = [0, 0, 0];
  const c1: Vec3 = [0, 0, 0];
  let mono = true;
  sparkColor(0, 1, c0);
  r.ok("gunfx: a fresh spark is HDR (blooms)", c0[0] > 1.2 && c0[1] > 1.2, c0.join(","));
  for (let i = 1; i <= 50; i++) {
    sparkColor((i - 1) / 50, 1, c0);
    sparkColor(i / 50, 1, c1);
    if (c1[0] > c0[0] || c1[1] > c0[1] || c1[2] > c0[2]) mono = false;
  }
  r.ok("gunfx: spark colour cools monotonically", mono);
  sparkColor(1, 1, c1);
  r.ok(
    "gunfx: a cooled spark is orange (red above green above blue)",
    c1[0] > c1[1] && c1[1] > c1[2] && c1[2] >= 0,
    c1.join(","),
  );
  sparkColor(0, 1.35, c1);
  r.ok("gunfx: heat scales the colour", c1[0] > 2.6);
  r.ok("gunfx: spark alpha ends at 0", sparkAlpha(1) === 0 && sparkAlpha(0) === 1);
  r.ok("gunfx: speeds in 15..35 m/s", sparkSpeed(0) === 15 && sparkSpeed(1) === 35);
  r.ok("gunfx: streak length follows speed", Math.abs(streakLength(30) - 0.9) < 1e-9 && streakLength(0) > 0);

  r.ok("gunfx: puff alpha is 0 at the end of life", puffAlpha(1) === 0 && puffAlpha(1.5) === 0);
  let maxA = 0;
  let ok = true;
  for (let i = 0; i <= 100; i++) {
    const a = puffAlpha(i / 100);
    maxA = Math.max(maxA, a);
    if (a < 0 || !Number.isFinite(a)) ok = false;
  }
  r.ok("gunfx: puff alpha stays within 0..0.35", ok && maxA <= PUFF_ALPHA + 1e-9 && maxA > 0.2, `${maxA}`);
  r.ok(
    "gunfx: the puff grows from 0.25 m to 0.9 m",
    puffSize(0) === PUFF_START && Math.abs(puffSize(1) - PUFF_END) < 1e-9,
  );
  r.ok("gunfx: puff size never shrinks", puffSize(0.3) <= puffSize(0.6));
  r.ok("gunfx: flash is gone at the end", flashAlpha(1) === 0 && flashAlpha(0) === 1);
}

export function gunFxSuites(): UnitSuite[] {
  return [
    { name: "unit: gunfx ricochet directions", run: ricochetChecks },
    { name: "unit: gunfx colour and puff curves", run: lookChecks },
  ];
}
