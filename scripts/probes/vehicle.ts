// Headless probe for package B (vehicle): reproduces the numeric checks of the lead's scenarios
// (src/debug/scenarios.ts) on a flat GROUND box without Game/Track.
//   node scripts/run-ts.mjs scripts/probes/vehicle.ts
import { Color3, HavokPlugin, MeshBuilder, NullEngine, PhysicsAggregate, PhysicsShapeType, Scene, Vector3 } from "@babylonjs/core";
import HavokPhysics from "@babylonjs/havok";
import { TUNING } from "../../src/config/tuning";
import { CollisionGroup, NEUTRAL_INPUT } from "../../src/types";
import type { InputState } from "../../src/types";
import { Car } from "../../src/vehicle/Car";
import { CarCamera } from "../../src/vehicle/CarCamera";

const T = TUNING;
const R = T.track.turnRadius;
const DT = T.sim.fixedDt;

interface Snap {
  pos: [number, number, number];
  speedKmh: number;
  forwardSpeed: number;
  lateralSpeed: number;
  heading: number;
  upY: number;
  wheelsGrounded: number;
  boosting: boolean;
  drifting: boolean;
}

let fails = 0;
let total = 0;
function range(name: string, value: number, min: number, max: number): void {
  total++;
  const ok = Number.isFinite(value) && value >= min && value <= max;
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${value.toFixed(3)}  (expect ${min} .. ${max})`);
}
function equal<TT>(name: string, value: TT, expected: TT): void {
  total++;
  const ok = value === expected;
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${String(value)}  (expect ${String(expected)})`);
}
function angleDiff(a: number, b: number): number {
  let x = a - b;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const filter = args[0];
  const hk = await HavokPhysics({ wasmBinary });
  const scene = new Scene(new NullEngine());
  scene.enablePhysics(new Vector3(0, T.sim.gravity, 0), new HavokPlugin(true, hk));
  scene.physicsEnabled = false;
  const pe = scene.getPhysicsEngine()!;
  pe.setTimeStep(DT);

  const ground = MeshBuilder.CreateBox("ground", { width: 700, height: 2, depth: 700 }, scene);
  ground.position.y = -1;
  const ga = new PhysicsAggregate(ground, PhysicsShapeType.BOX, { mass: 0, friction: 0.8, restitution: 0 }, scene);
  ga.shape.filterMembershipMask = CollisionGroup.GROUND;
  ga.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE;

  // barrier on the right of the "track" (inner face x = R + halfWidth), like Track.ts will build it
  const wall = MeshBuilder.CreateBox("wall", { width: T.track.wallThickness, height: T.track.wallHeight, depth: 600 }, scene);
  wall.position.set(R + T.track.halfWidth + T.track.wallThickness / 2, T.track.wallHeight / 2, 0);
  const wa = new PhysicsAggregate(wall, PhysicsShapeType.BOX, { mass: 0, friction: 0.1, restitution: 0.05 }, scene);
  wa.shape.filterMembershipMask = CollisionGroup.WALL;
  wa.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE;

  const spawn = { position: new Vector3(R, 0, T.track.spawnZ), heading: 0 };
  const player = new Car(scene, { name: "player", spot: spawn, color: new Color3(0.8, 0.1, 0.1), isPlayer: true });
  const dummy = new Car(scene, {
    name: "dummy",
    spot: { position: new Vector3(-R - 4.5, 0, -60), heading: Math.PI },
    color: new Color3(0.1, 0.2, 0.8),
    isPlayer: false,
  });
  const cars = [player, dummy];
  let input: InputState = { ...NEUTRAL_INPUT };

  const step = (): void => {
    for (const c of cars) c.update(DT, c === player ? input : NEUTRAL_INPUT);
    (pe as unknown as { _step(dt: number): void })._step(DT);
    for (const c of cars) c.postPhysics();
  };
  const snap = (c: Car = player): Snap => ({
    pos: [c.position.x, c.position.y, c.position.z],
    speedKmh: c.speedKmh,
    forwardSpeed: c.forwardSpeed,
    lateralSpeed: c.lateralSpeed,
    heading: c.heading,
    upY: c.up.y,
    wheelsGrounded: c.wheelsGrounded,
    boosting: c.boosting,
    drifting: c.drifting,
  });
  const advance = (seconds: number): Snap => {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) step();
    return snap();
  };
  const d = {
    reset(): void {
      input = { ...NEUTRAL_INPUT };
      player.teleport(spawn, 0);
      dummy.teleport({ position: new Vector3(-R - 4.5, 0, -60), heading: Math.PI }, 0);
      player.hitCount = 0;
      dummy.hitCount = 0;
    },
    teleport(x: number, z: number, heading: number, speed = 0): void {
      player.teleport({ position: new Vector3(x, 0, z), heading }, speed);
    },
    setInput(i: Partial<InputState>): void {
      input = { ...NEUTRAL_INPUT, ...i };
    },
    advance,
    snapshot: () => snap(),
  };
  function run(seconds: number, each?: (s: Snap) => void, stepLen = 0.1): Snap {
    let s = snap();
    for (let t = 0; t < seconds - 1e-9; t += stepLen) {
      s = advance(Math.min(stepLen, seconds - t));
      each?.(s);
    }
    return s;
  }

  const scenarios: Record<string, () => void> = {
    rest() {
      d.reset();
      const s = d.advance(3);
      range("rest: player speed km/h", s.speedKmh, 0, 1);
      range("rest: player upY", s.upY, 0.995, 1);
      equal("rest: wheels grounded", s.wheelsGrounded, 4);
      range("rest: player y", s.pos[1], 0.25, 1.2);
      range("rest: x at spawn", s.pos[0], R - 0.2, R + 0.2);
      range("rest: z at spawn", s.pos[2], T.track.spawnZ - 0.2, T.track.spawnZ + 0.2);
      range("rest: heading", Math.abs(s.heading), 0, 0.02);
      const ds = snap(dummy);
      range("rest: dummy speed km/h", ds.speedKmh, 0, 1);
      range("rest: dummy upY", ds.upY, 0.99, 1);
    },
    accelerate() {
      d.reset();
      d.advance(0.5);
      d.setInput({ throttle: 1 });
      const s3 = run(3);
      range("accelerate: speed after 3 s km/h", s3.speedKmh, 75, 135);
      const s6 = run(3);
      range("accelerate: speed after 6 s km/h", s6.speedKmh, 140, T.car.maxSpeedKmh + 5);
      range("accelerate: sideways drift m", Math.abs(s6.pos[0] - R), 0, 0.75);
      range("accelerate: heading", Math.abs(s6.heading), 0, 0.03);
      range("accelerate: upY", s6.upY, 0.99, 1);
      equal("accelerate: not boosting", s6.boosting, false);
    },
    topSpeed() {
      d.reset();
      d.teleport(0, -140, 0, (T.car.maxSpeedKmh / 3.6) * 0.9);
      d.setInput({ throttle: 1 });
      let peak = 0;
      const s = run(4.5, (x) => (peak = Math.max(peak, x.speedKmh)));
      range("topSpeed: speed km/h", s.speedKmh, T.car.maxSpeedKmh - 10, T.car.maxSpeedKmh + 5);
      range("topSpeed: peak km/h", peak, T.car.maxSpeedKmh - 10, T.car.maxSpeedKmh + 5);
    },
    brakeAndReverse() {
      d.reset();
      d.teleport(0, -140, 0, 40);
      d.setInput({ brake: 1 });
      const s1 = run(1.5);
      range("brake: speed after 1.5 s km/h", s1.speedKmh, 0, 80);
      range("brake: upY", s1.upY, 0.97, 1);
      range("brake: heading stays straight", Math.abs(s1.heading), 0, 0.05);
      const s2 = run(5);
      range("brake: reversing m/s", s2.forwardSpeed, -(T.car.reverseMaxSpeedKmh / 3.6) - 1, -3);
      d.setInput({});
      const s3 = run(12);
      range("brake: coasts to near stop km/h", s3.speedKmh, 0, 12);
    },
    steer() {
      const turn = (dir: number) => {
        d.reset();
        d.teleport(0, -100, 0, 20);
        d.setInput({ throttle: 0.6 });
        run(0.5);
        d.setInput({ throttle: 0.6, steer: dir });
        let minUp = 1;
        let total = 0;
        let last = d.snapshot().heading;
        const s = run(2, (x) => {
          minUp = Math.min(minUp, x.upY);
          total += angleDiff(x.heading, last);
          last = x.heading;
        });
        return { s, minUp, total };
      };
      const right = turn(1);
      const left = turn(-1);
      range("steer: right turn heading change rad", right.total, 0.9, 4.5);
      range("steer: left turn heading change rad", left.total, -4.5, -0.9);
      range("steer: right turn moves +x", right.s.pos[0], 3, 60);
      range("steer: left turn moves -x", left.s.pos[0], -60, -3);
      range("steer: symmetry (|l|/|r|)", Math.abs(left.total) / Math.abs(right.total), 0.9, 1.1);
      range("steer: min upY right", right.minUp, 0.93, 1);
      range("steer: min upY left", left.minUp, 0.93, 1);
      range("steer: still moving km/h", right.s.speedKmh, 35, 140);
    },
    highSpeedTurn() {
      d.reset();
      d.teleport(-30, -150, 0, 45);
      d.setInput({ throttle: 1, steer: 1 });
      let minUp = 1;
      let minWheels = 4;
      let maxSlip = 0;
      const s = run(2.5, (x) => {
        minUp = Math.min(minUp, x.upY);
        minWheels = Math.min(minWheels, x.wheelsGrounded);
        maxSlip = Math.max(maxSlip, Math.abs(x.lateralSpeed));
      });
      range("highSpeedTurn: min upY", minUp, 0.9, 1);
      range("highSpeedTurn: min wheels grounded", minWheels, 3, 4);
      range("highSpeedTurn: max lateral slip m/s", maxSlip, 0, 9);
      range("highSpeedTurn: heading change rad", s.heading, 0.3, 2.6);
      range("highSpeedTurn: speed km/h", s.speedKmh, 90, T.car.maxSpeedKmh + 5);
    },
    drift() {
      const turn = (drift: boolean) => {
        d.reset();
        d.teleport(0, -120, 0, 28);
        d.setInput({ throttle: 1, steer: 1, drift });
        let maxSlip = 0;
        let drifted = false;
        let minUp = 1;
        const s = run(1.8, (x) => {
          maxSlip = Math.max(maxSlip, Math.abs(x.lateralSpeed));
          drifted ||= x.drifting;
          minUp = Math.min(minUp, x.upY);
        });
        return { s, maxSlip, drifted, minUp };
      };
      const normal = turn(false);
      const slide = turn(true);
      equal("drift: drifting flag while drifting", slide.drifted, true);
      equal("drift: drifting flag without drift", normal.drifted, false);
      range("drift: slip m/s", slide.maxSlip, 3.5, 22);
      range("drift: slip / normal slip", slide.maxSlip / Math.max(normal.maxSlip, 0.01), 1.6, 1000);
      range("drift: min upY", slide.minUp, 0.9, 1);
      range("drift: keeps speed km/h", slide.s.speedKmh, 55, 140);
      console.log(`      (normal slip ${normal.maxSlip.toFixed(2)}, drift heading change ${slide.s.heading.toFixed(2)} vs ${normal.s.heading.toFixed(2)})`);
    },
    boost() {
      // not a lead scenario by itself (needs the pad): applyBoost on a straight run mirrors boostPad
      d.reset();
      d.teleport(-340, -300, Math.PI / 4, 48); // diagonal: the ground is only 700 m across
      d.setInput({ throttle: 1 });
      d.advance(0.2);
      player.applyBoost(T.boostPad.duration);
      let boostedFor = 0;
      let peak = 0;
      run(
        4,
        (x) => {
          if (x.boosting) boostedFor += 0.05;
          peak = Math.max(peak, x.speedKmh);
        },
        0.05,
      );
      range("boost: duration s", boostedFor, T.boostPad.duration - 0.3, T.boostPad.duration + 0.8);
      range("boost: peak speed km/h", peak, T.car.maxSpeedKmh + 15, T.car.boostMaxSpeedKmh + 5);
      const s = run(4);
      equal("boost: ended", s.boosting, false);
      range("boost: speed decays back km/h", s.speedKmh, 60, T.car.maxSpeedKmh + 8);
    },
    wall() {
      d.reset();
      d.teleport(R, 0, 0.5, 28);
      d.setInput({ throttle: 1 });
      let maxOff = 0;
      let minUp = 1;
      let maxY = 0;
      const s = run(3, (x) => {
        maxOff = Math.max(maxOff, Math.abs(x.pos[0] - R));
        minUp = Math.min(minUp, x.upY);
        maxY = Math.max(maxY, x.pos[1]);
      });
      range("wall: max distance from centreline m", maxOff, T.track.halfWidth - 2.5, T.track.halfWidth + 0.3);
      range("wall: min upY", minUp, 0.75, 1);
      range("wall: max y m", maxY, 0, 1.8);
      range("wall: progress along z", s.pos[2], 15, 200);
      console.log(`      (wall: min upY ${minUp.toFixed(3)}, max y ${maxY.toFixed(3)}, final speed ${s.speedKmh.toFixed(0)} km/h)`);
    },
    determinism() {
      const once = () => {
        d.reset();
        d.setInput({ throttle: 1, steer: 0.3 });
        run(2);
        d.setInput({ throttle: 0.5, steer: -0.6, drift: true });
        return run(2);
      };
      const a = once();
      d.setInput({ throttle: 1 });
      run(3);
      const b = once();
      range("determinism: x difference m", Math.abs(a.pos[0] - b.pos[0]), 0, 0.02);
      range("determinism: z difference m", Math.abs(a.pos[2] - b.pos[2]), 0, 0.02);
      range("determinism: heading difference", Math.abs(angleDiff(a.heading, b.heading)), 0, 0.005);
      d.reset();
      range("determinism: reset speed km/h", d.snapshot().speedKmh, 0, 0.01);
    },
    flip() {
      // violent roll: car may end on its roof; it must be back on its wheels and still within 10 s
      d.reset();
      d.teleport(0, -200, 0, 0);
      player.body.setLinearVelocity(new Vector3(0, 6, 0));
      player.body.setAngularVelocity(new Vector3(0, 0, 9));
      let flipped = false;
      for (let i = 0; i < 10 / DT; i++) {
        step();
        flipped ||= player.up.y < 0;
      }
      console.log(`      (flip: went upside down: ${flipped})`);
      range("flip: upY after 10 s", player.up.y, 0.99, 1);
      range("flip: speed after 10 s km/h", player.speedKmh, 0, 1);
    },
    camera() {
      // CarCamera is browser-only but works under NullEngine: check it sits behind and looks along the car
      d.reset();
      d.teleport(0, -200, 0.4, 30);
      const cam = new CarCamera(scene, player);
      d.setInput({ throttle: 1, steer: 0.2 });
      for (let i = 0; i < 180; i++) {
        step();
        cam.update(DT);
      }
      const toCar = player.position.subtract(cam.camera.position);
      const dist = toCar.length();
      const look = cam.camera.getDirection(Vector3.Forward());
      range("camera: distance to car m", dist, 4, 9);
      range("camera: looks towards the car (dot)", Vector3.Dot(look, toCar.normalize()), 0.9, 1);
      range("camera: behind the car (dot with car forward)", Vector3.Dot(toCar.normalize(), player.forward), 0.6, 1);
      range("camera: above ground m", cam.camera.position.y, 1, 4);
      range("camera: fov rad", cam.camera.fov, T.camera.baseFov, T.camera.baseFov + T.camera.maxFovAdd + T.camera.boostFovAdd + 0.01);
      cam.shake(1);
      cam.update(DT);
      cam.snap();
      range("camera: finite after shake+snap", cam.camera.position.length(), 0, 1e6);
      cam.camera.dispose();
    },
    parked() {
      // parked dummy: neutral input stays still; a 9000 N*s shove moves it, then it settles upright
      const shove = (label: string, impulse: Vector3, offset: Vector3) => {
        d.reset();
        d.advance(1);
        const p0 = snap(dummy);
        dummy.onHit(impulse, dummy.position.add(offset));
        let peak = 0;
        let maxY = 0;
        for (let i = 0; i < 6 / DT; i++) {
          step();
          peak = Math.max(peak, dummy.speedKmh);
          maxY = Math.max(maxY, dummy.position.y);
        }
        const s = snap(dummy);
        range(`parked(${label}): shoved, peak km/h`, peak, 8, 200);
        range(`parked(${label}): max y m`, maxY, 0, 5);
        range(`parked(${label}): speed after 6 s km/h`, s.speedKmh, 0, 3);
        range(`parked(${label}): upY after 6 s`, s.upY, 0.99, 1);
        range(`parked(${label}): y after 6 s`, s.pos[1], 0.1, 1.6);
        console.log(`      (${label}: moved ${Math.hypot(s.pos[0] - p0.pos[0], s.pos[2] - p0.pos[2]).toFixed(1)} m, peak ${peak.toFixed(0)} km/h)`);
      };
      d.reset();
      const s = d.advance(5);
      range("parked: neutral speed km/h", snap(dummy).speedKmh, 0, 0.5);
      range("parked: neutral upY", snap(dummy).upY, 0.995, 1);
      void s;
      shove("up+back at centre", new Vector3(0, 4500, -7800), new Vector3(0, 0, 0));
      shove("up+side at roof", new Vector3(7800, 4500, 0), new Vector3(0, 0.6, 0));
      shove("forward at front corner", new Vector3(2000, 3500, 8000), new Vector3(0.9, 0.3, 2.0));
    },
  };

  for (const [name, fn] of Object.entries(scenarios)) {
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
    fn();
  }
  console.log(`\n${total - fails}/${total} checks passed`);
  if (fails) process.exitCode = 1;
}
