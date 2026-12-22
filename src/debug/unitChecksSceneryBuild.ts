// Unit suites: the cheaper scenery builders must give exactly what the plain versions gave. (1) The water mirror's
// terrain proxy keeps the same triangles whether the "near water" test is `WetMap.within` per centroid cell (the old way)
// or the precomputed `WetMap.nearMask`. (2) `cloneForInstancing` makes the mesh `clone` + `makeGeometryUnique` made, with a
// geometry of its own for the thin-instance buffers.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { Tags } from "@babylonjs/core/Misc/tags";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { initPhysics } from "../core/Physics";
import { CubeView } from "../effects/Environment";
import { CarReflectionProbe } from "../effects/CarReflectionProbe";
import { mulberry32 } from "../core/rng";
import { getMap } from "../maps";
import { cloneForInstancing } from "../scenery/cloneMesh";
import { NightLightHub } from "../scenery/NightLightMap";
import { mirrorKeepIndices, REFLECT_TERRAIN_RANGE, WetMap } from "../scenery/Water";
import { Track } from "../track/Track";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

// ------------------------------------------------------------------ water mirror: near mask = within

/** The old per-centroid test: memoised `within` of the centroid cell's centre. */
function referenceKeep(
  wet: WetMap,
  pos: ArrayLike<number>,
  idx: ArrayLike<number>,
  level: number,
  memo: Map<number, boolean>,
): number[] {
  const near = (x: number, z: number): boolean => {
    const ix = Math.floor(x / wet.cell);
    const iz = Math.floor(z / wet.cell);
    const k = ix * 100003 + iz;
    let v = memo.get(k);
    if (v === undefined) {
      v = wet.within((ix + 0.5) * wet.cell, (iz + 0.5) * wet.cell, REFLECT_TERRAIN_RANGE);
      memo.set(k, v);
    }
    return v;
  };
  const keep: number[] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]!;
    const b = idx[i + 1]!;
    const c = idx[i + 2]!;
    if (pos[a * 3 + 1]! < level && pos[b * 3 + 1]! < level && pos[c * 3 + 1]! < level) continue;
    if (!near((pos[a * 3]! + pos[b * 3]! + pos[c * 3]!) / 3, (pos[a * 3 + 2]! + pos[b * 3 + 2]! + pos[c * 3 + 2]!) / 3))
      continue;
    keep.push(a, b, c);
  }
  return keep;
}

/** Cells in and around the mask's reach where mask.cell and within(centre) disagree (any is a failure). */
function maskMismatches(wet: WetMap, xz: number[], r: number): { cells: number; bad: number } {
  const mask = wet.nearMask(r);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < xz.length; i += 2) {
    minX = Math.min(minX, xz[i]!);
    maxX = Math.max(maxX, xz[i]!);
    minZ = Math.min(minZ, xz[i + 1]!);
    maxZ = Math.max(maxZ, xz[i + 1]!);
  }
  const pad = Math.ceil(r / wet.cell) + 3;
  let cells = 0;
  let bad = 0;
  for (let iz = Math.floor(minZ / wet.cell) - pad; iz <= Math.floor(maxZ / wet.cell) + pad; iz++) {
    for (let ix = Math.floor(minX / wet.cell) - pad; ix <= Math.floor(maxX / wet.cell) + pad; ix++) {
      cells++;
      if (mask.cell(ix, iz) !== wet.within((ix + 0.5) * wet.cell, (iz + 0.5) * wet.cell, r)) bad++;
    }
  }
  return { cells, bad };
}

function randomWet(seed: number, clusters: number, spread: number): number[] {
  const rnd = mulberry32(seed);
  const xz: number[] = [];
  for (let c = 0; c < clusters; c++) {
    const cx = (rnd() - 0.5) * 6000;
    const cz = (rnd() - 0.5) * 6000;
    const n = 1 + Math.floor(rnd() * 400);
    for (let i = 0; i < n; i++) xz.push(cx + (rnd() - 0.5) * spread, cz + (rnd() - 0.5) * spread);
  }
  return xz;
}

function waterChecks(r: UnitRecorder): void {
  // random wet cells: lone cells, blobs, ranges that straddle zero (negative cell indices), several radii
  let totalCells = 0;
  let totalBad = 0;
  for (let seed = 1; seed <= 5; seed++) {
    const xz = randomWet(seed, 1 + (seed % 5), seed % 2 ? 150 : 900);
    const wet = new WetMap(xz);
    for (const range of [REFLECT_TERRAIN_RANGE, 150, 40, 32, 33]) {
      const m = maskMismatches(wet, xz, range);
      totalCells += m.cells;
      totalBad += m.bad;
    }
  }
  r.ok(
    "near mask = WetMap.within at every cell centre (5 seeded random wet maps, 5 ranges)",
    totalBad === 0,
    `${totalBad} of ${totalCells}`,
    "0",
  );
  const empty = new WetMap([]);
  r.ok("near mask of a map without water is empty", !empty.nearMask(REFLECT_TERRAIN_RANGE).cell(0, 0));

  // kept triangles on a random terrain: same indices as the memoised within() version
  const rnd = mulberry32(99);
  const wet = new WetMap(randomWet(7, 3, 300));
  const near = wet.nearMask(REFLECT_TERRAIN_RANGE);
  const side = 90;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let z = 0; z <= side; z++)
    for (let x = 0; x <= side; x++) pos.push(-2500 + x * 55, (rnd() - 0.45) * 8, -2500 + z * 55);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const a = z * (side + 1) + x;
      idx.push(a, a + 1, a + side + 1, a + 1, a + side + 2, a + side + 1);
    }
  }
  const want = referenceKeep(wet, pos, idx, 0, new Map());
  const got = mirrorKeepIndices(pos, idx, 0, near, wet.cell);
  r.ok(
    "mirror keep: random terrain keeps the same triangles",
    want.length > 0 && JSON.stringify(got) === JSON.stringify(want),
    `${got.length / 3} kept`,
    `${want.length / 3}`,
  );
  // a tile far from every wet cell is dropped whole (the bounds test), with the same answer as the per-triangle walk
  const farPos = pos.map((v, i) => (i % 3 === 0 ? v + 40000 : v));
  r.eq(
    "mirror keep: a tile out of range keeps nothing",
    mirrorKeepIndices(farPos, idx, 0, near, wet.cell),
    referenceKeep(wet, farPos, idx, 0, new Map()),
  );
}

function waterRealMap(id: string) {
  return async (r: UnitRecorder, ctx: UnitContext): Promise<void> => {
    const map = getMap(id)!;
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { colliders: false });
      const v = track.visuals;
      const waters = [v.water].flat().filter((m): m is Mesh => !!m);
      const terrain = [...[v.terrain].flat(), ...(v.terrainTiles ?? [])].filter((m): m is Mesh => !!m);
      const xz: number[] = [];
      for (const w of waters) {
        const p = w.getVerticesData(VertexBuffer.PositionKind)!;
        for (let i = 0; i + 2 < p.length; i += 3) xz.push(p[i]! + w.position.x, p[i + 2]! + w.position.z);
      }
      r.ok(
        `${id}: has water and terrain`,
        xz.length > 0 && terrain.length > 0,
        `${xz.length / 2} verts, ${terrain.length} meshes`,
      );
      const wet = new WetMap(xz);
      const level = map.terrain.waterLevel ?? waters[0]?.position.y ?? 0;
      const mask = wet.nearMask(REFLECT_TERRAIN_RANGE);
      const memo = new Map<number, boolean>(); // shared across meshes: the key is the absolute cell
      let tris = 0;
      let same = true;
      for (const t of terrain) {
        const pos = t.getVerticesData(VertexBuffer.PositionKind)!;
        const idx = t.getIndices()!;
        const want = referenceKeep(wet, pos, idx, level, memo);
        const got = mirrorKeepIndices(pos, idx, level, mask, wet.cell);
        tris += want.length / 3;
        if (want.length !== got.length || want.some((x, i) => x !== got[i])) same = false;
      }
      r.ok(
        `${id}: mirror proxy keeps exactly the old triangles (${terrain.length} meshes)`,
        same && tris > 0,
        `${tris} kept`,
      );
      const m = maskMismatches(wet, xz, REFLECT_TERRAIN_RANGE);
      r.ok(`${id}: near mask = within at every cell`, m.bad === 0, `${m.bad} of ${m.cells}`, "0");
      track.dispose();
    } finally {
      scene.dispose();
    }
  };
}

// ------------------------------------------------------------------ cloneForInstancing

const SKIP_PROPS = new Set(["name", "id", "uniqueId", "onClonedObservable"]);

/** Every plain public property (own or inherited) of a mesh, for a full diff against Babylon's clone. */
function plainProps(m: Mesh): Record<string, string> {
  const out: Record<string, string> = {};
  const names = new Set<string>();
  // own and inherited, accessors included (DeepCopier walks the same way)
  for (let o: object | null = m; o; o = Object.getPrototypeOf(o) as object | null)
    for (const k of Object.getOwnPropertyNames(o)) names.add(k);
  for (const k of names) {
    if (k.startsWith("_") || SKIP_PROPS.has(k) || k.endsWith("Observable")) continue;
    let v: unknown;
    try {
      v = (m as unknown as Record<string, unknown>)[k];
    } catch {
      continue;
    }
    if (typeof v === "boolean" || typeof v === "number" || typeof v === "string") out[k] = String(v);
    else if (v instanceof Vector3 || v instanceof Color3 || v instanceof Quaternion || v instanceof Matrix)
      out[k] = JSON.stringify(v.asArray());
  }
  return out;
}

function vertexDump(m: Mesh): string {
  const kinds = m.getVerticesDataKinds().sort();
  const parts = kinds.map((k) => {
    const data = m.getVerticesData(k);
    return `${k}:${data ? Array.from(data, (x) => x.toFixed(5)).join(",") : "null"}`;
  });
  parts.push(`idx:${Array.from(m.getIndices()!).join(",")}`);
  parts.push(
    `sub:${m.subMeshes.map((s) => [s.materialIndex, s.verticesStart, s.verticesCount, s.indexStart, s.indexCount].join("/")).join(";")}`,
  );
  return parts.join("|");
}

function boxMesh(scene: Scene, name: string): Mesh {
  const m = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 1];
  vd.normals = [0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
  vd.uvs = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1];
  vd.colors = [
    1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 1, 0.5, 0.5, 0.5, 1, 0.2, 0.3, 0.4, 1,
  ];
  vd.indices = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6];
  vd.applyToMesh(m);
  return m;
}

/** Templates with a non-default value in every property the helper covers. */
function templates(scene: Scene): { name: string; make: () => Mesh }[] {
  const mat = new StandardMaterial("tplMat", scene);
  const loud = (m: Mesh): Mesh => {
    m.material = mat;
    m.visibility = 0.6;
    m.isVisible = false;
    m.receiveShadows = true;
    m.renderingGroupId = 2;
    m.alphaIndex = 7;
    m.layerMask = 0x0000_0f0f;
    m.billboardMode = Mesh.BILLBOARDMODE_Y;
    m.hasVertexAlpha = true;
    m.useVertexColors = false;
    m.overrideMaterialSideOrientation = Mesh.BACKSIDE;
    m.sideOrientation = Mesh.FRONTSIDE;
    m.isPickable = false;
    m.applyFog = false;
    m.cullingStrategy = Mesh.CULLINGSTRATEGY_OPTIMISTIC_INCLUSION;
    m.alwaysSelectAsActiveMesh = true;
    m.doNotSyncBoundingInfo = true;
    m.ignoreCameraMaxZ = true;
    m.checkCollisions = true;
    m.renderOutline = true;
    m.renderOverlay = true;
    m.showBoundingBox = true;
    m.scalingDeterminant = 1.5;
    m.enablePointerMoveEvents = true;
    m.outlineWidth = 0.3;
    m.overlayAlpha = 0.4;
    m.position.set(1, 2, 3);
    m.scaling.set(2, 3, 4);
    m.rotation.set(0.1, 0.2, 0.3);
    m.metadata = { gltf: { extras: { tag: "x" } } };
    Tags.AddTagsTo(m, "alpha beta");
    m.setEnabled(false);
    return m;
  };
  return [
    {
      name: "plain (positions, normals, uvs, colours, material)",
      make: () => ((m) => ((m.material = mat), m))(boxMesh(scene, "t0")),
    },
    { name: "every covered property non-default", make: () => loud(boxMesh(scene, "t1")) },
    {
      name: "rotation quaternion, parent, pivot, no colours",
      make: () => {
        const parent = new TransformNode("tplParent", scene);
        const m = boxMesh(scene, "t2");
        m.removeVerticesData(VertexBuffer.ColorKind);
        m.rotationQuaternion = Quaternion.FromEulerAngles(0.3, 0.2, 0.1);
        m.parent = parent;
        m.setPivotMatrix(Matrix.Translation(1, 2, 3), false);
        m.material = mat;
        return m;
      },
    },
    {
      name: "two sub-meshes with a multi-material",
      make: () => {
        const m = boxMesh(scene, "t3");
        const mm = new MultiMaterial("tplMulti", scene);
        mm.subMaterials.push(mat, new StandardMaterial("tplMat2", scene));
        m.material = mm;
        m.subMeshes = [];
        new SubMesh(0, 0, 4, 0, 6, m);
        new SubMesh(1, 4, 4, 6, 6, m);
        return m;
      },
    },
  ];
}

function cloneChecks(r: UnitRecorder, ctx: UnitContext): void {
  const scene = new Scene(ctx.engine);
  try {
    for (const t of templates(scene)) {
      const tpl = t.make();
      const ref = tpl.clone("ref");
      ref.makeGeometryUnique();
      const mine = cloneForInstancing(tpl, "ref");
      // world-matrix derived values (forward, absolutePosition ...) are lazy: both callers freeze the world matrix, which computes it
      ref.computeWorldMatrix(true);
      mine.computeWorldMatrix(true);
      const a = plainProps(ref);
      const b = plainProps(mine);
      const diff = Object.keys(a).filter((k) => a[k] !== b[k]);
      r.ok(
        `clone helper (${t.name}): every plain property matches clone`,
        diff.length === 0,
        diff.map((k) => `${k}:${a[k]}!=${b[k]}`).join(" ") || "none",
        "none",
      );
      r.eq(`clone helper (${t.name}): vertex data, indices and sub-meshes match`, vertexDump(mine), vertexDump(ref));
      r.ok(
        `clone helper (${t.name}): same material, metadata, parent, id, enabled state`,
        mine.material === ref.material &&
          mine.metadata === ref.metadata &&
          mine.parent === ref.parent &&
          mine.id === ref.id &&
          mine.isEnabled(false) === ref.isEnabled(false),
        `${mine.id} / ${ref.id}`,
      );
      r.eq(`clone helper (${t.name}): tags match`, Tags.GetTags(mine, true) ?? "", Tags.GetTags(ref, true) ?? "");
      r.ok(
        `clone helper (${t.name}): own geometry, template untouched`,
        mine.geometry !== tpl.geometry && mine.geometry!.meshes.length === 1 && tpl.geometry!.meshes.length === 1,
        String(tpl.geometry!.meshes.length),
        "1 (the template alone)",
      );
      r.eq(
        `clone helper (${t.name}): bounds match`,
        [mine.getBoundingInfo().minimum.asArray(), mine.getBoundingInfo().maximum.asArray()],
        [ref.getBoundingInfo().minimum.asArray(), ref.getBoundingInfo().maximum.asArray()],
      );
    }

    // two meshes from one template carry their own thin-instance buffers
    const tpl = boxMesh(scene, "shared");
    tpl.material = new StandardMaterial("sharedMat", scene);
    tpl.setEnabled(false);
    const baseBefore = vertexDump(tpl);
    const kindsBefore = tpl.getVerticesDataKinds().join(",");
    const m1 = cloneForInstancing(tpl, "m1");
    const m2 = cloneForInstancing(tpl, "m2");
    m1.thinInstanceSetBuffer(
      "matrix",
      new Float32Array([...Matrix.Identity().asArray(), ...Matrix.Translation(5, 0, 0).asArray()]),
      16,
      true,
    );
    m2.thinInstanceSetBuffer("matrix", new Float32Array(Matrix.Translation(9, 0, 0).asArray()), 16, true);
    m1.thinInstanceSetBuffer("color", new Float32Array([1, 0, 0, 1, 0, 1, 0, 1]), 4, true);
    m2.thinInstanceSetBuffer("color", new Float32Array([0, 0, 1, 1]), 4, true);
    r.eq("clone helper: thin instance counts are independent", [m1.thinInstanceCount, m2.thinInstanceCount], [2, 1]);
    r.ok(
      "clone helper: thin-instance buffers are registered on separate geometries",
      m1.geometry !== m2.geometry &&
        m1.geometry!.getVertexBuffer("instanceColor") !== m2.geometry!.getVertexBuffer("instanceColor") &&
        !!m1.geometry!.getVertexBuffer("instanceColor") &&
        !!m2.geometry!.getVertexBuffer("instanceColor"),
    );
    r.eq(
      "clone helper: the template gains no instance buffers",
      [tpl.getVerticesDataKinds().join(","), vertexDump(tpl)],
      [kindsBefore, baseBefore],
    );
    r.ok("clone helper: the template has no thin instances", tpl.thinInstanceCount === 0 && !tpl.hasThinInstances);
    // disposing one mesh leaves the shared base buffers (and the template) intact
    m1.dispose();
    r.eq(
      "clone helper: disposing a clone keeps the template and the other clone's data",
      [
        vertexDump(tpl).includes("position:0.00000,0.00000,0.00000"),
        m2.getVerticesData(VertexBuffer.PositionKind)!.length,
      ],
      [true, 24],
    );
    m2.dispose();
    r.eq("clone helper: disposing every clone keeps the template", vertexDump(tpl), baseBefore);

    // anything that is not a plain template goes through the real clone (here: a child mesh)
    const parent = boxMesh(scene, "withChild");
    const child = boxMesh(scene, "child");
    child.parent = parent;
    const viaFallback = cloneForInstancing(parent, "fb");
    r.ok(
      "clone helper: a template with a child falls back to the real clone",
      viaFallback.getChildren().length === 1 && viaFallback.geometry !== parent.geometry,
    );
  } finally {
    scene.dispose();
  }
}

// ------------------------------------------------------------------ the sky survives a disposed car

/** A car is disposed with its materials' textures: the sky cube it reflects must not go with it (Thames Reach went black). */
function skyViewChecks(r: UnitRecorder, ctx: UnitContext): void {
  const scene = new Scene(ctx.engine);
  try {
    const sky = new RenderTargetTexture("sky", 16, scene); // flat: the null engine makes no cube targets
    const view = new CubeView(sky, scene, sky.coordinatesMode);
    r.eq("sky view: same lookup as the sky", [view.isCube, view.coordinatesMode], [true, sky.coordinatesMode]);
    for (let i = 0; i < 2; i++) {
      const car = boxMesh(scene, `car${i}`);
      const paint = new PBRMaterial(`paint${i}`, scene);
      paint.reflectionTexture = view;
      car.material = paint;
      car.dispose(false, true); // what Car / ShowroomCar do
    }
    r.ok("sky view: the sky keeps its texture after two disposed cars", sky.getInternalTexture() !== null);
    r.ok("sky view: the view is still usable", view.getInternalTexture() !== null);
    view.destroy();
    r.ok("sky view: the owner can dispose it, the sky stays", !view.getInternalTexture() && !!sky.getInternalTexture());
  } finally {
    scene.dispose();
  }
}

// ------------------------------------------------------------------ live rebuilds (a graphics change mid-race)

/** A rebuild installs the new city's lamp map before it disposes the old city: the old one must not clear it. */
function hubChecks(r: UnitRecorder, ctx: UnitContext): void {
  const scene = new Scene(ctx.engine);
  try {
    const hub = new NightLightHub(scene);
    const black = hub.texture;
    const map = { data: new Uint8Array(4), width: 1, height: 1, originX: 0, originZ: 0, texel: 1 };
    const old = hub.setMap(map, scene);
    const next = hub.setMap(map, scene);
    const lit = hub.texture;
    hub.clear(old);
    r.ok("light hub: disposing the old city keeps the new lamp map", hub.texture === lit && lit !== black);
    hub.clear(undefined);
    r.ok("light hub: a build that installed nothing clears nothing", hub.texture === lit);
    hub.clear(next);
    r.ok("light hub: the current owner clears it", hub.texture === black);
  } finally {
    scene.dispose();
  }
}

/** The track materials are rebuilt: the car probe's coarse terrain copy must follow the terrain to its new material. */
function probeProxyChecks(r: UnitRecorder, ctx: UnitContext): void {
  const scene = new Scene(ctx.engine);
  try {
    const terrain = boxMesh(scene, "terrain");
    const proxy = boxMesh(scene, "terrain_probeLod");
    const before = new PBRMaterial("before", scene);
    terrain.material = proxy.material = before;
    terrain.material = new PBRMaterial("after", scene);
    before.dispose(false, false); // what the old dressing's dispose does
    r.ok("probe proxy: disposing the old material takes it off the copy", proxy.material === null);
    CarReflectionProbe.prototype.refreshProxyMaterials.call({ proxies: [proxy], proxySources: [terrain] });
    r.ok("probe proxy: it takes the terrain's new material", proxy.material === terrain.material);
  } finally {
    scene.dispose();
  }
}

export function sceneryBuildSuites(): UnitSuite[] {
  return [
    { name: "unit: water mirror near mask", run: (r) => waterChecks(r) },
    { name: "unit: water mirror near mask on pinewood-ridge", run: waterRealMap("pinewood-ridge") },
    { name: "unit: water mirror near mask on thames-reach (tiles / strip cuts)", run: waterRealMap("thames-reach") },
    { name: "unit: water mirror near mask on the long-haul tiles", run: waterRealMap("long-haul") },
    { name: "unit: scenery mesh clone helper", run: cloneChecks },
    { name: "unit: sky survives a disposed car", run: skyViewChecks },
    { name: "unit: night light hub ownership", run: hubChecks },
    { name: "unit: probe terrain copy follows rebuilt materials", run: probeProxyChecks },
  ];
}
