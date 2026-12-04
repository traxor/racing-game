// Headless probe for the procedural car visuals (src/vehicle/CarModel.ts).
//   node scripts/run-ts.mjs scripts/probes/car-model.ts
import { Color3, HavokPlugin, MeshBuilder, NullEngine, PhysicsAggregate, PhysicsShapeType, Scene, Vector3, VertexBuffer } from "@babylonjs/core";
import type { AbstractMesh, Mesh } from "@babylonjs/core";
import HavokPhysics from "@babylonjs/havok";
import { TUNING } from "../../src/config/tuning";
import { CollisionGroup, NEUTRAL_INPUT } from "../../src/types";
import { Car } from "../../src/vehicle/Car";

let fails = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} ${detail}`);
}

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const hk = await HavokPhysics({ wasmBinary });
  const scene = new Scene(new NullEngine());
  scene.enablePhysics(new Vector3(0, TUNING.sim.gravity, 0), new HavokPlugin(true, hk));
  scene.physicsEnabled = false;
  const ground = MeshBuilder.CreateBox("ground", { width: 700, height: 2, depth: 700 }, scene);
  ground.position.y = -1;
  const ga = new PhysicsAggregate(ground, PhysicsShapeType.BOX, { mass: 0, friction: 0.8, restitution: 0 }, scene);
  ga.shape.filterMembershipMask = CollisionGroup.GROUND;
  ga.shape.filterCollideMask = CollisionGroup.CAR;

  const before = { meshes: scene.meshes.length, mats: scene.materials.length, nodes: scene.transformNodes.length };
  const car = new Car(scene, { name: "probe", spot: { position: new Vector3(0, 0, 0), heading: 0 }, color: new Color3(0.8, 0.1, 0.1), isPlayer: true });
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
  console.log(`size: w ${(max.x - min.x).toFixed(2)} h ${(max.y - min.y).toFixed(2)} l ${(max.z - min.z).toFixed(2)}  (collider ${TUNING.car.width} x ${TUNING.car.height} x ${TUNING.car.length})`);
  check("body width ~1.9..2.0", max.x - min.x > 1.85 && max.x - min.x < 2.05);
  check("length ~4.4", max.z - min.z > 4.3 && max.z - min.z < 4.5);
  check("roof ~1.25 above ground", max.y > 1.2 && max.y < 1.32, `roof=${max.y.toFixed(3)}`);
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
    if (/paintMesh|tyre|rim|glassMesh/.test(m.name)) console.log(`  outward normals ${m.name}: ${(outward(m) * 100).toFixed(0)}%`);
  }
  const top = car.meshes.find((m) => m.name.includes("paintMesh"))!;
  const nrm = top.getVerticesData(VertexBuffer.NormalKind)!;
  const pos = top.getVerticesData(VertexBuffer.PositionKind)!;
  let ti = 0;
  for (let i = 0; i < pos.length / 3; i++) if (pos[i * 3 + 1]! > pos[ti * 3 + 1]!) ti = i;
  check("topmost paint vertex normal points up", nrm[ti * 3 + 1]! > 0.5, `ny=${nrm[ti * 3 + 1]!.toFixed(2)}`);
  check("no NaN normals", !Array.from(nrm).some(Number.isNaN));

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
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  process.exitCode = fails ? 1 : 0;
}
