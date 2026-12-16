// The scene side of the course phases (v31 WP4a): every closeLane change and every closed-branch change of the map gets a
// blockade (a hidden static Havok box per ~8 m segment, built before raceReady and switched on by its shape's
// membership mask, so nothing is created or compiled during a race), surface changes become Track surface overrides
// (logical: grip and bots; the road look is built once), and `closedPieces` / `closures` are what the bots read.
// Owned by a RaceSession: `tick` runs in the sim step (leader's lap, race time), `activate` is the replica's / the
// server event's way in. Deterministic and DOM-free (the visuals are plain boxes; a "debris" closure is a pile of boulders,
// thin instances over the rockfall's boulder shape, built only with `rubble`: not headless). A tapered closure
// (`innerEnd`) slants its segments along the taper, so cars meet one straight edge, no staircase.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Material } from "@babylonjs/core/Materials/material";
import { mulberry32 } from "../core/rng";
import { boulderMesh } from "../effects/worldModels";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { MapDefinition } from "../maps/types";
import type { Track } from "../track/Track";
import { CollisionGroup } from "../types";
import { CoursePhases, closureKey, closureOf, closureVariants } from "./CoursePhases";
import type { LaneClosure } from "./CoursePhases";

const SEGMENT_M = 8;

/** Ids of the branches a phase closes with a blockade (not `plug: false`: a crane's container blocks that road). */
function plugBranches(
  specs: readonly { changes: readonly { kind: string; branch?: string; closed?: boolean; plug?: boolean }[] }[],
): string[] {
  const out: string[] = [];
  for (const s of specs)
    for (const c of s.changes) if (c.kind === "branch" && c.closed && c.plug !== false && c.branch) out.push(c.branch);
  return out;
}

interface Blockade {
  key: string;
  meshes: Mesh[];
  bodies: PhysicsBody[];
  shapes: PhysicsShapeBox[];
  on: boolean;
}

const PROP_COLOR: Record<LaneClosure["prop"], [number, number, number]> = {
  cones: [0.95, 0.38, 0.05],
  barrier: [0.82, 0.82, 0.8],
  debris: [0.32, 0.26, 0.2],
};

/** Identity of a blockade: the closure it stands for. */
const laneKey = (c: LaneClosure): string =>
  `lane:${c.ref}:${c.piece}:${c.from}:${c.to}:${c.lateralFrom}:${c.lateralTo}:${c.innerAt[0]}:${c.innerAt[1]}`;

/** Rubble: boulder radius range (m), boulders per square metre of closed road, how far the pile rises above the collider. */
const RUBBLE_R: [number, number] = [0.45, 1.05];
const RUBBLE_DENSITY = 0.55;
/** Boulder shapes in the pile (one mesh each, seeds of `boulderMesh`). */
const RUBBLE_SHAPES = 3;

export class PhaseRuntime {
  readonly phases: CoursePhases;
  private readonly blockades: Blockade[] = [];
  private readonly materials: StandardMaterial[] = [];
  private closedSet: ReadonlySet<number> = new Set();
  private closureList: readonly LaneClosure[] = [];
  private closureKeyText = "";
  private surfaceKeyText = "";
  /** The rubble's boulder meshes (thin-instanced, one per shape and blockade) and its own material (until `useSceneryRock`). */
  private readonly rubble: Mesh[] = [];
  private rubbleMat: PBRMaterial | null = null;
  private rubbleShapes: VertexData[] | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly track: Track,
    map: MapDefinition,
    /** `rubble`: draw "debris" closures as boulder piles (the browser; the sim and the server draw nothing). */
    private readonly opts: { rubble?: boolean } = {},
  ) {
    const pieceOf = (id: string | undefined): number => track.pieceOfBranch(id);
    this.phases = new CoursePhases(map.phases ?? [], pieceOf);
    const mats = new Map<string, StandardMaterial>();
    const mat = (prop: LaneClosure["prop"]): StandardMaterial => {
      let m = mats.get(prop);
      if (!m) {
        m = new StandardMaterial(`phaseProp_${prop}`, scene);
        m.diffuseColor = new Color3(...PROP_COLOR[prop]);
        m.specularColor = new Color3(0.1, 0.1, 0.1);
        this.materials.push(m);
        mats.set(prop, m);
      }
      return m;
    };
    const built = new Set<string>();
    for (const spec of map.phases ?? []) {
      for (const c of spec.changes) {
        if (c.kind === "closeLane") {
          const cl = closureOf(spec.id, c, pieceOf);
          const key = laneKey(cl);
          if (built.has(key)) continue;
          built.add(key);
          this.buildLane(key, cl, mat(cl.prop));
        } else if (c.kind === "branch" && c.closed && c.plug !== false) {
          const key = `branch:${c.branch}`;
          if (built.has(key)) continue;
          built.add(key);
          this.buildBranchPlug(key, c.branch, mat("barrier"));
        }
      }
    }
  }

  /** The closure sets the bots' racing-line variants are primed for (spec order). */
  variants(map: MapDefinition): LaneClosure[][] {
    return closureVariants(map.phases ?? [], (id) => this.track.pieceOfBranch(id));
  }

  /** Pieces a phase has closed (bots never choose them). */
  get closedPieces(): ReadonlySet<number> {
    return this.closedSet;
  }
  isClosed(piece: number): boolean {
    return this.closedSet.has(piece);
  }
  get closures(): readonly LaneClosure[] {
    return this.closureList;
  }
  get closureKey(): string {
    return this.closureKeyText;
  }
  /** The surface changes in force ("" = none): the bots' live puddle look reads it. */
  get surfaceKey(): string {
    return this.surfaceKeyText;
  }
  /** Started phase ids (activation order): the snapshot's `phases` list, the debug API. */
  get active(): readonly string[] {
    return this.phases.active;
  }

  /** One collider box (and its look) at lap distance `d`, `lateral` from the centreline; `yaw` turns it off the road heading
   *  (a tapered closure's slant). `hidden`: the box only collides (a rubble pile draws the closure). */
  private addSegment(
    b: Blockade,
    d: number,
    lateral: number,
    width: number,
    depth: number,
    piece: number,
    mat: StandardMaterial,
    yaw = 0,
    hidden = false,
  ): void {
    const H = TUNING.phases.blockadeHeight;
    const spot = this.track.spotAt(d, lateral, 0, piece);
    const mesh = CreateBox(
      `blockade${this.blockades.length}_${b.meshes.length}`,
      { width, height: H, depth },
      this.scene,
    );
    mesh.position.set(spot.position.x, spot.position.y + H / 2, spot.position.z);
    mesh.rotationQuaternion = Quaternion.RotationYawPitchRoll(spot.heading + yaw, 0, 0);
    mesh.material = mat;
    mesh.isVisible = !hidden;
    mesh.isPickable = false;
    mesh.computeWorldMatrix(true);
    const body = new PhysicsBody(mesh, PhysicsMotionType.STATIC, false, this.scene);
    const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(width, H, depth), this.scene);
    shape.material = { friction: 0.2, restitution: 0.1 };
    shape.filterMembershipMask = 0;
    shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    body.shape = shape;
    mesh.setEnabled(false);
    b.meshes.push(mesh);
    b.bodies.push(body);
    b.shapes.push(shape);
  }

  private buildLane(key: string, c: LaneClosure, mat: StandardMaterial): void {
    const b: Blockade = { key, meshes: [], bodies: [], shapes: [], on: false };
    const span = c.to - c.from;
    const n = Math.max(1, Math.ceil(span / SEGMENT_M));
    const seg = span / n;
    const [e0, e1] = c.innerAt;
    // the outer edge: the bound that is not the inner one (a right-hand closure's upper bound)
    const outer = Math.abs(c.lateralFrom) <= Math.abs(c.lateralTo) ? c.lateralTo : c.lateralFrom;
    const rubble = c.prop === "debris" && this.opts.rubble === true;
    const pile: { d: number; lat: number; w: number; depth: number; yaw: number }[] = [];
    for (let i = 0; i < n; i++) {
      // the inner edge over this segment (straight from e0 at `from` to e1 at `to`); the box spans it to the outer edge,
      // turned by the slant so neighbouring boxes meet on one straight line
      const a = e0 + ((e1 - e0) * i) / n;
      const z = e0 + ((e1 - e0) * (i + 1)) / n;
      const mid = (a + z) / 2;
      const width = Math.max(0.6, Math.abs(outer - mid));
      const lat = mid + (Math.sign(outer - mid) * width) / 2;
      const yaw = Math.atan2(z - a, seg);
      this.addSegment(b, c.from + seg * (i + 0.5), lat, width, seg + 0.3, c.piece, mat, yaw, rubble);
      if (rubble) pile.push({ d: c.from + seg * (i + 0.5), lat, w: width, depth: seg + 0.3, yaw });
    }
    if (rubble) this.buildRubble(b, key, pile, c.piece, Math.sign(outer - (e0 + e1) / 2) || 1);
    this.blockades.push(b);
  }

  /**
   * A pile of boulders over the segments of a "debris" closure: seeded by the closure's key, bigger and higher towards the
   * outer edge (the blast threw them off the cliff side), the smallest along the inner edge so the pile meets the open lane
   * low. One thin-instanced mesh per boulder shape; switched on and off with the blockade.
   */
  private buildRubble(
    b: Blockade,
    key: string,
    segs: readonly { d: number; lat: number; w: number; depth: number; yaw: number }[],
    piece: number,
    outSign: number,
  ): void {
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
    const rnd = mulberry32(h);
    const shapes = (this.rubbleShapes ??= Array.from({ length: RUBBLE_SHAPES }, (_, k) => {
      const raw = boulderMesh(k + 11);
      const vd = new VertexData();
      vd.positions = raw.pos;
      vd.normals = raw.nor;
      vd.uvs = raw.uv;
      vd.indices = raw.idx;
      return vd;
    }));
    const mat = (this.rubbleMat ??= (() => {
      const m = new PBRMaterial("phaseRubble", this.scene);
      m.albedoColor = new Color3(0.38, 0.35, 0.32); // the rockfall's boulders (and the scenery's rock fallback)
      m.metallic = 0;
      m.roughness = 0.9;
      return m;
    })());
    const per: number[][] = shapes.map(() => []);
    const M = new Matrix();
    const q = new Quaternion();
    const s3 = new Vector3();
    const p3 = new Vector3();
    // one boulder: `u` 0 = the inner edge .. 1 = the outer, `along` metres along the segment, lifted by `lift` (a second layer)
    const place = (sg: (typeof segs)[number], u: number, along: number, r: number, lift: number): void => {
      const across = (u - 0.5) * sg.w * outSign;
      // the segment is turned by its slant: step along its own axis
      const dAlong = along * Math.cos(sg.yaw) - across * Math.sin(sg.yaw);
      const latOff = across * Math.cos(sg.yaw) + along * Math.sin(sg.yaw);
      const spot = this.track.spotAt(sg.d + dAlong, sg.lat + latOff, 0, piece);
      // squashed a little and sunk by a third: rocks lying on the road, not balls on it
      s3.set(r * (0.9 + 0.3 * rnd()), r * (0.65 + 0.25 * rnd()), r * (0.9 + 0.3 * rnd()));
      Quaternion.RotationYawPitchRollToRef(rnd() * Math.PI * 2, (rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6, q);
      p3.set(spot.position.x, spot.position.y + s3.y * 0.35 + lift, spot.position.z);
      Matrix.ComposeToRef(s3, q, p3, M);
      per[Math.floor(rnd() * shapes.length) % shapes.length]!.push(...M.asArray());
    };
    const H = TUNING.phases.blockadeHeight;
    for (const sg of segs) {
      // the inner edge: a row of mid-size boulders just inside it, so the edge a car meets reads as rock
      const edgeU = Math.min(0.5, 0.45 / sg.w);
      for (let along = -sg.depth / 2 + 0.5; along < sg.depth / 2; along += 1.1 + 0.4 * rnd())
        place(sg, edgeU, along, 0.55 + 0.2 * rnd(), 0);
      const count = Math.max(2, Math.round(sg.w * sg.depth * RUBBLE_DENSITY));
      for (let k = 0; k < count; k++) {
        const u = rnd(); // 0 = the inner edge, 1 = the outer
        const along = (rnd() - 0.5) * sg.depth;
        const r = RUBBLE_R[0] + (RUBBLE_R[1] - RUBBLE_R[0]) * (0.25 + 0.75 * u) * (0.6 + 0.4 * rnd());
        place(sg, u, along, r, 0);
        // away from the edge, a second boulder on top brings the pile up to the collider's height
        if (u > 0.3 && rnd() < 0.6) place(sg, u, along + (rnd() - 0.5), r * 0.7, H * (0.35 + 0.3 * u));
      }
    }
    per.forEach((data, k) => {
      if (data.length === 0) return;
      const mesh = new Mesh(`phaseRubble${this.blockades.length}_${k}`, this.scene);
      shapes[k]!.applyToMesh(mesh);
      mesh.material = mat;
      mesh.isPickable = false;
      mesh.thinInstanceSetBuffer("matrix", new Float32Array(data), 16, true);
      mesh.setEnabled(false);
      b.meshes.push(mesh);
      this.rubble.push(mesh);
    });
  }

  /** Use the scenery's rock material for the rubble once the scenery exists (the rockfall's boulders do the same). */
  useSceneryRock(): void {
    const m: Material | null = this.scene.getMaterialByName("rockFallbackMat");
    if (!m || !this.rubbleMat) return;
    for (const r of this.rubble) r.material = m;
    this.rubbleMat.dispose();
    this.rubbleMat = null;
  }

  /** A closed branch is plugged across its own road where it has parted from the main road (the roads overlap near the fork). */
  private buildBranchPlug(key: string, branch: string, mat: StandardMaterial): void {
    const info = this.track.branches.find((x) => x.id === branch)!;
    const step = this.track.length / this.track.waypoints.length;
    const hwAt = (d: number, piece: number): number => this.track.halfWidthAt(Math.round(d / step), piece);
    let d = info.from + TUNING.track.branch.junctionM + 8;
    for (; d < info.to - 20; d += 5) {
      const a = this.track.spotAt(d, 0, 0, 0).position;
      const c = this.track.spotAt(d, 0, 0, info.piece).position;
      if (Math.hypot(a.x - c.x, a.z - c.z) >= hwAt(d, 0) + hwAt(d, info.piece) + 4) break;
    }
    const b: Blockade = { key, meshes: [], bodies: [], shapes: [], on: false };
    this.addSegment(b, d, 0, hwAt(d, info.piece) * 2 + 0.5, TUNING.phases.blockadeDepth, info.piece, mat);
    this.blockades.push(b);
  }

  private setOn(b: Blockade, on: boolean): void {
    if (b.on === on) return;
    b.on = on;
    for (const s of b.shapes) s.filterMembershipMask = on ? CollisionGroup.WALL : 0;
    for (const m of b.meshes) m.setEnabled(on);
  }

  /** Applies the phases' current effects to the world (blockades, surfaces, the bots' view). */
  private apply(): void {
    const fx = this.phases.effects();
    const lanes = new Set(fx.closures.map(laneKey));
    const plugged = new Set(plugBranches(this.phases.specs));
    const plugs = new Set(fx.closedBranches.filter((id) => plugged.has(id)).map((id) => `branch:${id}`));
    for (const b of this.blockades) this.setOn(b, lanes.has(b.key) || plugs.has(b.key));
    this.track.clearSurfaceOverrides();
    for (const s of fx.surfaces) this.track.setSurfaceOverride(s.from, s.to, s.surface, s.piece === 0 ? -1 : s.piece);
    this.closedSet = new Set(fx.closedBranches.map((id) => this.track.pieceOfBranch(id)));
    this.closureList = fx.closures;
    this.closureKeyText = closureKey(fx.closures);
    this.surfaceKeyText = fx.surfaces.map((x) => `${x.piece}:${x.from}:${x.to}:${x.surface}`).join("|");
  }

  /** One sim tick: starts the phases whose trigger has come. Returns the ids that started now. */
  tick(leaderLap: number, raceTime: number): string[] {
    const started = this.phases.update(leaderLap, raceTime);
    if (started.length > 0) this.apply();
    return started;
  }

  /** Starts phases by id (an online replica applying the server's event, the debug hook). Returns the ids that started. */
  activate(ids: readonly string[]): string[] {
    const out: string[] = [];
    for (const id of ids) if (this.phases.activate(id)) out.push(id);
    if (out.length > 0) this.apply();
    return out;
  }

  /** An external event (debug hook, another package): starts the phases it triggers. */
  fire(id: string): string[] {
    const out = this.phases.fire(id);
    if (out.length > 0) this.apply();
    return out;
  }

  /** Ends the phases an event trigger started (a repeating world event: see `CoursePhases.release`). Returns the phase ids ended. */
  release(id: string): string[] {
    const out = this.phases.release(id);
    if (out.length > 0) this.apply();
    return out;
  }

  /** Race restart: every phase back to not started. */
  reset(): void {
    this.phases.reset();
    this.apply();
  }

  dispose(): void {
    for (const b of this.blockades) {
      for (const body of b.bodies) body.dispose();
      for (const s of b.shapes) s.dispose();
      for (const m of b.meshes) m.dispose();
    }
    this.blockades.length = 0;
    for (const m of this.materials) m.dispose();
    this.materials.length = 0;
    this.rubbleMat?.dispose();
    this.rubbleMat = null;
    this.rubble.length = 0;
    this.track.clearSurfaceOverrides();
  }
}
