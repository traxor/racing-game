// Camera of the menu garage (pure): where it stands and looks so the turntable car fits the free part of the screen.
// The camera always stays inside CAMERA_BOX: the room is confined, so a narrow stage widens the view instead of backing
// off through a wall.

/** Where on screen the turntable car must fit: centre and width as fractions of the canvas width (App frameCar). */
export interface CarFrame {
  centerX: number;
  width: number;
  /** Vertical centre of the free stage as a fraction of the canvas height from the top (optional: default the middle). */
  centerY?: number;
}

export interface CameraShot {
  position: [number, number, number];
  look: [number, number, number];
  /** Vertical field of view, rad. */
  fov: number;
}

/** The space the camera may use, metres (the room keeps it free of walls and props). */
export const CAMERA_BOX = { minX: -1, maxX: 5.5, minY: 0.9, maxY: 3, minZ: 4, maxZ: 13.5 } as const;

const CAM = {
  x: 2.6,
  y: 1.45,
  z: 6.2,
  lookY: 0.62,
  fov: 0.8,
  maxFov: 1.15,
  refAspect: 16 / 9,
  /** Distance factor without a frame (the garage screen: panels at the sides). */
  maxPullBack: 1.9,
  /** With a frame: the car needs about this share of the screen width at 16:9 and pull-back 1. */
  stageShare: 0.5,
  maxStagePullBack: 2.6,
  /** A slow drift, so the reflections move even while the car is held. */
  swayX: 0.22,
  swayY: 0.06,
} as const;

/** Turning-circle radius (m) the framing is tuned for: half the diagonal of the Striker (4.4 x 1.9 m). */
export const REF_CAR_RADIUS = 2.4;

/** Radius of the circle a car of this size sweeps on the turntable, m (half the footprint diagonal). */
export const carTurnRadius = (lengthM: number, widthM: number): number => Math.hypot(lengthM, widthM) / 2;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * Seconds the camera takes to settle (to ~5%) on a new shot: another car size, or a new menu layout (Customize <-> setup). The
 * camera follows the shot on a critically damped spring per component (position, look point, fov), so it starts gently, moves as
 * ONE motion and stops without overshoot. (Easing the inputs instead, the frame and the car size, moved in two phases: the room
 * clamps the pull-back, so first the position and then the fov changed.)
 */
export const SHOT_SETTLE_S = 0.8;
/** Critically damped spring rate: x(t) is within ~5% of a step after 4.74 / omega seconds. */
const SHOT_OMEGA = 4.74 / SHOT_SETTLE_S;

/** A camera shot on its way to the wanted one: the shot drawn now and the rate of change of its 7 numbers. */
export interface ShotFollow {
  shot: CameraShot;
  /** d/dt of position x, y, z, look x, y, z, fov. */
  vel: number[];
}

export function followShot(target: CameraShot): ShotFollow {
  return { shot: cloneShot(target), vel: [0, 0, 0, 0, 0, 0, 0] };
}

const cloneShot = (s: CameraShot): CameraShot => ({ position: [...s.position], look: [...s.look], fov: s.fov });

/** One frame of the spring (exact solution of x'' = -2w x' - w^2 (x - target) over dt: frame-rate independent, stable). */
function springStep(x: number, v: number, target: number, dt: number): [number, number] {
  const w = SHOT_OMEGA;
  const e = Math.exp(-w * dt);
  const d = x - target;
  const j = v + w * d;
  return [target + (d + j * dt) * e, (v - j * w * dt) * e];
}

/** Moves `f` one frame (dt seconds) towards `target`, in place, and returns its shot. */
export function stepShot(f: ShotFollow, target: CameraShot, dt: number): CameraShot {
  const h = Math.max(0, dt);
  const cur = [...f.shot.position, ...f.shot.look, f.shot.fov];
  const want = [...target.position, ...target.look, target.fov];
  for (let i = 0; i < 7; i++) {
    const [x, v] = springStep(cur[i]!, f.vel[i]!, want[i]!, h);
    cur[i] = x;
    f.vel[i] = v;
  }
  f.shot = { position: [cur[0]!, cur[1]!, cur[2]!], look: [cur[3]!, cur[4]!, cur[5]!], fov: cur[6]! };
  return f.shot;
}

export function garageCamera(
  frame: CarFrame | null,
  aspect: number,
  t: number,
  floorY: number,
  carRadius = REF_CAR_RADIUS,
): CameraShot {
  const a = Math.max(0.5, aspect);
  const narrow = CAM.refAspect / a;
  // a bigger car sweeps a bigger circle: back off in proportion (smaller cars keep the reference framing)
  const size = Math.max(1, carRadius / REF_CAR_RADIUS);
  const want = frame
    ? clamp((narrow * CAM.stageShare * size) / Math.max(0.05, frame.width), 1, CAM.maxStagePullBack * size)
    : clamp(narrow, 1, CAM.maxPullBack);
  // as far back as the room allows; what is missing comes from a wider view
  const k = Math.min(want, CAMERA_BOX.maxZ / CAM.z, CAMERA_BOX.maxX / CAM.x);
  const fov = Math.min(CAM.maxFov, 2 * Math.atan((Math.tan(CAM.fov / 2) * want) / k));
  const x = clamp(CAM.x * k + CAM.swayX * Math.sin(t * 0.17), CAMERA_BOX.minX, CAMERA_BOX.maxX);
  const y = clamp(floorY + CAM.y * (0.6 + 0.4 * k) + CAM.swayY * Math.sin(t * 0.23), CAMERA_BOX.minY, CAMERA_BOX.maxY);
  const z = clamp(CAM.z * k, CAMERA_BOX.minZ, CAMERA_BOX.maxZ);
  const look: [number, number, number] = [0, floorY + CAM.lookY, 0];
  if (frame) {
    // aim beside / below the car so it shows at the stage's centre: an NDC offset o moves the look point by
    // o * d * tan(fov / 2) against the camera's right (Babylon is left-handed: right = (dz, 0, -dx) / d)
    const dx = -x;
    const dz = -z;
    const shift = (2 * frame.centerX - 1) * Math.tan(fov / 2) * a;
    look[0] -= dz * shift;
    look[2] += dx * shift;
    if (frame.centerY !== undefined) {
      const oy = clamp(1 - 2 * frame.centerY, -0.8, 0.8);
      look[1] -= oy * Math.hypot(dx, dz, look[1] - y) * Math.tan(fov / 2);
    }
  }
  return { position: [x, y, z], look, fov };
}
