// Debris (WP5 violent explosions, docs/PLAN-v27-weapons-balance.md): the solid part of a blast, browser only (the
// headless session never builds it). Pooled charred-metal pieces (thin instances over three low-poly shapes: bent plate,
// chunk, rod; one unlit vertex-coloured material, so the WebGPU varying budget and the night lights are untouched) thrown
// on ballistic arcs that bounce on the road (`groundAt`), one shared CPU smoke system for their first ~0.8 s (puff
// positions fed from the live pieces), and a short additive shock shell. Presentation only: no Havok bodies, nothing
// touches the sim. Fixed pools (nothing is built after `warm`), disposed with the scene.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Color4 } from "@babylonjs/core/Maths/math.color";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { ParticleSystem } from "@babylonjs/core/Particles/particleSystem";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import {
  DEBRIS_LIFE,
  DEBRIS_POOL,
  DEBRIS_SPEED,
  DEBRIS_TRAIL_S,
  SHAPE_COUNT,
  SHELL_S,
  buildShape,
  fadeScale,
  launchDir,
  pieceCount,
  violentScale,
  randomQuat,
  shellState,
  stepDebris,
} from "./debrisMath";
import type { DebrisBody } from "./debrisMath";

const SHELLS = 6;
const PUFF_CAPACITY = 360;
const PUFF_QUEUE = 96;
const PUFF_EVERY_S = 1 / 20;
/** Shell radius at scale 1. */
const SHELL_RADIUS = 7;

interface Piece extends DebrisBody {
  live: boolean;
  shape: number;
  size: number;
  puffClock: number;
}

interface Shell {
  mesh: Mesh;
  age: number;
  maxR: number;
  live: boolean;
}

export class Debris {
  private readonly pieces: Piece[] = [];
  private readonly meshes: Mesh[] = [];
  private readonly bufs: Float32Array[] = [];
  private readonly counts: number[] = [];
  private readonly shells: Shell[] = [];
  private readonly mat: StandardMaterial;
  private readonly shellMat: StandardMaterial;
  private readonly puffs: ParticleSystem;
  private readonly queue: Vector3[] = [];
  private queued = 0;
  private quality = 1;
  private seed = 987654321;
  private readonly q = new Quaternion();
  private readonly m = new Matrix();
  private readonly s = new Vector3();
  private readonly t = new Vector3();
  private readonly dir: [number, number, number] = [0, 0, 0];
  private readonly rq: [number, number, number, number] = [0, 0, 0, 1];
  private disposed = false;

  /** `groundAt(x, z, y)`: the road / terrain height under a point (Track.heightAt); `smoke`: the shared soft smoke blob. */
  constructor(
    scene: Scene,
    private readonly groundAt: (x: number, z: number, y: number) => number,
    smoke: Texture,
  ) {
    this.mat = new StandardMaterial("debrisMat", scene);
    this.mat.disableLighting = true;
    this.mat.emissiveColor = new Color3(1, 1, 1); // the vertex colours are the whole look (dark, charred)
    this.mat.diffuseColor = Color3.Black();
    this.mat.specularColor = Color3.Black();
    this.mat.backFaceCulling = false;
    for (let k = 0; k < SHAPE_COUNT; k++) {
      const data = buildShape(k);
      const mesh = new Mesh(`debris${k}`, scene);
      const vd = new VertexData();
      vd.positions = data.positions;
      vd.indices = data.indices;
      vd.colors = data.colors;
      const normals: number[] = [];
      VertexData.ComputeNormals(data.positions, data.indices, normals);
      vd.normals = normals;
      vd.applyToMesh(mesh);
      mesh.material = this.mat;
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = true;
      const buf = new Float32Array(DEBRIS_POOL * 16);
      mesh.thinInstanceSetBuffer("matrix", buf, 16, false);
      mesh.thinInstanceCount = 0;
      mesh.isVisible = false;
      this.meshes.push(mesh);
      this.bufs.push(buf);
      this.counts.push(0);
    }
    for (let i = 0; i < DEBRIS_POOL; i++) {
      this.pieces.push({
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
        wx: 0,
        wy: 0,
        wz: 0,
        radius: 0.1,
        age: 0,
        life: 1,
        live: false,
        shape: 0,
        size: 1,
        puffClock: 0,
      });
    }

    this.shellMat = new StandardMaterial("debrisShellMat", scene);
    this.shellMat.disableLighting = true;
    this.shellMat.emissiveColor = new Color3(1, 0.82, 0.5);
    this.shellMat.diffuseColor = Color3.Black();
    this.shellMat.specularColor = Color3.Black();
    this.shellMat.backFaceCulling = false;
    this.shellMat.alphaMode = Constants.ALPHA_ADD;
    this.shellMat.disableDepthWrite = true;
    const proto = MeshBuilder.CreateSphere("debrisShell0", { diameter: 1, segments: 12 }, scene);
    for (let i = 0; i < SHELLS; i++) {
      const mesh = i === 0 ? proto : (proto.clone(`debrisShell${i}`) as Mesh);
      mesh.material = this.shellMat;
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.isVisible = false;
      mesh.visibility = 0;
      this.shells.push({ mesh, age: 0, maxR: 1, live: false });
    }

    // the pieces' smoke trails: ONE CPU system; each frame the queued puff positions are emitted through its start-position hook
    for (let i = 0; i < PUFF_QUEUE; i++) this.queue.push(new Vector3());
    const ps = new ParticleSystem("debrisPuffs", PUFF_CAPACITY, scene);
    ps.particleTexture = smoke;
    ps.emitter = Vector3.Zero();
    ps.createPointEmitter(new Vector3(-0.3, 0.2, -0.3), new Vector3(0.3, 0.9, 0.3));
    ps.updateSpeed = 1 / 60;
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.emitRate = 0;
    ps.minLifeTime = 0.5;
    ps.maxLifeTime = 0.95;
    ps.minSize = 0.5;
    ps.maxSize = 0.9;
    ps.minEmitPower = 0.4;
    ps.maxEmitPower = 1.4;
    ps.gravity = new Vector3(0, 0.6, 0);
    ps.minAngularSpeed = -1;
    ps.maxAngularSpeed = 1;
    ps.minInitialRotation = 0;
    ps.maxInitialRotation = 6.28;
    ps.addColorGradient(0, new Color4(0.12, 0.11, 0.1, 0.0));
    ps.addColorGradient(0.12, new Color4(0.12, 0.11, 0.1, 0.5));
    ps.addColorGradient(1, new Color4(0.16, 0.15, 0.14, 0));
    ps.addSizeGradient(0, 0.5);
    ps.addSizeGradient(1, 1.7);
    let next = 0;
    ps.startPositionFunction = (_world, position) => {
      const p = this.queue[next % PUFF_QUEUE]!;
      next++;
      position.copyFrom(p);
    };
    ps.disposeOnStop = false;
    this.puffs = ps;
  }

  /** 1 full; 0.5 on the low preset / phones: fewer pieces. */
  setQuality(q: number): void {
    this.quality = Math.min(1, Math.max(0.2, q));
  }

  private rnd(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** A blast at `at` (scale 1 = Seeker): pieces thrown out and the shock shell. */
  /** `carry`: the struck car's velocity (Particles.explosion): the pieces keep half of it. */
  blast(at: Vector3, rawScale: number, carry: { x: number; y: number; z: number } | null = null): void {
    if (this.disposed) return;
    const scale = violentScale(rawScale); // small blasts (Hornet, Darts, mine) keep a floor of pieces
    for (const sh of this.shells) {
      if (sh.live) continue;
      sh.live = true;
      sh.age = 0;
      sh.maxR = SHELL_RADIUS * (0.35 + 0.65 * Math.min(scale, 1.6));
      sh.mesh.position.copyFrom(at);
      sh.mesh.isVisible = true;
      break;
    }
    const n = pieceCount(scale, this.quality);
    const sizeK = 0.45 + 0.55 * Math.min(scale, 1.4);
    const speedK = 0.6 + 0.4 * Math.min(scale, 1.3);
    const dir = this.dir;
    const rq = this.rq;
    for (let i = 0; i < n; i++) {
      const p = this.take();
      launchDir(this.rnd(), this.rnd(), this.rnd(), 0.25, dir);
      const sp = (DEBRIS_SPEED[0] + this.rnd() * (DEBRIS_SPEED[1] - DEBRIS_SPEED[0])) * speedK;
      randomQuat(this.rnd(), this.rnd(), this.rnd(), rq);
      p.live = true;
      p.shape = Math.floor(this.rnd() * SHAPE_COUNT) % SHAPE_COUNT;
      p.size = sizeK * (0.7 + this.rnd() * 0.7);
      p.x = at.x + dir[0] * 0.5;
      p.y = at.y + 0.3 + dir[1] * 0.5;
      p.z = at.z + dir[2] * 0.5;
      p.vx = dir[0] * sp + (carry ? carry.x * 0.5 : 0);
      p.vy = dir[1] * sp;
      p.vz = dir[2] * sp + (carry ? carry.z * 0.5 : 0);
      p.qx = rq[0];
      p.qy = rq[1];
      p.qz = rq[2];
      p.qw = rq[3];
      p.wx = (this.rnd() - 0.5) * 24;
      p.wy = (this.rnd() - 0.5) * 24;
      p.wz = (this.rnd() - 0.5) * 24;
      p.radius = 0.12 * p.size;
      p.age = 0;
      p.life = DEBRIS_LIFE[0] + this.rnd() * (DEBRIS_LIFE[1] - DEBRIS_LIFE[0]);
      p.puffClock = this.rnd() * PUFF_EVERY_S;
    }
  }

  /** A free slot, else the oldest live piece (recycled). */
  private take(): Piece {
    let oldest = this.pieces[0]!;
    for (const p of this.pieces) {
      if (!p.live) return p;
      if (p.age > oldest.age) oldest = p;
    }
    return oldest;
  }

  update(dt: number): void {
    if (this.disposed) return;
    for (let k = 0; k < SHAPE_COUNT; k++) this.counts[k] = 0;
    this.queued = 0;
    const m = this.m;
    const q = this.q;
    const s = this.s;
    const t = this.t;
    for (const p of this.pieces) {
      if (!p.live) continue;
      if (p.age >= p.life) {
        p.live = false;
        continue;
      }
      stepDebris(p, dt, this.groundAt(p.x, p.z, p.y));
      if (p.age < DEBRIS_TRAIL_S) {
        p.puffClock -= dt;
        while (p.puffClock <= 0 && this.queued < PUFF_QUEUE) {
          p.puffClock += PUFF_EVERY_S;
          this.queue[this.queued++]!.set(p.x, p.y, p.z);
        }
      }
      const f = fadeScale(p.age, p.life);
      if (f <= 0) {
        p.live = false;
        continue;
      }
      const sc = p.size * f;
      q.set(p.qx, p.qy, p.qz, p.qw);
      s.set(sc, sc, sc);
      t.set(p.x, p.y, p.z);
      Matrix.ComposeToRef(s, q, t, m);
      const k = p.shape;
      m.copyToArray(this.bufs[k]!, this.counts[k]! * 16);
      this.counts[k]!++;
    }
    for (let k = 0; k < SHAPE_COUNT; k++) {
      const mesh = this.meshes[k]!;
      const n = this.counts[k]!;
      if (n === 0 && mesh.thinInstanceCount === 0) continue;
      mesh.thinInstanceCount = n;
      mesh.isVisible = n > 0;
      mesh.thinInstanceBufferUpdated("matrix");
    }
    if (this.queued > 0) {
      this.puffs.manualEmitCount = this.queued;
      if (!this.puffs.isStarted()) this.puffs.start();
    }
    for (const sh of this.shells) {
      if (!sh.live) continue;
      sh.age += dt;
      if (sh.age >= SHELL_S) {
        sh.live = false;
        sh.mesh.isVisible = false;
        sh.mesh.visibility = 0;
        continue;
      }
      const st = shellState(sh.age, sh.maxR);
      sh.mesh.scaling.setAll(Math.max(0.1, st.radius * 2));
      sh.mesh.visibility = st.alpha;
    }
  }

  /** Warm-up: one instance of every shape, a visible shell and one puff, parked at `at` (the shader variants compile now). */
  warm(at: Vector3): void {
    for (let k = 0; k < SHAPE_COUNT; k++) {
      const mesh = this.meshes[k]!;
      Matrix.ComposeToRef(Vector3.One(), Quaternion.Identity(), at, this.m);
      this.m.copyToArray(this.bufs[k]!, 0);
      mesh.thinInstanceCount = 1;
      mesh.isVisible = true;
      mesh.thinInstanceBufferUpdated("matrix");
    }
    const sh = this.shells[0]!;
    sh.mesh.position.copyFrom(at);
    sh.mesh.visibility = 0.3;
    sh.mesh.isVisible = true;
    this.queue[0]!.copyFrom(at);
    this.puffs.manualEmitCount = 1;
    this.puffs.start();
  }

  /** Warm-up over: everything empty and hidden again. */
  endWarm(): void {
    for (let k = 0; k < SHAPE_COUNT; k++) {
      this.meshes[k]!.thinInstanceCount = 0;
      this.meshes[k]!.isVisible = false;
    }
    for (const sh of this.shells) {
      sh.live = false;
      sh.mesh.isVisible = false;
      sh.mesh.visibility = 0;
    }
  }

  /** Live pieces (debug / checks). */
  get liveCount(): number {
    let n = 0;
    for (const p of this.pieces) if (p.live) n++;
    return n;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.puffs.dispose(false);
    for (const sh of this.shells) sh.mesh.dispose();
    for (const m of this.meshes) m.dispose();
    this.mat.dispose();
    this.shellMat.dispose();
    for (const p of this.pieces) p.live = false;
  }
}
