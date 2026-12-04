// Track: oval centreline, ground + barrier colliders, visuals, spawn points and pickup locations.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PhysicsAggregate } from "@babylonjs/core/Physics/v2/physicsAggregate";
import { PhysicsShapeType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import type { Spot } from "../types";

const TWO_PI = Math.PI * 2;

export class Track {
  readonly waypoints: Vector3[] = [];
  readonly length: number;
  readonly halfWidth: number;
  readonly spawn: Spot;
  readonly dummySpots: Spot[] = [];
  readonly pickupSpots: Vector3[] = [];
  readonly boostPadSpots: Spot[] = [];
  readonly shadowCasters: AbstractMesh[] = [];

  private readonly R: number;
  private readonly half: number; // half of straightLength
  private readonly u0: number; // arc length (from bottom of right straight) of waypoints[0]
  private readonly count: number;
  private readonly meshes: Mesh[] = [];
  private readonly aggregates: PhysicsAggregate[] = [];
  private readonly materials: StandardMaterial[] = [];

  constructor(private readonly scene: Scene) {
    const T = TUNING.track;
    this.R = T.turnRadius;
    this.half = T.straightLength / 2;
    this.halfWidth = T.halfWidth;
    this.length = 2 * T.straightLength + TWO_PI * this.R;
    this.u0 = T.spawnZ + 5 + this.half;
    this.count = Math.round(this.length / T.waypointSpacing);

    for (let i = 0; i < this.count; i++) {
      const u = this.u0 + (i * this.length) / this.count;
      this.waypoints.push(this.pointAt(u).p);
    }

    this.spawn = { position: new Vector3(this.R, 0, T.spawnZ), heading: 0 };
    const off = TUNING.dummies.lateralOffset;
    for (const z of TUNING.dummies.mainStraightZ) {
      this.dummySpots.push({ position: new Vector3(this.R + off, 0, z), heading: 0 });
    }
    for (const z of TUNING.dummies.backStraightZ) {
      this.dummySpots.push({ position: new Vector3(-this.R - off, 0, z), heading: Math.PI });
    }
    this.pickupSpots.push(new Vector3(this.R, 0, TUNING.layout.pickupZ));
    this.boostPadSpots.push({ position: new Vector3(-this.R, 0, TUNING.layout.boostPadZ), heading: Math.PI });

    this.buildGround();
    this.buildMarkings();
    this.buildWalls();
  }

  /** Centreline point and driving heading at arc length u (any real; wrapped). */
  private pointAt(u: number): { p: Vector3; heading: number } {
    const R = this.R;
    const S = 2 * this.half;
    const semi = Math.PI * R;
    u = ((u % this.length) + this.length) % this.length;
    if (u < S) return { p: new Vector3(R, 0, -this.half + u), heading: 0 };
    u -= S;
    if (u < semi) {
      const th = Math.PI / 2 - u / R;
      return {
        p: new Vector3(R * Math.sin(th), 0, this.half + R * Math.cos(th)),
        heading: Math.atan2(-Math.cos(th), Math.sin(th)),
      };
    }
    u -= semi;
    if (u < S) return { p: new Vector3(-R, 0, this.half - u), heading: Math.PI };
    u -= S;
    const th = -Math.PI / 2 - u / R;
    return {
      p: new Vector3(R * Math.sin(th), 0, -this.half + R * Math.cos(th)),
      heading: Math.atan2(-Math.cos(th), Math.sin(th)),
    };
  }

  /** Exact (analytic) nearest point on the centreline stadium. */
  nearest(position: Vector3): { index: number; distance: number; progress: number; heading: number } {
    const R = this.R;
    const S = 2 * this.half;
    const semi = Math.PI * R;
    const x = position.x;
    const z = position.z;
    const cz = Math.max(-this.half, Math.min(this.half, z));
    const d = Math.hypot(x, z - cz);
    const distance = Math.abs(d - R);
    let u: number;
    let heading: number;
    if (z > this.half || z < -this.half) {
      const centreZ = z > 0 ? this.half : -this.half;
      const th = Math.atan2(x, z - centreZ);
      heading = Math.atan2(-Math.cos(th), Math.sin(th));
      if (z > 0) u = S + R * (Math.PI / 2 - th);
      else u = S + semi + S + R * (th > 0 ? 1.5 * Math.PI - th : -Math.PI / 2 - th);
    } else if (x >= 0) {
      u = cz + this.half;
      heading = 0;
    } else {
      u = S + semi + (this.half - cz);
      heading = Math.PI;
    }
    const rel = (((u - this.u0) % this.length) + this.length) % this.length;
    const progress = rel / this.length;
    const index = Math.round(progress * this.count) % this.count;
    return { index, distance, progress, heading };
  }

  // ------------------------------------------------------------------ construction

  private mat(name: string, color: Color3, emissive?: Color3): StandardMaterial {
    const m = new StandardMaterial(name, this.scene);
    m.diffuseColor = color;
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    if (emissive) m.emissiveColor = emissive;
    this.materials.push(m);
    return m;
  }

  private track(mesh: Mesh): Mesh {
    this.meshes.push(mesh);
    return mesh;
  }

  private buildGround(): void {
    const size = TUNING.track.groundSize;
    const ground = this.track(MeshBuilder.CreateBox("ground", { width: size, height: 1, depth: size }, this.scene));
    ground.position.y = -0.5;
    ground.material = this.mat("groundMat", new Color3(0.2, 0.3, 0.17));
    ground.receiveShadows = true;
    const agg = new PhysicsAggregate(
      ground,
      PhysicsShapeType.BOX,
      { mass: 0, friction: 0.8, restitution: 0 },
      this.scene,
    );
    agg.shape.filterMembershipMask = CollisionGroup.GROUND;
    agg.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE;
    this.aggregates.push(agg);

    // asphalt ribbon
    const left: Vector3[] = [];
    const right: Vector3[] = [];
    this.ribbonEdges(this.halfWidth, -this.halfWidth, 0.02, left, right);
    const road = this.track(
      MeshBuilder.CreateRibbon("road", { pathArray: [left, right], closePath: true, sideOrientation: Mesh.DOUBLESIDE }, this.scene),
    );
    road.material = this.mat("asphalt", new Color3(0.3, 0.3, 0.32));
    road.receiveShadows = true;
  }

  /** Fills two polylines at lateral offsets a and b (+ = right of driving) and height y. */
  private ribbonEdges(a: number, b: number, y: number, pa: Vector3[], pb: Vector3[]): void {
    const n = this.count * 2;
    for (let i = 0; i < n; i++) {
      const { p, heading } = this.pointAt(this.u0 + (i * this.length) / n);
      const rx = Math.cos(heading);
      const rz = -Math.sin(heading); // right vector of the driving direction
      pa.push(new Vector3(p.x + rx * a, y, p.z + rz * a));
      pb.push(new Vector3(p.x + rx * b, y, p.z + rz * b));
    }
  }

  private buildMarkings(): void {
    const white = this.mat("lines", new Color3(0.85, 0.85, 0.82));
    const hw = this.halfWidth;
    for (const side of [1, -1]) {
      const a: Vector3[] = [];
      const b: Vector3[] = [];
      this.ribbonEdges(side * (hw - 0.3), side * (hw - 0.8), 0.03, a, b);
      const edge = this.track(
        MeshBuilder.CreateRibbon(`edge${side}`, { pathArray: [a, b], closePath: true, sideOrientation: Mesh.DOUBLESIDE }, this.scene),
      );
      edge.material = white;
    }
    // start line across waypoints[0]
    const start = this.track(
      MeshBuilder.CreateBox("startLine", { width: hw * 2, height: 0.02, depth: 1.2 }, this.scene),
    );
    start.position.set(this.R, 0.035, this.waypoints[0]!.z);
    start.material = this.mat("startMat", new Color3(0.95, 0.95, 0.95), new Color3(0.25, 0.25, 0.25));
    start.receiveShadows = true;
  }

  private buildWalls(): void {
    const T = TUNING.track;
    const wallMat = this.mat("wallMat", new Color3(0.55, 0.53, 0.5));
    const h = T.wallHeight;
    const t = T.wallThickness;
    const hw = this.halfWidth;
    let n = 0;
    const addBox = (cx: number, cz: number, width: number, depth: number, rotY: number): void => {
      const box = this.track(MeshBuilder.CreateBox(`wall${n++}`, { width, height: h, depth }, this.scene));
      box.position.set(cx, h / 2, cz);
      box.rotation.y = rotY;
      box.material = wallMat;
      box.receiveShadows = true;
      const agg = new PhysicsAggregate(
        box,
        PhysicsShapeType.BOX,
        { mass: 0, friction: 0.1, restitution: 0.1 },
        this.scene,
      );
      agg.shape.filterMembershipMask = CollisionGroup.WALL;
      agg.shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE;
      this.aggregates.push(agg);
      this.shadowCasters.push(box);
    };

    // straights: one long box per side, overlapping the curve segments
    const sLen = 2 * this.half + 2;
    for (const cx of [this.R, -this.R]) {
      for (const side of [-1, 1]) {
        addBox(cx + side * (hw + t / 2), 0, t, sLen, 0);
      }
    }
    // curves: short tangent boxes every 3 degrees, 25% overlap
    const step = (3 * Math.PI) / 180;
    const segs = Math.round(Math.PI / step);
    for (const sign of [1, -1]) {
      // sign +1: top curve (centre z = +half), -1: bottom curve
      const cz = sign * this.half;
      for (let i = 0; i < segs; i++) {
        // angle from the +X side sweeping through the apex: th goes pi/2 -> -pi/2 for the top
        const th = (i + 0.5) * step - Math.PI / 2; // -pi/2..pi/2, symmetric
        const ang = sign > 0 ? th : th + Math.PI; // position angle measured from +Z toward +X
        const dirX = Math.sin(ang);
        const dirZ = Math.cos(ang);
        for (const r of [this.R - hw - t / 2, this.R + hw + t / 2]) {
          const faceR = r < this.R ? this.R - hw : this.R + hw;
          const chord = 2 * faceR * Math.tan(step / 2) * 1.25 + 0.2;
          addBox(r * dirX, cz + r * dirZ, chord, t, ang);
        }
      }
    }
  }

  dispose(): void {
    for (const a of this.aggregates) a.dispose();
    for (const m of this.meshes) m.dispose();
    for (const m of this.materials) m.dispose();
    this.aggregates.length = 0;
    this.meshes.length = 0;
    this.materials.length = 0;
  }
}
