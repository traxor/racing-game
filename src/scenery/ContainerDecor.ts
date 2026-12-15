// ContainerDecor: pure geometry (no Babylon, no DOM) of the harbour decor of the Container Port map: quay gantry cranes, the
// gantry that spans a canyon, ships with a deck load of containers, and straddle carriers. Flat-shaded, vertex-coloured
// triangle soups drawn with one PBR material (src/scenery/ContainerYard.ts). Heading convention as everywhere: 0 = +Z, local V
// along the heading, U to its right (cos, -sin).
import { containerColor, CONTAINER_PITCH, CONTAINER_SIZE } from "../track/containerYard";
import { Soup } from "./CityGeometry";
import type { V3 } from "./CityGeometry";
import { makeRng } from "./MeshData";

const lin = (c: V3): V3 => [Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2)];
const STEEL = lin([0.66, 0.69, 0.72]);
const STEEL_DARK = lin([0.34, 0.36, 0.4]);
const SAFETY = lin([0.86, 0.58, 0.1]);
const RED = lin([0.62, 0.12, 0.08]);
const BLACK = lin([0.07, 0.07, 0.08]);
const WHITE = lin([0.82, 0.83, 0.82]);
const GLASS = lin([0.12, 0.16, 0.2]);

/** Places boxes by (u, v) offsets from an origin at a heading. */
interface Placer {
  box(u: number, v: number, y0: number, y1: number, hu: number, hv: number, color: V3, top?: boolean): void;
}
function placer(soup: Soup, x: number, z: number, heading: number): Placer {
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  return {
    box(u, v, y0, y1, hu, hv, color, top = true) {
      soup.box(x + c * u + s * v, z - s * u + c * v, y0, y1, hu, hv, heading, color, top);
    },
  };
}

/** Quay gantry crane ("ship to shore"): a portal over the quay edge with a long boom over the ship and a back reach. The boom
 *  points along `heading` (over the ship); `y` is the quay level. */
export function buildQuayCrane(soup: Soup, x: number, z: number, y: number, heading: number): void {
  const p = placer(soup, x, z, heading);
  const GAUGE = 8; // half the distance between the legs along the quay
  const DEPTH = 8; // half the distance between the landside and waterside legs
  const H = 26;
  // legs and the sills they run on
  for (const du of [-GAUGE, GAUGE]) {
    for (const dv of [-DEPTH, DEPTH]) {
      p.box(du, dv, y, y + H, 0.9, 0.9, STEEL);
      p.box(du, dv, y, y + 1.2, 1.3, 1.3, STEEL_DARK); // bogie
    }
    p.box(du, 0, y + 0.1, y + 0.7, 0.6, DEPTH + 1.6, STEEL_DARK); // rail beam
    // sway bracing between the two legs of a side
    p.box(du, 0, y + 14, y + 15, 0.5, DEPTH, STEEL);
    p.box(du, 0, y + H - 1, y + H + 0.4, 0.8, DEPTH + 0.9, STEEL);
  }
  // portal cross beams
  for (const dv of [-DEPTH, DEPTH]) p.box(0, dv, y + H - 1.4, y + H + 0.4, GAUGE + 0.9, 0.9, STEEL);
  // the boom: two girders from the back reach to the tip, with cross ties and a stay mast
  const back = -30;
  const tip = 56;
  for (const du of [-1.6, 1.6]) p.box(du, (back + tip) / 2, y + H + 0.4, y + H + 2.6, 0.55, (tip - back) / 2, RED);
  for (let v = back; v <= tip; v += 8) p.box(0, v, y + H + 0.4, y + H + 1.2, 1.7, 0.35, STEEL);
  // trolley with hoist, cab and spreader
  p.box(0, 34, y + H - 1.8, y + H + 0.4, 2.4, 2.8, SAFETY);
  p.box(-3.4, 34, y + H - 4.2, y + H - 1.4, 1.1, 1.4, WHITE); // operator cab
  p.box(0, 34, y + 8, y + 10.2, 2.9, 6.2, STEEL_DARK); // spreader
  p.box(-1.8, 34, y + 10.2, y + H - 1.8, 0.1, 0.1, BLACK, false);
  p.box(1.8, 34, y + 10.2, y + H - 1.8, 0.1, 0.1, BLACK, false);
  // machinery house on the back reach and a counterweight
  p.box(0, -18, y + H + 2.6, y + H + 6.4, 3.4, 6.5, STEEL);
  p.box(0, -26, y + H + 0.4, y + H + 3.6, 2.6, 2.6, STEEL_DARK);
  // stay mast above the portal
  p.box(0, 0, y + H + 0.4, y + H + 12, 0.45, 0.45, STEEL);
  p.box(0, 14, y + H + 6.2, y + H + 6.9, 0.18, 14.5, STEEL_DARK, false);
  p.box(0, -14, y + H + 6.2, y + H + 6.9, 0.18, 14.5, STEEL_DARK, false);
}

/** The gantry that straddles a canyon (the crane of the crane lanes): two legs, a beam over the road, a trolley with a hanging
 *  spreader. `heading` is the road direction at the drop point; the legs stand `halfSpan` metres either side of it. */
export function buildCanyonGantry(
  soup: Soup,
  x: number,
  z: number,
  y: number,
  heading: number,
  halfSpan: number,
): void {
  const p = placer(soup, x, z, heading);
  const H = 21;
  for (const du of [-halfSpan, halfSpan]) {
    p.box(du, 0, y, y + H, 0.7, 1.0, SAFETY);
    p.box(du, 0, y, y + 1.0, 1.1, 2.6, STEEL_DARK); // end truck
    p.box(du, 0, y + 9, y + 9.6, 0.5, 1.0, STEEL);
  }
  p.box(0, 0, y + H, y + H + 2.3, halfSpan + 1.2, 1.3, SAFETY); // beam
  p.box(0, 0, y + H + 2.3, y + H + 2.7, halfSpan + 1.2, 1.6, STEEL_DARK, false);
  p.box(0, 0, y + H - 0.9, y + H, 2.2, 1.5, STEEL_DARK); // trolley
  p.box(-halfSpan - 2.4, 0, y + H - 0.2, y + H + 2.2, 1.0, 1.0, WHITE); // cab on the left leg
  p.box(0, 0, y + 14, y + 15.2, 2.8, 1.1, STEEL_DARK); // spreader, at rest above the road
  p.box(-1.5, 0, y + 15.2, y + H - 0.9, 0.08, 0.08, BLACK, false);
  p.box(1.5, 0, y + 15.2, y + H - 0.9, 0.08, 0.08, BLACK, false);
}

/** A straddle carrier: four legs, a top frame and a cab; the container is carried between the legs. */
export function buildStraddleCarrier(
  soup: Soup,
  x: number,
  z: number,
  y: number,
  heading: number,
  load: V3 | null,
): void {
  const p = placer(soup, x, z, heading);
  const hw = 2.0;
  const hl = 3.4;
  for (const du of [-hw, hw])
    for (const dv of [-hl, hl]) {
      p.box(du, dv, y + 0.9, y + 7.2, 0.35, 0.45, SAFETY);
      p.box(du, dv, y, y + 1.4, 0.45, 0.8, BLACK); // wheel
    }
  p.box(0, 0, y + 7.2, y + 8.3, hw + 0.7, hl + 0.8, SAFETY);
  p.box(-hw - 0.4, hl, y + 8.3, y + 10.2, 0.9, 1.0, WHITE); // cab
  p.box(-hw - 0.4, hl + 1.02, y + 8.9, y + 9.8, 0.7, 0.04, GLASS, false);
  if (load)
    p.box(
      0,
      0,
      y + 2.0,
      y + 2.0 + CONTAINER_SIZE.height,
      CONTAINER_SIZE.width / 2,
      CONTAINER_SIZE.length / 2 - 3,
      load,
    );
}

/** A ship moored along the quay: a dark hull with a bow taper, a deck load of containers (bays of four across) and a white
 *  superstructure at the stern. `heading` is the bow direction; `y` the water level. */
export function buildShip(
  soup: Soup,
  x: number,
  z: number,
  y: number,
  heading: number,
  length: number,
  beam: number,
  hull: V3,
  seed: number,
): void {
  const rng = makeRng(seed);
  const p = placer(soup, x, z, heading);
  const hullC = lin(hull);
  const waterline = lin([0.05, 0.06, 0.07]);
  const lo = -length / 2;
  const bowStart = length * 0.22;
  const hw = beam / 2;
  // the parallel body from the stern to the bow's start, then four narrowing steps
  p.box(0, (lo + bowStart) / 2, y - 3, y + 1, hw, (bowStart - lo) / 2, waterline);
  p.box(0, (lo + bowStart) / 2, y + 1, y + 9, hw, (bowStart - lo) / 2, hullC);
  const step = (length / 2 - bowStart) / 4;
  const frac = [0.88, 0.68, 0.44, 0.2];
  for (let i = 0; i < 4; i++) {
    const v = bowStart + step * (i + 0.5);
    p.box(0, v, y - 3, y + 1, hw * frac[i]!, step / 2, waterline);
    p.box(0, v, y + 1, y + 9.8, hw * frac[i]!, step / 2, hullC);
  }
  // the deck: the main deck line, bulwark rails and hatch covers
  p.box(0, (lo + bowStart) / 2, y + 9, y + 9.5, hw - 0.4, (bowStart - lo) / 2 - 0.4, lin([0.3, 0.3, 0.32]));
  // the superstructure at the stern: a deckhouse with a window band and a funnel
  const shV = lo + 12;
  p.box(0, shV, y + 9.5, y + 28, hw * 0.78, 9, WHITE);
  p.box(0, shV + 9.02, y + 22, y + 25, hw * 0.74, 0.05, GLASS, false);
  p.box(0, shV, y + 22, y + 25, hw * 0.78 + 0.02, 9.02, GLASS, false);
  p.box(0, shV - 1, y + 28, y + 34, 2.8, 3.2, RED);
  // containers on deck: rows of bays across the beam, between the deckhouse and the bow
  const colors = ["red", "blue", "green", "orange", "grey", "teal"] as const;
  const v0 = shV + 11;
  const v1 = length / 2 - length * 0.09;
  let row = 0;
  for (let v = v0 + 6.2; v + 6.2 < v1; v += CONTAINER_PITCH.along) {
    const taper = v > bowStart ? Math.max(0.2, 1 - (v - bowStart) / (length / 2 - bowStart)) : 1;
    const across = hw * 0.92 * Math.min(1, taper + 0.1);
    const bays = Math.max(1, Math.floor((across * 2) / (CONTAINER_PITCH.across * 4)));
    const levelsMax = 2 + Math.floor(rng() * 3);
    for (let b = 0; b < bays; b++) {
      const u = (b - (bays - 1) / 2) * CONTAINER_PITCH.across * 4;
      const levels = Math.max(1, levelsMax - (rng() < 0.3 ? 1 : 0));
      for (let k = 0; k < levels; k++) {
        const c = lin(containerColor(colors[(row + b) % colors.length]!, Math.floor(rng() * 4294967296), k));
        const y0 = y + 9.5 + k * CONTAINER_SIZE.height;
        p.box(u, v, y0, y0 + CONTAINER_SIZE.height, CONTAINER_PITCH.across * 2 - 0.05, CONTAINER_SIZE.length / 2, c);
      }
    }
    row++;
  }
}
