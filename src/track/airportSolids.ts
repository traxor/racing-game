// Airport solids (MapDefinition.airport): the collider boxes of the buildings, parked airliners and container yards, in world
// space. Pure and deterministic (no Babylon, no DOM): Track appends them to `obstacles` as buildings, so the AI hazards, the
// Grapple's anchor search and the cover rays see them; the browser renderer (src/scenery/AirportRender.ts) draws the meshes
// that these boxes approximate.
import type { AirportSpec } from "../maps/types";
import type { SolidObstacle } from "./TrackLayout";

/** Dimensions of the original airliner (a twin-aisle, 66 m long, 62 m span). Shared by the renderer, the solids and the events. */
export const AIRLINER = {
  length: 66,
  fuselageRadius: 3.3,
  /** Wing span and the along offset (behind the centre, metres) and half chord of the wing box. */
  span: 62,
  wingBack: 4,
  wingHalfChord: 7,
  /** Underside of the wing and the top of the wing box (collider), metres above the ground. */
  wingBottom: 1.6,
  wingTop: 3.8,
  fuselageHeight: 8.4,
  tailHeight: 19.5,
} as const;

/** Container grid pitch: a 20 ft box is 6.1 x 2.44 m; blocks are laid out on this. */
export const CONTAINER = { length: 6.2, width: 2.6, height: 2.6 } as const;

export function airportSolids(spec: AirportSpec, groundY = 0): SolidObstacle[] {
  const out: SolidObstacle[] = [];
  const box = (x: number, z: number, heading: number, halfWidth: number, halfAlong: number, height: number): void => {
    out.push({ kind: "building", x, y: groundY, z, radius: halfWidth, halfAlong, heading, height });
  };
  for (const b of spec.buildings) box(b.x, b.z, b.heading, b.halfWidth, b.halfDepth, b.height);
  for (const a of spec.aircraft) {
    const s = a.scale ?? 1;
    const fx = Math.sin(a.heading);
    const fz = Math.cos(a.heading);
    box(a.x, a.z, a.heading, AIRLINER.fuselageRadius * s, (AIRLINER.length / 2) * s, AIRLINER.fuselageHeight * s);
    const back = AIRLINER.wingBack * s;
    box(
      a.x - fx * back,
      a.z - fz * back,
      a.heading,
      (AIRLINER.span / 2) * s,
      AIRLINER.wingHalfChord * s,
      AIRLINER.wingTop * s,
    );
    // the tail fin stands over the last 8 m
    const tail = (AIRLINER.length / 2 - 5) * s;
    box(a.x - fx * tail, a.z - fz * tail, a.heading, 0.8 * s, 4.5 * s, AIRLINER.tailHeight * s);
  }
  for (const c of spec.containers) {
    // heading: the long (6.2 m) side of a container runs along it; `cols` along the heading, `rows` across
    box(
      c.x,
      c.z,
      c.heading,
      (c.rows * CONTAINER.width) / 2,
      (c.cols * CONTAINER.length) / 2,
      c.tiers * CONTAINER.height,
    );
  }
  return out;
}
