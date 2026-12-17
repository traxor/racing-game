// Unit checks for the pure per-cascade caster test (effects/shadowCulling.ts).
import { cascadeMarginM, sphereTouchesCascade } from "../effects/shadowCulling";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Identity view: light view space = world space. Box x -10..10, y -5..5, far side z = 20. */
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function touch(view: number[], c: [number, number, number], r: number, margin = 0): boolean {
  return sphereTouchesCascade(view, c[0], c[1], c[2], r, -10, 10, -5, 5, 20, margin);
}

function shadowCullingChecks(r: UnitRecorder): void {
  r.ok("inside is kept", touch(I, [0, 0, 5], 1));
  r.ok("outside +x is culled", !touch(I, [12, 0, 5], 1));
  r.ok("outside -x is culled", !touch(I, [-12, 0, 5], 1));
  r.ok("outside +y is culled", !touch(I, [0, 7, 5], 1));
  r.ok("outside -y is culled", !touch(I, [0, -7, 5], 1));
  r.ok("overlapping the border is kept", touch(I, [10.5, 0, 5], 1));
  r.ok("just touching the border is kept", touch(I, [11, 0, 5], 1));
  r.ok("just past the border is culled", !touch(I, [11.01, 0, 5], 1));
  r.ok("the margin keeps a near miss", touch(I, [11.5, 0, 5], 1, 1));
  r.ok("before the near side is kept (depth clamp)", touch(I, [0, 0, -500], 1));
  r.ok("beyond the far side is culled", !touch(I, [0, 0, 25], 1));
  r.ok("straddling the far side is kept", touch(I, [0, 0, 20.5], 1));
  r.ok("a big sphere around the box is kept", touch(I, [30, 0, 5], 40));
  // rotated light: view turns world +z into view +x (x' = z, z' = -x), so the box now lies along world z
  const R = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1];
  r.ok("rotated: world z 5 is view x 5, kept", touch(R, [0, 0, 5], 1));
  r.ok("rotated: world z 15 is view x 15, culled", !touch(R, [0, 0, 15], 1));
  r.ok("rotated: world x -25 is view z 25, culled", !touch(R, [-25, 0, 0], 1));
  r.ok("rotated: world x -5 is view z 5, kept", touch(R, [-5, 0, 0], 1));
  // translated view (row 3 = translation)
  const T = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -100, 0, 0, 1];
  r.ok("translated: world x 100 is view x 0, kept", touch(T, [100, 0, 0], 1));
  r.ok("translated: world x 0 is view x -100, culled", !touch(T, [0, 0, 0], 1));
  r.near("margin is four texels of the box", cascadeMarginM(40, 2048), (40 / 2048) * 4, 1e-12);
}

export function shadowCullingSuites(): UnitSuite[] {
  return [{ name: "shadow cascade culling", run: shadowCullingChecks }];
}
