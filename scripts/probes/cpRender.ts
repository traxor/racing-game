// Container Port: builds the yard renderer headless (NullEngine) to catch runtime errors and print the mesh counts.
//   node scripts/run-ts.mjs scripts/probes/cpRender.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";
import { buildContainerYard } from "../../src/scenery/ContainerYard";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const map = getMap("container-port")!;
  const engine = new NullEngine();
  const scene = new Scene(engine);
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  let reg = 0;
  let nan = 0;
  const r = await buildContainerYard({
    scene,
    bays: track.city!.containers!,
    spec: map.city!.containers!,
    ground: (x, z) => track.heightAt(x, z),
    waterLevel: map.terrain.waterLevel,
    pause: async () => undefined,
    pbr: (name, color, rough, metal = 0) => {
      const m = new PBRMaterial(name, scene);
      m.albedoColor.set(color[0], color[1], color[2]);
      m.roughness = rough;
      m.metallic = metal;
      return m;
    },
    ownTexture: () => undefined,
    register: (mesh, _v, _s, tris) => {
      reg++;
      const p = mesh.getVerticesData("position")!;
      for (const v of p) if (!Number.isFinite(v)) nan++;
      void tris;
      return mesh;
    },
    low: false,
  });
  console.log("registered", reg, "meshes; stats", JSON.stringify(r.stats()), "NaN positions", nan);
}
