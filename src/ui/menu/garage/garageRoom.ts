// The garage room: a closed workshop at night built from merged meshes, lit by a softbox over the turntable, with the
// reflection probe baked from the finished room (garageLighting.ts). See docs in the plan of the menu garage.
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import type { Material } from "@babylonjs/core/Materials/material";
import { MirrorTexture } from "@babylonjs/core/Materials/Textures/mirrorTexture";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { GraphicsConfig } from "../../../app/GraphicsConfig";
import type { AssetLibrary } from "../../../assets/AssetLibrary";
import { devLog } from "../../../app/devLog";
import { makePause } from "../../../core/slicing";
import type { BuildPacing } from "../../../core/slicing";
import { NO_SHADOW_CASTER } from "../../../vehicle/CarModel";
import type { ShowroomCar } from "../../../vehicle/Showroom";
import { GeoSet } from "../../../core/geo/GeoSet";
import type { Geo } from "../../../core/geo/GeoSet";
import { createGarageMaterials, garagePhotoUrls } from "./garageMaterials";
import { ROOM, makeRoomAo } from "./garageLayout";
import type { Blob } from "./garageLayout";
import { OffscreenRenderer, bakeEnvironment, createLights, createPost } from "./garageLighting";
import type { BakedEnvironment, GaragePost } from "./garageLighting";
import { buildProps } from "./garageProps";
import { CarShadow } from "./garageCarShadow";
import { buildDecor } from "./garageDecor";
import { DustMotes } from "./garageDust";
import {
  buildCeiling,
  buildColumns,
  buildHangingLights,
  buildPlatter,
  buildRoomPlanes,
  buildSoftbox,
  buildStage,
} from "./garageShell";
import { loadGarageFonts } from "./garageTextures";

export interface GarageRoom {
  /** Height of the turntable's top: the tyres stand on it. */
  readonly carFloorY: number;
  /** A car was put on the turntable: shadows, reflections, light response. The caller keeps owning it. */
  addCar(car: ShowroomCar): void;
  /** Called before that car is disposed. */
  removeCar(car: ShowroomCar): void;
  /** Once per frame before the render: `t` seconds since the room was built, `yaw` the turntable angle (rad). */
  update(dt: number, t: number, yaw: number): void;
  dispose(): void;
}

/** Meshes that receive the car's shadow. */
const RECEIVERS = new Set(["floor", "decal", "tread", "hazard"]);
/** Meshes that stay out of the floor mirror (the floor itself, flat decals, the camera-side props). */
const NOT_MIRRORED = new Set(["floor", "decal", "hazard"]);

function toMesh(name: string, g: Geo, scene: Scene, material: Material): Mesh | null {
  const b = g.buf;
  if (b.idx.length === 0) return null;
  const vd = new VertexData();
  vd.positions = new Float32Array(b.pos);
  vd.normals = new Float32Array(b.nor);
  vd.uvs = new Float32Array(b.uv);
  vd.colors = new Float32Array(b.col);
  vd.indices = b.vertexCount > 65535 ? new Uint32Array(b.idx) : new Uint16Array(b.idx);
  const mesh = new Mesh(`garage_${name}`, scene);
  vd.applyToMesh(mesh, false);
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.hasVertexAlpha = false;
  mesh.receiveShadows = RECEIVERS.has(name);
  return mesh;
}

export async function buildGarageRoom(
  scene: Scene,
  camera: Camera,
  graphics: GraphicsConfig,
  assets: AssetLibrary | null,
  pacing: BuildPacing,
): Promise<GarageRoom> {
  const t0 = performance.now();
  const pause = makePause(pacing);
  const cancelled = (): boolean => pacing.isCancelled?.() ?? false;
  const phone = graphics.preset === "low";
  const texScale = graphics.textureQuality === "low" ? 0.5 : 1;

  if (assets) await assets.preload(garagePhotoUrls(graphics.textureQuality === "high"));
  await loadGarageFonts();
  await pause();
  const mats = createGarageMaterials(scene, assets, { texScale, highTextures: graphics.textureQuality === "high" });
  const lights = createLights(scene, graphics);
  scene.clearColor.set(0.01, 0.012, 0.016, 1);
  scene.ambientColor.set(0, 0, 0);
  await pause();

  // ---- geometry
  const blobs: Blob[] = [
    { x: 0, y: 3.0, z: ROOM.z0, r: 3.4, k: 0.55 }, // the weapons bay is lit by the wall washer
    { x: 0, y: 0.0, z: 0, r: 4.2, k: 0.35 }, // the pool under the softbox
    { x: 7.6, y: 1.4, z: -3.8, r: 2.0, k: 0.5 }, // bench lamp
    { x: 0, y: 3.6, z: ROOM.z0, r: 2.6, k: 0.5 }, // neon spill
    { x: -6.4, y: 2.6, z: ROOM.z0, r: 1.6, k: 0.4 }, // rack lamps
    { x: -3.0, y: 2.6, z: ROOM.z0, r: 1.6, k: 0.4 },
    { x: 3.0, y: 2.6, z: ROOM.z0, r: 1.6, k: 0.4 },
    { x: 6.4, y: 2.6, z: ROOM.z0, r: 1.6, k: 0.4 },
  ];
  const S = new GeoSet(makeRoomAo(blobs));
  buildRoomPlanes(S);
  buildColumns(S);
  await pause();
  buildCeiling(S);
  buildHangingLights(S);
  buildSoftbox(S);
  buildStage(S);
  await pause();
  S.segScale = phone ? 0.5 : 1;
  const props = buildProps(S, phone);
  buildDecor(S, phone);
  S.segScale = 1;
  await pause();
  const P = new GeoSet(null);
  buildPlatter(P);

  const created: Mesh[] = [];
  const byName = new Map<string, Mesh>();
  for (const [key, g] of S.entries()) {
    const mat = mats.byKey.get(key);
    if (!mat) {
      console.warn(`[garage] no material for ${key}`);
      continue;
    }
    const m = toMesh(key, g, scene, mat);
    if (!m) continue;
    created.push(m);
    byName.set(key, m);
    await pause();
  }
  const platterNode = new TransformNode("garagePlatter", scene);
  const spun = new Set<AbstractMesh>();
  for (const [key, g] of P.entries()) {
    const m = toMesh(`platter_${key}`, g, scene, mats.byKey.get(key)!);
    if (!m) continue;
    m.receiveShadows = RECEIVERS.has(key);
    m.parent = platterNode;
    spun.add(m);
    created.push(m);
  }
  // the ceiling fan turns about its own axis
  const fanNode = new TransformNode("garageFan", scene);
  fanNode.position.set(...props.fanAt);
  for (const [key, g] of props.fan.entries()) {
    const m = toMesh(`fan_${key}`, g, scene, mats.byKey.get(key)!);
    if (!m) continue;
    m.parent = fanNode;
    spun.add(m);
    created.push(m);
  }

  for (const m of created) {
    if (spun.has(m)) continue;
    m.freezeWorldMatrix();
    m.doNotSyncBoundingInfo = true;
  }
  await pause();

  // ---- light: probe from the finished room, then the mirror and the post chain
  const renderer = new OffscreenRenderer(scene, camera);
  let baked: BakedEnvironment | null = null;
  try {
    baked = await bakeEnvironment(scene, renderer, lights, created, [], 0.4, pacing);
  } catch (e) {
    console.warn("[garage] environment bake failed; the room keeps its direct lights", e);
  }
  if (cancelled() || !baked) {
    renderer.dispose();
    lights.dispose();
    for (const m of created) m.dispose();
    mats.dispose();
    throw new Error("garage bake cancelled");
  }
  let mirror: MirrorTexture | null = null;
  if (!phone) {
    const size = graphics.preset === "ultra" ? 1024 : 768;
    mirror = new MirrorTexture("garageMirror", size, scene, false, Constants.TEXTURETYPE_HALF_FLOAT);
    mirror.mirrorPlane = new Plane(0, -1, 0, 0);
    mirror.adaptiveBlurKernel = 18;
    mirror.refreshRate = 1;
    mirror.level = 1;
    mirror.renderList = created.filter((m) => !NOT_MIRRORED.has(m.name.replace("garage_", "")));
    mats.floor.reflectionTexture = mirror;
  }
  mats.freezeAll();
  await renderer.settle(cancelled, 2);
  const post: GaragePost | null = createPost(scene, camera, graphics);
  renderer.dispose();

  devLog(
    `[garage] built in ${Math.round(performance.now() - t0)} ms; ${created.length} meshes, ${Math.round(S.triangleCount / 1000)}k triangles`,
  );

  const shadows = lights.shadows;
  const carMeshes = new Map<ShowroomCar, AbstractMesh[]>();
  const carShadows = new Map<ShowroomCar, CarShadow>();
  const dust = new DustMotes(scene, phone ? 30 : 140);
  const view = baked.view;
  return {
    carFloorY: ROOM.tableTop,
    addCar(car: ShowroomCar): void {
      car.model.setEnvironmentTexture(view);
      car.model.setPaintEnvScale(1.5);
      car.model.setNight(true);
      const list = car.model.meshes.filter((m) => !(m.metadata as typeof NO_SHADOW_CASTER | null)?.noShadowCaster);
      carMeshes.set(car, list);
      carShadows.set(car, new CarShadow(scene, car.spec, platterNode, ROOM.tableTop));
      if (shadows) for (const m of list) shadows.addShadowCaster(m, true);
      if (mirror?.renderList) for (const m of car.model.meshes) mirror.renderList.push(m);
    },
    removeCar(car: ShowroomCar): void {
      const list = carMeshes.get(car);
      carMeshes.delete(car);
      carShadows.get(car)?.dispose();
      carShadows.delete(car);
      if (shadows && list) for (const m of list) shadows.removeShadowCaster(m, true);
      if (mirror?.renderList) {
        const drop = new Set<AbstractMesh>(car.model.meshes);
        mirror.renderList = mirror.renderList.filter((m) => !drop.has(m));
      }
    },
    update(dt: number, t: number, yaw: number): void {
      platterNode.rotation.y = yaw;
      dust.update(t);
      fanNode.rotation.y += dt * 1.1;
      mats.telemetry.update(dt, t);
      // one old tube dips now and then; the status LED blinks
      const ph = (t * 0.31) % 1;
      const k = ph < 0.035 ? 0.35 + 0.25 * Math.sin(t * 90) : ph > 0.5 && ph < 0.52 ? 0.7 : 1;
      mats.flicker.emissiveColor.set(k * 7, k * 6.6, k * 5.6);
      const on = t % 1.6 < 0.18 ? 1 : 0.08;
      mats.led.emissiveColor.set(5 * on, 0.6 * on, 0.4 * on);
    },
    dispose(): void {
      post?.dispose();
      for (const sh of carShadows.values()) sh.dispose();
      carShadows.clear();
      dust.dispose();
      fanNode.dispose();
      mirror?.dispose();
      baked?.dispose();
      lights.dispose();
      platterNode.dispose();
      for (const m of created) m.dispose(false, false);
      mats.dispose();
    },
  };
}
