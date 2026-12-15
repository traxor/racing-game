// containerMesh: pure geometry (no Babylon, no DOM) of the stacked containers of the Container Port map. Every container is a box of
// five faces (no underside) with UVs for the corrugation normal map (the ribs run up the sides and the ends, and along the
// roof) and a vertex colour from its block's palette; the containers of a chunk are merged into one mesh.
import { CONTAINER_PITCH, CONTAINER_SIZE, containerColor } from "../track/containerYard";
import type { ContainerBay } from "../track/containerYard";

/** One corrugation period, metres (the rib spacing of a real container's side panel is ~0.25 m). */
export const RIB_PERIOD = 0.4;

export interface ContainerMeshData {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  indices: number[];
  containers: number;
}

export const emptyMeshData = (): ContainerMeshData => ({
  positions: [],
  normals: [],
  uvs: [],
  colors: [],
  indices: [],
  containers: 0,
});

const lin = (v: number): number => Math.pow(v, 2.2);

/** Appends one container (centre cx / cz, base y, heading, colour) to `out`. Heading 0 = +Z (the long axis). */
export function addContainer(
  out: ContainerMeshData,
  cx: number,
  cz: number,
  y: number,
  heading: number,
  color: [number, number, number],
  doorEnd: 1 | -1,
): void {
  const hw = CONTAINER_SIZE.width / 2;
  const hl = CONTAINER_SIZE.length / 2;
  const H = CONTAINER_SIZE.height;
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  const ux = c;
  const uz = -s;
  const vx = s;
  const vz = c;
  const P = (su: number, sv: number, yy: number): [number, number, number] => [
    cx + ux * hw * su + vx * hl * sv,
    yy,
    cz + uz * hw * su + vz * hl * sv,
  ];
  const col = [lin(color[0]), lin(color[1]), lin(color[2])];
  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    cc: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
    uv: [number, number][],
    shade: number,
  ): void => {
    const base = out.positions.length / 3;
    [a, b, cc, d].forEach((p, i) => {
      out.positions.push(p[0], p[1], p[2]);
      out.normals.push(n[0], n[1], n[2]);
      out.uvs.push(uv[i]![0], uv[i]![1]);
      out.colors.push(col[0]! * shade, col[1]! * shade, col[2]! * shade, 1);
    });
    // wound so the front face looks along n (Babylon: (p1 - p2) x (p3 - p2) is the front normal)
    const ux1 = a[0] - b[0];
    const uy1 = a[1] - b[1];
    const uz1 = a[2] - b[2];
    const wx = cc[0] - b[0];
    const wy = cc[1] - b[1];
    const wz = cc[2] - b[2];
    const gx = uy1 * wz - uz1 * wy;
    const gy = uz1 * wx - ux1 * wz;
    const gz = ux1 * wy - uy1 * wx;
    if (gx * n[0] + gy * n[1] + gz * n[2] >= 0) out.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else out.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };
  const y0 = y;
  const y1 = y + H;
  const ribsLong = (2 * hl) / RIB_PERIOD;
  const ribsEnd = (2 * hw) / RIB_PERIOD;
  // long sides (+U, -U): ribs vary along the length (u coordinate), v up the height
  quad(
    P(1, -1, y0),
    P(1, -1, y1),
    P(1, 1, y1),
    P(1, 1, y0),
    [ux, 0, uz],
    [
      [0, 0],
      [0, 1],
      [ribsLong, 1],
      [ribsLong, 0],
    ],
    1,
  );
  quad(
    P(-1, 1, y0),
    P(-1, 1, y1),
    P(-1, -1, y1),
    P(-1, -1, y0),
    [-ux, 0, -uz],
    [
      [0, 0],
      [0, 1],
      [ribsLong, 1],
      [ribsLong, 0],
    ],
    1,
  );
  // ends: the door end is a shade darker
  quad(
    P(-1, 1, y0),
    P(-1, 1, y1),
    P(1, 1, y1),
    P(1, 1, y0),
    [vx, 0, vz],
    [
      [0, 0],
      [0, 1],
      [ribsEnd, 1],
      [ribsEnd, 0],
    ],
    doorEnd > 0 ? 0.82 : 0.94,
  );
  quad(
    P(1, -1, y0),
    P(1, -1, y1),
    P(-1, -1, y1),
    P(-1, -1, y0),
    [-vx, 0, -vz],
    [
      [0, 0],
      [0, 1],
      [ribsEnd, 1],
      [ribsEnd, 0],
    ],
    doorEnd < 0 ? 0.82 : 0.94,
  );
  // roof: ribs run along the length, so u follows the width
  quad(
    P(-1, -1, y1),
    P(-1, 1, y1),
    P(1, 1, y1),
    P(1, -1, y1),
    [0, 1, 0],
    [
      [0, 0],
      [0, ribsLong],
      [ribsEnd, ribsLong],
      [ribsEnd, 0],
    ],
    1.08,
  );
  out.containers++;
}

/** Appends every container of a bay to `out`. */
export function addBay(out: ContainerMeshData, b: ContainerBay): void {
  const cs = Math.cos(b.heading);
  const sn = Math.sin(b.heading);
  for (let i = 0; i < b.n; i++) {
    // container i of the bay: across offset from the bay's centre
    const u = (i - (b.n - 1) / 2) * CONTAINER_PITCH.across;
    const cx = b.x + u * cs;
    const cz = b.z - u * sn;
    for (let k = 0; k < b.levels; k++) {
      const col = containerColor(b.palette, (b.seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0, k);
      const door = ((b.seed >>> (i + 3)) & 1 ? 1 : -1) as 1 | -1;
      addContainer(out, cx, cz, b.y + k * CONTAINER_SIZE.height, b.heading, col, door);
    }
  }
}

/** Containers merged per chunk (square cells of `chunk` metres), key "cx,cz". */
export function containerChunks(bays: readonly ContainerBay[], chunk: number): Map<string, ContainerMeshData> {
  const out = new Map<string, ContainerMeshData>();
  for (const b of bays) {
    const key = `${Math.floor(b.x / chunk)},${Math.floor(b.z / chunk)}`;
    let d = out.get(key);
    if (!d) {
      d = emptyMeshData();
      out.set(key, d);
    }
    addBay(d, b);
  }
  return out;
}

/** The corrugation normal map: `size` texels across one rib period, `rows` high, RGBA (tangent space, +Z out). */
export function ribNormalMap(size = 16, rows = 4, strength = 0.9): Uint8Array {
  const data = new Uint8Array(size * rows * 4);
  for (let x = 0; x < size; x++) {
    // trapezoid-ish rib profile h(u) = sin(2 pi u): slope = 2 pi cos(2 pi u)
    const u = (x + 0.5) / size;
    const slope = Math.cos(2 * Math.PI * u) * strength;
    const len = Math.hypot(slope, 1);
    const nx = -slope / len;
    const nz = 1 / len;
    for (let y = 0; y < rows; y++) {
      const o = (y * size + x) * 4;
      data[o] = Math.round((nx * 0.5 + 0.5) * 255);
      data[o + 1] = 128;
      data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  return data;
}
