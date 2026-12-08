// Browser-only first-use counters for a running race (window.__game.perfCounters()). They start counting at raceReady
// (App), and say what the race still builds after loading: shader compiles, materials, meshes, textures, particle
// systems, audio cue renders, long tasks and frame-time outliers. docs/PLAN-v9-performance.md, WP0.
import type { Scene } from "@babylonjs/core/scene";

export interface LongTaskEntry {
  /** ms since the last reset. */
  atMs: number;
  ms: number;
}

export interface PerfCounterReport {
  /** ms since the last reset. */
  sinceMs: number;
  /** Shader effects created since reset (cache misses of engine.createEffect). */
  compiles: number;
  /** The first 20 compiled shader names. */
  compileNames: string[];
  newMaterials: number;
  newMaterialNames: string[];
  newMeshes: number;
  newTextures: number;
  newParticleSystems: number;
  /** SfxPlayer first-play renders (src/audio/sfx/SfxPlayer.ts sfxStats). */
  cueRenders: number;
  longTasks: { count: number; maxMs: number; longest: LongTaskEntry[] };
  frames: { count: number; worstMs: number; over33: number; over50: number; over100: number };
  /** AbstractMesh._markSubMeshesAsLightDirty calls since reset, and per second. */
  lightDirtyMarks: number;
  lightDirtyPerSec: number;
  /** Material.isReadyForSubMesh calls whose defines were dirty (a re-prepare), total, per second and the top 10 by
   *  material name + the `_are*Dirty` flags that were set. */
  dirtyPrepares: number;
  dirtyPreparesPerSec: number;
  dirtyPrepareTop: { key: string; count: number }[];
}

export interface PerfCounters {
  reset(): void;
  read(): PerfCounterReport;
  dispose(): void;
}

const NAME_CAP = 20;
const LONGEST = 10;

interface EngineLike {
  createEffect: (...a: unknown[]) => unknown;
  _compiledEffects?: Record<string, unknown>;
}

/** Hooks `scene`'s engine and observables; counting starts at once and restarts with reset(). */
export function installPerfCounters(scene: Scene): PerfCounters {
  const engine = scene.getEngine() as unknown as EngineLike;
  let t0 = performance.now();
  let compiles = 0;
  let compileNames: string[] = [];
  let materials = 0;
  let materialNames: string[] = [];
  let meshes = 0;
  let textures = 0;
  let particles = 0;
  let cueBase = -1; // -1: not known yet (sfxStats not loaded)
  let longCount = 0;
  let longMax = 0;
  let longest: LongTaskEntry[] = [];
  let lightMarks = 0;
  let dirtyPrep = 0;
  let dirtyBy = new Map<string, number>();
  let frameCount = 0;
  let worst = 0;
  let over33 = 0;
  let over50 = 0;
  let over100 = 0;

  // sfxStats lives in the audio chunk: read it lazily (already loaded by raceReady, so the import is a cache hit)
  let sfx: { renders: number } | null = null;
  void import("../audio/sfx/SfxPlayer")
    .then((m) => {
      sfx = m.sfxStats;
      if (cueBase < 0) cueBase = sfx.renders; // the module resolved after the last reset: count from here
    })
    .catch(() => undefined);

  // shader compiles: a call that adds a key (base name + defines) to the engine's effect cache. Counting first
  // sightings of Effect objects over-counts: effects released and re-created under the same key, or created during
  // the warm-up but first requested by a material after raceReady, are not compiles of a new variant.
  const cacheKeys = (): number => Object.keys(engine._compiledEffects ?? {}).length;
  const origCreate = engine.createEffect;
  engine.createEffect = function (this: unknown, ...a: unknown[]): unknown {
    const before = cacheKeys();
    const eff = origCreate.apply(engine, a);
    if (cacheKeys() > before) {
      compiles++;
      if (compileNames.length < NAME_CAP) {
        const base = a[0] as string | { vertex?: string; fragment?: string } | undefined;
        compileNames.push(typeof base === "string" ? base : `${base?.vertex ?? "?"}/${base?.fragment ?? "?"}`);
      }
    }
    return eff;
  };

  // light-dirty marks: wrap the prototype that owns _markSubMeshesAsLightDirty (found from a scene mesh)
  const restores: (() => void)[] = [];
  const owner = (obj: object | null, key: string): object | null => {
    let p = obj ? (Object.getPrototypeOf(obj) as object | null) : null;
    while (p && !Object.prototype.hasOwnProperty.call(p, key)) p = Object.getPrototypeOf(p) as object | null;
    return p;
  };
  const wrap = (
    proto: object,
    key: string,
    make: (orig: (...a: unknown[]) => unknown) => (...a: unknown[]) => unknown,
  ): void => {
    const rec = proto as Record<string, (...a: unknown[]) => unknown>;
    const orig = rec[key]!;
    rec[key] = make(orig);
    restores.push(() => {
      rec[key] = orig;
    });
  };
  const sample = scene.meshes[0];
  const lightOwner = sample ? owner(sample, "_markSubMeshesAsLightDirty") : null;
  if (lightOwner) {
    wrap(
      lightOwner,
      "_markSubMeshesAsLightDirty",
      (orig) =>
        function (this: unknown, ...a: unknown[]): unknown {
          lightMarks++;
          return orig.apply(this, a);
        },
    );
  }
  // dirty prepares: every distinct prototype owning isReadyForSubMesh (rescanned when a material is added)
  const wrapped = new Set<object>();
  const flagKeys = (d: object): string => {
    const out: string[] = [];
    for (const k of Object.keys(d))
      if (/^_are.*Dirty$/.test(k) && (d as Record<string, unknown>)[k] === true) out.push(k.slice(4, -5));
    return out.join("+") || "other";
  };
  const wrapMaterial = (m: object): void => {
    const o = owner(m, "isReadyForSubMesh");
    if (!o || wrapped.has(o)) return;
    wrapped.add(o);
    wrap(
      o,
      "isReadyForSubMesh",
      (orig) =>
        function (this: { name?: string }, ...a: unknown[]): unknown {
          const defines = (a[1] as { materialDefines?: { _isDirty?: boolean } } | undefined)?.materialDefines;
          if (defines?._isDirty) {
            dirtyPrep++;
            const key = `${this.name ?? "?"} [${flagKeys(defines)}]`;
            dirtyBy.set(key, (dirtyBy.get(key) ?? 0) + 1);
          }
          return orig.apply(this, a);
        },
    );
  };
  for (const m of scene.materials) wrapMaterial(m);

  const obsMat = scene.onNewMaterialAddedObservable.add((m) => {
    wrapMaterial(m);
    materials++;
    if (materialNames.length < NAME_CAP) materialNames.push(m.name);
  });
  const obsMesh = scene.onNewMeshAddedObservable.add(() => {
    meshes++;
  });
  const obsTex = scene.onNewTextureAddedObservable.add(() => {
    textures++;
  });
  // pooled systems leave and rejoin scene.particleSystems: count objects never seen, not the list growing (a pooled
  // system parked at reset still counts once at its first use; new textures / meshes say whether anything was built)
  let seenPs = new WeakSet<object>(scene.particleSystems);
  let last = -1;
  const obsFrame = scene.onAfterRenderObservable.add(() => {
    const now = performance.now();
    if (last >= 0) {
      const dt = now - last;
      frameCount++;
      if (dt > worst) worst = dt;
      if (dt > 33) over33++;
      if (dt > 50) over50++;
      if (dt > 100) over100++;
    }
    last = now;
    for (const ps of scene.particleSystems) {
      if (seenPs.has(ps)) continue;
      seenPs.add(ps);
      particles++;
    }
  });

  let lt: PerformanceObserver | null = null;
  if (typeof PerformanceObserver !== "undefined") {
    try {
      lt = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          longCount++;
          if (e.duration > longMax) longMax = e.duration;
          longest.push({ atMs: round(e.startTime - t0), ms: round(e.duration) });
          longest.sort((a, b) => b.ms - a.ms);
          if (longest.length > LONGEST) longest.length = LONGEST;
        }
      });
      lt.observe({ type: "longtask" });
    } catch {
      lt = null; // 'longtask' is not supported everywhere
    }
  }

  const reset = (): void => {
    t0 = performance.now();
    compiles = 0;
    compileNames = [];
    materials = 0;
    materialNames = [];
    meshes = 0;
    textures = 0;
    particles = 0;
    cueBase = sfx ? sfx.renders : -1;
    longCount = 0;
    longMax = 0;
    longest = [];
    frameCount = 0;
    worst = 0;
    over33 = 0;
    over50 = 0;
    over100 = 0;
    lightMarks = 0;
    dirtyPrep = 0;
    dirtyBy = new Map();
    last = -1;
    seenPs = new WeakSet<object>(scene.particleSystems);
  };

  return {
    reset,
    read: () => {
      const sec = Math.max((performance.now() - t0) / 1000, 0.001);
      return {
        sinceMs: round(performance.now() - t0),
        compiles,
        compileNames: [...compileNames],
        newMaterials: materials,
        newMaterialNames: [...materialNames],
        newMeshes: meshes,
        newTextures: textures,
        newParticleSystems: particles,
        cueRenders: sfx && cueBase >= 0 ? sfx.renders - cueBase : 0,
        longTasks: { count: longCount, maxMs: round(longMax), longest: longest.map((e) => ({ ...e })) },
        frames: { count: frameCount, worstMs: round(worst), over33, over50, over100 },
        lightDirtyMarks: lightMarks,
        lightDirtyPerSec: round(lightMarks / sec),
        dirtyPrepares: dirtyPrep,
        dirtyPreparesPerSec: round(dirtyPrep / sec),
        dirtyPrepareTop: [...dirtyBy.entries()]
          .sort((x, y) => y[1] - x[1])
          .slice(0, 10)
          .map(([key, count]) => ({ key, count })),
      };
    },
    dispose: () => {
      engine.createEffect = origCreate;
      for (const r of restores.reverse()) r();
      scene.onNewMaterialAddedObservable.remove(obsMat);
      scene.onNewMeshAddedObservable.remove(obsMesh);
      scene.onNewTextureAddedObservable.remove(obsTex);
      scene.onAfterRenderObservable.remove(obsFrame);
      lt?.disconnect();
    },
  };
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}
