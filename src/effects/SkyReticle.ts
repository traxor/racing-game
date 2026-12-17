// SkyReticle (v26 Skyhammer, docs/PLAN-v26-skyhammer.md section 6): the red ring on the ground under a falling Skyhammer's
// aim point, visible to everyone: a pool of two flat quads (one per live Skyhammer) with a ring + crosshair texture, built and
// compiled in the warm-up, only moved / scaled / faded in a race. Browser only (a DynamicTexture needs a canvas).
// Like the mine ring of HazardFx: an unlit StandardMaterial with an opacity texture and a red emissive colour (no PBR variant,
// no extra varyings: the WebGPU 16-varying budget).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { primeNonUniformScale } from "./warmScale";

/** One reticle to draw: the aim point, the Skyhammer's height above it (m) and the horizontal distance to it (m). */
export interface ReticleInput {
  x: number;
  y: number;
  z: number;
  /** Height of the missile above the aim point. */
  above: number;
  /** Horizontal distance from the missile to the aim point. */
  horiz: number;
}

export interface ReticleShape {
  radius: number;
  alpha: number;
}

/**
 * The reticle's size and opacity from the missile's position over its aim point, or null while it is not shown (the climb, the
 * far cruise): shown from the last ~0.5 s of the cruise (within `reticleHorizM` of the aim and under `reticleAboveM`), shrinking
 * from 2.2x the blast radius to the blast radius at the impact, fading in.
 */
export function reticleShape(above: number, horiz: number, pulse = 1): ReticleShape | null {
  const T = TUNING.weapons.skyhammer;
  if (above > T.reticleAboveM || horiz > T.reticleHorizM || above < -2) return null;
  const k = Math.min(1, Math.max(0, above / T.reticleAboveM)); // 1 at the start of the reticle, 0 at the impact
  const radius = TUNING.missile.explosionRadius * (1 + 1.2 * k);
  const alpha = (0.5 + 0.4 * (1 - k)) * (0.8 + 0.2 * pulse);
  return { radius, alpha };
}

interface Slot {
  mesh: Mesh;
  mat: StandardMaterial;
}

export class SkyReticle {
  private readonly slots: Slot[] = [];
  private tex: DynamicTexture | null = null;
  private time = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly heightAt: (x: number, z: number, nearY?: number) => number,
  ) {
    const tex = this.ringTexture();
    for (let i = 0; i < 2; i++) {
      const mesh = MeshBuilder.CreateGround(`skyReticle${i}`, { width: 2, height: 2 }, scene);
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      mesh.alwaysSelectAsActiveMesh = true;
      const mat = new StandardMaterial(`skyReticleMat${i}`, scene);
      mat.diffuseColor = Color3.Black();
      mat.specularColor = Color3.Black();
      mat.emissiveColor = new Color3(1, 0.16, 0.1);
      mat.opacityTexture = tex;
      mat.disableLighting = true;
      mat.backFaceCulling = false;
      mat.disableDepthWrite = true;
      mat.zOffset = -4;
      mat.alpha = 0.9;
      mesh.material = mat;
      primeNonUniformScale(mesh); // sync scales it (r, 1, r): the warm-up must compile that variant
      mesh.setEnabled(false);
      this.slots.push({ mesh, mat });
    }
  }

  /** The reticle meshes (warm-up compiles their material; the motion-blur mask keeps them sharp is not needed: they are flat). */
  get meshes(): readonly Mesh[] {
    return this.slots.map((s) => s.mesh);
  }

  /** Shows the reticles for `inputs` (at most two) and hides the rest. Once per frame. */
  sync(inputs: readonly ReticleInput[], dt: number): void {
    if (this.disposed) return;
    this.time += dt;
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 14);
    let used = 0;
    for (const r of inputs) {
      if (used >= this.slots.length) break;
      const shape = reticleShape(r.above, r.horiz, pulse);
      if (!shape) continue;
      const s = this.slots[used++]!;
      s.mesh.setEnabled(true);
      s.mesh.position.set(r.x, this.heightAt(r.x, r.z, r.y) + 0.12, r.z);
      s.mesh.scaling.set(shape.radius, 1, shape.radius);
      s.mat.alpha = shape.alpha;
    }
    for (let i = used; i < this.slots.length; i++)
      if (this.slots[i]!.mesh.isEnabled()) this.slots[i]!.mesh.setEnabled(false);
  }

  /** Flat ring texture (white strokes on clear; tinted by the material's emissive colour): outer ring, dashed inner ring, crosshair ticks. */
  private ringTexture(): DynamicTexture {
    const N = 256;
    const t = new DynamicTexture("skyReticleTex", { width: N, height: N }, this.scene, true);
    const g = t.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, N, N);
    const c = N / 2;
    g.strokeStyle = "#ffffff";
    g.lineWidth = 12;
    g.beginPath();
    g.arc(c, c, c - 8, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = 6;
    g.setLineDash([12, 10]);
    g.beginPath();
    g.arc(c, c, c * 0.62, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
    g.lineWidth = 8;
    g.lineCap = "round";
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      g.beginPath();
      g.moveTo(c + Math.cos(a) * c * 0.8, c + Math.sin(a) * c * 0.8);
      g.lineTo(c + Math.cos(a) * c * 0.38, c + Math.sin(a) * c * 0.38);
      g.stroke();
    }
    g.fillStyle = "rgba(255,255,255,0.13)";
    g.beginPath();
    g.arc(c, c, c - 8, 0, Math.PI * 2);
    g.fill();
    t.hasAlpha = true;
    t.update();
    this.tex = t;
    return t;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.slots) {
      s.mesh.dispose(false, false);
      s.mat.dispose(false, false);
    }
    this.slots.length = 0;
    this.tex?.dispose();
    this.tex = null;
  }
}
