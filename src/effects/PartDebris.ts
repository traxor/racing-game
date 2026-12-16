// PartDebris (v35 WP5, docs/PLAN-v35-car-damage.md "Flying parts"): the body parts that come off a damaged car, and the
// wheels that come off a wreck. Browser only (the headless session and the server never build it). Presentation only: no
// Havok bodies, no collisions with cars, nothing the sim reads.
//
//  * A part that goes from attached (or hanging) to gone in a redraw seen live is copied, dents included, from the buffers the
//    body shows right now (Car.drawBody's `before` hook) into one of 12 pooled meshes (6 on low) and thrown: the car's velocity,
//    a push away from the struck side, spin; gravity, bounces and a slide on the road (debrisMath's step), lying flat, then
//    sinking away after about 6 s. One draw each, the scene's vertex-coloured weapon material (no new shader variant), buffers
//    allocated in `prepare` (before the warm-up), the oldest piece reused when the pool is full. Glass is a small burst of
//    chips from the shield-chip particle pool.
//  * A wreck loses one or two wheels (a seeded choice from the car and the tick): the car's own wheel visual leaves the car
//    (Car.detachWheel: no extra mesh, no extra draw), rolls, wobbles, leans and falls flat; the respawn puts it back at once.
//  * A rise of 2 or more levels throws sparks and chips at the struck zone, a bumper hanging by one end drags sparks.
//  * One metal cue per part, with a short gap.
// Whether any of this may happen for a given rise is `mayThrow` (partDebrisMath.ts): never on a late join, a view switch, a
// repair or respawn, a deferred update, from the warm-up, for a far car or after a netcode correction.
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { CarDamageQuality } from "../app/GraphicsConfig";
import { BODY_ZONE_COUNT, unpackLevels } from "../vehicle/bodyDamage";
import type { Car } from "../vehicle/Car";
import type { BodyBuffers } from "../vehicle/CarModel";
import type { DamageGeometry, MeshKey } from "../vehicle/carBody/damageBuild";
import { PART_IDS, partDef } from "../vehicle/carBody/damageParts";
import type { PartId } from "../vehicle/carBody/damageParts";
import { sceneWeaponMaterial } from "../weapons/models/weaponMesh";
import type { Particles } from "./Particles";
import {
  PART_SOUND_GAP_S,
  SCRAPE_GAP_S,
  SETTLE_S,
  impactZone,
  initPart,
  initWheel,
  isGlassPart,
  levelsDropped,
  mayThrow,
  newPartBody,
  newWheelBody,
  partScale,
  partsComingOff,
  pieceBudget,
  poolSize,
  scrapingBumpers,
  stepPart,
  stepWheel,
  struckZone,
  takeSlot,
  wheelChoice,
  wheelQuat,
  zoneDirection,
  zoneSurface,
  PART_POOL,
} from "./partDebrisMath";
import type { PartBody, ThrowInput, WheelBody } from "./partDebrisMath";

// ---------------------------------------------------------------------------------------------------- copy plans

interface PiecePlan {
  mesh: number;
  key: MeshKey;
  start: number;
  count: number;
  /** triangle corners as vertex numbers relative to `start` */
  tri: Uint32Array;
}

interface PartPlan {
  id: PartId;
  pieces: PiecePlan[];
  verts: number;
  indices: number;
}

const IS_PART = new Set<string>(PART_IDS);

/** The vertices and triangles of every part of a car (cars of one class share the plan: the topology is the same). */
export function buildPlans(geo: DamageGeometry): Map<PartId, PartPlan> {
  const plans = new Map<PartId, PartPlan>();
  geo.meshes.forEach((d, mi) => {
    const nv = d.rest.length / 3;
    const owner = new Int16Array(nv).fill(-1);
    const ranges = d.ranges.filter((r) => IS_PART.has(r.id));
    ranges.forEach((r, ri) => owner.fill(ri, r.start, r.start + r.count));
    const counts = new Int32Array(ranges.length);
    const idx = d.indices;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const o = owner[idx[t]!]!;
      if (o >= 0) counts[o]! += 3;
    }
    const tris = ranges.map((_, ri) => new Uint32Array(counts[ri]!));
    const fill = new Int32Array(ranges.length);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const o = owner[idx[t]!]!;
      if (o < 0) continue;
      const s = ranges[o]!.start;
      const a = tris[o]!;
      const f = fill[o]!;
      a[f] = idx[t]! - s;
      a[f + 1] = idx[t + 1]! - s;
      a[f + 2] = idx[t + 2]! - s;
      fill[o] = f + 3;
    }
    ranges.forEach((r, ri) => {
      const id = r.id as PartId;
      let p = plans.get(id);
      if (!p) plans.set(id, (p = { id, pieces: [], verts: 0, indices: 0 }));
      p.pieces.push({ mesh: mi, key: d.key, start: r.start, count: r.count, tri: tris[ri]! });
      p.verts += r.count;
      p.indices += tris[ri]!.length;
    });
  });
  return plans;
}

/** The paint is linear; the weapon material (a StandardMaterial) reads its vertex colours as gamma encoded. */
const gamma = (v: number): number => Math.pow(Math.max(0, v), 1 / 2.2);

/** Vertex colours of the copies by body mesh, gamma encoded. */
const KEY_COLOR: Record<MeshKey, [number, number, number]> = {
  paint: [1, 1, 1], // replaced by the car's paint
  glass: [0.28, 0.32, 0.35],
  trim: [0.2, 0.2, 0.21],
  metal: [0.62, 0.63, 0.65],
  lens: [0.62, 0.62, 0.56],
  head: [0.78, 0.78, 0.7],
  tail: [0.4, 0.08, 0.08],
};
/** The inside of a copied panel (seen from behind): darker. */
const BACK_SHADE = 0.55;

// ---------------------------------------------------------------------------------------------------- the pool

interface Slot {
  mesh: Mesh;
  pos: Float32Array;
  nor: Float32Array;
  col: Float32Array;
  idx: Uint32Array;
  posBuf: VertexBuffer;
  norBuf: VertexBuffer;
  colBuf: VertexBuffer;
  body: PartBody;
  /** seconds alive, -1 when free */
  age: number;
}

interface CarRec {
  /** the levels the car must show as of the last look, and when they last changed */
  wanted: number;
  wantedSince: number;
  lastDrop: number;
  wrecked: boolean;
  /** wheels this record moves (car.wheelDetached says whether the car agrees) */
  wheel: WheelBody[];
  wheelLive: boolean[];
  scrapeClock: [number, number];
  sparkClock: number;
}

function newStats(): PartDebrisStats {
  return {
    frames: 0,
    throws: 0,
    shards: 0,
    wheels: 0,
    sparks: 0,
    scrapes: 0,
    sounds: 0,
    observeMs: 0,
    updateMs: 0,
    drawMs: 0,
    maxThrowMs: 0,
  };
}

/** Self-light of the copies (the material has no environment light: flat paint colour times this plus the sun). */
const EMISSIVE_DAY = 0.6;
const EMISSIVE_NIGHT = 0.22;

/** A tiny pause between two part sounds. */
const SOUND_GAP = PART_SOUND_GAP_S;

/** Counts and CPU time of the effect, for `__game.bodyDamageStats()` (ms are totals since the last reset). */
export interface PartDebrisStats {
  frames: number;
  throws: number;
  shards: number;
  wheels: number;
  sparks: number;
  scrapes: number;
  sounds: number;
  observeMs: number;
  updateMs: number;
  drawMs: number;
  maxThrowMs: number;
}

export class PartDebris {
  private st: PartDebrisStats = newStats();
  private readonly slots: Slot[] = [];
  private mat: StandardMaterial | null = null;
  private dark = 0;
  private readonly ages: number[] = [];
  private plans = new Map<string, Map<PartId, PartPlan>>();
  private cars: readonly Car[] = [];
  private recs: CarRec[] = [];
  private setting: CarDamageQuality = "high";
  private size = 0;
  private time = 0;
  /** `time` at which the session counted as settled (start, first snapshot, end of a stall) */
  private settledAt = 0;
  private viewChangedAt = -1e9;
  private warming = false;
  private lastSound = -1e9;
  private disposed = false;
  // scratch
  private readonly W = new Matrix();
  private readonly sc = new Vector3();
  private readonly rq = new Quaternion();
  private readonly tr = new Vector3();
  private readonly cc = new Vector3();
  private readonly wc = new Vector3();
  private readonly pn = new Vector3();
  private readonly pOut = new Vector3();
  private readonly list: PartId[] = [];
  private readonly levels: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);
  private readonly wq: [number, number, number, number] = [0, 0, 1, 0];
  private readonly zp: [number, number, number] = [0, 0, 0];
  private readonly zn: [number, number, number] = [0, 0, 0];
  private readonly zd: [number, number] = [0, 0];
  private readonly wheelList: number[] = [];
  private readonly in: ThrowInput = {
    carIndex: 0,
    tick: 0,
    partIndex: 0,
    x: 0,
    y: 0,
    z: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
    dx: 0,
    dz: 1,
    ext: [0, 0, 0],
    flat: 1,
    flatSign: 1,
    wreck: false,
  };
  private readonly ext: [number, number, number] = [0, 0, 0];
  private readonly mn: [number, number, number] = [0, 0, 0];
  private readonly mx: [number, number, number] = [0, 0, 0];

  constructor(
    private readonly scene: Scene,
    private readonly groundAt: (x: number, z: number, y: number) => number,
    private readonly particles: Particles | null,
    /** a part came off `car` (glass: a window): one cue */
    private readonly sound: ((car: Car, glass: boolean) => void) | null,
    /** night maps: the copies are lit less (they have no lamp light of their own) */
    private readonly night = false,
  ) {}

  // ------------------------------------------------------------------------------------------------ build

  /**
   * Plans the copies of every class in `cars` and builds the pool, sized for the biggest part (before the warm-up: a race builds
   * nothing). Cars without a deformable body are skipped; with none the pool stays empty.
   */
  prepare(cars: readonly Car[], setting: CarDamageQuality): void {
    this.cars = cars;
    this.setting = setting;
    this.recs = cars.map(() => ({
      wanted: 0,
      wantedSince: 0,
      lastDrop: -1e9,
      wrecked: false,
      wheel: [newWheelBody(), newWheelBody(), newWheelBody(), newWheelBody()],
      wheelLive: [false, false, false, false],
      scrapeClock: [0, 0],
      sparkClock: -1e9,
    }));
    let capV = 0;
    let capI = 0;
    for (const car of cars) {
      const geo = car.bodyGeometry;
      if (!geo) continue;
      const key = this.planKey(car);
      let plan = this.plans.get(key);
      if (!plan) {
        plan = buildPlans(geo);
        this.plans.set(key, plan);
      }
      for (const p of plan.values()) {
        if (isGlassPart(p.id)) continue;
        capV = Math.max(capV, p.verts);
        capI = Math.max(capI, p.indices);
      }
    }
    if (capV === 0 || this.slots.length > 0) return;
    capV *= 2;
    capI *= 2;
    const mat = sceneWeaponMaterial(this.scene, "carparts", this.night ? EMISSIVE_NIGHT : EMISSIVE_DAY);
    this.mat = mat;
    for (let i = 0; i < PART_POOL; i++) {
      const mesh = new Mesh(`partDebris${i}`, this.scene);
      const vd = new VertexData();
      vd.positions = new Float32Array(capV * 3);
      vd.normals = new Float32Array(capV * 3);
      vd.colors = new Float32Array(capV * 4);
      vd.indices = new Uint32Array(capI);
      vd.applyToMesh(mesh, true);
      mesh.material = mat;
      mesh.isPickable = false;
      mesh.hasVertexAlpha = false;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.rotationQuaternion = Quaternion.Identity();
      mesh.setBoundingInfo(new BoundingInfo(new Vector3(-3, -3, -3), new Vector3(3, 3, 3)));
      mesh.isVisible = false;
      mesh.metadata = { noShadowCaster: true, noLightShaftOccluder: true };
      this.slots.push({
        mesh,
        pos: new Float32Array(capV * 3),
        nor: new Float32Array(capV * 3),
        col: new Float32Array(capV * 4),
        idx: new Uint32Array(capI),
        posBuf: mesh.getVertexBuffer(VertexBuffer.PositionKind)!,
        norBuf: mesh.getVertexBuffer(VertexBuffer.NormalKind)!,
        colBuf: mesh.getVertexBuffer(VertexBuffer.ColorKind)!,
        body: newPartBody(),
        age: -1,
      });
      this.ages.push(-1);
    }
    this.size = poolSize(setting);
  }

  private planKey(car: Car): string {
    return `${car.spec.classId}`;
  }

  /** Warm-up: one visible triangle at `at` so the material's variant compiles with a pooled mesh; `endWarm` hides it. */
  warm(at: Vector3): void {
    this.warming = true;
    const s = this.slots[0];
    if (!s) return;
    s.pos.set([0, 0, 0, 0.3, 0, 0, 0, 0.3, 0]);
    s.nor.set([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    s.col.set([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    s.idx.set([0, 1, 2]);
    s.posBuf.updateDirectly(s.pos.subarray(0, 9), 0);
    s.norBuf.updateDirectly(s.nor.subarray(0, 9), 0);
    s.colBuf.updateDirectly(s.col.subarray(0, 12), 0);
    s.mesh.updateIndices(s.idx.subarray(0, 3), 0, true);
    const sm = s.mesh.subMeshes?.[0];
    if (sm) sm.indexCount = 3;
    s.mesh.position.copyFrom(at);
    s.mesh.isVisible = true;
  }

  endWarm(): void {
    this.warming = false;
    const s = this.slots[0];
    if (s) s.mesh.isVisible = false;
    this.settledAt = this.time;
  }

  /** Tunnel maps: 0 daylight .. 1 deep inside a tunnel (the viewed car's value); the copies are lit by their self-light only, so it follows. */
  setDark(k: number): void {
    const q = Math.round(Math.min(1, Math.max(0, k)) * 20) / 20;
    if (q === this.dark || !this.mat) return;
    this.dark = q;
    const e = (this.night ? EMISSIVE_NIGHT : EMISSIVE_DAY) * (1 - 0.75 * q);
    this.mat.emissiveColor.set(e, e, e);
  }

  /** The session counted as settled from now (the first snapshot of a replica arrived, or a stall ended): nothing flies for `SETTLE_S`. */
  settle(): void {
    this.settledAt = this.time;
  }

  /** The view moved to another car. */
  noteViewChange(): void {
    this.viewChangedAt = this.time;
  }

  /** The graphics setting changed: off puts everything back; the pool size follows the setting. */
  setSetting(q: CarDamageQuality): void {
    if (q === this.setting) return;
    this.setting = q;
    if (q === "off") this.releaseAll();
    else {
      this.size = poolSize(q);
      for (let i = this.size; i < this.slots.length; i++) this.free(i);
    }
  }

  /** Every piece gone and every wheel back on its car (the setting off, the end of a race). */
  releaseAll(): void {
    for (let i = 0; i < this.slots.length; i++) this.free(i);
    for (const car of this.cars) car.attachWheels();
    for (const r of this.recs) r.wheelLive.fill(false);
  }

  /** Pieces in flight or lying (debug / checks). */
  get liveCount(): number {
    let n = 0;
    for (const s of this.slots) if (s.age >= 0) n++;
    return n;
  }
  /** Counts and CPU time since the last reset (`reset` clears them). */
  stats(reset = false): PartDebrisStats {
    const out = { ...this.st };
    if (reset) this.st = newStats();
    return out;
  }
  /** Pool meshes built (debug / checks). */
  get poolCount(): number {
    return this.slots.length;
  }
  /** The pooled piece `i`'s body, or null when it is free (checks). */
  pieceBody(i: number): PartBody | null {
    const s = this.slots[i];
    return s && s.age >= 0 ? s.body : null;
  }
  /** Wheels in flight or lying (debug / checks). */
  get wheelCount(): number {
    let n = 0;
    for (const r of this.recs) for (const l of r.wheelLive) if (l) n++;
    return n;
  }

  private free(i: number): void {
    const s = this.slots[i];
    if (!s) return;
    s.age = -1;
    this.ages[i] = -1;
    s.mesh.isVisible = false;
  }

  // ------------------------------------------------------------------------------------------------ per frame

  /**
   * Once per frame, before the damage update is picked: follows what each car must show (when it changed, when it went
   * down), starts the wheels of a car that was just wrecked, puts them back after a respawn, and drags the sparks of a hanging
   * bumper. `view` is the viewed car, `tick` the session's tick count (the wreck draw).
   */
  observe(view: Car | null, tick: number): void {
    if (this.disposed || this.setting === "off") return;
    const t0 = performance.now();
    this.observeCars(view, tick);
    this.st.observeMs += performance.now() - t0;
  }

  private observeCars(view: Car | null, tick: number): void {
    const vp = view?.renderPosition;
    let scrapes = 0;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i]!;
      const r = this.recs[i]!;
      if (!car.hasBodyShape) continue;
      const wanted = car.bodyShownBits;
      if (wanted !== r.wanted) {
        if (levelsDropped(r.wanted, wanted)) r.lastDrop = this.time;
        r.wanted = wanted;
        r.wantedSince = this.time;
      }
      const dist = vp
        ? Math.hypot(car.renderPosition.x - vp.x, car.renderPosition.y - vp.y, car.renderPosition.z - vp.z)
        : 0;
      const wrecked = car.wrecked;
      if (wrecked && !r.wrecked) {
        r.wrecked = true;
        if (this.ctx(r, dist).settledS >= SETTLE_S && this.mayDetach(car, dist)) this.detachWheels(car, i, r, tick);
      } else if (!wrecked && r.wrecked) {
        r.wrecked = false;
        r.lastDrop = this.time;
        car.attachWheels();
      }
      for (let w = 0; w < 4; w++) if (r.wheelLive[w] && !car.wheelDetached(w)) r.wheelLive[w] = false;
      if (scrapes < 3 && dist < 40 && !wrecked) {
        const sp = Math.hypot(car.renderVelocity.x, car.renderVelocity.z);
        const m = scrapingBumpers(car.bodyDrawnBits, sp, car.wheelsGrounded >= 2, wrecked);
        if (m !== 0) scrapes += this.scrape(car, r, m);
      }
    }
  }

  private ctx(r: CarRec, dist: number): { settledS: number } & Parameters<typeof mayThrow>[0] {
    return {
      setting: this.setting,
      warming: this.warming,
      settledS: this.time - this.settledAt,
      sinceViewChangeS: this.time - this.viewChangedAt,
      sinceDropS: this.time - r.lastDrop,
      wantedAgeS: this.time - r.wantedSince,
      distM: dist,
    };
  }

  private mayDetach(car: Car, dist: number): boolean {
    return !this.warming && dist <= 60 && car.wreckCause === null && car.wheelsOff === 0 && car.hasBodyShape;
  }

  private scrape(car: Car, r: CarRec, mask: number): number {
    if (!this.particles) return 0;
    let n = 0;
    for (let end = 0; end < 2; end++) {
      if ((mask & (1 << end)) === 0) continue;
      if (this.time - r.scrapeClock[end]! < SCRAPE_GAP_S) continue;
      r.scrapeClock[end] = this.time;
      const dir = end === 0 ? 1 : -1;
      const f = car.renderForward;
      const reach = car.spec.length * 0.5 - 0.1;
      const p = car.renderPosition;
      const x = p.x + f.x * dir * reach;
      const z = p.z + f.z * dir * reach;
      this.pn.set(-f.x * dir * 0.6, 1, -f.z * dir * 0.6);
      this.pOut.set(x, this.groundAt(x, z, p.y) + 0.04, z);
      if (this.particles.carSparks(this.pOut, this.pn)) {
        n++;
        this.st.scrapes++;
      }
    }
    return n;
  }

  /**
   * Advances every piece and wheel. `dt` real seconds; a long gap (a hidden tab) restarts the settle time, so the damage that
   * arrives with the first frames after it is not thrown.
   */
  update(dt: number): void {
    if (this.disposed) return;
    const t0 = performance.now();
    this.advance(dt);
    this.st.updateMs += performance.now() - t0;
    this.st.frames++;
  }

  private advance(dt: number): void {
    if (dt > 0.5) this.settledAt = this.time + dt;
    this.time += Math.min(dt, 0.1);
    const step = Math.min(dt, 1 / 20);
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]!;
      if (s.age < 0) continue;
      const b = s.body;
      if (b.age >= b.life) {
        this.free(i);
        continue;
      }
      stepPart(b, step, this.groundAt(b.x, b.z, b.y));
      this.ages[i] = b.age;
      s.age = b.age;
      const k = partScale(b.age, b.life);
      s.mesh.position.set(b.x, b.y - (1 - k) * 0.12, b.z);
      s.mesh.rotationQuaternion!.set(b.qx, b.qy, b.qz, b.qw);
      s.mesh.scaling.setAll(Math.max(0.01, k));
    }
    for (let i = 0; i < this.cars.length; i++) {
      const r = this.recs[i];
      if (!r) continue;
      const car = this.cars[i]!;
      for (let w = 0; w < 4; w++) {
        if (!r.wheelLive[w]) continue;
        const wb = r.wheel[w]!;
        stepWheel(wb, step, this.groundAt(wb.x, wb.z, wb.y));
        const v = car.wheelVisual(w);
        if (!v) continue;
        v.pivot.position.set(wb.x, wb.y, wb.z);
        wheelQuat(wb, this.wq);
        v.pivot.rotationQuaternion!.set(this.wq[0], this.wq[1], this.wq[2], this.wq[3]);
        v.spin.rotation.x = wb.spin;
      }
    }
  }

  // ------------------------------------------------------------------------------------------------ wheels

  private detachWheels(car: Car, carIndex: number, r: CarRec, tick: number): void {
    const n = wheelChoice(carIndex, tick, this.wheelList);
    const spec = car.spec;
    for (let k = 0; k < n; k++) {
      const w = this.wheelList[k]!;
      const v = car.wheelVisual(w);
      if (!v) continue;
      v.pivot.computeWorldMatrix(true);
      const p = v.pivot.getAbsolutePosition();
      const side = w % 2 === 0 ? -1 : 1; // the wheel anchors (restPose.ts wheelAnchorOf): even = left (-x)
      const rx = car.right.x * side;
      const rz = car.right.z * side;
      if (!car.detachWheel(w)) continue;
      initWheel(r.wheel[w]!, carIndex, tick, w, {
        x: p.x,
        y: p.y,
        z: p.z,
        vx: car.velocity.x,
        vy: car.velocity.y,
        vz: car.velocity.z,
        outX: rx,
        outZ: rz,
        radius: spec.wheelRadius,
        halfWidth: spec.wheelRadius * 0.38,
      });
      r.wheelLive[w] = true;
      this.st.wheels++;
      const body = r.wheel[w]!;
      // start from the pose the wheel has now
      const q = v.pivot.absoluteRotationQuaternion;
      if (!v.pivot.rotationQuaternion) v.pivot.rotationQuaternion = new Quaternion();
      v.pivot.rotationQuaternion.set(q.x, q.y, q.z, q.w);
      body.age = 0;
    }
  }

  // ------------------------------------------------------------------------------------------------ the redraw hook

  /**
   * Called from Car.drawBody's `before` hook with what the body shows now (`cur`), just before the levels change from
   * `prevBits` to `nextBits`. Throws the parts that go, the sparks of a hard hit, and plays the cue. Does nothing when the rise
   * is not live (`mayThrow`).
   */
  onDraw(
    car: Car,
    carIndex: number,
    prevBits: number,
    nextBits: number,
    cur: readonly BodyBuffers[],
    _geo: DamageGeometry,
    tick: number,
    distM: number,
  ): void {
    if (this.disposed || this.setting === "off" || this.slots.length === 0) return;
    const r = this.recs[carIndex];
    if (!r) return;
    if (!mayThrow(this.ctx(r, distM))) return;
    const t0 = performance.now();
    const plan = this.plans.get(this.planKey(car));
    if (!plan) return;
    // the car's world pose now
    car.modelWorld(this.W);
    this.W.decompose(this.sc, this.rq, this.tr);
    unpackLevels(nextBits, this.levels);
    const wreck = car.wrecked;
    const n = partsComingOff(car.spec.classId, prevBits, nextBits, this.list);
    let flown = 0;
    let glass = false;
    let metal = false;
    const budget = pieceBudget(this.setting, n);
    let thrown = 0;
    for (let k = 0; k < n && thrown < budget; k++) {
      const id = this.list[k]!;
      const p = plan.get(id);
      if (!p || p.verts === 0) continue;
      // half the pieces on low: every other one of the list (the list is heaviest first)
      thrown++;
      if (isGlassPart(id)) {
        glass = true;
        this.shards(car, id, p, cur, wreck);
        this.st.shards++;
        continue;
      }
      if (this.throwPart(car, carIndex, id, k, p, cur, tick, wreck)) {
        flown++;
        this.st.throws++;
        metal = true;
      }
    }
    // sparks and chips where a hit rose a zone by 2 or more
    if (this.particles && this.time - r.sparkClock > 0.25) {
      const zone = impactZone(prevBits, nextBits);
      if (zone >= 0) {
        r.sparkClock = this.time;
        this.st.sparks++;
        this.impact(car, zone);
      }
    }
    void flown;
    if ((glass || metal) && this.sound && this.time - this.lastSound > SOUND_GAP) {
      this.lastSound = this.time;
      this.st.sounds++;
      this.sound(car, glass && !metal);
    }
    const dtMs = performance.now() - t0;
    this.st.drawMs += dtMs;
    if (dtMs > this.st.maxThrowMs) this.st.maxThrowMs = dtMs;
  }

  /** Sparks and chips at the struck zone, thrown out along its normal. */
  private impact(car: Car, zone: number): void {
    const sp = car.spec;
    zoneSurface(zone, sp.width * 0.5, sp.length * 0.5, sp.height * 0.55, sp.height * 1.35, this.zp, this.zn);
    this.cc.set(this.zp[0], this.zp[1], this.zp[2]);
    this.pn.set(this.zn[0], this.zn[1], this.zn[2]);
    Vector3.TransformCoordinatesToRef(this.cc, this.W, this.wc);
    Vector3.TransformNormalToRef(this.pn, this.W, this.pOut);
    const len = this.pOut.length() || 1;
    this.pOut.scaleInPlace(1 / len);
    this.particles!.carSparks(this.wc, this.pOut);
    this.pn.set(this.pOut.x, 0, this.pOut.z);
    const l = this.pn.length();
    if (l > 1e-4) this.pn.scaleInPlace(1 / l);
    else this.pn.set(0, 0, 1);
    this.particles!.chipBurst(this.wc, this.pn, 7);
  }

  /** A window: the burst of shards from where the pane was. */
  private shards(car: Car, id: PartId, p: PartPlan, cur: readonly BodyBuffers[], wreck: boolean): void {
    if (!this.particles) return;
    this.bounds(p, cur);
    this.cc.set((this.mn[0] + this.mx[0]) * 0.5, (this.mn[1] + this.mx[1]) * 0.5, (this.mn[2] + this.mx[2]) * 0.5);
    Vector3.TransformCoordinatesToRef(this.cc, this.W, this.wc);
    const dir = this.leaveDir(id);
    this.pn.set(dir[0], 0, dir[1]);
    Vector3.TransformNormalToRef(this.pn, this.W, this.pOut);
    this.pOut.y = 0;
    const l = this.pOut.length() || 1;
    this.pOut.scaleInPlace(1 / l);
    this.particles.chipBurst(this.wc, this.pOut, wreck ? 14 : 10);
    void car;
  }

  /** The unit horizontal direction (car frame) the part of `id` leaves by: the struck zone of its levels. */
  private leaveDir(id: PartId): [number, number] {
    const def = partDef(id);
    zoneDirection(struckZone(def, this.levels), this.zd);
    return this.zd;
  }

  private bounds(p: PartPlan, cur: readonly BodyBuffers[]): void {
    const mn = this.mn;
    const mx = this.mx;
    mn[0] = mn[1] = mn[2] = Infinity;
    mx[0] = mx[1] = mx[2] = -Infinity;
    for (const pc of p.pieces) {
      const pos = cur[pc.mesh]!.positions;
      const end = (pc.start + pc.count) * 3;
      for (let i = pc.start * 3; i < end; i += 3) {
        const x = pos[i]!;
        const y = pos[i + 1]!;
        const z = pos[i + 2]!;
        if (x < mn[0]) mn[0] = x;
        if (x > mx[0]) mx[0] = x;
        if (y < mn[1]) mn[1] = y;
        if (y > mx[1]) mx[1] = y;
        if (z < mn[2]) mn[2] = z;
        if (z > mx[2]) mx[2] = z;
      }
    }
  }

  /** Copies the part into a pool slot and throws it. False when the pool is empty (size 0). */
  private throwPart(
    car: Car,
    carIndex: number,
    id: PartId,
    order: number,
    p: PartPlan,
    cur: readonly BodyBuffers[],
    tick: number,
    wreck: boolean,
  ): boolean {
    const si = takeSlot(this.ages, this.size);
    if (si < 0) return false;
    const s = this.slots[si]!;
    this.bounds(p, cur);
    const mn = this.mn;
    const mx = this.mx;
    const cx = (mn[0] + mx[0]) * 0.5;
    const cy = (mn[1] + mx[1]) * 0.5;
    const cz = (mn[2] + mx[2]) * 0.5;
    // extents (longest, middle, shortest) and the shortest local axis
    const ex = mx[0] - mn[0];
    const ey = mx[1] - mn[1];
    const ez = mx[2] - mn[2];
    let flat = 1;
    let lo = ey;
    if (ex < lo) {
      lo = ex;
      flat = 0;
    }
    if (ez < lo) {
      lo = ez;
      flat = 2;
    }
    const hi = Math.max(ex, ey, ez);
    this.ext[0] = hi;
    this.ext[1] = ex + ey + ez - hi - lo;
    this.ext[2] = lo;
    let nSum = 0; // the outside of a panel points the way most of its normals do along its thinnest axis
    for (const pc of p.pieces) {
      const nn = cur[pc.mesh]!.normals;
      const end = (pc.start + pc.count) * 3;
      for (let i = pc.start * 3 + flat; i < end; i += 3) nSum += nn[i]!;
    }
    const flatSign = nSum >= 0 ? 1 : -1;
    const paint = car.paintColor;
    const pos = s.pos;
    const nor = s.nor;
    const col = s.col;
    const idx = s.idx;
    const total = p.verts;
    let vb = 0;
    let ib = 0;
    for (const pc of p.pieces) {
      const src = cur[pc.mesh]!;
      const base: [number, number, number] =
        pc.key === "paint" ? [gamma(paint.r), gamma(paint.g), gamma(paint.b)] : KEY_COLOR[pc.key];
      for (let k = 0; k < pc.count; k++) {
        const v = (pc.start + k) * 3;
        const o = (vb + k) * 3;
        const o2 = (vb + total + k) * 3;
        const x = src.positions[v]! - cx;
        const y = src.positions[v + 1]! - cy;
        const z = src.positions[v + 2]! - cz;
        pos[o] = pos[o2] = x;
        pos[o + 1] = pos[o2 + 1] = y;
        pos[o + 2] = pos[o2 + 2] = z;
        const nx = src.normals[v]!;
        const ny = src.normals[v + 1]!;
        const nz = src.normals[v + 2]!;
        nor[o] = nx;
        nor[o + 1] = ny;
        nor[o + 2] = nz;
        nor[o2] = -nx;
        nor[o2 + 1] = -ny;
        nor[o2 + 2] = -nz;
        const c = (vb + k) * 4;
        const c2 = (vb + total + k) * 4;
        col[c] = base[0];
        col[c + 1] = base[1];
        col[c + 2] = base[2];
        col[c + 3] = 1;
        col[c2] = base[0] * BACK_SHADE;
        col[c2 + 1] = base[1] * BACK_SHADE;
        col[c2 + 2] = base[2] * BACK_SHADE;
        col[c2 + 3] = 1;
      }
      const tri = pc.tri;
      for (let t = 0; t < tri.length; t += 3) {
        // the body meshes wind the other way round (their materials do not cull by the default rule): the OUTER copy is
        // the reversed one and keeps the body's normals, the inner copy has the body's winding and turned normals
        idx[ib] = vb + tri[t]!;
        idx[ib + 1] = vb + tri[t + 2]!;
        idx[ib + 2] = vb + tri[t + 1]!;
        idx[p.indices + ib] = vb + total + tri[t]!;
        idx[p.indices + ib + 1] = vb + total + tri[t + 1]!;
        idx[p.indices + ib + 2] = vb + total + tri[t + 2]!;
        ib += 3;
      }
      vb += pc.count;
    }
    const nv = total * 2;
    const ni = p.indices * 2;
    s.posBuf.updateDirectly(pos.subarray(0, nv * 3), 0);
    s.norBuf.updateDirectly(nor.subarray(0, nv * 3), 0);
    s.colBuf.updateDirectly(col.subarray(0, nv * 4), 0);
    s.mesh.updateIndices(idx.subarray(0, ni), 0, true);
    const sm = s.mesh.subMeshes?.[0];
    if (sm) sm.indexCount = ni;
    // the throw: centre and rotation in the world, the car's velocity, away from the struck side
    this.cc.set(cx, cy, cz);
    Vector3.TransformCoordinatesToRef(this.cc, this.W, this.wc);
    const dir = this.leaveDir(id);
    this.pn.set(dir[0], 0, dir[1]);
    Vector3.TransformNormalToRef(this.pn, this.W, this.pOut);
    this.pOut.y = 0;
    const dl = this.pOut.length() || 1;
    const inp = this.in;
    inp.carIndex = carIndex;
    inp.tick = tick;
    inp.partIndex = order + 1 + PART_IDS.indexOf(id) * 16;
    inp.x = this.wc.x;
    inp.y = this.wc.y;
    inp.z = this.wc.z;
    inp.qx = this.rq.x;
    inp.qy = this.rq.y;
    inp.qz = this.rq.z;
    inp.qw = this.rq.w;
    inp.vx = car.velocity.x;
    inp.vy = car.velocity.y;
    inp.vz = car.velocity.z;
    inp.dx = this.pOut.x / dl;
    inp.dz = this.pOut.z / dl;
    inp.ext = this.ext;
    inp.flat = flat;
    inp.flatSign = flatSign;
    inp.wreck = wreck;
    initPart(s.body, inp);
    s.age = 0;
    this.ages[si] = 0;
    s.mesh.position.set(s.body.x, s.body.y, s.body.z);
    s.mesh.rotationQuaternion!.set(s.body.qx, s.body.qy, s.body.qz, s.body.qw);
    s.mesh.scaling.setAll(1);
    s.mesh.isVisible = true;
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.releaseAll();
    this.disposed = true;
    for (const s of this.slots) s.mesh.dispose();
    this.slots.length = 0;
  }
}
