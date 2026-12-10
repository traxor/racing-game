// Obstacles: one static WALL compound for the solid scenery (track.obstacles): cylinders for trunks,
// boxes for rocks, capsules for fallen logs. Built headless too, so the sim matches the browser.
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import {
  PhysicsShapeBox,
  PhysicsShapeCapsule,
  PhysicsShapeContainer,
  PhysicsShapeCylinder,
} from "@babylonjs/core/Physics/v2/physicsShape";
import type { PhysicsShape } from "@babylonjs/core/Physics/v2/physicsShape";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import { CollisionGroup } from "../types";
import type { SolidObstacle } from "./TrackLayout";

/** How far below the base height the collider reaches (slopes, sunk instances). */
const SKIRT = 1;

export class ObstacleColliders {
  private node: TransformNode | null = null;
  private body: PhysicsBody | null = null;
  private container: PhysicsShapeContainer | null = null;
  private readonly shapes: PhysicsShape[] = [];

  /** `deferred`: build nothing yet; the caller runs `fill()` (a resumable computation, core/slicing.ts) once. */
  constructor(scene: Scene, obstacles: readonly SolidObstacle[], deferred = false) {
    if (!deferred) runSync(this.fill(scene, obstacles));
  }

  /** Creates the compound body and its shapes, with a safe point every few shapes. */
  *fill(scene: Scene, obstacles: readonly SolidObstacle[]): Sliced<void> {
    if (obstacles.length === 0) return;
    this.node = new TransformNode("trackObstacles", scene);
    this.body = new PhysicsBody(this.node, PhysicsMotionType.STATIC, false, scene);
    const container = new PhysicsShapeContainer(scene);
    container.filterMembershipMask = CollisionGroup.WALL;
    container.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    this.container = container;
    const tag = (shape: PhysicsShape): void => {
      shape.material = { friction: 0.2, restitution: 0.1 };
      shape.filterMembershipMask = CollisionGroup.WALL;
      shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
      this.shapes.push(shape);
    };
    let n = 0;
    for (const o of obstacles) {
      if (n++ % 16 === 0) yield undefined;
      const y0 = o.y - SKIRT;
      const y1 = o.y + o.height;
      if (o.length !== undefined) {
        // fallen log: capsule along its heading, lying on the ground
        const h = o.heading ?? 0;
        const hl = Math.max(0, o.length / 2 - o.radius);
        const dx = Math.sin(h) * hl;
        const dz = Math.cos(h) * hl;
        const cy = o.y + o.radius * 0.8;
        const shape = new PhysicsShapeCapsule(new Vector3(-dx, 0, -dz), new Vector3(dx, 0, dz), o.radius, scene);
        tag(shape);
        container.addChild(shape, new Vector3(o.x, cy, o.z), Quaternion.Identity());
      } else if (o.halfAlong !== undefined) {
        // rock: box, long axis along `heading`
        const h = o.heading ?? 0;
        const shape = new PhysicsShapeBox(
          Vector3.Zero(),
          Quaternion.Identity(),
          new Vector3(o.radius * 2, y1 - y0, o.halfAlong * 2),
          scene,
        );
        tag(shape);
        container.addChild(shape, new Vector3(o.x, (y0 + y1) / 2, o.z), Quaternion.RotationAxis(Vector3.Up(), h));
      } else {
        // trunk: vertical cylinder
        const shape = new PhysicsShapeCylinder(new Vector3(0, y0, 0), new Vector3(0, y1, 0), o.radius, scene);
        tag(shape);
        container.addChild(shape, new Vector3(o.x, 0, o.z), Quaternion.Identity());
      }
    }
    this.body.shape = container;
  }

  get count(): number {
    return this.shapes.length;
  }

  dispose(): void {
    this.body?.dispose();
    this.container?.dispose();
    for (const s of this.shapes) s.dispose();
    this.node?.dispose();
    this.shapes.length = 0;
    this.body = null;
    this.container = null;
    this.node = null;
  }
}
