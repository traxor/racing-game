// GunFx: the gatling's presentation, browser only (the headless session never builds it): tracers, impact sparks on
// cars and dust where a round meets the ground or scenery. Pooled thin instances (one mesh per kind, one
// StandardMaterial each, unlit: the WebGPU varying budget), fixed capacities, no allocation per round in steady state.
// The muzzle flash and the barrels live on the car's turret mesh (CarModel); this class has no per-car state.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";

const TRACERS = 48;
const SPARKS = 96;
const DUST = 32;
const TRACER_LEN = 5; // m of the streak behind its head
const SPARK_LIFE = 0.3;
const DUST_LIFE = 0.7;

/** A pool of thin instances of one mesh: `count` live entries are written to the matrix buffer each update. */
export class Pool {
  readonly mesh: Mesh;
  private readonly mats: Float32Array;
  private count = 0;
  /** Entries uploaded last time: an empty pool that was empty before needs no upload. */
  private lastCount = 0;

  constructor(
    scene: Scene,
    name: string,
    readonly capacity: number,
    size: { w: number; h: number; d: number },
    mat: StandardMaterial,
  ) {
    this.mats = new Float32Array(capacity * 16);
    this.mesh = MeshBuilder.CreateBox(name, { width: size.w, height: size.h, depth: size.d }, scene);
    this.mesh.material = mat;
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true; // thin-instance bounds are the base box only
    this.mesh.thinInstanceSetBuffer("matrix", this.mats, 16, false);
    this.mesh.thinInstanceCount = 0;
    // with no thin instance Babylon would draw the base box once at the origin: show the mesh only while it has entries
    this.mesh.isVisible = false;
  }

  begin(): void {
    this.count = 0;
  }

  /** Axis-aligned cube-like entry: translation and uniform scale. */
  push(x: number, y: number, z: number, s: number): void {
    const m = this.mats;
    const o = this.count++ * 16;
    m.fill(0, o, o + 16);
    m[o] = s;
    m[o + 5] = s;
    m[o + 10] = s;
    m[o + 12] = x;
    m[o + 13] = y;
    m[o + 14] = z;
    m[o + 15] = 1;
  }

  /** A streak: centre (x, y, z), unit direction d, length `len` along z, the box's own thickness kept. */
  pushStreak(x: number, y: number, z: number, dx: number, dy: number, dz: number, len: number): void {
    // basis: z = d, x = normalize(up x d), y = d x x
    let xx = dz;
    const xy = 0;
    let xz = -dx;
    let l = Math.hypot(xx, xz);
    if (l < 1e-6) {
      xx = 1;
      xz = 0;
      l = 1;
    }
    xx /= l;
    xz /= l;
    const yx = dy * xz - dz * xy;
    const yy = dz * xx - dx * xz;
    const yz = dx * xy - dy * xx;
    const m = this.mats;
    const o = this.count++ * 16;
    m[o] = xx;
    m[o + 1] = xy;
    m[o + 2] = xz;
    m[o + 3] = 0;
    m[o + 4] = yx;
    m[o + 5] = yy;
    m[o + 6] = yz;
    m[o + 7] = 0;
    m[o + 8] = dx * len;
    m[o + 9] = dy * len;
    m[o + 10] = dz * len;
    m[o + 11] = 0;
    m[o + 12] = x;
    m[o + 13] = y;
    m[o + 14] = z;
    m[o + 15] = 1;
  }

  end(): void {
    const n = this.count;
    if (n === 0 && this.lastCount === 0) return; // nothing was drawn and nothing is: no upload
    this.lastCount = n;
    this.mesh.thinInstanceCount = n;
    this.mesh.isVisible = n > 0;
    this.mesh.thinInstanceBufferUpdated("matrix");
  }

  /** Warm-up: one entry parked at `at`, so the mesh's material compiles its THIN_INSTANCES variant (it depends on the instance count being above 0). */
  warm(at: Vector3): void {
    this.begin();
    this.push(at.x, at.y, at.z, 1);
    this.end();
  }
}

interface Streak {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  /** Distance of the head along the path, and the path length. */
  head: number;
  len: number;
}

interface Bit {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
}

export class GunFx {
  private readonly tracerPool: Pool;
  private readonly sparkPool: Pool;
  private readonly dustPool: Pool;
  private readonly mats: StandardMaterial[] = [];
  private readonly tracers: Streak[] = [];
  private readonly sparks: Bit[] = [];
  private readonly dust: Bit[] = [];
  private seed = 12345;

  constructor(scene: Scene) {
    const mk = (name: string, color: Color3, alpha = 1): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.disableLighting = true;
      m.emissiveColor = color;
      m.diffuseColor = Color3.Black();
      m.specularColor = Color3.Black();
      m.alpha = alpha;
      this.mats.push(m);
      return m;
    };
    this.tracerPool = new Pool(
      scene,
      "gunTracers",
      TRACERS,
      { w: 0.1, h: 0.1, d: 1 },
      mk("gunTracerMat", new Color3(2.2, 1.5, 0.5)),
    );
    this.sparkPool = new Pool(
      scene,
      "gunSparks",
      SPARKS,
      { w: 0.12, h: 0.12, d: 0.12 },
      mk("gunSparkMat", new Color3(1.8, 1.2, 0.5)),
    );
    this.dustPool = new Pool(
      scene,
      "gunDust",
      DUST,
      { w: 0.5, h: 0.5, d: 0.5 },
      mk("gunDustMat", new Color3(0.55, 0.5, 0.42), 0.4),
    );
  }

  /** Warm-up: parks one instance of every pool far below the world (the thin-instance shader variants compile with a count above 0). */
  warm(at: Vector3): void {
    this.tracerPool.warm(at);
    this.sparkPool.warm(at);
    this.dustPool.warm(at);
  }

  /** Warm-up over: the pools are empty again (and hidden). */
  endWarm(): void {
    for (const p of [this.tracerPool, this.sparkPool, this.dustPool]) {
      p.begin();
      p.end();
    }
  }

  /** Cheap deterministic-free jitter (presentation only; never touches the sim RNG). */
  private rnd(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** A tracer from `from` to `to` (a streak that flies the path at tracerSpeed). */
  tracer(from: Vector3, to: Vector3): void {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.5) return;
    if (this.tracers.length >= TRACERS) this.tracers.shift();
    this.tracers.push({ x: from.x, y: from.y, z: from.z, dx: dx / len, dy: dy / len, dz: dz / len, head: 0, len });
  }

  /** Sparks on a car (`car` true) or a puff of dust on the ground / scenery at `at`. */
  impact(at: Vector3, car: boolean): void {
    if (car) {
      for (let i = 0; i < 4; i++) {
        if (this.sparks.length >= SPARKS) this.sparks.shift();
        this.sparks.push({
          x: at.x,
          y: at.y,
          z: at.z,
          vx: (this.rnd() - 0.5) * 8,
          vy: this.rnd() * 5 + 1,
          vz: (this.rnd() - 0.5) * 8,
          age: 0,
        });
      }
    } else {
      if (this.dust.length >= DUST) this.dust.shift();
      this.dust.push({
        x: at.x,
        y: at.y,
        z: at.z,
        vx: (this.rnd() - 0.5) * 1.5,
        vy: 1 + this.rnd(),
        vz: (this.rnd() - 0.5) * 1.5,
        age: 0,
      });
    }
  }

  update(dt: number): void {
    const speed = TUNING.weapons.gatling.tracerSpeed;
    const tp = this.tracerPool;
    tp.begin();
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i]!;
      t.head += speed * dt;
      const tail = Math.max(0, t.head - TRACER_LEN);
      if (tail >= t.len) {
        this.tracers.splice(i, 1);
        continue;
      }
      const a = tail;
      const b = Math.min(t.len, t.head);
      const mid = (a + b) / 2;
      tp.pushStreak(t.x + t.dx * mid, t.y + t.dy * mid, t.z + t.dz * mid, t.dx, t.dy, t.dz, Math.max(0.2, b - a));
    }
    tp.end();

    const sp = this.sparkPool;
    sp.begin();
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const b = this.sparks[i]!;
      b.age += dt;
      if (b.age >= SPARK_LIFE) {
        this.sparks.splice(i, 1);
        continue;
      }
      b.vy -= 14 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      sp.push(b.x, b.y, b.z, 1 - b.age / SPARK_LIFE);
    }
    sp.end();

    const dp = this.dustPool;
    dp.begin();
    for (let i = this.dust.length - 1; i >= 0; i--) {
      const b = this.dust[i]!;
      b.age += dt;
      if (b.age >= DUST_LIFE) {
        this.dust.splice(i, 1);
        continue;
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      const k = b.age / DUST_LIFE;
      dp.push(b.x, b.y, b.z, 0.5 + k * 1.2);
    }
    dp.end();
  }

  dispose(): void {
    this.tracerPool.mesh.dispose();
    this.sparkPool.mesh.dispose();
    this.dustPool.mesh.dispose();
    for (const m of this.mats) m.dispose();
    this.tracers.length = 0;
    this.sparks.length = 0;
    this.dust.length = 0;
  }
}
