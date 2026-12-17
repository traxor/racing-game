// unit: view culling (effects/viewCulling.ts) and the water depth pass's mesh test (scenery/Water.ts underWater)
import { MIN_SCREEN_RADIUS, bigEnough, inRange, setViewCull } from "../effects/viewCulling";
import { underWater } from "../scenery/Water";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function viewCullingChecks(r: UnitRecorder): void {
  const perMetre = 2; // fov of about 53 degrees
  const edge = (0.5 * perMetre) / MIN_SCREEN_RADIUS; // a half-metre part falls below the limit here
  r.ok("a near part is drawn", bigEnough(30 * 30, 0.5, perMetre));
  r.ok("just inside the limit is drawn", bigEnough((edge - 1) ** 2, 0.5, perMetre));
  r.ok("just beyond the limit is not", !bigEnough((edge + 1) ** 2, 0.5, perMetre));
  r.ok("a big mesh far away is drawn", bigEnough(4000 ** 2, 200, perMetre));
  r.ok("camera inside the sphere: drawn", bigEnough(0, 0.01, perMetre));
  r.ok("range counts to the sphere's edge", inRange(350 ** 2, 40, 320));
  r.ok("beyond the range", !inRange(361 ** 2, 40, 320));
  const mesh = { metadata: { noShadowCaster: true } as Record<string, unknown> };
  setViewCull(mesh as never, { cullSmall: true });
  r.ok("other metadata is kept", mesh.metadata.noShadowCaster === true && mesh.metadata.cullSmall === true);
}

function waterDepthChecks(r: UnitRecorder): void {
  const wet = { within: (x: number, _z: number, rad: number) => x - rad < 10 } as never; // water west of x = 10
  r.ok("a rock in the lake", underWater(wet, 0, -2, 0, 0, 1));
  r.ok("on the shore, reaching the water", underWater(wet, 0, 0.2, 12, 0, 3));
  r.ok("above the water (a bridge deck)", !underWater(wet, 0, 4, 0, 0, 5));
  r.ok("low, but on dry land", !underWater(wet, 0, -2, 40, 0, 3));
  r.ok("a wide mesh is never tested against the cells", underWater(wet, 0, -2, 400, 0, 200));
}

export function viewCullingSuites(): UnitSuite[] {
  return [
    { name: "unit: view culling", run: viewCullingChecks },
    { name: "unit: water depth meshes", run: waterDepthChecks },
  ];
}
