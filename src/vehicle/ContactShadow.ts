// ContactShadow: a soft dark blob under a car (works with real shadows off). One shared radial-gradient
// RawTexture per scene (ref counted), one ground-aligned alpha-blended quad per car. Placed from the wheel
// contacts the car already knows (no ray casts); fades with the height of the car above its last known ground.
// Browser only: Car does not create it on a NullEngine.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import type { CarSpec } from "./CarClass";

const BLOB_Y_SCALE = 0.5;

const TEX_SIZE = 64;
const shared = new WeakMap<Scene, { tex: RawTexture; refs: number }>();

function acquireTexture(scene: Scene): RawTexture {
  let e = shared.get(scene);
  if (!e) {
    const data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
    for (let y = 0; y < TEX_SIZE; y++) {
      for (let x = 0; x < TEX_SIZE; x++) {
        const dx = (x + 0.5) / TEX_SIZE - 0.5;
        const dy = (y + 0.5) / TEX_SIZE - 0.5;
        const t = Math.min(1, Math.hypot(dx, dy) * 2); // 0 centre .. 1 edge
        const a = Math.pow(1 - t * t * (3 - 2 * t), 1.6); // smoothstep falloff
        const i = (y * TEX_SIZE + x) * 4;
        data[i + 3] = Math.round(a * 255);
      }
    }
    const tex = RawTexture.CreateRGBATexture(
      data,
      TEX_SIZE,
      TEX_SIZE,
      scene,
      false,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
    );
    tex.hasAlpha = true;
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    tex.name = "contactShadowTex";
    e = { tex, refs: 0 };
    shared.set(scene, e);
  }
  e.refs++;
  return e.tex;
}

function releaseTexture(scene: Scene): void {
  const e = shared.get(scene);
  if (!e) return;
  if (--e.refs <= 0) {
    e.tex.dispose();
    shared.delete(scene);
  }
}

export interface ContactShadowCar {
  readonly renderPosition: Vector3;
  readonly renderForward: Vector3;
  up: Vector3;
  readonly rideHeight: number;
  readonly wheelStates: readonly { grounded: boolean }[];
  wheelContact(i: number): Vector3;
  wheelNormal(i: number): Vector3;
  readonly wrecked: boolean;
}

export class ContactShadow {
  private readonly mesh: Mesh;
  private readonly mat: StandardMaterial;
  private readonly scene: Scene;
  private readonly ground = new Vector3();
  private readonly normal = new Vector3(0, 1, 0);
  private haveGround = false;
  private readonly q = new Quaternion();
  private readonly tmp = new Vector3();
  private readonly right = new Vector3();
  private readonly fwd = new Vector3();
  private disposed = false;
  private suppressed = false;
  private readonly spec: CarSpec;

  constructor(scene: Scene, name: string, spec: CarSpec) {
    this.scene = scene;
    this.spec = spec;
    const c = spec;
    const s = c.visual.contactShadow;
    this.mesh = MeshBuilder.CreateGround(
      `${name}_contactShadow`,
      { width: c.width * s.widthScale, height: c.length * s.lengthScale },
      scene,
    );
    this.mesh.rotationQuaternion = new Quaternion();
    // a flat quad: y scale changes nothing visible, and pinning it off 1 keeps the scaling non-uniform from the start,
    // so the NONUNIFORMSCALING shader variant used while the blob grows is the one the load-time warm-up compiles
    this.mesh.scaling.set(1, BLOB_Y_SCALE, 1);
    this.mesh.isPickable = false;
    this.mesh.receiveShadows = false;
    this.mesh.alwaysSelectAsActiveMesh = true; // moved every frame; skip bounds upkeep
    this.mat = new StandardMaterial(`${name}_contactShadowMat`, scene);
    this.mat.diffuseColor = Color3.Black();
    this.mat.specularColor = Color3.Black();
    this.mat.emissiveColor = Color3.Black();
    this.mat.disableLighting = true;
    this.mat.diffuseTexture = acquireTexture(scene);
    this.mat.useAlphaFromDiffuseTexture = true;
    this.mat.backFaceCulling = false;
    this.mat.disableDepthWrite = true;
    this.mat.zOffset = -2;
    this.mat.zOffsetUnits = -2;
    this.mesh.material = this.mat;
    this.mesh.visibility = 1;
    this.mat.alpha = 0;
    this.mesh.setEnabled(false);
  }

  /** The blob quad (the motion blur mask keeps it sharp). */
  get maskMesh(): Mesh {
    return this.mesh;
  }

  /** A hidden car (far parked cars): the blob draws nothing and `update` does no work until shown again. */
  setSuppressed(on: boolean): void {
    this.suppressed = on;
    if (on) this.mesh.setEnabled(false);
  }

  /** Once per frame, after the car's cached pose is current. */
  update(car: ContactShadowCar): void {
    if (this.disposed || this.suppressed) return;
    const s = this.spec.visual.contactShadow;
    // ground below the car: mean of the grounded wheel contacts, else the last known ground
    let n = 0;
    const g = this.tmp.set(0, 0, 0);
    const nrm = this.normal;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 0; i < 4; i++) {
      if (!car.wheelStates[i]!.grounded) continue;
      const p = car.wheelContact(i);
      const wn = car.wheelNormal(i);
      g.addInPlace(p);
      nx += wn.x;
      ny += wn.y;
      nz += wn.z;
      n++;
    }
    if (n > 0) {
      this.ground.copyFrom(g.scaleInPlace(1 / n));
      nrm.set(nx, ny, nz).normalize();
      this.haveGround = true;
    } else if (!this.haveGround) {
      // never grounded yet: assume level ground one ride height below the car
      this.ground.copyFrom(car.renderPosition).y -= car.rideHeight;
      nrm.set(0, 1, 0);
      this.haveGround = true;
    }
    // height of the car's wheels above the ground (along the normal)
    const dx = car.renderPosition.x - this.ground.x;
    const dy = car.renderPosition.y - this.ground.y;
    const dz = car.renderPosition.z - this.ground.z;
    const air = Math.max(0, dx * nrm.x + dy * nrm.y + dz * nrm.z - car.rideHeight);
    const k = Math.max(0, 1 - air / s.fadeHeight);
    const alpha = car.wrecked ? s.opacity * k * 0.7 : s.opacity * k;
    if (alpha < 0.01) {
      this.mesh.setEnabled(false);
      return;
    }
    this.mesh.setEnabled(true);
    this.mat.alpha = alpha;
    // orientation: up = ground normal, forward = car forward projected onto the ground plane
    const f = this.fwd.copyFrom(car.renderForward);
    f.subtractInPlace(this.right.copyFrom(nrm).scaleInPlace(Vector3.Dot(f, nrm)));
    if (f.lengthSquared() < 1e-6) f.set(0, 0, 1);
    f.normalize();
    Vector3.CrossToRef(nrm, f, this.right);
    this.right.normalize();
    Quaternion.RotationQuaternionFromAxisToRef(this.right, nrm, f, this.q);
    this.mesh.rotationQuaternion!.copyFrom(this.q);
    // sits at the ground below the car's centre (the car's centre dropped along the ground normal)
    const along = dx * nrm.x + dy * nrm.y + dz * nrm.z; // height of the car centre above the ground plane
    this.mesh.position
      .set(
        car.renderPosition.x - nrm.x * along,
        car.renderPosition.y - nrm.y * along,
        car.renderPosition.z - nrm.z * along,
      )
      .addInPlace(this.tmp.copyFrom(nrm).scaleInPlace(s.lift));
    const grow = 1 + 0.35 * (1 - k);
    this.mesh.scaling.set(grow, BLOB_Y_SCALE, grow);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.dispose(false, false);
    this.mat.dispose(false, false);
    releaseTexture(this.scene);
  }
}
