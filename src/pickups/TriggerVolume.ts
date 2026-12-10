// TriggerVolume: static Havok trigger box that reports which cars are inside (enter/exit events).
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { CollisionGroup } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";

interface TriggerEvent {
  collider: PhysicsBody;
  collidedAgainst: PhysicsBody;
  type: string;
}
interface TriggerPlugin {
  onTriggerCollisionObservable: {
    add(cb: (e: TriggerEvent) => void): Observer<TriggerEvent>;
    remove(o: Observer<TriggerEvent>): boolean;
  };
}

export class TriggerVolume {
  /** Cars currently overlapping the volume (maintained from Havok enter/exit events). */
  readonly inside = new Set<Car>();
  private readonly body: PhysicsBody;
  private readonly shape: PhysicsShapeBox;
  private readonly plugin: TriggerPlugin;
  private readonly observer: Observer<TriggerEvent>;

  /** `node` positions/rotates the volume; `centre`/`size` are in the node's local space. */
  constructor(
    ctx: GameContext,
    node: TransformNode,
    centre: Vector3,
    size: Vector3,
    private readonly onEnter: (car: Car) => void,
  ) {
    const scene = ctx.scene;
    if (!node.rotationQuaternion) node.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), node.rotation.y);
    this.body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, scene);
    this.shape = new PhysicsShapeBox(centre, Quaternion.Identity(), size, scene);
    this.shape.isTrigger = true;
    this.shape.filterMembershipMask = CollisionGroup.TRIGGER;
    this.shape.filterCollideMask = CollisionGroup.CAR;
    this.body.shape = this.shape;
    this.plugin = scene.getPhysicsEngine()!.getPhysicsPlugin() as unknown as TriggerPlugin;
    this.observer = this.plugin.onTriggerCollisionObservable.add((e) => {
      if (ctx.predicting) return; // a predicting client decides overlaps from poses (BoostPad.predictOverlap): Havok's events follow its own memory
      let other: PhysicsBody;
      if (e.collider === this.body) other = e.collidedAgainst;
      else if (e.collidedAgainst === this.body) other = e.collider;
      else return;
      const car = ctx.carFromBody(other);
      if (!car) return;
      if (e.type === "TRIGGER_ENTERED") {
        this.inside.add(car);
        this.onEnter(car);
      } else if (e.type === "TRIGGER_EXITED") {
        this.inside.delete(car);
      }
    });
  }

  dispose(): void {
    this.plugin.onTriggerCollisionObservable.remove(this.observer);
    this.inside.clear();
    this.shape.dispose();
    this.body.dispose();
  }
}
