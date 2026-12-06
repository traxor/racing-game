// Headless city layout probe: counts per style / kind and build times, optional top-down PNG.
//   node scripts/run-ts.mjs scripts/probes/cityLayout.ts [mapId=city-test] [out.png]
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { boxCorners, buildCityLayout } from "../../src/track/City";
import { Track } from "../../src/track/Track";

function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "city-test")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  let t0 = performance.now();
  const track = new Track(scene, map, { lite: true });
  console.log(`Track (lite, incl. city layout) built in ${(performance.now() - t0).toFixed(0)} ms`);
  const city = track.city;
  if (!city) throw new Error("no city");
  // layout alone, uncached
  t0 = performance.now();
  const again = buildCityLayout(map, {
    distanceToRoad: (x, z) => track.distanceToRoad(x, z),
    groundHeight: (x, z) => track.terrain.terrainHeight(x, z),
    boundary: track.boundary,
    boundaryDistance: map.boundary.distance,
    size: map.terrain.size,
    length: track.length,
    frameAt: (d) => {
      const f = track.spline.frame(d);
      return { x: f.x, y: f.y, z: f.z, heading: f.heading, halfWidth: f.hw };
    },
  });
  console.log(`buildCityLayout alone: ${(performance.now() - t0).toFixed(0)} ms; deterministic: ${JSON.stringify(again) === JSON.stringify(city)}`);
  const count = <T>(xs: T[], key: (x: T) => string): string =>
    Object.entries(xs.reduce<Record<string, number>>((m, x) => ((m[key(x)] = (m[key(x)] ?? 0) + 1), m), {}))
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
  console.log(`track length ${track.length.toFixed(0)} m, boundary contours ${track.boundary.length}`);
  console.log(`buildings ${city.buildings.length}: ${count(city.buildings, (b) => b.style)}`);
  console.log(`blockades ${city.blockades.length}: ${count(city.blockades, (b) => b.kind)}`);
  console.log(`street stubs ${city.streets.length}`);
  console.log(`props ${city.props.length}: ${count(city.props, (p) => p.kind)}`);
  console.log(`track obstacles ${track.obstacles.length}`);
  const out = args[1];
  if (out) {
    const S = 1000;
    const half = map.terrain.size / 2;
    const px = (v: number): number => Math.round(((v + half) / map.terrain.size) * (S - 1));
    const img = new Uint8Array(S * S * 3).fill(40);
    const set = (x: number, z: number, c: [number, number, number]): void => {
      const i = px(x);
      const j = S - 1 - px(z);
      if (i < 0 || j < 0 || i >= S || j >= S) return;
      img.set(c, (j * S + i) * 3);
    };
    const line = (ax: number, az: number, bx: number, bz: number, c: [number, number, number]): void => {
      const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5);
      for (let k = 0; k <= n; k++) set(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, c);
    };
    // water
    for (let z = -half; z < half; z += 1) for (let x = -half; x < half; x += 1) if (track.terrain.terrainHeight(x, z) < (map.terrain.waterLevel ?? -1e9)) set(x, z, [30, 60, 140]);
    for (const p of city.parks) for (let z = p[1]; z < p[3]; z += 1) for (let x = p[0]; x < p[2]; x += 1) set(x, z, [40, 100, 40]);
    for (const p of city.plazas) for (let z = p[1]; z < p[3]; z += 1) for (let x = p[0]; x < p[2]; x += 1) set(x, z, [90, 90, 70]);
    for (let z = -half; z < half; z += 1) for (let x = -half; x < half; x += 1) if (track.distanceToRoad(x, z) <= 0) set(x, z, [110, 110, 110]);
    for (const s of city.streets) {
      const dx = Math.sin(s.heading);
      const dz = Math.cos(s.heading);
      for (let a = -s.halfLength; a <= s.halfLength; a += 0.7) for (let b = -s.halfWidth; b <= s.halfWidth; b += 0.7) set(s.x + dx * a + dz * b, s.z + dz * a - dx * b, [140, 140, 100]);
    }
    for (const b of city.buildings) {
      const c = boxCorners({ x: b.x, z: b.z, halfWidth: b.halfWidth, halfDepth: b.halfDepth, heading: b.heading });
      const col: [number, number, number] = b.style === "towers" ? [200, 90, 90] : b.style === "warehouse" ? [190, 150, 80] : b.style === "midrise" ? [150, 130, 170] : [170, 110, 70];
      for (let k = 0; k < 4; k++) line(c[k]![0], c[k]![1], c[(k + 1) % 4]![0], c[(k + 1) % 4]![1], col);
    }
    for (const c of track.boundary) for (let i = 0; i < c.length; i++) line(c[i]!.x, c[i]!.z, c[(i + 1) % c.length]!.x, c[(i + 1) % c.length]!.z, [70, 70, 70]);
    for (const b of city.blockades) line(b.x0, b.z0, b.x1, b.z1, b.kind === "railing" ? [255, 255, 0] : [255, 140, 0]);
    for (const p of city.props) set(p.x, p.z, p.kind === "lamp" ? [255, 255, 255] : p.kind === "trafficLight" ? [255, 0, 255] : p.kind === "parkTree" ? [0, 220, 0] : p.kind === "bollard" ? [0, 255, 255] : [0, 160, 255]);
    writeFileSync(out, png(S, S, img));
    console.log(`wrote ${out}`);
  }
  scene.dispose();
}
