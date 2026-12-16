// Unit suites: the menu garage's camera (ui/menu/garage/garageCamera.ts). It must stay in the space the room keeps free
// and show the car in the free part of the screen for every window shape.
import { CAMERA_BOX, garageCamera } from "../ui/menu/garage/garageCamera";
import type { CameraShot, CarFrame } from "../ui/menu/garage/garageCamera";
import { cameraBoxViolations } from "../ui/menu/garage/garageLayout";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const ASPECTS = [4 / 3, 1.6, 16 / 9, 844 / 390, 21 / 9, 32 / 9];
const FRAMES: (CarFrame | null)[] = [
  null,
  { centerX: 0.5, width: 0.24 },
  { centerX: 0.47, width: 0.41 },
  { centerX: 0.52, width: 0.24, centerY: 0.34 },
  { centerX: 0.3, width: 0.5, centerY: 0.6 },
];

/** Where a world point shows: fractions of the screen from the left / top (Babylon's left-handed camera, no roll). */
function project(s: CameraShot, aspect: number, p: readonly [number, number, number]): [number, number] {
  const sub = (a: readonly number[], b: readonly number[]): number[] => a.map((v, i) => v - b[i]!);
  const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((n, v, i) => n + v * b[i]!, 0);
  const f = sub(s.look, s.position);
  const len = Math.hypot(...f);
  const fwd = f.map((v) => v / len);
  const h = Math.hypot(fwd[0]!, fwd[2]!);
  const right = [fwd[2]! / h, 0, -fwd[0]! / h];
  const up = [(-fwd[0]! * fwd[1]!) / h, h, (-fwd[2]! * fwd[1]!) / h];
  const d = sub(p, s.position);
  const z = dot(d, fwd);
  const t = Math.tan(s.fov / 2);
  return [0.5 + dot(d, right) / (z * t * aspect) / 2, 0.5 - dot(d, up) / (z * t) / 2];
}

function cameraChecks(r: UnitRecorder): void {
  const outside: string[] = [];
  const offCentre: string[] = [];
  for (const a of ASPECTS)
    for (const [i, f] of FRAMES.entries())
      for (const t of [0, 7, 31]) {
        const s = garageCamera(f, a, t, 0.2);
        const [x, y, z] = s.position;
        const b = CAMERA_BOX;
        const ok = x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && z >= b.minZ && z <= b.maxZ;
        if (!ok || !(s.fov > 0.3 && s.fov < 1.4)) outside.push(`${a.toFixed(2)}/${i}/${t}`);
        const [sx, sy] = project(s, a, [0, 0.8, 0]);
        if (Math.abs(sx - (f?.centerX ?? 0.5)) > 0.04) offCentre.push(`x ${a.toFixed(2)}/${i}: ${sx.toFixed(2)}`);
        if (f?.centerY !== undefined && Math.abs(sy - f.centerY) > 0.08)
          offCentre.push(`y ${a.toFixed(2)}/${i}: ${sy.toFixed(2)}`);
      }
  r.eq("garage camera: inside its box, sane fov, for every window shape", outside, []);
  r.eq("garage room: no prop stands in the camera's space", cameraBoxViolations(), []);
  r.eq("garage camera: the car shows at the stage's centre", offCentre, []);
}

export function garageSuites(): UnitSuite[] {
  return [{ name: "unit: garage camera", run: cameraChecks }];
}
