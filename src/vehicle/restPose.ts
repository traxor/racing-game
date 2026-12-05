// Rest pose of a car: ride height on flat ground and the wheel anchors, as pure functions of the spec. Shared by
// Car (physics body + visuals) and the showroom builder (visuals only), so both use exactly the same arithmetic.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { suspensionFullLength } from "./CarClass";
import type { CarSpec } from "./CarClass";

/** Root height at which the suspension is at its static compression on flat ground. */
export function restHeightOf(spec: CarSpec): number {
  const c = spec;
  const anchorY = c.anchorY;
  const staticCompression = (c.mass * Math.abs(TUNING.sim.gravity)) / 4 / c.springStiffness;
  const len = suspensionFullLength(spec) - staticCompression;
  return -anchorY + len + c.wheelRadius;
}

/** Wheel i (0 = front left, 1 = front right, 2 = rear left, 3 = rear right) at full droop, in chassis space. */
export function wheelAnchorOf(spec: CarSpec, i: number): Vector3 {
  const c = spec;
  const anchorY = c.anchorY;
  return new Vector3(
    i % 2 === 0 ? -c.trackHalf : c.trackHalf,
    anchorY - suspensionFullLength(spec),
    i < 2 ? c.wheelBaseHalf : -c.wheelBaseHalf,
  );
}

/** Wheel pivot position (chassis space) when the car rests on flat ground: the wheel centre is `wheelRadius` above the road. */
export function wheelRestPivotOf(spec: CarSpec, i: number): Vector3 {
  const c = spec;
  const staticCompression = (c.mass * Math.abs(TUNING.sim.gravity)) / 4 / c.springStiffness;
  const a = wheelAnchorOf(spec, i);
  // Car.updateVisuals: pivot.y = anchorY - (full length - static compression)
  return new Vector3(a.x, c.anchorY - (suspensionFullLength(spec) - staticCompression), a.z);
}
