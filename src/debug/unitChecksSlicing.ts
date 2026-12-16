// Unit suite: time slicing (src/core/slicing.ts) and the builders written on it. A sliced run must give bit-identical
// results to the sync run (the headless sim, probes and tests use the sync one, the browser the sliced one), the
// placement cache must be shareable and survive a cancelled owner, and Track.createAsync must build the same Track.
import { Scene } from "@babylonjs/core/scene";
import { GRAPHICS_PRESETS } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { initPhysics } from "../core/Physics";
import { runSliced, runSync, scaled, SliceCancelled, Slicer, ticker, yieldToPaint } from "../core/slicing";
import type { BuildPacing, Sliced } from "../core/slicing";
import { getMap } from "../maps";
import { cameraJumped, sliceRange } from "../scenery/roundRobin";
import { cachedPlacement, placeScenery, placeSceneryGen, placementKey } from "../scenery/Placement";
import type { PlacementMemo, PlacementResult } from "../scenery/Placement";
import { computeBoundary, computeBoundaryGen } from "../track/Boundary";
import { buildCityLayout, buildCityLayoutGen } from "../track/City";
import type { CityQueries } from "../track/City";
import { hashString, Terrain, terrainHeightsGen } from "../track/Terrain";
import { prepareTrack, Track } from "../track/Track";
import { TrackSpline } from "../track/TrackSpline";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function fnv(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
}

const f6 = (n: number): string => n.toFixed(6);

function placementHash(p: PlacementResult): string {
  const parts: string[] = [];
  for (const [kind, list] of p) {
    parts.push(`${kind}:${list.length}`);
    for (const i of list)
      parts.push([i.x, i.y, i.z, i.yaw, i.scale, i.tiltX, i.tiltZ, i.r, i.g, i.b].map(f6).join(",") + `,${i.variant}`);
  }
  return fnv(parts.join("|"));
}

/** Hash of the raw float bits (any difference, however small, changes it). */
const heightsHash = (h: Float32Array): string => {
  const bits = new Uint32Array(h.buffer, h.byteOffset, h.length);
  let x = 2166136261;
  for (let i = 0; i < bits.length; i++) x = Math.imul(x ^ bits[i]!, 16777619) >>> 0;
  return `${h.length}:${x.toString(16)}`;
};

/** A slicer that yields after every step: the most fragmented schedule a sliced run can get. */
const everyStep = (): Slicer => new Slicer(0);

function* counting(n: number): Sliced<number> {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += i;
    yield i / n;
  }
  return sum;
}

async function coreChecks(r: UnitRecorder): Promise<void> {
  r.eq("runSync returns the generator's result", runSync(counting(10)), 45);
  const slicer = everyStep();
  const seen: number[] = [];
  const res = await runSliced(counting(10), slicer, { onProgress: (f) => seen.push(f) });
  r.eq("runSliced returns the same result", res, 45);
  r.ok("a zero budget yields at every step", slicer.yields >= 9, String(slicer.yields), ">= 9");
  r.ok(
    "progress is forwarded and never goes down",
    seen.length > 0 && seen.every((v, i) => i === 0 || v >= seen[i - 1]!),
  );
  // the yield function is injectable (the menu backdrop yields to paint); the default is unchanged
  let custom = 0;
  const own = new Slicer(0, () => {
    custom++;
    return Promise.resolve();
  });
  const ownRes = await runSliced(counting(10), own);
  r.eq("a Slicer with its own yield function uses it", custom, own.yields);
  r.ok("a custom yield function is called", custom >= 9, String(custom), ">= 9");
  r.eq("the result with a custom yield function is identical", ownRes, runSync(counting(10)));
  const dflt = everyStep();
  await runSliced(counting(10), dflt);
  r.ok("the default yield still works", dflt.yields >= 9, String(dflt.yields), ">= 9");
  await yieldToPaint();
  r.ok("yieldToPaint resolves headless", true);
  const big = new Slicer(1e9);
  await runSliced(counting(1000), big);
  r.eq("a huge budget never yields", big.yields, 0);

  // scaled: a nested generator's progress lands in [a, b]
  const nested: number[] = [];
  const outer = (function* (): Sliced<number> {
    return yield* scaled(counting(4), 0.5, 1);
  })();
  for (let s = outer.next(); !s.done; s = outer.next()) if (s.value !== undefined) nested.push(s.value);
  r.ok(
    "scaled maps progress into the outer range",
    nested.every((v) => v >= 0.5 && v <= 1),
    nested.join(","),
  );

  // cancellation: stops at the next step and closes the generator (its finally runs)
  let closed = false;
  let steps = 0;
  const g = (function* (): Sliced<void> {
    try {
      for (let i = 0; i < 100; i++) yield undefined;
    } finally {
      closed = true;
    }
  })();
  let cancelled = false;
  try {
    await runSliced(g, everyStep(), { isCancelled: () => ++steps > 5 });
  } catch (e) {
    cancelled = e instanceof SliceCancelled;
  }
  r.ok("isCancelled rejects with SliceCancelled", cancelled);
  r.ok("a cancelled generator is closed", closed);
  const tick = ticker(3);
  r.eq("ticker fires every n-th call", [tick(), tick(), tick(), tick()], [false, false, true, false]);
}

async function placementChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const map = getMap("pinewood-ridge")!;
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, map, { lite: true });
    const g = { ...GRAPHICS_PRESETS.high };
    const sync = placeScenery(track, map, g);
    r.ok("pinewood placement is not empty", sync.size > 0, String(sync.size));
    const slicer = everyStep();
    const sliced = await runSliced(placeSceneryGen(track, map, g), slicer);
    r.ok("pinewood placement: many safe points", slicer.yields > 100, String(slicer.yields), "> 100");
    r.eq("pinewood placement: sliced = sync (hash)", placementHash(sliced), placementHash(sync));
    // different densities place different things (the cache key must include them)
    const sparse = placeScenery(track, map, { ...g, foliageDensity: 0.5, grassDensity: 0.25 });
    r.ok("placement depends on the densities", placementHash(sparse) !== placementHash(sync));
    const noisy: GraphicsConfig = { ...g, shadows: "off", drawDistance: 3 };
    r.ok(
      "placement key: map and both densities, nothing else",
      placementKey(map, g) === placementKey(map, noisy) &&
        placementKey(map, g) !== placementKey(map, { ...g, grassDensity: g.grassDensity / 2 }) &&
        placementKey(map, g) !== placementKey(map, { ...g, foliageDensity: g.foliageDensity / 2 }) &&
        placementKey(map, g) !== placementKey(getMap("sunset-canyon")!, g),
    );

    // the cache: shared result, a different key recomputes, a cancelled owner does not poison it
    const store = new Map<string, Promise<unknown>>();
    const memo: PlacementMemo = {
      memo: <T>(key: string, make: () => Promise<T>): Promise<T> => {
        let p = store.get(key) as Promise<T> | undefined;
        if (!p) {
          p = make();
          store.set(key, p);
        }
        return p;
      },
      forgetMemo: (key, only) => {
        if (!only || store.get(key) === only) store.delete(key);
      },
    };
    const pace = (cancelAfter = Infinity): BuildPacing => {
      let n = 0;
      return { slicer: everyStep(), isCancelled: () => ++n > cancelAfter };
    };
    const first = await cachedPlacement(memo, track, map, g, undefined, pace());
    const second = await cachedPlacement(memo, track, map, g);
    r.same("cached placement: the second call returns the same result", second, first);
    r.eq("cached placement = sync placement (hash)", placementHash(first), placementHash(sync));
    const other = await cachedPlacement(memo, track, map, { ...g, foliageDensity: 0.5, grassDensity: 0.25 });
    r.ok(
      "cached placement: another density is another entry",
      other !== first && placementHash(other) === placementHash(sparse),
    );

    store.clear();
    // owner A is cancelled mid-way while B waits for the same key: B must still get the full result
    const a = cachedPlacement(memo, track, map, g, undefined, pace(50)).then(
      () => "done",
      (e: unknown) => (e instanceof SliceCancelled ? "cancelled" : "error"),
    );
    const b = cachedPlacement(memo, track, map, g, undefined, pace());
    r.eq("a cancelled owner reports SliceCancelled", await a, "cancelled");
    r.eq("a waiting build restarts after the owner was cancelled (hash)", placementHash(await b), placementHash(sync));
    r.eq(
      "the cache holds the restarted result",
      placementHash(await cachedPlacement(memo, track, map, g)),
      placementHash(sync),
    );
    track.dispose();
  } finally {
    scene.dispose();
  }
}

async function trackDataChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  for (const id of ["pinewood-ridge", "canal-quarter"]) {
    const map = getMap(id)!;
    const spline = new TrackSpline(map.controlPoints, map.halfWidth);
    const seed = hashString(map.id);
    const bridges = map.bridges ?? [];
    const sync = runSync(terrainHeightsGen(map.terrain, spline, bridges, seed));
    const slicer = everyStep();
    const sliced = await runSliced(terrainHeightsGen(map.terrain, spline, bridges, seed), slicer);
    r.eq(`${id}: terrain heights sliced = sync`, heightsHash(sliced), heightsHash(sync));
    r.ok(`${id}: terrain heights have safe points`, slicer.yields > 20, String(slicer.yields), "> 20");
  }

  // a Track's own heights are the standalone generator's (Terrain takes them as an option, and generates them itself otherwise)
  {
    const map = getMap("sunset-canyon")!;
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const spline = new TrackSpline(map.controlPoints, map.halfWidth);
      const heights = runSync(terrainHeightsGen(map.terrain, spline, map.bridges ?? [], hashString(map.id)));
      const own = new Terrain(scene, map.terrain, spline, map.bridges ?? [], hashString(map.id), {
        lite: true,
        colliders: false,
      });
      const given = new Terrain(scene, map.terrain, spline, map.bridges ?? [], hashString(map.id), {
        lite: true,
        colliders: false,
        heights,
      });
      r.eq("Terrain: given heights = generated heights", heightsHash(given.heights), heightsHash(own.heights));
      r.same("Terrain: given heights are used as is (no copy)", given.heights, heights);
      r.near("Terrain: terrainHeight reads them", given.terrainHeight(10, 20), own.terrainHeight(10, 20), 0);
    } finally {
      scene.dispose();
    }
  }

  // city: boundary and layout, sliced = sync (the Track memos would hide a second computation, so call the generators)
  {
    const map = getMap("canal-quarter")!;
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      const src = { size: map.terrain.size, distanceToRoad: (x: number, z: number) => track.distanceToRoad(x, z) };
      const bSync = computeBoundary(src, map.boundary.distance);
      const bSliced = await runSliced(computeBoundaryGen(src, map.boundary.distance), everyStep());
      r.ok(
        "canal-quarter boundary: sliced = sync",
        JSON.stringify(bSliced) === JSON.stringify(bSync) && bSync.length > 0,
      );
      r.ok(
        "canal-quarter boundary: the coarse far-block pass = every node queried",
        JSON.stringify(computeBoundary(src, map.boundary.distance, false)) === JSON.stringify(bSync),
      );
      const q: CityQueries = {
        distanceToRoad: (x, z) => track.distanceToRoad(x, z),
        groundHeight: (x, z) => track.terrain.terrainHeight(x, z),
        boundary: track.boundary,
        boundaryDistance: map.boundary.distance,
        size: map.terrain.size,
        length: track.length,
        frameAt: (d) => {
          const fr = track.spline.frame(d);
          return { x: fr.x, y: fr.y, z: fr.z, heading: fr.heading, halfWidth: fr.hw };
        },
      };
      const cSync = buildCityLayout(map, q);
      const slicer = everyStep();
      const cSliced = await runSliced(buildCityLayoutGen(map, q), slicer);
      r.ok(
        "canal-quarter city layout: sliced = sync",
        JSON.stringify(cSliced) === JSON.stringify(cSync) && cSync.buildings.length > 0,
      );
      r.ok("canal-quarter city layout: many safe points", slicer.yields > 20, String(slicer.yields), "> 20");
      track.dispose();
    } finally {
      scene.dispose();
    }
  }
}

/** Track.createAsync (with colliders: the deferred wall boxes and obstacle shapes) builds the same Track as the constructor. */
async function createAsyncChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  for (const id of ["pinewood-ridge", "skyline-loop"]) {
    const map = getMap(id)!;
    const sceneA = new Scene(ctx.engine);
    const sceneB = new Scene(ctx.engine);
    try {
      await initPhysics(sceneA, ctx.wasmBinary);
      await initPhysics(sceneB, ctx.wasmBinary);
      const sync = new Track(sceneA, map, { lite: true });
      const cache = new Map<string, unknown>();
      const slicer = everyStep();
      const async1 = await Track.createAsync(sceneB, map, { lite: true, dataCache: cache }, { slicer });
      r.ok(`${id}: createAsync yields while building`, slicer.yields > 50, String(slicer.yields), "> 50");
      r.eq(
        `${id}: createAsync heights = sync heights`,
        heightsHash(async1.terrain.heights),
        heightsHash(sync.terrain.heights),
      );
      r.ok(
        `${id}: createAsync obstacles = sync obstacles`,
        JSON.stringify(async1.obstacles) === JSON.stringify(sync.obstacles),
      );
      r.ok(
        `${id}: createAsync boundary = sync boundary`,
        JSON.stringify(async1.boundary) === JSON.stringify(sync.boundary),
      );
      r.ok(`${id}: createAsync city = sync city`, JSON.stringify(async1.city) === JSON.stringify(sync.city));
      r.eq(`${id}: createAsync waypoints = sync waypoints`, async1.waypoints.length, sync.waypoints.length);
      let worst = 0;
      for (let i = 0; i < 200; i++) {
        const x = Math.sin(i * 1.7) * map.terrain.size * 0.4;
        const z = Math.cos(i * 2.3) * map.terrain.size * 0.4;
        worst = Math.max(
          worst,
          Math.abs(async1.heightAt(x, z) - sync.heightAt(x, z)),
          Math.abs(async1.distanceToRoad(x, z) - sync.distanceToRoad(x, z)),
        );
      }
      r.eq(`${id}: createAsync heightAt / distanceToRoad = sync (200 samples)`, worst, 0);
      const wallsOf = (t: Track): number =>
        (t as unknown as { builder: { wallChildren: unknown[] } }).builder.wallChildren.length;
      const obstaclesOf = (t: Track): number =>
        (t as unknown as { obstacleColliders: { count: number } | null }).obstacleColliders?.count ?? -1;
      r.ok(
        `${id}: createAsync has the boundary wall boxes`,
        wallsOf(sync) > 0 && wallsOf(async1) === wallsOf(sync),
        `${wallsOf(async1)}`,
        `${wallsOf(sync)}`,
      );
      r.ok(
        `${id}: createAsync has the obstacle shapes`,
        obstaclesOf(sync) > 0 && obstaclesOf(async1) === obstaclesOf(sync),
        `${obstaclesOf(async1)}`,
        `${obstaclesOf(sync)}`,
      );
      // the data cache: a second Track of the map reuses the cached heights as they are
      r.ok(`${id}: dataCache holds the terrain heights`, cache.size === 1);
      const async2 = await Track.createAsync(sceneB, map, { lite: true, dataCache: cache }, { slicer: everyStep() });
      r.same(`${id}: a second createAsync reuses the cached heights`, async2.terrain.heights, async1.terrain.heights);
      async2.dispose();
      async1.dispose();
      sync.dispose();

      // superseded half way (in the pure part, and at the very end while the Havok shapes are added): SliceCancelled
      let calls = 0;
      const counted = await Track.createAsync(
        sceneB,
        map,
        { lite: true },
        { slicer: everyStep(), isCancelled: () => (++calls, false) },
      );
      counted.dispose();
      for (const at of [40, calls - 3]) {
        let n = 0;
        let outcome = "built";
        try {
          const t = await Track.createAsync(
            sceneB,
            map,
            { lite: true },
            { slicer: everyStep(), isCancelled: () => ++n > at },
          );
          t.dispose();
        } catch (e) {
          outcome = e instanceof SliceCancelled ? "cancelled" : String(e);
        }
        r.eq(
          `${id}: createAsync stops with SliceCancelled when superseded (after ${at} of ${calls} steps)`,
          outcome,
          "cancelled",
        );
      }
    } finally {
      sceneA.dispose();
      sceneB.dispose();
    }
  }
  // prepareTrack is a plain generator: the same prep sync or sliced
  const map = getMap("sunset-canyon")!;
  const a = runSync(prepareTrack(map));
  const b = await runSliced(prepareTrack(map), everyStep());
  r.eq("prepareTrack: sliced = sync heights", heightsHash(b.heights), heightsHash(a.heights));
  r.ok(
    "prepareTrack: sliced = sync solid placement",
    JSON.stringify(b.solid.obstacles) === JSON.stringify(a.solid.obstacles),
  );
}

function roundRobinChecks(r: UnitRecorder): void {
  for (const [n, every] of [
    [0, 8],
    [5, 8],
    [8, 8],
    [1000, 8],
    [1237, 8],
  ] as const) {
    const seen = new Array<number>(n).fill(0);
    let maxSlice = 0;
    for (let p = 0; p < every; p++) {
      const { start, end } = sliceRange(n, p, every);
      maxSlice = Math.max(maxSlice, end - start);
      for (let i = start; i < end; i++) seen[i]!++;
    }
    r.ok(
      `round robin n=${n}: every item exactly once per cycle`,
      seen.every((c) => c === 1),
      seen.filter((c) => c !== 1).length + " off",
    );
    r.ok(
      `round robin n=${n}: slice <= ceil(n/every)`,
      maxSlice <= Math.ceil(n / every),
      String(maxSlice),
      `<= ${Math.ceil(n / every)}`,
    );
  }
  r.eq("round robin wraps the phase", sliceRange(100, 9, 8), sliceRange(100, 1, 8));
  r.ok("camera jump: a normal frame is no jump", !cameraJumped(0, 0, 1.2, 0.5, 40));
  r.ok("camera jump: a teleport is", cameraJumped(0, 0, 300, -400, 40));
}

export function slicingSuites(): UnitSuite[] {
  return [
    { name: "unit: time slicing core", run: coreChecks },
    { name: "unit: time slicing placement and cache", run: placementChecks },
    { name: "unit: time slicing track data", run: trackDataChecks },
    { name: "unit: time slicing Track.createAsync", run: createAsyncChecks },
    { name: "unit: scenery round-robin visibility schedule", run: roundRobinChecks },
  ];
}
