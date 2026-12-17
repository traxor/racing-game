// AirportRender: the look of an airport map (MapDefinition.airport, Meridian International): runway / taxiway paint as one
// decal mesh just over the paved ground, the terminal, hangars, tower and sheds, jet bridges, ground equipment, container
// stacks, floodlight masts, the perimeter fence, runway / taxiway / stop-bar lights and the parked airliners (a near and a
// far level of detail, shown by distance). Everything is a vertex-coloured triangle soup merged into few meshes (one
// StandardMaterial: no varyings beyond position / normal / colour, WebGPU safe), built once before raceReady. The visibility
// pass is a round-robin over a short item list, and only the buildings and aircraft cast shadows.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import type { Scene } from "@babylonjs/core/scene";
import { SHADOW_SETTINGS } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { MapDefinition } from "../maps/types";
import { airportPaint } from "../track/airportMarkings";
import type { TrackLayout } from "../track/TrackLayout";
import { buildAirliner, placeSoup } from "./airliner";
import {
  buildingGroups,
  containerBlocks,
  fence,
  groundEquipment,
  jetBridges,
  lightBoxes,
  masts,
  stopBarLights,
} from "./AirportGeometry";
import { Soup } from "./CityGeometry";
import type { ReflectChunk } from "./Scenery";
import { CASTER_OPS_PER_FRAME } from "./roundRobin";

export interface AirportRender {
  /** Every mesh that may cast a shadow when near (the warm-up compiles their shadow variants). */
  readonly casters: readonly Mesh[];
  setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void;
  /** 0 = day .. 1 = night: the runway, taxiway and stop-bar lights. */
  setNight(level: number): void;
  readonly reflectChunks: readonly ReflectChunk[];
  stats(): { meshes: number; chunks: number; triangles: number };
  dispose(): void;
}

/** Visible distance (m at drawDistance 1) per part. */
const VISIBLE = {
  paint: 1400,
  buildings: 1800,
  tower: 2400,
  small: 600,
  containers: 900,
  fence: 500,
  lights: 700,
  aircraftNear: 420,
  aircraftFar: 2200,
} as const;

interface Item {
  mesh: Mesh;
  x: number;
  z: number;
  radius: number;
  /** Shown only from this distance (the far aircraft level of detail). */
  from: number;
  visible: number;
  shadow: boolean;
  shadowOn: boolean;
  shadowWant: boolean;
  shadowQueued: boolean;
}

export function buildAirport(
  scene: Scene,
  track: TrackLayout,
  map: MapDefinition,
  graphics: GraphicsConfig,
  terrainHeight?: (x: number, z: number) => number,
): AirportRender {
  const spec = map.airport;
  const noop: AirportRender = {
    casters: [],
    setShadowGenerator: () => undefined,
    setNight: () => undefined,
    reflectChunks: [],
    stats: () => ({ meshes: 0, chunks: 0, triangles: 0 }),
    dispose: () => undefined,
  };
  if (!spec) return noop;
  const ground = terrainHeight ?? ((x: number, z: number): number => track.heightAt(x, z));
  const dd = graphics.drawDistance;
  const baseY = ground(0, 0);

  const items: Item[] = [];
  const owned: Mesh[] = [];
  const materials: StandardMaterial[] = [];
  const stat = { meshes: 0, chunks: 0, triangles: 0 };

  const mat = (name: string, o: { emissive?: Color3; offset?: number } = {}): StandardMaterial => {
    const m = new StandardMaterial(name, scene);
    m.diffuseColor = new Color3(1, 1, 1);
    m.specularColor = new Color3(0.06, 0.06, 0.06);
    if (o.emissive) m.emissiveColor = o.emissive;
    if (o.offset !== undefined) m.zOffset = o.offset;
    m.backFaceCulling = true;
    materials.push(m);
    return m;
  };
  const solid = mat("airportMat");
  const paintMat = mat("airportPaintMat", { offset: -4 });
  paintMat.specularColor = new Color3(0, 0, 0);
  const lampMat = mat("airportLampMat", { emissive: new Color3(0.5, 0.5, 0.5) });
  lampMat.disableLighting = true;
  const barMat = mat("airportStopBarMat", { emissive: new Color3(0.6, 0.6, 0.6) });
  barMat.disableLighting = true;

  const add = (
    name: string,
    s: Soup,
    material: Material,
    visible: number,
    o: { shadow?: boolean; from?: number } = {},
  ): void => {
    if (s.triangles === 0) return;
    const m = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = s.pos;
    vd.normals = s.nor;
    vd.indices = s.idx;
    vd.colors = s.col;
    vd.applyToMesh(m);
    m.material = material;
    m.receiveShadows = false;
    m.isPickable = false;
    m.computeWorldMatrix(true);
    m.freezeWorldMatrix();
    const bb = m.getBoundingInfo().boundingBox;
    items.push({
      mesh: m,
      x: bb.centerWorld.x,
      z: bb.centerWorld.z,
      radius: Math.hypot(bb.extendSizeWorld.x, bb.extendSizeWorld.z),
      from: (o.from ?? 0) * dd,
      visible: visible * dd,
      shadow: o.shadow ?? false,
      shadowOn: false,
      shadowWant: false,
      shadowQueued: false,
    });
    owned.push(m);
    stat.meshes++;
    stat.triangles += s.triangles;
  };

  /** Lifts every vertex of a soup by `dy` (the soups are built at y = 0 = the flat ground). */
  const lift = (s: Soup, dy: number): Soup => {
    for (let i = 1; i < s.pos.length; i += 3) s.pos[i] = s.pos[i]! + dy;
    return s;
  };

  // ---- paint: every rectangle a flat quad just over the ground
  const paint = new Soup();
  for (const r of airportPaint(spec)) {
    const c = Math.cos(r.heading);
    const sn = Math.sin(r.heading);
    const corner = (su: number, sv: number): [number, number, number] => [
      r.x + c * r.hu * su + sn * r.hv * sv,
      baseY + 0.045,
      r.z - sn * r.hu * su + c * r.hv * sv,
    ];
    paint.quad(
      corner(-1, -1),
      corner(-1, 1),
      corner(1, 1),
      corner(1, -1),
      [0, 1, 0],
      [r.color[0], r.color[1], r.color[2]],
    );
  }
  add("airportPaint", paint, paintMat, VISIBLE.paint);

  // ---- buildings by group
  const groups = buildingGroups(spec);
  add("airportTerminal", lift(groups.terminal!, baseY), solid, VISIBLE.buildings, { shadow: true });
  add("airportHangars", lift(groups.hangars!, baseY), solid, VISIBLE.buildings, { shadow: true });
  add("airportCargo", lift(groups.cargo!, baseY), solid, VISIBLE.buildings);
  add("airportTower", lift(groups.tower!, baseY), solid, VISIBLE.tower, { shadow: true });
  add("airportBridges", lift(jetBridges(spec), baseY), solid, VISIBLE.small);
  add("airportEquipment", lift(groundEquipment(spec), baseY), solid, VISIBLE.small);
  add("airportContainers", lift(containerBlocks(spec.containers), baseY), solid, VISIBLE.containers);
  add("airportMasts", lift(masts(spec), baseY), solid, VISIBLE.buildings);
  if (spec.fence) add("airportFence", lift(fence(spec.fence), baseY), solid, VISIBLE.fence);
  add("airportLights", lift(lightBoxes(spec), baseY), lampMat, VISIBLE.lights);
  add("airportStopBars", lift(stopBarLights(spec), baseY), barMat, VISIBLE.lights);

  // ---- parked airliners: the near level of detail up close, the simple one beyond
  for (const detail of [0, 1] as const) {
    const all = new Soup();
    spec.aircraft.forEach((a, i) => {
      const livery = a.livery ?? i;
      placeSoup(buildAirliner(detail, livery), all, a.x, baseY, a.z, a.heading, a.scale ?? 1);
    });
    add(
      detail === 0 ? "airportAircraftNear" : "airportAircraftFar",
      all,
      solid,
      detail === 0 ? VISIBLE.aircraftNear : VISIBLE.aircraftFar,
      { shadow: detail === 0, from: detail === 0 ? 0 : VISIBLE.aircraftNear - 60 },
    );
  }
  stat.chunks = Math.max(1, stat.meshes);

  const reflectChunks: ReflectChunk[] = [];
  for (const it of items) {
    if (
      it.mesh.name === "airportTerminal" ||
      it.mesh.name === "airportHangars" ||
      it.mesh.name === "airportAircraftNear"
    )
      reflectChunks.push({ x: it.x, z: it.z, radius: it.radius, meshes: [it.mesh] });
  }

  // ---- visibility and shadow casters
  let shadowGen: ShadowGenerator | null = null;
  let shadowRange = graphics.shadows === "off" ? 0 : SHADOW_SETTINGS[graphics.shadows].casterRange;
  const camPos = new Vector3();
  const queue: Item[] = [];
  let head = 0;
  const apply = (it: Item, on: boolean): void => {
    if (!shadowGen || it.shadowOn === on || !it.shadow) return;
    it.shadowOn = on;
    if (on) shadowGen.addShadowCaster(it.mesh, false);
    else shadowGen.removeShadowCaster(it.mesh, false);
  };
  const want = (it: Item, on: boolean): void => {
    if (!shadowGen || !it.shadow) return;
    it.shadowWant = on;
    if (it.shadowOn !== on && !it.shadowQueued) {
      it.shadowQueued = true;
      queue.push(it);
    }
  };
  const drain = (): void => {
    let ops = 0;
    while (head < queue.length && ops < CASTER_OPS_PER_FRAME) {
      const it = queue[head++]!;
      it.shadowQueued = false;
      if (it.shadowWant !== it.shadowOn) {
        apply(it, it.shadowWant);
        ops++;
      }
    }
    if (head >= queue.length) {
      queue.length = 0;
      head = 0;
    }
  };
  const clear = (): void => {
    for (const it of queue) it.shadowQueued = false;
    queue.length = 0;
    head = 0;
    for (const it of items) {
      apply(it, false);
      it.shadowWant = false;
    }
  };
  const update = (): void => {
    const cam = scene.activeCamera;
    if (!cam) return;
    camPos.copyFrom(cam.globalPosition);
    for (const it of items) {
      // the distance to the nearest edge (bounding circle), as the city renderer does
      const d = Math.hypot(it.x - camPos.x, it.z - camPos.z) - it.radius;
      const on = d < it.visible && (it.from === 0 || d >= it.from);
      if (it.mesh.isEnabled() !== on) it.mesh.setEnabled(on);
      if (shadowGen && it.shadow) {
        if (on && d < shadowRange) want(it, true);
        else if (!on || d > shadowRange + 40) want(it, false);
      }
    }
    drain();
  };
  let frame = 0;
  const observer: Observer<Scene> | null = scene.onBeforeRenderObservable.add(() => {
    // a handful of items: a full pass every 4th frame, the caster queue every frame
    if (frame++ % 4 === 0) update();
    else drain();
  });
  update();

  let disposed = false;
  return {
    casters: items.filter((it) => it.shadow).map((it) => it.mesh),
    reflectChunks,
    setShadowGenerator(sg: ShadowGenerator | null, casterRange?: number): void {
      clear();
      shadowGen = sg;
      if (casterRange !== undefined) shadowRange = casterRange;
      update();
    },
    setNight(level: number): void {
      const n = Math.min(1, Math.max(0, level));
      const k = 0.35 + 1.4 * n;
      lampMat.emissiveColor.set(k, k, k);
      barMat.emissiveColor.set(0.55 + 0.9 * n, 0.55 + 0.9 * n, 0.55 + 0.9 * n);
    },
    stats: () => stat,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      clear();
      shadowGen = null;
      if (observer) scene.onBeforeRenderObservable.remove(observer);
      for (const m of owned) m.dispose(false, false);
      for (const m of materials) m.dispose(false, true);
      items.length = 0;
      owned.length = 0;
      materials.length = 0;
    },
  };
}
