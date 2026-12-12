// unit: snapBuildingFaces (src/track/buildingSnap.ts): touching boxes with a stepped road-facing plane become flush.
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../core/Physics";
import { getMap } from "../maps";
import { snapBuildingFaces } from "../track/buildingSnap";
import type { SnapBox } from "../track/buildingSnap";
import { Track } from "../track/Track";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** A straight road along +Z at x = 0 (half width 5); the boxes below stand on its +X side. */
const roadDist = (x: number, _z: number): number => Math.abs(x) - 5;
const box = (x: number, z: number, hw: number, hd: number, heading = 0): SnapBox => ({
  x,
  z,
  halfWidth: hw,
  halfDepth: hd,
  heading,
});
const roadFace = (b: SnapBox): number => b.x - b.halfWidth; // heading 0
const farFace = (b: SnapBox): number => b.x + b.halfWidth;

function snapChecks(r: UnitRecorder): void {
  // B's road face is 0.1 m nearer the road than A's: B moves back, its far face stays
  {
    const a = box(20, 0, 10, 10);
    const b = box(19.9, 20, 10, 10);
    const farB = farFace(b);
    const st = snapBuildingFaces([a, b], roadDist);
    r.eq("snap: a 0.1 m step snaps one pair", st.pairs, 1);
    r.near("snap: the largest move is the step", st.maxMove, 0.1, 1e-9);
    r.near("snap: the protruding face lands on the other plane", roadFace(b), roadFace(a), 1e-9);
    r.near("snap: the far face of the mover stays", farFace(b), farB, 1e-9);
    r.near("snap: the box that was set back does not move", a.x, 20, 1e-12);
    r.eq("snap: a second pass finds nothing", snapBuildingFaces([a, b], roadDist).pairs, 0);
  }
  // the first box protrudes: it is the one that moves, whatever the order
  {
    const a = box(19.8, 0, 10, 10);
    const b = box(20, 20, 10, 10);
    snapBuildingFaces([a, b], roadDist);
    r.near("snap: order does not matter (A protrudes)", roadFace(a), roadFace(b), 1e-9);
    r.near("snap: ... and B stays", b.x, 20, 1e-12);
  }
  // an overlap of a few cm is still a seam
  {
    const a = box(20, 0, 10, 10);
    const b = box(19.9, 19.98, 10, 10);
    r.eq("snap: slightly overlapping boxes snap", snapBuildingFaces([a, b], roadDist).pairs, 1);
  }
  // left alone: a big step, a gap, another heading, the face away from the road, a flush pair
  const untouched = (name: string, a: SnapBox, b: SnapBox): void => {
    const before = JSON.stringify([a, b]);
    const st = snapBuildingFaces([a, b], roadDist);
    r.ok(`snap: ${name} is left alone`, st.pairs === 0 && JSON.stringify([a, b]) === before);
  };
  untouched("a 0.4 m step", box(20, 0, 10, 10), box(19.6, 20, 10, 10));
  untouched("boxes 1 m apart", box(20, 0, 10, 10), box(19.9, 21, 10, 10));
  untouched("a 4 degree heading difference", box(20, 0, 10, 10), box(19.9, 20, 10, 10, (4 * Math.PI) / 180));
  untouched("an exactly flush pair", box(20, 0, 10, 10), box(20, 20, 10, 10));
  // the far faces step (not road-facing): only the road side may be snapped
  untouched("the faces away from the road", box(20, 0, 10, 10), box(20.1, 20, 9.8, 10));
  // never below the minimum size
  untouched("a box that would get too small", box(20, 0, 1.55, 10), box(19.9, 20, 1.55, 10));
  // a box whose across / along roles are swapped (heading + 90 degrees) snaps too
  {
    const a = box(20, 0, 10, 10);
    const b = box(19.9, 20, 10, 10, Math.PI / 2);
    r.eq("snap: a quarter-turned box with the same plane snaps", snapBuildingFaces([a, b], roadDist).pairs, 1);
  }
  // a slightly rotated neighbour is made flush at the seam
  {
    const a = box(20, 0, 10, 10);
    const b = box(20.05, 20, 10, 10, Math.PI / 180);
    snapBuildingFaces([a, b], roadDist);
    // B's road face line (across normal (c, -s), offset -hw) at the seam z = 10, against A's plane x = 10
    const c = Math.cos(b.heading);
    const s = Math.sin(b.heading);
    const x = b.x + ((10 - b.z) * s - b.halfWidth) / c;
    r.range("snap: a 1 degree rotated neighbour meets the plane at the seam", Math.abs(x - 10), 0, 0.005);
  }
}

async function stockholmChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const map = getMap("stockholm")!;
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, map, { lite: true });
    const city = track.city!;
    const snap = city.footprintStats?.snap;
    r.ok("stockholm: some pairs were snapped", (snap?.pairs ?? 0) > 0);
    r.range("stockholm: no snap moves a face by more than 0.25 m", snap?.maxMove ?? 0, 0, 0.25 + 1e-9);
    const copy = city.buildings.map((b) => ({ ...b }));
    r.eq(
      "stockholm: the layout is already snapped (a second pass moves nothing)",
      snapBuildingFaces(copy, (x, z) => track.distanceToRoad(x, z)).pairs,
      0,
    );
  } finally {
    scene.dispose();
  }
}

export function buildingSnapSuites(): UnitSuite[] {
  return [
    { name: "unit: touching building boxes are made flush", run: snapChecks },
    { name: "unit: stockholm building rows are snapped", run: stockholmChecks },
  ];
}
