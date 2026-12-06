// City: the gameplay data of a city map (docs/PLAN-v3-maps.md, WP4), built from MapDefinition.city. Pure and
// deterministic like Obstacles/Placement: no Babylon objects, no DOM, no Math.random, identical headless and in the
// browser. Track turns the buildings into SolidObstacles (kind "building", box colliders); the browser-only city
// renderer (src/scenery/CityRender.ts) draws buildings, blockades, side-street stubs and props from this layout.
//
// Street grid convention: grid.angle rotates about +Y like Babylon's rotation.y. Local axes in world (x, z):
//   U = (cos a, -sin a)   V = (sin a, cos a)   (V is the heading `a` direction; heading 0 = +Z)
//   world = origin + u * U + v * V. Grid lines (streets) run along u = k * cell and v = k * cell.
import type { CitySpec, MapDefinition, WorldRect } from "../maps/types";
import type { BoundaryContour } from "./Boundary";

export type BuildingStyle = CitySpec["districts"][number]["style"];

/** One building: a box on a lot. Its collider is the SolidObstacle { kind: "building", radius: halfWidth,
 *  halfAlong: halfDepth, heading, height }. */
export interface CityBuilding {
  /** Footprint centre and ground height at the base, metres. */
  x: number;
  y: number;
  z: number;
  /** Half-extent across `heading` (SolidObstacle.radius). */
  halfWidth: number;
  /** Half-extent along `heading` (SolidObstacle.halfAlong). */
  halfDepth: number;
  /** Radians, 0 = +Z (the grid angle or the grid angle + PI/2). */
  heading: number;
  /** Roof height above `y`, metres. */
  height: number;
  style: BuildingStyle;
  /** Per-building variation seed (facade tint, window pattern, roof details), uint32. */
  seed: number;
}

export type BlockadeKind = "jersey" | "fence" | "truck" | "railing";

/** A visible barricade run on the boundary contour where nothing else shows the invisible wall (a side street
 *  mouth, a park edge, a gap between lots). Visual only: the boundary wall is the collider. */
export interface CityBlockade {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Ground height at the run's midpoint. */
  y: number;
  /** "jersey" / "fence" / "truck" across side streets, "railing" along park edges and lot gaps. */
  kind: BlockadeKind;
  seed: number;
}

/** A side street drawn as asphalt: a flat rectangle on the ground from the route's road edge to about 30 m beyond
 *  the blockade. Visual only (the terrain under it is paved anyway). */
export interface CityStreetStub {
  /** Rectangle centre and ground height. */
  x: number;
  y: number;
  z: number;
  /** Radians, the street's axis (0 = +Z). */
  heading: number;
  /** Half the paved width across the street, metres. */
  halfWidth: number;
  /** Half the length along `heading`, metres. */
  halfLength: number;
}

export type CityPropKind = "lamp" | "trafficLight" | "bollard" | "bench" | "treePit" | "parkTree";

/** Decorative street furniture (no collider). */
export interface CityProp {
  kind: CityPropKind;
  x: number;
  /** Ground height at the base. */
  y: number;
  z: number;
  /** Radians: for lamps and traffic lights, the direction the arm / head faces (toward the road). */
  heading: number;
  seed: number;
}

/** Streetlight geometry shared by the renderer and the night light map (WP6b): the lamp head sits LAMP_HEIGHT above
 *  the base, LAMP_REACH out along the prop's heading. */
export const LAMP_HEIGHT = 7.5;
export const LAMP_REACH = 1.6;

export interface CityLayout {
  buildings: CityBuilding[];
  blockades: CityBlockade[];
  streets: CityStreetStub[];
  props: CityProp[];
  /** CitySpec.open rects of kind "park": grass, not paved (RoadSurface holes, park ground in the renderer). */
  parks: WorldRect[];
  /** CitySpec.open rects of kind "plaza": paved, no buildings. */
  plazas: WorldRect[];
}

/** What the layout needs from the track (all pure queries). */
export interface CityQueries {
  /** Horizontal distance to the nearest road edge; negative on the road (Track.distanceToRoad). */
  distanceToRoad(x: number, z: number): number;
  /** Terrain height (Terrain.terrainHeight). */
  groundHeight(x: number, z: number): number;
  /** The boundary contours (Track.boundary) and their distance from the road edge (BoundarySpec.distance). */
  boundary: readonly BoundaryContour[];
  boundaryDistance: number;
}

/** The city layout of `map` (empty lists when the map has no city). Deterministic: same map, same layout. */
export function buildCityLayout(map: MapDefinition, q: CityQueries): CityLayout {
  void q;
  const city = map.city;
  return {
    buildings: [],
    blockades: [],
    streets: [],
    props: [],
    parks: (city?.open ?? []).filter((o) => o.kind === "park").map((o) => o.rect),
    plazas: (city?.open ?? []).filter((o) => o.kind === "plaza").map((o) => o.rect),
  };
}
