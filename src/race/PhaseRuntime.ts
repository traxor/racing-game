// The scene side of the course phases (v31 WP4a): every closeLane change and every closed-branch change of the map gets a
// blockade (a hidden static Havok box per ~8 m segment, built before raceReady and switched on by its shape's
// membership mask, so nothing is created or compiled during a race), surface changes become Track surface overrides
// (logical: grip and bots; the road look is built once), and `closedPieces` / `closures` are what the bots read.
// Owned by a RaceSession: `tick` runs in the sim step (leader's lap, race time), `activate` is the replica's / the
// server event's way in. Deterministic and DOM-free (the visuals are plain boxes).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { MapDefinition } from "../maps/types";
import type { Track } from "../track/Track";
import { CollisionGroup } from "../types";
import { CoursePhases, closureKey, closureVariants } from "./CoursePhases";
import type { LaneClosure } from "./CoursePhases";

const SEGMENT_M = 8;

/** Ids of the branches a phase closes with a blockade (not `plug: false`: a crane's container blocks that road). */
function plugBranches(specs: readonly { changes: readonly { kind: string; branch?: string; closed?: boolean; plug?: boolean }[] }[]): string[] {
  const out: string[] = [];
  for (const s of specs) for (const c of s.changes) if (c.kind === "branch" && c.closed && c.plug !== false && c.branch) out.push(c.branch);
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
const laneKey = (c: { ref: string; from: number; to: number; lateralFrom: number; lateralTo: number; piece: number }): string =>
  `lane:${c.ref}:${c.piece}:${c.from}:${c.to}:${c.lateralFrom}:${c.lateralTo}`;

export class PhaseRuntime {
  readonly phases: CoursePhases;
  private readonly blockades: Blockade[] = [];
  private readonly materials: StandardMaterial[] = [];
  private closedSet: ReadonlySet<number> = new Set();
  private closureList: readonly LaneClosure[] = [];
  private closureKeyText = "";

  constructor(
    private readonly scene: Scene,
    private readonly track: Track,
    map: MapDefinition,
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
          const cl: LaneClosure = {
            ref: spec.id,
            from: c.from,
            to: c.to,
            lateralFrom: Math.min(c.lateralFrom, c.lateralTo),
            lateralTo: Math.max(c.lateralFrom, c.lateralTo),
            piece: pieceOf(c.branch),
            prop: c.prop ?? "cones",
          };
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
  /** Started phase ids (activation order): the snapshot's `phases` list, the debug API. */
  get active(): readonly string[] {
    return this.phases.active;
  }

  private addSegment(b: Blockade, d: number, lateral: number, width: number, depth: number, piece: number, mat: StandardMaterial): void {
    const H = TUNING.phases.blockadeHeight;
    const spot = this.track.spotAt(d, lateral, 0, piece);
    const mesh = CreateBox(`blockade${this.blockades.length}_${b.meshes.length}`, { width, height: H, depth }, this.scene);
    mesh.position.set(spot.position.x, spot.position.y + H / 2, spot.position.z);
    mesh.rotationQuaternion = Quaternion.RotationYawPitchRoll(spot.heading, 0, 0);
    mesh.material = mat;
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
    for (let i = 0; i < n; i++)
      this.addSegment(b, c.from + seg * (i + 0.5), (c.lateralFrom + c.lateralTo) / 2, c.lateralTo - c.lateralFrom, seg + 0.3, c.piece, mat);
    this.blockades.push(b);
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
    this.track.clearSurfaceOverrides();
  }
}
