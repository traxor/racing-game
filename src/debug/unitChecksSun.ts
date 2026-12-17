// Unit suites: the sun glare maths (effects/sunGlareMath.ts). Pure logic.
import {
  GHOST_COUNT,
  exposureDipAmount,
  layoutGhosts,
  newSunScreenState,
  projectSun,
  veilAmount,
} from "../effects/sunGlareMath";
import type { SunScreenState } from "../effects/sunGlareMath";
import { shaftSuites } from "./unitChecksShafts";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

const TAN_Y = Math.tan(0.4);
const TAN_X = TAN_Y * (16 / 9);

/** Camera looks down +z (right = +x, up = +y); the sun is `ang` radians to the right of the view axis, `elev` above it. */
function project(ang: number, elev = 0, out = newSunScreenState()): SunScreenState {
  const sx = Math.sin(ang) * Math.cos(elev);
  const sy = Math.sin(elev);
  const sz = Math.cos(ang) * Math.cos(elev);
  projectSun(out, 0, 0, 1, 1, 0, 0, 0, 1, 0, sx, sy, sz, TAN_X, TAN_Y);
  return out;
}

function projectionChecks(r: UnitRecorder): void {
  const a = project(0);
  r.ok("sun: straight ahead is the screen centre", Math.abs(a.u - 0.5) < 1e-9 && Math.abs(a.v - 0.5) < 1e-9);
  r.ok("sun: straight ahead faces the camera, full fade", a.facing === 1 && a.fade === 1 && a.core === 1);

  const behind = project(Math.PI);
  r.ok("sun: behind the camera has no glare", behind.fade === 0 && behind.core === 0 && behind.facing === 0);
  const side = project(Math.PI / 2);
  r.ok("sun: 90 degrees to the side has no glare", side.fade === 0);

  // just off the right edge: ndc.x = 1.2 -> tan(angle) = 1.2 * TAN_X
  const edge = project(Math.atan(1.2 * TAN_X));
  r.ok("sun: just off the right edge projects beyond uv 1", edge.u > 1, `${edge.u}`);
  r.ok("sun: just off the edge the glare fades partly", edge.fade > 0 && edge.fade < 1, `${edge.fade}`);
  r.ok("sun: the disc glare dies before the ghosts", edge.core < edge.fade);
  const far = project(Math.atan(2.5 * TAN_X));
  r.ok("sun: far off screen is skipped (fade 0)", far.fade === 0);

  const up = project(0, Math.atan(0.5 * TAN_Y));
  r.ok("sun: above the centre has v > 0.5 and u = 0.5", up.v > 0.5 && Math.abs(up.u - 0.5) < 1e-9, `${up.v}`);
  const inside = project(Math.atan(0.5 * TAN_X));
  r.ok("sun: on screen is inside 0..1 with full fade", inside.u > 0.5 && inside.u < 1 && inside.fade === 1);
  r.ok(
    "sun: facing falls as the sun leaves the axis",
    inside.facing < 1 && inside.facing > 0 && inside.facing < a.facing,
  );
}

function ghostChecks(r: UnitRecorder): void {
  const s = project(Math.atan(0.5 * TAN_X), Math.atan(0.3 * TAN_Y));
  const g = new Array<number>(GHOST_COUNT * 4).fill(0);
  layoutGhosts(g, s, 1);
  // all ghosts on the line through the sun and the centre: cross product of (centre - sun) and (ghost - sun) is 0
  const dx = 0.5 - s.u;
  const dy = 0.5 - s.v;
  let maxCross = 0;
  let finite = true;
  for (let i = 0; i < GHOST_COUNT; i++) {
    const gx = g[i * 4]! - s.u;
    const gy = g[i * 4 + 1]! - s.v;
    maxCross = Math.max(maxCross, Math.abs(gx * dy - gy * dx));
    for (let k = 0; k < 4; k++) if (!Number.isFinite(g[i * 4 + k]!)) finite = false;
  }
  r.ok("sun: ghosts lie on the line sun -> centre", maxCross < 1e-9, `${maxCross}`);
  r.ok("sun: ghost values are finite", finite);
  r.ok(
    "sun: some ghosts sit past the centre",
    g.some((_, i) => i % 4 === 0 && (g[i]! - 0.5) * (0.5 - s.u) > 0),
  );
  const off = project(Math.atan(2.5 * TAN_X));
  layoutGhosts(g, off, 1);
  r.ok(
    "sun: ghosts vanish with the fade",
    g.every((v, i) => i % 4 !== 3 || v === 0),
  );
}

function degenerateChecks(r: UnitRecorder): void {
  const out = newSunScreenState();
  const finite = (): boolean =>
    Number.isFinite(out.u) &&
    Number.isFinite(out.v) &&
    Number.isFinite(out.facing) &&
    Number.isFinite(out.fade) &&
    Number.isFinite(out.core);
  projectSun(out, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0, TAN_X, TAN_Y);
  r.ok("sun: a zero sun direction gives no NaN and no glare", finite() && out.fade === 0);
  projectSun(out, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0);
  r.ok("sun: a zero field of view gives no NaN and no glare", finite() && out.fade === 0);
  projectSun(out, 0, 0, 1, 1, 0, 0, 0, 1, 0, NaN, 0, 1, TAN_X, TAN_Y);
  r.ok("sun: NaN input gives no NaN output", finite() && out.fade === 0);
  projectSun(out, 0, 0, 1, 1, 0, 0, 0, 1, 0, 1e-9, 0, 1e-7, TAN_X, TAN_Y);
  r.ok("sun: tiny vectors stay finite", finite());
  const s = project(0);
  r.ok("sun: veil is full when facing the sun", Math.abs(veilAmount(s, 0.2, 6) - 0.2) < 1e-12);
  r.ok("sun: veil is zero behind", veilAmount(project(Math.PI), 0.2, 6) === 0);
  r.ok("sun: exposure dip is full when facing the sun", exposureDipAmount(s, 4) === 1);
  r.ok("sun: exposure dip is smaller off axis", exposureDipAmount(project(Math.atan(1.0 * TAN_X)), 4) < 0.5);
}

export function sunSuites(): UnitSuite[] {
  return [
    { name: "unit: sun glare projection", run: projectionChecks },
    { name: "unit: sun glare ghosts", run: ghostChecks },
    { name: "unit: sun glare degenerate input", run: degenerateChecks },
    ...shaftSuites(),
  ];
}
