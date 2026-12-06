// Headless probe for Package C (pickups, boost pad, missile) with a fake GameContext and fake cars.
import {
  HavokPlugin, NullEngine, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion, Scene, TransformNode, Vector3,
} from "@babylonjs/core";
import HavokPhysics from "@babylonjs/havok";
import { TUNING } from "../../src/config/tuning";
import { CollisionGroup } from "../../src/types";
import type { GameContext } from "../../src/types";
import type { Car } from "../../src/vehicle/Car";
import type { Weapon } from "../../src/weapons/Weapon";
import { BoostPad } from "../../src/pickups/BoostPad";
import { PickupBox } from "../../src/pickups/PickupBox";
import { routeItemInput } from "../../src/pickups/ItemTypes";
import { addItem, emptyLoadout } from "../../src/weapons/loadout";

const DT = TUNING.sim.fixedDt;
const T = TUNING;
let fails = 0;
function check(name: string, ok: boolean, value: string, expect: string): void {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${value}  (expect ${expect})`);
}
const range = (n: string, v: number, lo: number, hi: number) => check(n, v >= lo && v <= hi, v.toFixed(3), `${lo} .. ${hi}`);
const equal = (n: string, v: unknown, e: unknown) => check(n, v === e, String(v), String(e));

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }) {
  const hk = await HavokPhysics({ wasmBinary });
  const scene = new Scene(new NullEngine());
  scene.enablePhysics(new Vector3(0, T.sim.gravity, 0), new HavokPlugin(true, hk));
  scene.physicsEnabled = false;
  const pe = scene.getPhysicsEngine()!;

  const addStatic = (name: string, pos: Vector3, size: Vector3, group: number) => {
    const n = new TransformNode(name, scene);
    n.position.copyFrom(pos);
    const b = new PhysicsBody(n, PhysicsMotionType.STATIC, false, scene);
    const s = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), size, scene);
    s.filterMembershipMask = group;
    s.filterCollideMask = 0xffff;
    b.shape = s;
  };
  addStatic("ground", new Vector3(0, -0.5, 0), new Vector3(800, 1, 800), CollisionGroup.GROUND);
  addStatic("wall", new Vector3(-30, 1.5, 100), new Vector3(1, 3, 40), CollisionGroup.WALL);

  const cars: Car[] = [];
  const hits = new Map<object, number>();
  function makeCar(name: string, x: number, z: number, heading = 0): Car {
    const node = new TransformNode(name, scene);
    node.position.set(x, 0.6, z);
    node.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), heading);
    const body = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, scene);
    const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(1.8, 0.9, 4.4), scene);
    shape.filterMembershipMask = CollisionGroup.CAR;
    shape.filterCollideMask = CollisionGroup.GROUND | CollisionGroup.WALL | CollisionGroup.CAR | CollisionGroup.TRIGGER;
    body.shape = shape;
    body.setMassProperties({ mass: 1200, centerOfMass: new Vector3(0, -0.35, 0) });
    const car = {
      name, body, root: node, loadout: emptyLoadout(), hitCount: 0, boostCalls: [] as number[],
      position: node.position.clone(), velocity: new Vector3(), forward: new Vector3(Math.sin(heading), 0, Math.cos(heading)),
      applyBoost(d: number) { this.boostCalls.push(d); },
      onHit(imp: Vector3, p: Vector3) { this.hitCount++; body.applyImpulse(imp, p); },
      sync() { this.position.copyFrom(node.position); body.getLinearVelocityToRef(this.velocity); },
    };
    cars.push(car as unknown as Car);
    hits.set(car, 0);
    return car as unknown as Car;
  }
  /** One Primary fire press (rising edge) then release. */
  const press = (c: Car): void => {
    const edges = { primary: false, secondary: false };
    routeItemInput(ctx, c, edges, { useItem: true, useSecondary: false, lookBack: false }, 1 / 60);
    routeItemInput(ctx, c, edges, { useItem: false, useSecondary: false, lookBack: false }, 1 / 60);
  };
  const C = (c: Car) => c as unknown as { boostCalls: number[]; sync(): void; body: PhysicsBody };

  const weapons: Weapon[] = [];
  let shake = 0;
  let time = 0;
  let seed = 12345;
  const ctx: GameContext = {
    scene, track: null as never, cars, get player() { return cars[0]!; }, particles: null,
    get time() { return time; },
    rng: () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296),
    carFromBody: (b) => cars.find((c) => c.body === b),
    spawnWeapon: (w) => void weapons.push(w),
    shakeCamera: (a) => void (shake = Math.max(shake, a)),
    racePosition: () => 1,
  };

  const pad = new BoostPad(ctx, { position: new Vector3(-60, 0, 50), heading: Math.PI });
  const box = new PickupBox(ctx, new Vector3(60, 0, 60));
  const updatables = [pad, box];

  /** One sim tick. `drive(car)` callbacks may set velocities before the step. */
  const tickFns: (() => void)[] = [];
  function tick(): void {
    for (const f of tickFns) f();
    for (const u of updatables) u.update(DT);
    for (const w of weapons) w.update(DT);
    for (let i = weapons.length - 1; i >= 0; i--) if (weapons[i]!.done) { weapons[i]!.dispose(); weapons.splice(i, 1); }
    (pe as any)._step(DT);
    for (const c of cars) C(c).sync();
    time += DT;
  }
  const run = (s: number, cb?: () => void) => { for (let i = 0, n = Math.round(s / DT); i < n; i++) { tick(); cb?.(); } };
  /** Hold a car's horizontal velocity (like a throttle) while physics handles gravity. */
  const cruise = (c: Car, vx: number, vz: number) => {
    const fn = () => { const v = new Vector3(); C(c).body.getLinearVelocityToRef(v); C(c).body.setLinearVelocity(new Vector3(vx, v.y, vz)); };
    tickFns.push(fn);
    return () => void tickFns.splice(tickFns.indexOf(fn), 1);
  };

  // ---- boostPad: drive along the pad heading (PI -> -Z) at 48 m/s from 30 m before.
  const player = makeCar("player", -60, 80, Math.PI);
  run(0.5);
  let stop = cruise(player, 0, -48);
  let firstBoost = -1;
  const t0 = time;
  run(1.2, () => { if (firstBoost < 0 && C(player).boostCalls.length) firstBoost = time - t0; });
  stop();
  range("boostPad: reached pad (s after start, 30 m at 48 m/s ~0.45)", firstBoost, 0.3, 0.7);
  check("boostPad: applyBoost duration", C(player).boostCalls.every((d) => d === T.boostPad.duration) && C(player).boostCalls.length > 0, String(C(player).boostCalls[0]), String(T.boostPad.duration));

  // ---- boostPadMiss: 6 m to the side of the pad
  const miss = makeCar("miss", -60 + 6, 80, Math.PI);
  run(0.5);
  stop = cruise(miss, 0, -30);
  run(2.5);
  stop();
  equal("boostPadMiss: boost calls", C(miss).boostCalls.length, 0);
  range("boostPadMiss: car passed the pad (z)", miss.position.z, -100, 20);

  // ---- itemBox
  const rider = makeCar("rider", 60, 40, 0);
  run(0.5);
  equal("itemBox: active at start", box.active, true);
  equal("itemBox: no item at start", rider.loadout.roof?.id ?? null, null);
  stop = cruise(rider, 0, 25);
  run(1.5);
  stop();
  equal("itemBox: held item", rider.loadout.roof?.id ?? null, "missile");
  equal("itemBox: box inactive after pickup", box.active, false);
  run(T.pickup.respawnTime + 0.3);
  equal("itemBox: box respawned", box.active, true);
  equal("itemBox: item kept", rider.loadout.roof?.id ?? null, "missile");
  // second pass while holding an item
  const rider2 = makeCar("rider2", 60, 40, 0);
  addItem(rider2.loadout, "missile");
  run(0.5);
  stop = cruise(rider2, 0, 25);
  run(1.5);
  stop();
  equal("itemBox: box stays active when item held", box.active, true);
  equal("itemBox: held item unchanged", rider2.loadout.roof?.id ?? null, "missile");
  box.reset();

  // ---- missileHit: owner 70 m behind and 5 m left of the dummy
  cars.length = 0;
  const owner = makeCar("owner", 195 - 5, -20, 0);
  const dummy = makeCar("dummy", 195, 50, 0);
  const bystander = makeCar("bystander", 130, 50, 0);
  run(1);
  addItem(owner.loadout, "missile");
  press(owner);
  equal("missileHit: fired", weapons.length, 1);
  equal("missileHit: item consumed", owner.loadout.roof?.id ?? null, null);
  equal("missileHit: weapons after firing", weapons.length, 1);
  press(owner);
  equal("missileHit: second use does nothing", weapons.length, 1);
  let hitAt = -1, peak = 0, maxY = 0, maxW = 0;
  const f0 = time;
  run(T.missile.lifetime + 1, () => {
    if (hitAt < 0 && dummy.hitCount > 0) hitAt = time - f0;
    peak = Math.max(peak, dummy.velocity.length() * 3.6);
    maxY = Math.max(maxY, dummy.position.y);
    maxW = Math.max(maxW, weapons.length);
  });
  range("missileHit: time to hit s", hitAt, 0.3, 2.5);
  equal("missileHit: dummy hit count", dummy.hitCount, 1);
  range("missileHit: dummy shoved, peak km/h", peak, 8, 120);
  range("missileHit: dummy max height m", maxY, 0, 5);
  equal("missileHit: bystander untouched", bystander.hitCount, 0);
  equal("missileHit: owner not hit", owner.hitCount, 0);
  equal("missileHit: never more than one missile", maxW, 1);
  equal("missileHit: weapons cleaned up", weapons.length, 0);
  run(6);
  range("missileHit: dummy settles km/h", dummy.velocity.length() * 3.6, 0, 3);
  range("missileHit: dummy y after settling", dummy.position.y, 0.1, 1.6);
  range("missileHit: shake requested", shake, 0, 1);

  // ---- missileNoTarget: nothing in the cone, flies straight and expires
  cars.length = 0;
  const lone = makeCar("lone", 0, 0, Math.PI / 2);
  makeCar("behind", -50, 0, 0); // behind the owner: outside the cone
  makeCar("side", 0, 60, 0);    // 90 deg off: outside the cone
  run(0.5);
  addItem(lone.loadout, "missile");
  press(lone);
  equal("missileNoTarget: fired", weapons.length, 1);
  run(T.missile.lifetime * 0.5);
  equal("missileNoTarget: still flying at half life", weapons.length, 1);
  run(T.missile.lifetime * 0.5 + 0.5);
  equal("missileNoTarget: expired", weapons.length, 0);
  equal("missileNoTarget: no hits", cars.reduce((n, c) => n + c.hitCount, 0), 0);

  // ---- missile vs wall: wall at x=-30 (z 80..120); fire toward -X from (0, 100)
  cars.length = 0;
  const shooter = makeCar("shooter", 0, 100, -Math.PI / 2);
  run(0.5);
  addItem(shooter.loadout, "missile");
  press(shooter);
  const w = weapons[0]!;
  let wallAt = -1;
  const w0 = time;
  run(2, () => { if (wallAt < 0 && w.done) wallAt = time - w0; });
  range("missileWall: exploded on wall s (30 m at 85 m/s ~0.35)", wallAt, 0.2, 0.6);
  equal("missileWall: owner not hit", shooter.hitCount, 0);

  // ---- owner in the path: a car directly ahead of the owner but owner itself never hit
  // (covered above: owner.hitCount == 0 while missile spawns inside its hit radius region)

  pad.dispose();
  box.dispose();
  console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
  if (fails) process.exitCode = 1;
}
