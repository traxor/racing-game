// Headless timing of the load-time builders: total ms and the longest uninterrupted chunk between two safe points
// (what a sliced browser build would block the main thread for at most, plus one budget).
//   node scripts/run-ts.mjs scripts/probes/loadTiming.ts [mapId...]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { GRAPHICS_PRESETS } from "../../src/app/GraphicsConfig";
import type { Sliced } from "../../src/core/slicing";
import { initPhysics } from "../../src/core/Physics";
import { ALL_MAPS, getMap } from "../../src/maps";
import { placeSceneryGen } from "../../src/scenery/Placement";
import { prepareTrack, Track } from "../../src/track/Track";

/** Runs a generator to the end; returns its result, total ms, longest chunk ms and the number of safe points. */
function measure<T>(gen: Sliced<T>): { value: T; total: number; maxChunk: number; yields: number } {
  let t = performance.now();
  const t0 = t;
  let maxChunk = 0;
  let yields = 0;
  for (;;) {
    const r = gen.next();
    const n = performance.now();
    maxChunk = Math.max(maxChunk, n - t);
    t = n;
    if (r.done) return { value: r.value, total: n - t0, maxChunk, yields };
    yields++;
  }
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const ids = args.length ? args : ["pinewood-ridge", "sunset-canyon", "canal-quarter", "skyline-loop"];
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const f = (n: number): string => n.toFixed(0).padStart(4);
  for (const id of ids) {
    const map = getMap(id) ?? ALL_MAPS.find((m) => m.id === id)!;
    const prep = measure(prepareTrack(map));
    let t = performance.now();
    const track = new Track(scene, map, { colliders: false }, prep.value);
    const ctor = performance.now() - t;
    track.dispose();
    t = performance.now();
    const withColliders = new Track(scene, map, {}, prep.value);
    const ctorCol = performance.now() - t;
    withColliders.dispose();
    t = performance.now();
    const liteTrack = new Track(scene, map, { colliders: true, lite: true }, prep.value);
    const ctorLite = performance.now() - t;
    liteTrack.dispose();
    const g = { ...GRAPHICS_PRESETS.high };
    const track0 = new Track(scene, map, { colliders: false }, prep.value);
    const place = measure(placeSceneryGen(track0, map, g, (x, z) => track0.terrain.terrainHeight(x, z)));
    track0.dispose();
    let n = 0;
    for (const l of place.value.values()) n += l.length;
    console.log(
      `${id.padEnd(15)} prep ${f(prep.total)} ms (max chunk ${f(prep.maxChunk)}, ${prep.yields} pts)  Track ctor: visuals-only ${f(ctor)}, +colliders ${f(ctorCol)}, lite+colliders ${f(ctorLite)}  place ${f(place.total)} ms (max chunk ${f(place.maxChunk)}, ${place.yields} pts, ${n} inst)`,
    );
  }
}
