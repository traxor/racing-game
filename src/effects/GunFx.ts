// GunFx: the gatling's presentation, browser only (the headless session never builds it): tracers, ricochet sparks, flashes,
// dust and debris chips. Camera-facing soft billboards (effects/billboardShader.ts, HDR so they bloom) in two pools: one
// additive (tracers, sparks, flashes), one alpha-blended (dust, chips): two draw calls. Fixed capacities, preallocated
// particles, no allocation per round or per frame; the oldest entry is dropped when a ring is full. The maths is
// effects/gunFxMath.ts. The muzzle flash and the barrels live on the car's turret mesh (CarModel); no per-car state here.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Scene } from "@babylonjs/core/scene";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { TUNING } from "../config/tuning";
import { BillboardPool, SHAPE_CHIP, SHAPE_GLOW, SHAPE_PUFF, SHAPE_STREAK } from "./billboardPool";
import { createBillboardMaterial } from "./billboardShader";
import {
  CAR_SPREAD,
  GROUND_SPREAD,
  coneDir,
  flashAlpha,
  puffAlpha,
  puffSize,
  reflectDir,
  sparkAlpha,
  sparkColor,
  sparkSpeed,
  streakLength,
} from "./gunFxMath";
import type { Vec3 } from "./gunFxMath";

const TRACERS = 64;
const SPARKS = 320;
const FLASHES = 48;
const DUST = 64;
const CHIPS = 128;
const TRACER_LEN = 5; // m of the streak behind its head
const TRACER_WIDTH = 0.07;
const FLASH_LIFE = 0.05;
const DUST_LIFE = 0.7;
const GRAVITY = 14;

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

/** A preallocated particle: position, velocity, age / life, a size parameter, the ground height it bounces on. */
interface Prt {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  seed: number;
  y0: number;
  heat: number;
  bounced: boolean;
}

/** A fixed ring of particles: a spawn takes the next slot (the oldest when full); a particle lives while age < life. */
class Ring {
  readonly items: Prt[] = [];
  private next = 0;
  constructor(readonly capacity: number) {
    for (let i = 0; i < capacity; i++) {
      this.items.push({
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 1,
        life: 0,
        size: 0,
        seed: 0,
        y0: 0,
        heat: 1,
        bounced: false,
      });
    }
  }
  spawn(): Prt {
    const p = this.items[this.next]!;
    this.next = (this.next + 1) % this.capacity;
    p.age = 0;
    p.bounced = false;
    return p;
  }
  clear(): void {
    for (const p of this.items) {
      p.age = 1;
      p.life = 0;
    }
  }
}

export class GunFx {
  private readonly addPool: BillboardPool;
  private readonly alphaPool: BillboardPool;
  private readonly mats: ShaderMaterial[] = [];
  private readonly tracers = new Ring(TRACERS);
  private readonly sparks = new Ring(SPARKS);
  private readonly flashes = new Ring(FLASHES);
  private readonly dust = new Ring(DUST);
  private readonly chips = new Ring(CHIPS);
  private readonly dir: Vec3 = [0, 1, 0];
  private readonly ref: Vec3 = [0, 1, 0];
  private readonly col: Vec3 = [1, 1, 1];
  private seed = 12345;

  constructor(scene: Scene) {
    const add = createBillboardMaterial(scene, "gunFxAddMat", true);
    const alpha = createBillboardMaterial(scene, "gunFxAlphaMat", false);
    this.mats.push(add, alpha);
    this.addPool = new BillboardPool(scene, "gunFxAdd", TRACERS + SPARKS + FLASHES, add);
    this.alphaPool = new BillboardPool(scene, "gunFxAlpha", DUST + CHIPS, alpha);
  }

  /** Warm-up: parks one instance of each pool far below the world (the thin-instance shader variants compile with a count above 0). */
  warm(at: Vector3): void {
    this.addPool.warm(at);
    this.alphaPool.warm(at);
  }

  /** Warm-up over: the pools are empty again (and hidden). */
  endWarm(): void {
    for (const p of [this.addPool, this.alphaPool]) {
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
    const t = this.tracers.spawn();
    t.x = from.x;
    t.y = from.y;
    t.z = from.z;
    t.vx = dx / len;
    t.vy = dy / len;
    t.vz = dz / len;
    t.size = 0; // head distance along the path
    t.life = len; // path length
  }

  /**
   * A round ended at `at`: on a car (`car` true) hot metal sparks and a flash; else a ricochet off the ground / scenery:
   * a flash, sparks thrown along the incoming ray `from` -> `at` mirrored about the ground, a dust puff and dark chips.
   * `from` (the muzzle) is optional: without it the incoming ray is a random shallow one.
   */
  impact(at: Vector3, car: boolean, from?: Vector3): void {
    let ix: number;
    let iy: number;
    let iz: number;
    if (from) {
      ix = at.x - from.x;
      iy = at.y - from.y;
      iz = at.z - from.z;
    } else {
      const a = this.rnd() * Math.PI * 2;
      ix = Math.cos(a);
      iz = Math.sin(a);
      iy = -0.35;
    }
    if (car) {
      this.addFlash(at, 0.55, 3.6, 2.9, 1.8);
      // back along the shot, lifted: a wide shower
      const l = Math.hypot(ix, iy, iz) || 1;
      this.ref[0] = -ix / l;
      this.ref[1] = Math.max(-iy / l, 0) + 0.45;
      this.ref[2] = -iz / l;
      const rl = Math.hypot(this.ref[0], this.ref[1], this.ref[2]);
      const n = 5 + (this.rnd() < 0.5 ? 1 : 0) + (this.rnd() < 0.3 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        coneDir(this.ref[0] / rl, this.ref[1] / rl, this.ref[2] / rl, CAR_SPREAD, this.rnd(), this.rnd(), this.dir);
        this.addSpark(at, 0.7 + this.rnd() * 0.6, 1.35, 0.75);
      }
      return;
    }
    this.addFlash(at, 0.3, 3.0, 2.3, 1.4);
    reflectDir(ix, iy, iz, this.ref);
    const n = 3 + (this.rnd() < 0.6 ? 1 : 0) + (this.rnd() < 0.3 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      coneDir(this.ref[0], this.ref[1], this.ref[2], GROUND_SPREAD, this.rnd(), this.rnd(), this.dir);
      this.addSpark(at, 1, 1, 1);
    }
    // one dust puff: rises slowly, drifts a little along the bounce
    const d = this.dust.spawn();
    d.x = at.x;
    d.y = at.y + 0.08;
    d.z = at.z;
    d.vx = this.ref[0] * 0.9 + (this.rnd() - 0.5) * 0.5;
    d.vy = 0.5 + this.rnd() * 0.4;
    d.vz = this.ref[2] * 0.9 + (this.rnd() - 0.5) * 0.5;
    d.life = DUST_LIFE;
    d.seed = this.rnd() * 10;
    // 2-3 dark chips that fall and bounce once off the hit height
    const cn = 2 + (this.rnd() < 0.5 ? 1 : 0);
    for (let i = 0; i < cn; i++) {
      const c = this.chips.spawn();
      c.x = at.x;
      c.y = at.y + 0.04;
      c.z = at.z;
      c.vx = this.ref[0] * 3 + (this.rnd() - 0.5) * 4;
      c.vy = 2.5 + this.rnd() * 3;
      c.vz = this.ref[2] * 3 + (this.rnd() - 0.5) * 4;
      c.y0 = at.y;
      c.life = 0.5 + this.rnd() * 0.3;
      c.size = 0.05 + this.rnd() * 0.05;
      c.seed = this.rnd();
    }
  }

  private addFlash(at: Vector3, size: number, r: number, g: number, b: number): void {
    const f = this.flashes.spawn();
    f.x = at.x;
    f.y = at.y + 0.05;
    f.z = at.z;
    f.life = FLASH_LIFE;
    f.size = size;
    f.vx = r;
    f.vy = g;
    f.vz = b;
  }

  /** A spark along this.dir from `at`: speed, life and heat randomised; `speedK` / `lifeK` scale a car's livelier sparks. */
  private addSpark(at: Vector3, speedK: number, heat: number, lifeK: number): void {
    const s = this.sparks.spawn();
    const v = sparkSpeed(this.rnd()) * speedK;
    s.x = at.x;
    s.y = at.y + 0.03;
    s.z = at.z;
    s.vx = this.dir[0] * v;
    s.vy = this.dir[1] * v;
    s.vz = this.dir[2] * v;
    s.life = (0.12 + this.rnd() * 0.18) * (lifeK < 1 ? 1 : lifeK);
    s.heat = heat;
    s.size = 0.05 + this.rnd() * 0.03;
  }

  update(dt: number): void {
    const speed = TUNING.weapons.gatling.tracerSpeed;
    const ap = this.addPool;
    ap.begin();
    // tracers: a streak with a hot core flying the path
    for (const t of this.tracers.items) {
      if (t.life <= 0) continue;
      t.size += speed * dt;
      const tail = Math.max(0, t.size - TRACER_LEN);
      if (tail >= t.life) {
        t.life = 0;
        continue;
      }
      const b = Math.min(t.life, t.size);
      const len = Math.max(0.3, b - tail);
      const mid = (tail + b) / 2;
      ap.push(
        t.x + t.vx * mid,
        t.y + t.vy * mid,
        t.z + t.vz * mid,
        TRACER_WIDTH,
        t.vx * len,
        t.vy * len,
        t.vz * len,
        SHAPE_STREAK,
        3.2,
        2.0,
        0.7,
        1,
      );
    }
    // sparks: streaks along their velocity, cooling and fading
    const col = this.col;
    for (const s of this.sparks.items) {
      if (s.age >= s.life) continue;
      s.age += dt;
      if (s.age >= s.life) continue;
      s.vy -= GRAVITY * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      const k = s.age / s.life;
      const sp = Math.hypot(s.vx, s.vy, s.vz);
      const len = streakLength(sp);
      const inv = sp > 1e-6 ? len / sp : 0;
      sparkColor(k, s.heat, col);
      ap.push(
        s.x,
        s.y,
        s.z,
        s.size,
        s.vx * inv,
        s.vy * inv,
        s.vz * inv,
        SHAPE_STREAK,
        col[0],
        col[1],
        col[2],
        sparkAlpha(k),
      );
    }
    // flashes: a short, bright round glow that swells a little
    for (const f of this.flashes.items) {
      if (f.age >= f.life) continue;
      f.age += dt;
      if (f.age >= f.life) continue;
      const k = f.age / f.life;
      ap.push(f.x, f.y, f.z, f.size * (1 + 0.6 * k), 0, 0, 0, SHAPE_GLOW, f.vx, f.vy, f.vz, flashAlpha(k));
    }
    ap.end();

    const lp = this.alphaPool;
    lp.begin();
    for (const d of this.dust.items) {
      if (d.age >= d.life) continue;
      d.age += dt;
      if (d.age >= d.life) continue;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      const damp = Math.max(0, 1 - 2.5 * dt);
      d.vx *= damp;
      d.vz *= damp;
      d.vy *= Math.max(0, 1 - 1.2 * dt);
      const k = d.age / d.life;
      lp.push(d.x, d.y, d.z, puffSize(k), 0, 0, 0, SHAPE_PUFF, 0.62, 0.56, 0.47, puffAlpha(k), d.seed);
    }
    for (const c of this.chips.items) {
      if (c.age >= c.life) continue;
      c.age += dt;
      if (c.age >= c.life) continue;
      c.vy -= GRAVITY * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      if (c.y < c.y0 && c.vy < 0) {
        c.y = c.y0;
        if (c.bounced) {
          c.vy = 0;
          c.vx *= 0.5;
          c.vz *= 0.5;
        } else {
          c.bounced = true;
          c.vy *= -0.35;
          c.vx *= 0.6;
          c.vz *= 0.6;
        }
      }
      const k = c.age / c.life;
      lp.push(c.x, c.y, c.z, c.size, 0, 0, 0, SHAPE_CHIP, 0.13, 0.1, 0.08, k < 0.7 ? 0.9 : 0.9 * (1 - (k - 0.7) / 0.3));
    }
    lp.end();
  }

  dispose(): void {
    this.addPool.dispose();
    this.alphaPool.dispose();
    for (const m of this.mats) m.dispose();
    this.mats.length = 0;
    this.tracers.clear();
    this.sparks.clear();
    this.flashes.clear();
    this.dust.clear();
    this.chips.clear();
  }
}
