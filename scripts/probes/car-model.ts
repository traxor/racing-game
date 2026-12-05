// Headless probe for the procedural car visuals (src/vehicle/CarModel.ts).
//   node scripts/run-ts.mjs scripts/probes/car-model.ts [classId | all]   (default: all four classes)
import { Color3, FreeCamera, HavokPlugin, MeshBuilder, NullEngine, PhysicsAggregate, PhysicsShapeType, Scene, Vector3, VertexBuffer } from "@babylonjs/core";
import type { AbstractMesh, Mesh } from "@babylonjs/core";
import HavokPhysics from "@babylonjs/havok";
import { TUNING } from "../../src/config/tuning";
import { CollisionGroup, NEUTRAL_INPUT } from "../../src/types";
import { Car } from "../../src/vehicle/Car";
import { CAR_CLASSES, resolveCarSpec } from "../../src/vehicle/CarClass";
import type { CarClassId } from "../../src/vehicle/CarClass";
import { buildShowroomCar } from "../../src/vehicle/Showroom";

let fails = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} ${detail}`);
}

/** Expected highest visual point per class (roof, or the rear wing on the Lance), metres above the ground. */
const TOP_RANGE: Record<CarClassId, [number, number]> = { striker: [1.2, 1.32], bulwark: [1.4, 1.6], wasp: [1.35, 1.52], lance: [1.05, 1.4] };

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const hk = await HavokPhysics({ wasmBinary });
  const scene = new Scene(new NullEngine());
  scene.enablePhysics(new Vector3(0, TUNING.sim.gravity, 0), new HavokPlugin(true, hk));
  scene.physicsEnabled = false;
  const ground = MeshBuilder.CreateBox("ground", { width: 700, height: 2, depth: 700 }, scene);
  ground.position.y = -1;
  const ga = new PhysicsAggregate(ground, PhysicsShapeType.BOX, { mass: 0, friction: 0.8, restitution: 0 }, scene);
  ga.shape.filterMembershipMask = CollisionGroup.GROUND;
  ga.shape.filterCollideMask = CollisionGroup.CAR;

  const which = args[0] ?? "all";
  for (const cls of which === "all" ? CAR_CLASSES : [which as CarClassId]) runClass(scene, cls);
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  process.exitCode = fails ? 1 : 0;
}

function runClass(scene: Scene, cls: CarClassId): void {
  console.log(`\n=== ${cls} ===`);
  const spec = resolveCarSpec(cls);
  const before = { meshes: scene.meshes.length, mats: scene.materials.length, nodes: scene.transformNodes.length };
  const car = new Car(scene, { name: "probe", spot: { position: new Vector3(0, 0, 0), heading: 0 }, color: new Color3(0.8, 0.1, 0.1), isPlayer: true, carClass: cls });
  car.root.computeWorldMatrix(true);
  car.updateVisuals(1 / 60);

  // settle on the ground so root == rest pose, heading 0 => world axes == car axes
  const pe = scene.getPhysicsEngine()!;
  pe.setTimeStep(1 / 60);
  scene.physicsEnabled = true;
  for (let i = 0; i < 240; i++) {
    car.update(1 / 60, NEUTRAL_INPUT);
    pe.step ? undefined : undefined;
    (pe as unknown as { _step(dt: number): void })._step(1 / 60);
    car.postPhysics();
  }
  car.updateVisuals(1 / 60);
  scene.meshes.forEach((m) => m.computeWorldMatrix(true));

  let tris = 0;
  let verts = 0;
  const min = new Vector3(1e9, 1e9, 1e9);
  const max = new Vector3(-1e9, -1e9, -1e9);
  for (const m of car.meshes as Mesh[]) {
    verts += m.getTotalVertices();
    tris += m.getTotalIndices() / 3;
    const bb = m.getBoundingInfo().boundingBox;
    min.minimizeInPlace(bb.minimumWorld);
    max.maximizeInPlace(bb.maximumWorld);
  }
  console.log(`meshes (draw calls): ${car.meshes.length}, vertices: ${verts}, triangles: ${tris}`);
  for (const m of car.meshes as Mesh[]) console.log(`  ${m.name.padEnd(22)} tris ${String(m.getTotalIndices() / 3).padStart(5)}  mat ${m.material?.name}`);
  const f = (v: Vector3) => `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;
  console.log(`visual bbox world: min ${f(min)} max ${f(max)}`);
  console.log(`size: w ${(max.x - min.x).toFixed(2)} h ${(max.y - min.y).toFixed(2)} l ${(max.z - min.z).toFixed(2)}  (collider ${spec.width} x ${spec.height} x ${spec.length})`);
  const mats = new Set(car.meshes.map((m) => m.material));
  check("budget: <= 25000 triangles", tris <= 25000, `tris=${tris}`);
  check("budget: <= 26 meshes (draw calls)", car.meshes.length <= 26, `meshes=${car.meshes.length}`);
  check("budget: <= 9 materials", mats.size <= 9, `materials=${mats.size}`);
  check("width within 0.14 m of the collider", Math.abs(max.x - min.x - spec.width) < 0.14, `w=${(max.x - min.x).toFixed(2)}`);
  check("length within 0.12 m of the collider", Math.abs(max.z - min.z - spec.length) < 0.12, `l=${(max.z - min.z).toFixed(2)}`);
  check("top of the car in the class range", max.y > TOP_RANGE[cls][0] && max.y < TOP_RANGE[cls][1], `top=${max.y.toFixed(3)}`);
  check("lowest point at ground (wheels touch)", Math.abs(min.y) < 0.03, `minY=${min.y.toFixed(3)} rootY=${car.root.position.y.toFixed(3)}`);
  for (const w of car.meshes.filter((m) => m.name.includes("_tyre"))) {
    const bb = w.getBoundingInfo().boundingBox;
    check(`${w.name} bottom on ground`, Math.abs(bb.minimumWorld.y) < 0.03, `y=${bb.minimumWorld.y.toFixed(3)}`);
  }

  // normals point outwards (centroid test) for the big static meshes
  const outward = (m: AbstractMesh): number => {
    const pos = m.getVerticesData(VertexBuffer.PositionKind)!;
    const nor = m.getVerticesData(VertexBuffer.NormalKind)!;
    const c = m.getBoundingInfo().boundingBox.center;
    let good = 0;
    const cnt = pos.length / 3;
    for (let i = 0; i < cnt; i++) {
      const d = new Vector3(pos[i * 3]! - c.x, pos[i * 3 + 1]! - c.y, pos[i * 3 + 2]! - c.z);
      if (d.x * nor[i * 3]! + d.y * nor[i * 3 + 1]! + d.z * nor[i * 3 + 2]! > 0) good++;
    }
    return good / cnt;
  };
  for (const m of car.meshes) {
    if (/paintMesh|tyre|rim|glassMesh|trimMesh/.test(m.name)) console.log(`  outward normals ${m.name}: ${(outward(m) * 100).toFixed(0)}%`);
  }
  // the lofted shell is one closed, mostly convex solid: normals must point away from the centre for nearly all vertices
  check("paint shell normals outward (>= 85%)", outward(car.meshes.find((m) => m.name.includes("paintMesh"))!) >= 0.85);
  for (const w of car.meshes.filter((m) => m.name.includes("_tyre"))) {
    // tread: the vertex farthest from the axle must have a radial, outward normal
    const wp = w.getVerticesData(VertexBuffer.PositionKind)!;
    const wn = w.getVerticesData(VertexBuffer.NormalKind)!;
    let far = 0;
    for (let i = 0; i < wp.length / 3; i++) if (Math.hypot(wp[i * 3 + 1]!, wp[i * 3 + 2]!) > Math.hypot(wp[far * 3 + 1]!, wp[far * 3 + 2]!)) far = i;
    const rad = Math.hypot(wp[far * 3 + 1]!, wp[far * 3 + 2]!);
    const dot = (wp[far * 3 + 1]! * wn[far * 3 + 1]! + wp[far * 3 + 2]! * wn[far * 3 + 2]!) / rad;
    check(`${w.name} tread normal points outwards`, dot > 0.7, `dot=${dot.toFixed(2)}`);
  }
  for (const m of car.meshes.filter((m) => /_disc|_caliper/.test(m.name))) check(`${m.name} steers but does not spin`, !!m.parent && /_wheel\d$/.test(m.parent.name), m.parent?.name);
  const top = car.meshes.find((m) => m.name.includes("paintMesh"))!;
  const nrm = top.getVerticesData(VertexBuffer.NormalKind)!;
  const pos = top.getVerticesData(VertexBuffer.PositionKind)!;
  let ti = 0;
  for (let i = 0; i < pos.length / 3; i++) if (Math.abs(pos[i * 3]!) < 0.02 && pos[i * 3 + 1]! > pos[ti * 3 + 1]!) ti = i;
  check("topmost centre-line paint vertex normal points up", nrm[ti * 3 + 1]! > 0.5, `ny=${nrm[ti * 3 + 1]!.toFixed(2)}`);
  check("no NaN normals / positions on any mesh", !(car.meshes as Mesh[]).some((m) => [VertexBuffer.NormalKind, VertexBuffer.PositionKind].some((k) => Array.from(m.getVerticesData(k)!).some((v) => !Number.isFinite(v)))));

  // wheel animation: spin/steer move visuals
  car.update(1 / 60, { ...NEUTRAL_INPUT, brake: 1 });
  car.updateVisuals(1 / 60);

  // dispose
  car.dispose();
  const after = { meshes: scene.meshes.length, mats: scene.materials.length, nodes: scene.transformNodes.length };
  console.log("scene before", before, "after dispose", after);
  check("dispose leaves no car meshes", scene.meshes.filter((m) => m.name.startsWith("probe")).length === 0);
  check("dispose leaves no car materials", scene.materials.filter((m) => m.name.startsWith("probe")).length === 0);
  check("dispose leaves no car nodes", scene.transformNodes.filter((m) => m.name.startsWith("probe")).length === 0);
  check("counts back to baseline", after.meshes === before.meshes && after.nodes === before.nodes);

  // showroom builder: same model at rest without physics, tyres on y = 0, clean dispose
  const sr = buildShowroomCar(scene, cls, new Color3(0.2, 0.3, 0.8));
  scene.meshes.forEach((m) => m.computeWorldMatrix(true));
  for (const m of sr.model.meshes.filter((q) => q.name.includes("_tyre"))) {
    const y = m.getBoundingInfo().boundingBox.minimumWorld.y;
    check(`showroom ${m.name} bottom on ground`, Math.abs(y) < 0.01, `y=${y.toFixed(3)}`);
  }
  // after moving / rotating the root the car must still be selected for rendering (menu turntable)
  const cam = new FreeCamera("srcam", new Vector3(0, 1.5, -8), scene);
  cam.setTarget(new Vector3(0, 0.7, 20));
  scene.activeCamera = cam;
  const activeCount = (): number => {
    scene.render();
    const act = new Set<AbstractMesh>(scene.getActiveMeshes().data.slice(0, scene.getActiveMeshes().length));
    return sr.model.meshes.filter((m) => act.has(m)).length;
  };
  for (const [label, pose] of [
    ["moved", () => sr.root.position.set(0, 0, 20)],
    ["rotated", () => (sr.root.rotation.y = 1.2)],
    ["moved again", () => sr.root.position.set(2, 0, 25)],
  ] as const) {
    pose();
    const n = activeCount();
    check(`showroom meshes active after root ${label}`, n === sr.model.meshes.length, `${n}/${sr.model.meshes.length}`);
  }
  cam.dispose();
  scene.activeCamera = null;
  sr.dispose();
  check("showroom dispose leaves nothing", scene.meshes.filter((m) => m.name.startsWith("showroom")).length === 0 && scene.materials.filter((m) => m.name.startsWith("showroom")).length === 0 && scene.transformNodes.filter((m) => m.name.startsWith("showroom")).length === 0);
}
