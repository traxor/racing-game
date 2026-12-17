// Unit suites: the explosion debris maths (effects/debrisMath.ts, WP5 of docs/PLAN-v27-weapons-balance.md). Pure logic.
import {
  DEBRIS_FADE_S,
  DEBRIS_POOL,
  DEBRIS_REST_SPEED,
  SHAPE_COUNT,
  SHELL_S,
  buildShape,
  fadeScale,
  launchDir,
  pieceCount,
  violentScale,
  randomQuat,
  shellState,
  stepDebris,
} from "../effects/debrisMath";
import type { DebrisBody } from "../effects/debrisMath";
import { blastLight, blastLightLife, blastLightScale, blastSpriteAlpha } from "../effects/blastFlash";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

const body = (over: Partial<DebrisBody> = {}): DebrisBody => ({
  x: 0,
  y: 5,
  z: 0,
  vx: 4,
  vy: 0,
  vz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  wx: 3,
  wy: 0,
  wz: 0,
  radius: 0.1,
  age: 0,
  life: 3,
  ...over,
});

function motionChecks(r: UnitRecorder): void {
  const b = body();
  stepDebris(b, 1 / 60, 0);
  r.ok("debris: gravity pulls a piece down", b.vy < 0 && b.y < 5);
  r.ok("debris: it keeps its horizontal speed in the air", Math.abs(b.vx - 4) < 1e-9 && b.x > 0);
  r.ok("debris: age advances", Math.abs(b.age - 1 / 60) < 1e-12);
  r.ok("debris: the rotation stays a unit quaternion", Math.abs(Math.hypot(b.qx, b.qy, b.qz, b.qw) - 1) < 1e-9);

  // a fall onto the ground: bounces at least once, never goes under the ground, settles
  const f = body({ y: 6, vx: 5, vz: 2 });
  let bounces = 0;
  let minGap = 1e9;
  for (let i = 0; i < 600; i++) {
    if (stepDebris(f, 1 / 60, 1)) bounces++;
    minGap = Math.min(minGap, f.y - (1 + f.radius));
  }
  r.ok("debris: a falling piece bounces on the ground", bounces >= 1, `${bounces}`);
  r.ok("debris: it never sinks below the ground plus its radius", minGap >= -1e-9, `${minGap}`);
  r.ok("debris: it settles on the ground", Math.abs(f.y - 1.1) < 1e-6 && f.vy === 0, `${f.y}`);
  r.ok("debris: friction brings it to a stop", Math.hypot(f.vx, f.vz) < 0.05, `${Math.hypot(f.vx, f.vz)}`);

  // one bounce: restitution and friction applied
  const g = body({ y: 1.1, vy: -10, vx: 10, vz: 0, wx: 10 });
  const hit = stepDebris(g, 1 / 120, 1);
  r.ok("debris: a hard landing reports a bounce", hit);
  r.ok("debris: a bounce reverses and damps the vertical speed", g.vy > 0 && g.vy < 6, `${g.vy}`);
  r.ok("debris: a bounce costs horizontal speed", g.vx < 8, `${g.vx}`);
  r.ok("debris: a bounce damps the spin", g.wx < 10);
  const soft = body({ y: 1.1, vy: -(DEBRIS_REST_SPEED - 0.3), vx: 3 });
  r.ok("debris: a slow landing does not bounce", !stepDebris(soft, 1 / 120, 1) && soft.vy === 0);
  // rides a raised ground (a bridge deck / hill): the floor follows the height passed in
  const h = body({ y: 3, vy: -1 });
  for (let i = 0; i < 60; i++) stepDebris(h, 1 / 60, 3.5);
  r.ok("debris: a piece under a raised ground is lifted onto it", h.y >= 3.5 + h.radius - 1e-9);
}

function launchChecks(r: UnitRecorder): void {
  const out: [number, number, number] = [0, 0, 0];
  let minY = 1;
  let maxY = -1;
  let flat = 0;
  const n = 400;
  let seed = 1;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let unit = true;
  for (let i = 0; i < n; i++) {
    launchDir(rnd(), rnd(), rnd(), 0.25, out);
    if (Math.abs(Math.hypot(out[0], out[1], out[2]) - 1) > 1e-9) unit = false;
    minY = Math.min(minY, out[1]);
    maxY = Math.max(maxY, out[1]);
    if (out[1] < 0.25) flat++;
  }
  r.ok("debris: launch directions are unit vectors", unit);
  r.ok("debris: launches go over the upper hemisphere only", minY >= 0 && maxY <= 1, `${minY}..${maxY}`);
  r.ok("debris: about a quarter fly flat", flat > n * 0.15 && flat < n * 0.45, `${flat}/${n}`);
  const q: [number, number, number, number] = [0, 0, 0, 1];
  randomQuat(0.3, 0.6, 0.9, q);
  r.ok("debris: a random pose is a unit quaternion", Math.abs(Math.hypot(q[0], q[1], q[2], q[3]) - 1) < 1e-9);
}

function countChecks(r: UnitRecorder): void {
  const seeker = pieceCount(1.2);
  r.ok("debris: a Seeker blast throws 8-18 pieces", seeker >= 8 && seeker <= 18, `${seeker}`);
  r.ok("debris: a Hornet blast throws a few", pieceCount(0.35) >= 3 && pieceCount(0.35) <= 7, `${pieceCount(0.35)}`);
  r.ok(
    "debris: small blasts keep a floor (Hornet / Darts / mine), 1 and up unchanged",
    violentScale(0.3) >= 0.65 && violentScale(0.85) > 0.9 && violentScale(1) === 1 && violentScale(1.6) === 1.6 &&
      pieceCount(violentScale(0.3)) >= 8,
    `${violentScale(0.3)} ${violentScale(0.85)} ${pieceCount(violentScale(0.3))}`,
  );
  r.ok("debris: bigger blasts throw more", pieceCount(1.6) > pieceCount(0.35));
  r.ok("debris: low quality halves the count", pieceCount(1.2, 0.5) < seeker && pieceCount(1.2, 0.5) >= 2);
  r.ok("debris: never above the pool", pieceCount(50) <= DEBRIS_POOL);
  r.ok(
    "debris: fade is 1 early, 0 at the end",
    fadeScale(0.5, 3) === 1 && fadeScale(3, 3) === 0 && fadeScale(4, 3) === 0,
  );
  r.ok(
    "debris: fade shrinks over its last stretch",
    fadeScale(3 - DEBRIS_FADE_S / 2, 3) > 0.45 && fadeScale(3 - DEBRIS_FADE_S / 2, 3) < 0.55,
  );
  const s0 = shellState(0, 7);
  const s1 = shellState(SHELL_S, 7);
  r.ok(
    "debris: the shell starts small and bright, ends full size and clear",
    s0.radius < 0.01 && s0.alpha > 0.5 && s1.radius === 7 && s1.alpha === 0,
  );
}

function shapeChecks(r: UnitRecorder): void {
  for (let k = 0; k < SHAPE_COUNT; k++) {
    const d = buildShape(k);
    const nv = d.positions.length / 3;
    const ok =
      nv > 0 &&
      nv % 24 === 0 &&
      d.colors.length === nv * 4 &&
      d.indices.length === (nv / 4) * 6 &&
      d.indices.every((i) => i >= 0 && i < nv) &&
      d.positions.every(Number.isFinite);
    r.ok(`debris: shape ${k} is a well-formed mesh`, ok, `${nv} vertices`);
    let mx = 0;
    for (const v of d.positions) mx = Math.max(mx, Math.abs(v));
    r.ok(`debris: shape ${k} is under 1.3 m`, mx > 0.2 && mx < 0.65, `${mx}`);
  }
}

function flashChecks(r: UnitRecorder): void {
  const at = (age: number, life = 0.8) => blastLight(age, life, { k: 0, r: 0, g: 0, b: 0 });
  r.near("blast flash: full at once", at(0).k, 1);
  r.ok("... white-hot, then orange", at(0).b > 0.7 && at(0.3).b < 0.25 && at(0.3).g < 0.6);
  let falls = true;
  for (let t = 0; t < 1; t += 0.01) falls &&= at(t + 0.01).k <= at(t).k + 1e-9;
  r.ok("... only gets darker", falls);
  r.ok("... the pop is over in 0.15 s, the fire still glows", at(0.15).k < 0.3 && at(0.15).k > 0.1);
  r.eq("... dark at the end of its life", [at(0.8).k, at(5).k], [0, 0]);
  r.ok("... a bigger blast lights more and longer", blastLightScale(2.6) > blastLightScale(1.2) && blastLightScale(1.2) > blastLightScale(0.3) && blastLightLife(2.6) > blastLightLife(0.3));
  r.eq("... the sprite ends", [blastSpriteAlpha(0), blastSpriteAlpha(1)], [1, 0]);
}

export function debrisSuites(): UnitSuite[] {
  return [
    { name: "unit: debris motion and bounce", run: motionChecks },
    { name: "unit: debris launch directions", run: launchChecks },
    { name: "unit: debris counts, fade, shell", run: countChecks },
    { name: "unit: debris shapes", run: shapeChecks },
    { name: "unit: explosion flash", run: flashChecks },
  ];
}
