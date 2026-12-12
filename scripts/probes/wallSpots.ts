// Candidate drive-into-facade spots for the wall scenarios (src/debug/scenarios.ts "walls ..."): for each (x, z) the wall
// piece with a building slide nearest to it, its facade point, outward heading and the free run roadward of it.
//   node scripts/run-ts.mjs scripts/probes/wallSpots.ts <mapId> x,z x,z ...
import "../../src/babylonSideEffects";
import { runSync } from "../../src/core/slicing";
import { getMap } from "../../src/maps";
import { orientedBoxDistance } from "../../src/track/City";
import { placeWall } from "../../src/track/boundaryWall";
import { prepareTrack } from "../../src/track/Track";

export default async function ({ args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0]!)!;
  const prep = runSync(prepareTrack(map));
  const bs = prep.city!.buildings;
  const pieces = placeWall(prep.boundary, {
    thickness: 1.6,
    piece: 8,
    minPiece: 1,
    outward: prep.blocked,
    buildings: bs,
    blockades: prep.city!.blockades,
  }).filter((p) => !p.connector && p.length > 3 && p.offset > 1);
  const ranked = pieces
    .filter((p) => p.length >= 6 && p.offset > 1.8)
    .map((p) => {
      const fx = p.cx - p.nx * 0.8;
      const fz = p.cz - p.nz * 0.8;
      const clear = (t: number): boolean =>
        bs.every((b) => orientedBoxDistance(fx - p.nx * t, fz - p.nz * t, b.x, b.z, b.halfWidth, b.halfDepth, b.heading) > 1.5);
      let free = 3;
      while (free < 40 && clear(free + 1)) free++;
      return { p, fx, fz, free, road: prep.blocked(fx - p.nx * 14, fz - p.nz * 14) };
    })
    .filter((c) => c.free >= 16 && c.road < 0)
    .sort((a, b) => b.p.offset - a.p.offset);
  for (const c of ranked.slice(0, Number(args[1] ?? 3)))
    console.log(
      `{ face: [${c.fx.toFixed(2)}, ${c.fz.toFixed(2)}], heading: ${Math.atan2(c.p.nx, c.p.nz).toFixed(3)}, slide: ${(c.p.offset - 0.8).toFixed(2)}, free ${c.free} }`,
    );
}
