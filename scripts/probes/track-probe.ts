// Builds a map's Track headless and checks the colliders against the analytic heights; optional PNG.
//   node scripts/run-ts.mjs scripts/probes/track-probe.ts <mapId> [out.png]
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsEngine } from "@babylonjs/core/Physics/v2/physicsEngine";
import { initPhysics, stepPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";
import { CollisionGroup } from "../../src/types";
import { TUNING } from "../../src/config/tuning";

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
  const map = getMap(args[0] ?? "pinewood-ridge")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  let t0 = performance.now();
  const track = new Track(scene, map, { lite: process.env.LITE === "1" });
  console.log(`track built in ${(performance.now() - t0).toFixed(0)} ms; meshes ${scene.meshes.length}`);
  stepPhysics(scene, TUNING.sim.fixedDt);
  const pe = scene.getPhysicsEngine() as PhysicsEngine & {
    raycastToRef(from: Vector3, to: Vector3, r: PhysicsRaycastResult, q?: { collideWith?: number }): void;
  };
  const res = new PhysicsRaycastResult();
  const cast = (x: number, z: number, y0: number, y1: number): number | null => {
    res.reset();
    pe.raycastToRef(new Vector3(x, y0, z), new Vector3(x, y1, z), res, { collideWith: CollisionGroup.GROUND });
    return res.hasHit ? res.hitPointWorld.y : null;
  };
  // terrain collider vs analytic height at a lattice of points
  const half = map.terrain.size / 2;
  let worst = 0;
  let misses = 0;
  let n = 0;
  for (let i = 0; i < 400; i++) {
    const x = -half * 0.95 + ((i * 7919) % 1000) / 1000 * half * 1.9;
    const z = -half * 0.95 + ((i * 104729) % 1000) / 1000 * half * 1.9;
    if (track.distanceToRoad(x, z) < 6) continue;
    const ana = track.terrain.terrainHeight(x, z);
    const hit = cast(x, z, ana + 300, ana - 300);
    n++;
    if (hit === null) misses++;
    else worst = Math.max(worst, Math.abs(hit - ana));
  }
  console.log(`terrain collider vs terrainHeight: ${n} samples, ${misses} misses, worst |dy| ${worst.toFixed(3)} m`);
  // road collider vs heightAt along the centreline and edges
  let worstRoad = 0;
  let roadMiss = 0;
  let worstInfo = "";
  const sp = track.spline;
  for (let k = 0; k < sp.count; k += 7) {
    for (const lat of [-0.9, 0, 0.9]) {
      const f = sp.frame(k * sp.ds);
      const x = f.x + f.rx * lat * f.hw;
      const z = f.z + f.rz * lat * f.hw;
      const hy = track.heightAt(x, z, f.y);
      const hit = cast(x, z, f.y + 2, f.y - 2);
      if (hit === null) roadMiss++;
      else if (Math.abs(hit - hy) > worstRoad) {
        worstRoad = Math.abs(hit - hy);
        worstInfo = `s=${(k * sp.ds).toFixed(0)} lat=${lat} frame y=${f.y.toFixed(2)} heightAt=${hy.toFixed(2)} ray=${hit.toFixed(2)} bank=${f.bank.toFixed(3)}`;
      }
    }
  }
  console.log(`road collider vs heightAt: ${roadMiss} misses, worst |dy| ${worstRoad.toFixed(3)} m ${worstInfo}`);
  // nearest / hint performance
  const p = new Vector3();
  t0 = performance.now();
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const f = sp.frame((i * 3.7) % sp.length);
    p.set(f.x + f.rx * 3, f.y + 0.5, f.z + f.rz * 3);
    track.nearest(p);
  }
  console.log(`nearest(): ${(((performance.now() - t0) * 1000) / N).toFixed(2)} us/call (no hint)`);
  t0 = performance.now();
  let hint = 0;
  for (let i = 0; i < N; i++) {
    const f = sp.frame((i * 1.1) % sp.length);
    p.set(f.x + f.rx * 3, f.y + 0.5, f.z + f.rz * 3);
    hint = track.nearest(p, hint).index;
  }
  console.log(`nearest(): ${(((performance.now() - t0) * 1000) / N).toFixed(2)} us/call (hint)`);
  const out = args[1];
  if (out) {
    const W = 1000;
    const S = map.terrain.size;
    const img = new Uint8Array(W * W * 3);
    let lo = Infinity;
    let hi = -Infinity;
    for (const h of track.terrain.heights) {
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    console.log(`terrain heights ${lo.toFixed(1)}..${hi.toFixed(1)}; water ${map.terrain.waterLevel}`);
    let wet = 0;
    for (let py = 0; py < W; py++) {
      for (let px = 0; px < W; px++) {
        const x = -S / 2 + (px / (W - 1)) * S;
        const z = S / 2 - (py / (W - 1)) * S;
        const h = track.terrain.terrainHeight(x, z);
        const t = (h - lo) / (hi - lo);
        let r = 40 + 150 * t;
        let g = 90 + 120 * t;
        let b = 40 + 80 * t;
        if (map.terrain.waterLevel !== undefined && h < map.terrain.waterLevel) {
          r = 40;
          g = 90;
          b = 190;
          wet++;
        }
        const o = (py * W + px) * 3;
        img[o] = r;
        img[o + 1] = g;
        img[o + 2] = b;
      }
    }
    console.log(`water covers ${((100 * wet) / (W * W)).toFixed(1)}% of the terrain`);
    for (let k = 0; k < sp.count; k++) {
      const px = Math.round(((sp.px[k]! + S / 2) / S) * (W - 1));
      const py = Math.round(((S / 2 - sp.pz[k]!) / S) * (W - 1));
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const o = ((py + dy) * W + px + dx) * 3;
        if (o >= 0 && o < img.length - 2) { img[o] = 230; img[o + 1] = 40; img[o + 2] = 40; }
      }
    }
    writeFileSync(out, png(W, W, img));
    console.log("wrote " + out);
  }
}
