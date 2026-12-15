// Container Port design aid: builds the track headless, prints counts and writes a top-down PNG of the road, the container
// bays and the lane closures.   node scripts/run-ts.mjs scripts/probes/cpMap.ts [out.png] [mapId]
import "../../src/babylonSideEffects";
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";
import { containerColor } from "../../src/track/containerYard";

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function png(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const out = args[0] ?? "/private/tmp/claude-501/s/921458984056/scratchpad/cp.png";
  const map = getMap(args[1] ?? "container-port")!;
  const engine = new NullEngine();
  const scene = new Scene(engine);
  await initPhysics(scene, wasmBinary);
  const t0 = performance.now();
  const track = new Track(scene, map, { lite: true });
  console.log(`built in ${(performance.now() - t0).toFixed(0)} ms: length ${track.length.toFixed(1)} m, waypoints ${track.waypoints.length}`);
  const bays = track.city?.containers ?? [];
  let cont = 0;
  for (const b of bays) cont += b.n * b.levels;
  console.log(`bays ${bays.length}, containers ${cont}, obstacles ${track.obstacles.length}, props ${track.city?.props.length}, blockades ${track.city?.blockades.length}`);
  const S = Number(process.env.S ?? 2);
  const CX = Number(process.env.CX ?? 0);
  const CZ = Number(process.env.CZ ?? 0);
  const half = process.env.CR ? Number(process.env.CR) : map.terrain.size / 2;
  const W = Math.round(half * 2 * S);
  const img = new Uint8Array(W * W * 3).fill(120);
  const set = (x: number, z: number, c: [number, number, number]): void => {
    const px = Math.round((x - CX + half) * S);
    const py = Math.round((half - (z - CZ)) * S);
    if (px < 0 || py < 0 || px >= W || py >= W) return;
    const o = (py * W + px) * 3;
    img[o] = c[0];
    img[o + 1] = c[1];
    img[o + 2] = c[2];
  };
  // ground check: water
  for (let py = 0; py < W; py++)
    for (let px = 0; px < W; px++) {
      const x = px / S - half + CX;
      const z = half - py / S + CZ;
      if (track.terrain.terrainHeight(x, z) < (map.terrain.waterLevel ?? -99)) set(x, z, [40, 80, 120]);
    }
  // road
  for (let i = 0; i < track.waypoints.length; i++) {
    const w = track.waypoints[i]!;
    const hw = track.halfWidthAt(i);
    for (let a = -hw; a <= hw; a += 0.4) for (let q = 0; q < 5; q += 0.4) {
      const n = track.waypoints[(i + 1) % track.waypoints.length]!;
      const l = Math.hypot(n.x - w.x, n.z - w.z) || 1;
      const nx = (n.z - w.z) / l;
      const nz = -(n.x - w.x) / l;
      set(w.x + nx * a + (q / 5) * (n.x - w.x), w.z + nz * a + (q / 5) * (n.z - w.z), w.y > 1 ? [230, 200, 80] : [70, 70, 75]);
    }
  }
  // branch roads (lane B of the canyons)
  for (const b of track.branches) {
    for (let i = 0; i + 1 < b.waypoints.length; i++) {
      const w = b.waypoints[i]!;
      const n = b.waypoints[i + 1]!;
      const l = Math.hypot(n.x - w.x, n.z - w.z) || 1;
      const nx = (n.z - w.z) / l;
      const nz = -(n.x - w.x) / l;
      for (let a = -5.5; a <= 5.5; a += 0.4) for (let q = 0; q < 1; q += 0.1) set(w.x + nx * a + q * (n.x - w.x), w.z + nz * a + q * (n.z - w.z), [90, 110, 200]);
    }
  }
  // bays
  for (const b of bays) {
    const c = containerColor(b.palette, b.seed, 0).map((v) => Math.round(Math.min(1, v * 1.2) * 255)) as [number, number, number];
    const cs = Math.cos(b.heading);
    const sn = Math.sin(b.heading);
    for (let u = -b.halfWidth; u <= b.halfWidth; u += 0.4)
      for (let v = -b.halfDepth; v <= b.halfDepth; v += 0.4) set(b.x + u * cs + v * sn, b.z - u * sn + v * cs, c);
  }
  // start
  const sp = track.spawn.position;
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) set(sp.x + dx * 0.5, sp.z + dz * 0.5, [255, 255, 255]);
  writeFileSync(out, png(W, W, img));
  console.log("wrote", out);
}
