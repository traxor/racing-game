// Marked posts (MapDefinition.posts, the tutorial's Grapple anchor): a solid pole the grapple's anchor search picks (it is a
// `SolidObstacle` in `track.obstacles`, a vertical cylinder collider like a trunk) with a painted, glowing look. The visuals are
// plain StandardMaterial cylinders (no custom shader code: WebGPU varying limit), orange with white bands, emissive so they read
// from a distance; nothing is built headless (`lite`). The obstacle part is pure and shared by the sim and the browser.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import type { PostSpec } from "../maps/types";
import type { SolidObstacle } from "./TrackLayout";

export const POST_RADIUS_M = 0.45;
export const POST_HEIGHT_M = 4;

/** The obstacle of a post standing at world (x, z) on ground height `y` (a cylinder collider: a "rock" without halfAlong). */
export function postObstacle(spec: PostSpec, x: number, y: number, z: number): SolidObstacle {
  return { kind: "rock", x, y, z, radius: spec.radius ?? POST_RADIUS_M, height: spec.height ?? POST_HEIGHT_M };
}

/** The post meshes of a track (one pole plus a cap and two bands per post); disposed with the track. */
export class PostMarkers {
  private readonly meshes: Mesh[] = [];
  private readonly materials: StandardMaterial[] = [];

  constructor(scene: Scene, obstacles: readonly SolidObstacle[]) {
    const orange = this.mat(scene, "postOrange", [1, 0.42, 0.06], [0.9, 0.3, 0.02]);
    const white = this.mat(scene, "postWhite", [0.95, 0.95, 0.92], [0.5, 0.5, 0.45]);
    obstacles.forEach((o, i) => {
      const pole = CreateCylinder(`post${i}`, { height: o.height, diameter: o.radius * 2, tessellation: 16 }, scene);
      pole.position.set(o.x, o.y + o.height / 2, o.z);
      pole.material = orange;
      this.meshes.push(pole);
      for (const k of [0.3, 0.62]) {
        const band = CreateCylinder(
          `postBand${i}`,
          { height: o.height * 0.12, diameter: o.radius * 2.08, tessellation: 16 },
          scene,
        );
        band.position.set(o.x, o.y + o.height * k, o.z);
        band.material = white;
        this.meshes.push(band);
      }
      const cap = CreateCylinder(`postCap${i}`, { height: 0.35, diameter: o.radius * 3.2, tessellation: 16 }, scene);
      cap.position.set(o.x, o.y + o.height + 0.17, o.z);
      cap.material = orange;
      this.meshes.push(cap);
    });
  }

  /** Every mesh of the posts (shadow casters, render lists). */
  get all(): readonly Mesh[] {
    return this.meshes;
  }

  private mat(
    scene: Scene,
    name: string,
    diffuse: [number, number, number],
    emissive: [number, number, number],
  ): StandardMaterial {
    const m = new StandardMaterial(name, scene);
    m.diffuseColor = new Color3(...diffuse);
    m.emissiveColor = new Color3(...emissive);
    m.specularColor = new Color3(0.1, 0.1, 0.1);
    this.materials.push(m);
    return m;
  }

  dispose(): void {
    for (const m of this.meshes) m.dispose();
    for (const m of this.materials) m.dispose();
    this.meshes.length = 0;
    this.materials.length = 0;
  }
}
