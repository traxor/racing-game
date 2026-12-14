// Backdrop3D: the 3D scene behind the menu. A lightweight, physics-free scene of the selected map
// (road, terrain, scenery, sky/HDR theme, post-processing without SSAO / motion blur) with a slow
// flyover camera along the track. Installed with App.setMenuBackdrop.
//
// Lifecycle (see App): show(mapId) when the menu is entered or the selection changes, hide() when
// leaving the menu. hide() disposes everything synchronously (the shown scene, the cached ones, builds in flight), so
// the race scene and the backdrop are never alive together.
//
// Cache: built scenes are kept per map id (LRU, capped by the graphics preset: CACHE_CAP). Selecting a cached map
// swaps to it at once (short canvas dip, no rebuild). Selecting an unbuilt map builds it first (the old scene keeps
// rendering until it is ready, no flash). When the menu is idle the remaining menu maps are built one at a time in the
// background (small slice budget, never rendered, never delaying a build the user asked for: that one cancels the
// background build, or takes it over when it is the same map). On a fresh start main.ts calls preloadAll() while the
// boot splash is still up: every map is built with a large budget and rendered a few frames there (pipelines compile
// behind the splash), so the menu has nothing left to build or compile once it is visible. Only `current.frame()`
// renders (or, during preloadAll, the scene being warmed). A parked scene (cached, not shown) releases its
// post-processing (screen-sized render targets) and gets it back when shown.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { GraphicsConfig } from "../../app/GraphicsConfig";
import type { MenuBackdrop } from "../../app/App";
import type { AssetLibrary } from "../../assets/AssetLibrary";
import { createEnvironment } from "../../effects/Environment";
import type { Environment } from "../../effects/Environment";
import { PostProcessing } from "../../effects/PostProcessing";
import { applyRenderScale } from "../../effects/RenderScale";
import { MAPS, getMap } from "../../maps";
import type { MapDefinition } from "../../maps/types";
import { SliceCancelled, Slicer, MENU_SLICE_MS, LOAD_SLICE_MS } from "../../core/slicing";
import type { BuildPacing } from "../../core/slicing";
import { Track } from "../../track/Track";
import type { Geometry } from "@babylonjs/core/Meshes/geometry";
import { cameraFar } from "../../vehicle/CarCamera";
import type { CarClassId } from "../../vehicle/CarClass";
import { buildShowroomCar } from "../../vehicle/Showroom";
import type { ShowroomCar } from "../../vehicle/Showroom";
import { TurntableSpin } from "./turntable";
import { devLog } from "../../app/devLog";

/** Map switch fade: out (old map) and in (new map), ms. */
const FADE_OUT_MS = 160;
const FADE_IN_MS = 260;
/** Swap to an already built scene: shorter dip (the new scene is ready, only its post-processing is recreated). */
const SWAP_OUT_MS = 120;
const SWAP_IN_MS = 200;
/** Frames the swapped-in scene renders under the dip (opacity 0) so its pipelines compile unseen. */
const SWAP_WARM_FRAMES = 3;
const SWAP_WARM_TIMEOUT_MS = 400;
/** Cached scenes drop their post-processing while parked (memory) and recreate it when shown. */
const RELEASE_POST_WHEN_PARKED = true;
/** Background prebuild: wait this long after the shown scene settled / a build finished, then build the next map. */
const BG_START_DELAY_MS = 1500;
const BG_GAP_MS = 400;
/** The first scene counts as settled after this many frames and this long after its first frame (shader compiles). */
const SETTLE_FRAMES = 8;
const SETTLE_MS = 250;
/** preloadAll(): frames each preloaded scene renders behind the splash (pipelines, post), and the cap per scene. */
const PRELOAD_WARM_FRAMES = 4;
const PRELOAD_WARM_TIMEOUT_MS = 1500;
/** Built scenes kept per graphics preset (the shown one included). A menu map is a few 100 MB of GPU memory at most; see docs. */
export const CACHE_CAP: Record<GraphicsConfig["preset"], number> = { low: 2, medium: 3, high: 5, ultra: 5 };
/** Flyover speed along the lap, m/s. */
const FLY_SPEED = 11;
/** How long a rebuild after a settings change waits for further changes (slider drags). */
const REBUILD_DEBOUNCE_MS = 450;
/** Give up waiting for the scene to be ready after this long and show it anyway. */
const READY_TIMEOUT_MS = 6000;

/** The backdrop never needs the expensive passes: no SSAO / motion blur / particles, one cascade set at low size. */
export function backdropGraphics(base: GraphicsConfig): GraphicsConfig {
  return {
    ...base,
    ssao: false,
    motionBlur: false,
    gpuParticles: false,
    shadows: base.shadows === "off" ? "off" : "low",
    // no temporal / screen-space stages behind the menu; FXAA instead of MSAA / TAA; atmosphere stays
    antiAliasing: base.antiAliasing === "off" ? "off" : "fxaa",
    reflections: "low", // no car probe or screen-space reflections behind the menu (no cars are driven)
    lightShafts: false,
  };
}

/** Garage turntable: car spin (rad/s), camera distance ahead of / beside the car and its height (m), blend speed (1/s). */
const TURNTABLE_SPIN = 0.4;
const CAR_CAM = {
  ahead: 6.2,
  side: 2.6,
  height: 1.7,
  lookHeight: 0.7,
  blendSpeed: 1.4,
  refAspect: 16 / 9,
  maxPullBack: 1.9,
  /** Framed into a stage (frameCar): the car needs about this share of the screen width at 16:9 and pull-back 1. */
  stageShare: 0.5,
  /** Framed into a stage: the farthest pull-back (a narrow stage on a 4:3 screen). */
  stageMaxPullBack: 2.6,
} as const;

/** Where on screen the turntable car must fit: centre and width as fractions of the canvas width (see frameCar). */
export interface CarFrame {
  centerX: number;
  width: number;
  /** Vertical centre of the free stage as a fraction of the canvas height from the top (optional: default the middle). */
  centerY?: number;
}

/** Turntable state shared by every scene of the backdrop: the yaw carries over a map swap, the framing is the screen's. */
interface Turntable {
  readonly spin: TurntableSpin;
  frame: CarFrame | null;
}

/** Rough memory cost of one built scene (GPU numbers are estimates from texture / buffer sizes). */
export interface SceneMemory {
  map: string;
  textures: number;
  textureMB: number;
  geometryMB: number;
  /** Post-processing render targets (0 while parked): screen sized, half-float, ~6 targets. */
  postMB: number;
  totalMB: number;
  /** JS heap growth while it was built (performance.memory, noisy: GC), MB; null when unavailable. */
  heapMB: number | null;
  buildMs: number;
}

const MB = 1024 * 1024;
const r1 = (v: number): number => Math.round(v * 10) / 10;
const heapUsed = (): number | null => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return m ? m.usedJSHeapSize : null;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** One map's backdrop scene. dispose() is safe at any point, also while create() is still awaiting. */
class BackdropScene {
  readonly scene: Scene;
  disposed = false;
  private readonly camera: FreeCamera;
  private env: Environment | null = null;
  private track: Track | null = null;
  private dressing: { dispose(): void } | null = null;
  private scenery: { dispose(): void } | null = null;
  private post: PostProcessing | null = null;
  /** Last time this scene was shown (LRU), performance.now(). */
  usedAt = 0;
  /** Heap growth and build time measured around build() (see Backdrop3D). */
  heapMB: number | null = null;
  buildMs = 0;
  private t = 0;
  private s: number;
  /** Garage car: shown while `carWanted`; the camera blends flyover <-> car with `carMix` (0..1). */
  private car: ShowroomCar | null = null;
  private carWanted = false;
  private carMix = 0;
  private readonly carPos = new Vector3();
  private readonly carLook = new Vector3();
  private readonly pos = new Vector3();
  private readonly look = new Vector3();

  constructor(
    private readonly engine: AbstractEngine,
    readonly map: MapDefinition,
    readonly graphics: GraphicsConfig,
    private readonly turntable: Turntable = { spin: new TurntableSpin(), frame: null },
  ) {
    this.scene = new Scene(engine);
    this.camera = new FreeCamera("backdropCamera", new Vector3(0, 10, 0), this.scene);
    this.camera.minZ = 0.3;
    this.camera.maxZ = cameraFar(graphics);
    this.camera.fov = 0.85;
    this.camera.inputs.clear();
    this.scene.activeCamera = this.camera;
    this.s = map.spawn.distance - 25;
  }

  /** Builds everything; resolves true when the scene is ready to render, false when disposed meanwhile. */
  async build(getAssets: () => Promise<AssetLibrary>, withPost = true, sliceMs = MENU_SLICE_MS): Promise<boolean> {
    const { scene, map, graphics: g } = this;
    applyRenderScale(this.engine, g.renderScale);
    this.env = createEnvironment(scene, g, map.theme);
    // Everything heavy is time-sliced (core/slicing.ts, a small budget) so the previous backdrop keeps animating while
    // this one builds; a superseded build (dispose) stops at its next safe point.
    const pacing: BuildPacing = { slicer: new Slicer(sliceMs), isCancelled: () => this.disposed };
    let assets: AssetLibrary | null = null;
    try {
      assets = await getAssets();
    } catch (e) {
      console.error("[Backdrop3D] assets unavailable; continuing with placeholder visuals", e);
    }
    if (this.disposed) return false;
    try {
      const dataCache = assets
        ? await assets.memo("trackData", () => Promise.resolve(new Map<string, unknown>()))
        : undefined;
      this.track = await Track.createAsync(scene, map, { colliders: false, dataCache }, pacing);
    } catch (e) {
      if (e instanceof SliceCancelled) return false;
      throw e;
    }
    if (this.disposed) return false;
    this.env.addShadowCasters([...this.track.shadowCasters]);
    this.update(0);
    try {
      if (!assets) throw new Error("no asset library");
      const [{ dressTrack }, { buildScenery }] = await Promise.all([
        import("../../scenery/TrackMaterials"),
        import("../../scenery/Scenery"),
      ]);
      if (this.disposed) return false;
      const dressing = await dressTrack(scene, this.track.visuals, map, g, assets);
      if (this.disposed) {
        dressing.dispose();
        return false;
      }
      this.dressing = dressing;
      const scenery = await buildScenery(scene, this.track, map, g, assets, undefined, pacing);
      if (this.disposed) {
        scenery.dispose();
        return false;
      }
      this.scenery = scenery;
      scenery.setShadowGenerator(this.env.shadows);
    } catch (e) {
      if (e instanceof SliceCancelled) return false;
      console.error("[Backdrop3D] scenery/materials failed; continuing with placeholder visuals", e);
    }
    if (this.disposed) return false;
    if (g.post && withPost) this.post = new PostProcessing(scene, this.camera, g, map.theme, { backdrop: true });
    // A procedural sky needs this scene to render before its IBL exists, which only happens once it is
    // the visible one; only HDR maps (loaded without rendering) are worth waiting for.
    if (map.theme.envFile) await Promise.race([this.env.ready, sleep(READY_TIMEOUT_MS)]);
    void this.env.ready.then(() => this.applyCarReflections());
    const t0 = performance.now();
    while (!this.disposed && !this.scene.isReady() && performance.now() - t0 < READY_TIMEOUT_MS) await sleep(60);
    return !this.disposed;
  }

  /** Shows (or repaints) the turntable car at the start line; a class change rebuilds it. */
  setCar(classId: CarClassId, color: readonly [number, number, number]): void {
    if (this.disposed) return;
    const c = new Color3(color[0], color[1], color[2]);
    this.carWanted = true;
    if (this.car && this.car.spec.classId === classId) {
      (this.car.model.materials[0] as PBRMaterial).albedoColor = c; // materials[0] is the paint (CarModel)
      return;
    }
    this.car?.dispose();
    this.car = buildShowroomCar(this.scene, classId, c);
    // casts into the map's shadow cascades like a raced car (disposing the meshes takes them off the caster list)
    const sg = this.env?.shadows;
    for (const m of this.car.model.meshes) {
      sg?.addShadowCaster(m, false);
      m.receiveShadows = true;
    }
    if (this.env) this.car.model.setPaintEnvScale(this.env.paintEnvScale);
    this.applyCarReflections();
  }

  /**
   * No probe behind the menu, so the car reflects the sky through Environment.reflectionEnv(): a lookup by the
   * reflected view direction that stays put while the car turns. The scene environment fallback would glue the
   * reflections to the car (see reflectionEnv). Before the environment is ready this keeps the scene fallback.
   */
  private applyCarReflections(): void {
    const car = this.car;
    const tex = this.env?.reflectionEnv() ?? null;
    if (!car || this.disposed) return;
    car.model.setEnvironmentTexture(tex);
  }

  /** Not shown any more but kept: the car goes (the shown scene owns it) and the post-processing targets are released. */
  park(): void {
    if (this.disposed) return;
    this.car?.dispose();
    this.car = null;
    this.carWanted = false;
    this.carMix = 0;
    if (RELEASE_POST_WHEN_PARKED && this.post) {
      this.post.dispose();
      this.post = null;
    }
  }

  /** About to be shown: gives the post-processing back when it was released. Returns true when it was recreated. */
  unpark(): boolean {
    if (this.disposed || this.post || !this.graphics.post) return false;
    this.post = new PostProcessing(this.scene, this.camera, this.graphics, this.map.theme, { backdrop: true });
    return true;
  }

  /** Estimated memory of this scene (see SceneMemory). */
  memory(): SceneMemory {
    let texBytes = 0;
    let n = 0;
    const seen = new Set<unknown>();
    for (const t of this.scene.textures) {
      const it = t.getInternalTexture();
      if (!it || seen.has(it)) continue;
      seen.add(it);
      if (!it.width || !it.height) continue;
      n++;
      // type: 1 float, 2 half float, else 8 bit RGBA; cube maps carry 6 faces and a mip chain
      const bpp = it.type === 1 ? 16 : it.type === 2 ? 8 : 4;
      const mips = it.generateMipMaps || it.isCube ? 4 / 3 : 1;
      texBytes += it.width * it.height * (it.isCube ? 6 : 1) * (it.depth || 1) * bpp * mips;
    }
    let geoBytes = 0;
    const geos = new Set<Geometry>();
    for (const m of this.scene.meshes) {
      const mm = m as unknown as { geometry?: Geometry | null; thinInstanceCount?: number };
      geoBytes += (mm.thinInstanceCount ?? 0) * 64;
      const geo = mm.geometry;
      if (!geo || geos.has(geo)) continue;
      geos.add(geo);
      try {
        const vbs = geo.getVertexBuffers();
        for (const k in vbs ?? {}) {
          const d = vbs?.[k]?.getData();
          if (!d) continue;
          geoBytes += ArrayBuffer.isView(d)
            ? d.byteLength
            : Array.isArray(d)
              ? d.length * 4
              : (d as ArrayBuffer).byteLength;
        }
        geoBytes += (geo.getIndices()?.length ?? 0) * 4;
      } catch {
        /* estimate only */
      }
    }
    const e = this.engine;
    const postBytes = this.post ? e.getRenderWidth() * e.getRenderHeight() * 8 * 6 : 0;
    const total = (texBytes + geoBytes + postBytes) / MB;
    return {
      map: this.map.id,
      textures: n,
      textureMB: r1(texBytes / MB),
      geometryMB: r1(geoBytes / MB),
      postMB: r1(postBytes / MB),
      totalMB: r1(total),
      heapMB: this.heapMB === null ? null : r1(this.heapMB),
      buildMs: Math.round(this.buildMs),
    };
  }

  /** Back to the flyover (the car is removed once the camera has left it). */
  clearCar(): void {
    this.carWanted = false;
  }

  /** Moves the camera along the lap and renders one frame. */
  frame(dt: number): void {
    if (this.disposed) return;
    this.update(Math.min(dt, 0.1));
    this.scene.render();
  }

  private update(dt: number): void {
    const track = this.track;
    if (!track) return;
    this.t += dt;
    this.s = (this.s + FLY_SPEED * dt) % track.length;
    let lateral = (track.halfWidth + 3) * (1 + 0.25 * Math.sin(this.t * 0.13));
    if (this.map.city) {
      // city maps: stay inside the street (road + sidewalk), buildings start at the sidewalk's outer edge
      const idx = Math.min(track.waypoints.length - 1, Math.floor((this.s / track.length) * track.waypoints.length));
      lateral = Math.min(lateral, track.halfWidthAt(idx) + this.map.city.sidewalk - 1.5);
    }
    const side = track.spotAt(this.s, lateral).position;
    const ahead = track.spotAt((this.s + 55) % track.length, -1.5).position;
    const ground = track.heightAt(side.x, side.z, side.y);
    this.pos.set(side.x, Math.max(side.y + 8 + 2 * Math.sin(this.t * 0.1), ground + 3), side.z);
    this.look.set(ahead.x, ahead.y + 1.2, ahead.z);
    if (this.car || this.carMix > 0) this.blendCar(dt);
    this.camera.position.copyFrom(this.pos);
    this.camera.setTarget(this.look);
  }

  /** Turns the car, then eases the flyover pose (this.pos / this.look) toward the car shot and back. */
  private blendCar(dt: number): void {
    const track = this.track;
    const car = this.car;
    if (!track || !car) return;
    this.carMix = Math.min(1, Math.max(0, this.carMix + (this.carWanted ? 1 : -1) * CAR_CAM.blendSpeed * dt));
    if (!this.carWanted && this.carMix === 0) {
      car.dispose();
      this.car = null;
      return;
    }
    const spot = track.spawn;
    const h = spot.heading;
    const fx = Math.sin(h);
    const fz = Math.cos(h);
    const { spin, frame } = this.turntable;
    spin.advance(dt, TURNTABLE_SPIN);
    car.root.position.copyFrom(spot.position);
    car.root.rotation.y = h + spin.yaw;
    car.update();
    // Framed for 16:9 with the menu panels at the sides; narrower windows back the camera off so the car stays clear
    // of the panels (the vertical fov is fixed, so the visible width shrinks with the aspect ratio). With a stage
    // frame (online lobby) the pull-back fits the car into the stage's width instead.
    const aspect = this.scene.getEngine().getAspectRatio(this.camera);
    const narrow = CAR_CAM.refAspect / Math.max(0.5, aspect);
    const k = frame
      ? Math.min(CAR_CAM.stageMaxPullBack, Math.max(1, (narrow * CAR_CAM.stageShare) / Math.max(0.05, frame.width)))
      : Math.min(CAR_CAM.maxPullBack, Math.max(1, narrow));
    const px = spot.position.x + (fx * CAR_CAM.ahead + fz * CAR_CAM.side) * k;
    const pz = spot.position.z + (fz * CAR_CAM.ahead - fx * CAR_CAM.side) * k;
    const py = Math.max(
      spot.position.y + CAR_CAM.height * (0.5 + 0.5 * k),
      track.heightAt(px, pz, spot.position.y) + 1,
    );
    this.carPos.set(px, py, pz);
    this.carLook.set(spot.position.x, spot.position.y + CAR_CAM.lookHeight, spot.position.z);
    if (frame) {
      // aim beside the car so it shows at the stage's centre: an NDC x offset o needs the look point moved by
      // o * d * tan(hfov / 2) against the camera's right vector (horizontal; d = horizontal distance to the car)
      const o = 2 * frame.centerX - 1;
      const dx = this.carLook.x - px;
      const dz = this.carLook.z - pz;
      // the offset over d, applied along right = (dz, 0, -dx) / d (Babylon is left-handed)
      const shift = o * Math.tan(this.camera.fov / 2) * aspect;
      this.carLook.x -= dz * shift;
      this.carLook.z += dx * shift;
      if (frame.centerY !== undefined) {
        // NDC y offset (up positive): aim below the car so it shows higher, by oy * d * tan(vfov / 2)
        const oy = Math.max(-0.8, Math.min(0.8, 1 - 2 * frame.centerY));
        const d = Math.hypot(dx, dz, this.carLook.y - py);
        this.carLook.y -= oy * d * Math.tan(this.camera.fov / 2);
      }
    }
    const m = this.carMix * this.carMix * (3 - 2 * this.carMix);
    Vector3.LerpToRef(this.pos, this.carPos, m, this.pos);
    Vector3.LerpToRef(this.look, this.carLook, m, this.look);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.car?.dispose();
    this.car = null;
    this.post?.dispose();
    this.scenery?.dispose();
    this.dressing?.dispose();
    this.env?.dispose();
    this.track?.dispose();
    this.post = null;
    this.scenery = null;
    this.dressing = null;
    this.env = null;
    this.track = null;
    this.scene.dispose();
  }
}

/** A scene being built: for the user's selection (`user`, presented when ready) or in the background (cached only). */
interface Job {
  scene: BackdropScene;
  map: MapDefinition;
  user: boolean;
  token: number;
  t0: number;
  heap0: number | null;
}

export class Backdrop3D implements MenuBackdrop {
  private current: BackdropScene | null = null;
  /** Built scenes by map id, the shown one included (not while a settings rebuild replaces it). */
  private readonly cache = new Map<string, BackdropScene>();
  /** The user's build (selected map not built yet). */
  private pending: Job | null = null;
  /** The background prebuild (at most one, never together with a user build). */
  private background: Job | null = null;
  /** Maps whose background build failed (not retried until the graphics change). */
  private readonly failed = new Set<string>();
  /** Swaps (fade out, switch, fade in) in flight. */
  private swaps = 0;
  private active = false;
  private mapId = "";
  private carReq: { classId: CarClassId; color: readonly [number, number, number] } | null = null;
  private readonly turntable: Turntable = { spin: new TurntableSpin(), frame: null };
  private token = 0;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private bgTimer: ReturnType<typeof setTimeout> | null = null;
  /** First-scene settle tracking (see whenSettled), re-armed each time the menu is entered. */
  private settledDone = false;
  private settledResolve: (() => void) | null = null;
  private settledPromise: Promise<void>;
  private shownFrames = 0;
  private firstFrameAt = 0;
  private frameTotal = 0;
  /** preloadAll(): the parked scene rendered instead of the shown one (behind the boot splash), and its run id. */
  private warmTarget: BackdropScene | null = null;
  private preloading = false;
  private preloadRun = 0;
  private covered: () => boolean = () => true;

  constructor(
    private readonly engine: AbstractEngine,
    private readonly getAssets: () => Promise<AssetLibrary>,
    private readonly getGraphics: () => GraphicsConfig,
  ) {
    this.settledPromise = new Promise<void>((r) => (this.settledResolve = r));
  }

  /**
   * Resolves once the first backdrop scene of this menu visit (boot, or back from a race) is shown and has rendered a
   * few frames (SETTLE_FRAMES and SETTLE_MS after the first one), so its first-frame shader / pipeline stutter is over.
   * Also resolves when the backdrop is hidden first. Read it after show() of the visit.
   */
  whenSettled(): Promise<void> {
    return this.settledPromise;
  }

  /** Map of the scene being shown (null before the first one is ready). */
  get readyMapId(): string | null {
    return this.current && !this.current.disposed ? this.current.map.id : null;
  }

  /** A user-requested scene is being built or swapped in (a background prebuild does not count). */
  get busy(): boolean {
    return this.pending !== null || this.swaps > 0;
  }

  /** Debug: how many backdrop scenes exist right now (shown + cached + being built). */
  get sceneCount(): number {
    const all = new Set<BackdropScene>(this.cache.values());
    if (this.current) all.add(this.current);
    if (this.pending) all.add(this.pending.scene);
    if (this.background) all.add(this.background.scene);
    return all.size;
  }

  /** Debug: ids of the built (cached) scenes, the shown one included. */
  get cachedMaps(): string[] {
    return [...this.cache.keys()];
  }

  /** Debug: a background build is running or more maps are waiting to be prebuilt. */
  get backgroundPending(): boolean {
    return this.active && (this.background !== null || this.rebuildTimer !== null || this.nextBackgroundMap() !== null);
  }

  /** Debug: estimated memory per built scene. */
  memoryReport(): SceneMemory[] {
    const list = [...this.cache.values()];
    if (this.current && !list.includes(this.current)) list.push(this.current);
    return list.map((s) => s.memory());
  }

  /** Debug (loadProbe): drops every cached scene but the shown one, so the next switches are cold. */
  purgeCache(): void {
    this.cancelBackground();
    for (const s of [...this.cache.values()]) if (s !== this.current) this.drop(s);
    this.failed.clear();
    this.scheduleBackground();
  }

  /**
   * Boot: builds every menu map the cache cap allows (large slice budget: nothing visible animates, the boot splash
   * covers the canvas) and renders each one a few frames with its post-processing, so the first show of a parked map no
   * longer compiles pipelines. Call after whenSettled(), while the splash is still up; `covered` says whether it still
   * is (a parked scene is only rendered while it is). Resolves when done, when the backdrop is hidden, the splash went
   * away or the user picked a map meanwhile (then the normal background prebuild carries on).
   */
  async preloadAll(
    onProgress?: (done: number, total: number) => void,
    covered: () => boolean = () => true,
  ): Promise<void> {
    if (!this.active || !this.current || this.preloading) return;
    const run = ++this.preloadRun;
    this.covered = covered;
    const alive = (): boolean =>
      run === this.preloadRun && this.active && this.current !== null && !this.busy && covered();
    this.preloading = true;
    this.cancelBackground();
    const t0 = performance.now();
    const total = Math.min(this.cap(), MAPS.length);
    try {
      onProgress?.(this.cache.size, total);
      for (let map = this.nextBackgroundMap(); map && alive(); map = this.nextBackgroundMap()) {
        const scene = new BackdropScene(this.engine, map, backdropGraphics(this.getGraphics()), this.turntable);
        const job: Job = { scene, map, user: false, token: 0, t0: performance.now(), heap0: heapUsed() };
        let ok = false;
        try {
          ok = await scene.build(this.getAssets, true, LOAD_SLICE_MS);
        } catch (e) {
          console.error(`[Backdrop3D] preload of ${map.id} failed`, e);
        }
        scene.buildMs = performance.now() - job.t0;
        if (!ok || scene.disposed || !alive() || !this.fresh(scene)) {
          scene.dispose();
          if (!ok) this.failed.add(map.id);
          continue;
        }
        this.logBuild(job);
        // warm: render it a few frames (post included) in place of the shown scene, then park it
        this.warmTarget = scene;
        await this.waitFrames(PRELOAD_WARM_FRAMES, PRELOAD_WARM_TIMEOUT_MS);
        this.warmTarget = null;
        if (!alive() || scene.disposed) {
          scene.dispose();
          continue;
        }
        scene.usedAt = performance.now() - 1; // older than the shown one (LRU)
        scene.park();
        this.cache.set(map.id, scene);
        this.enforceCap();
        onProgress?.(this.cache.size, total);
      }
      if (run === this.preloadRun)
        devLog(
          `[Backdrop3D] boot preload: [${this.cachedMaps.join(", ")}] in ${Math.round(performance.now() - t0)} ms`,
        );
    } finally {
      if (run === this.preloadRun) {
        this.warmTarget = null;
        this.preloading = false;
        this.scheduleBackground(); // anything left (a failed or superseded build) continues the normal way
      }
    }
  }

  show(mapId: string): void {
    if (!this.active && this.settledDone) {
      // entering the menu again (hide() disposed everything): a new visit settles anew
      this.settledDone = false;
      this.shownFrames = 0;
      this.firstFrameAt = 0;
      this.settledPromise = new Promise<void>((r) => (this.settledResolve = r));
    }
    this.active = true;
    this.mapId = mapId;
    const cached = this.cache.get(mapId);
    if (cached && !cached.disposed && this.fresh(cached)) {
      if (cached === this.current) {
        if (this.pending) {
          this.token++; // back to the shown map: the build for the other one is not wanted any more
          this.pending.scene.dispose();
          this.pending = null;
        } else if (this.swaps > 0) this.token++;
        this.scheduleBackground();
        return;
      }
      this.pending?.scene.dispose();
      this.pending = null;
      void this.present(cached, ++this.token, SWAP_OUT_MS, SWAP_IN_MS);
      return;
    }
    if (this.pending?.map.id === mapId) return;
    if (this.background?.map.id === mapId) {
      // the background build of this very map is the user's now: let it finish, it presents itself when ready
      const job = this.background;
      this.background = null;
      this.pending?.scene.dispose();
      job.user = true;
      job.token = ++this.token;
      this.pending = job;
      return;
    }
    this.startUser(mapId);
  }

  showCar(classId: CarClassId, color: readonly [number, number, number]): void {
    this.carReq = { classId, color };
    this.current?.setCar(classId, color);
  }

  frameCar(frame: CarFrame | null): void {
    this.turntable.frame = frame;
  }

  dragYaw(deltaRad: number): void {
    this.turntable.spin.drag(deltaRad);
  }

  hideCar(): void {
    this.carReq = null;
    this.current?.clearCar();
  }

  /** Leaving the menu: frees EVERYTHING synchronously (the race needs the GPU memory). */
  hide(): void {
    this.active = false;
    this.preloadRun++;
    this.preloading = false;
    this.warmTarget = null;
    this.carReq = null;
    this.token++;
    this.clearTimer();
    this.clearBgTimer();
    this.pending?.scene.dispose();
    this.pending = null;
    this.background?.scene.dispose();
    this.background = null;
    for (const s of this.cache.values()) s.dispose();
    this.cache.clear();
    this.current?.dispose();
    this.current = null;
    this.shownFrames = 0;
    this.firstFrameAt = 0;
    this.markSettled();
    void this.fadeCanvas(1, 0); // the race shares the canvas: never leave it faded
  }

  /** Renders the backdrop (only the shown scene). Returns true when something was drawn. */
  frame(dt: number): boolean {
    if (!this.active || !this.current) return false;
    // boot preload: a parked scene renders instead (the splash covers the canvas) so its pipelines compile there
    const warm = this.warmTarget && !this.warmTarget.disposed && this.covered() ? this.warmTarget : null;
    (warm ?? this.current).frame(dt);
    this.frameTotal++;
    if (warm) return true;
    if (!this.settledDone) {
      const now = performance.now();
      if (this.firstFrameAt === 0) this.firstFrameAt = now;
      if (++this.shownFrames >= SETTLE_FRAMES && now - this.firstFrameAt >= SETTLE_MS) {
        this.markSettled();
        this.scheduleBackground();
      }
    }
    return true;
  }

  /** Graphics settings changed: drop the stale cached scenes and rebuild the shown map first (debounced). */
  settingsChanged(): void {
    if (!this.active || !this.current) return;
    this.clearTimer();
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      if (!this.active || !this.current) return;
      const key = this.keyOf();
      for (const s of [...this.cache.values()]) if (s !== this.current && !this.fresh(s, key)) this.drop(s);
      if (this.background && JSON.stringify(this.background.scene.graphics) !== key) this.cancelBackground();
      const ref = this.pending?.scene ?? this.current;
      if (JSON.stringify(ref.graphics) !== key) {
        this.cancelBackground();
        for (const s of [...this.cache.values()]) if (s !== this.current) this.drop(s);
        this.cache.clear(); // the shown (stale) scene keeps rendering until its replacement is presented
        this.failed.clear();
        this.startUser(this.mapId);
      } else this.scheduleBackground();
    }, REBUILD_DEBOUNCE_MS);
  }

  dispose(): void {
    this.hide();
  }

  // ------------------------------------------------------------------ cache

  private keyOf(): string {
    return JSON.stringify(backdropGraphics(this.getGraphics()));
  }

  private fresh(s: BackdropScene, key = this.keyOf()): boolean {
    return JSON.stringify(s.graphics) === key;
  }

  /** Built scenes kept for the current graphics preset. */
  private cap(): number {
    return Math.max(1, CACHE_CAP[this.getGraphics().preset] ?? MAPS.length);
  }

  private drop(s: BackdropScene): void {
    if (this.cache.get(s.map.id) === s) this.cache.delete(s.map.id);
    s.dispose();
  }

  /** LRU eviction down to the cap; the shown scene is never evicted. */
  private enforceCap(): void {
    const cap = this.cap();
    while (this.cache.size > cap) {
      let victim: BackdropScene | null = null;
      for (const s of this.cache.values()) if (s !== this.current && (!victim || s.usedAt < victim.usedAt)) victim = s;
      if (!victim) break;
      devLog(`[Backdrop3D] cache over cap ${cap}: evicting ${victim.map.id}`);
      this.drop(victim);
    }
  }

  // ------------------------------------------------------------------ settle

  private markSettled(): void {
    if (this.settledDone) return;
    this.settledDone = true;
    this.settledResolve?.();
    this.settledResolve = null;
  }

  private waitFrames(n: number, timeoutMs: number): Promise<void> {
    const target = this.frameTotal + n;
    const t0 = performance.now();
    return new Promise((resolve) => {
      const tick = (): void => {
        if (this.frameTotal >= target || !this.active || performance.now() - t0 > timeoutMs) resolve();
        else setTimeout(tick, 16);
      };
      tick();
    });
  }

  // ------------------------------------------------------------------ builds

  private clearTimer(): void {
    if (this.rebuildTimer !== null) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = null;
  }

  private clearBgTimer(): void {
    if (this.bgTimer !== null) clearTimeout(this.bgTimer);
    this.bgTimer = null;
  }

  /** Map switch: the canvas dips to the menu background and back instead of a hard cut (CSS opacity, compositor-only;
   *  reduced motion: instant). Resolves when the transition is over. */
  private fadeCanvas(opacity: number, ms: number): Promise<void> {
    const canvas = this.engine.getRenderingCanvas();
    if (!canvas || typeof window === "undefined") return Promise.resolve();
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const t = reduced ? 0 : ms;
    canvas.style.transition = t > 0 ? `opacity ${t}ms ease` : "";
    canvas.style.opacity = opacity >= 1 ? "" : String(opacity);
    return t > 0 ? new Promise((r) => setTimeout(r, t)) : Promise.resolve();
  }

  /** The next map to prebuild: nearest to the shown one in the menu order (the one after it first), under the cap. */
  private nextBackgroundMap(): MapDefinition | null {
    const cur = this.current;
    if (!cur || this.cache.size >= this.cap()) return null;
    const at = Math.max(
      0,
      MAPS.findIndex((m) => m.id === cur.map.id),
    );
    const order = MAPS.map((m, i) => ({ m, d: Math.abs(i - at), i })).sort((a, b) => a.d - b.d || b.i - a.i);
    for (const { m } of order) if (!this.cache.has(m.id) && !this.failed.has(m.id)) return m;
    return null;
  }

  private scheduleBackground(delayMs = BG_START_DELAY_MS): void {
    if (!this.active || !this.settledDone || this.preloading) return; // the first settle schedules it; preloadAll owns it
    this.clearBgTimer();
    this.bgTimer = setTimeout(() => {
      this.bgTimer = null;
      this.runBackground();
    }, delayMs);
  }

  private runBackground(): void {
    if (
      !this.active ||
      !this.current ||
      this.pending ||
      this.background ||
      this.swaps > 0 ||
      this.rebuildTimer !== null
    )
      return;
    const map = this.nextBackgroundMap();
    if (!map) return;
    const scene = new BackdropScene(this.engine, map, backdropGraphics(this.getGraphics()), this.turntable);
    const job: Job = { scene, map, user: false, token: 0, t0: performance.now(), heap0: heapUsed() };
    this.background = job;
    this.runJob(job);
  }

  private cancelBackground(): void {
    this.clearBgTimer();
    if (!this.background) return;
    this.background.scene.dispose(); // the build stops at its next safe point and resolves false
    this.background = null;
  }

  /** The user selected a map that is not built: it takes priority over the background build (which is cancelled). */
  private startUser(mapId: string): void {
    const map = getMap(mapId);
    if (!map) return;
    const token = ++this.token;
    this.pending?.scene.dispose();
    this.cancelBackground();
    const scene = new BackdropScene(this.engine, map, backdropGraphics(this.getGraphics()), this.turntable);
    const job: Job = { scene, map, user: true, token, t0: performance.now(), heap0: heapUsed() };
    this.pending = job;
    this.runJob(job);
  }

  private runJob(job: Job): void {
    // a background scene is built without post-processing (it gets it when shown), so it holds no screen-sized targets
    void job.scene
      .build(this.getAssets, job.user)
      .then((ok) => this.jobDone(job, ok))
      .catch((e: unknown) => {
        console.error(`[Backdrop3D] build of ${job.map.id} failed`, e);
        job.scene.dispose();
        if (this.pending === job) {
          this.pending = null;
          if (this.swaps === 0) void this.fadeCanvas(1, 0);
        }
        if (this.background === job) {
          this.background = null;
          this.failed.add(job.map.id);
          this.scheduleBackground(BG_GAP_MS);
        }
      });
  }

  private async jobDone(job: Job, ok: boolean): Promise<void> {
    const { scene } = job;
    scene.buildMs = performance.now() - job.t0;
    const h1 = heapUsed();
    scene.heapMB = h1 !== null && job.heap0 !== null ? (h1 - job.heap0) / MB : null;
    if (ok && !scene.disposed) {
      scene.usedAt = performance.now();
      this.logBuild(job);
    }
    if (job.user) {
      if (!ok || scene.disposed || job.token !== this.token || !this.active) {
        scene.dispose();
        if (this.pending === job) this.pending = null;
        if (this.swaps === 0) void this.fadeCanvas(1, 0);
        return;
      }
      const shown = await this.present(scene, job.token, FADE_OUT_MS, FADE_IN_MS);
      if (this.pending === job) this.pending = null;
      if (!shown) scene.dispose();
      return;
    }
    // background build: cache it (parked) when it is still wanted
    if (this.background === job) this.background = null;
    if (!ok || scene.disposed || !this.active || !this.fresh(scene)) {
      scene.dispose();
      if (this.active && !ok) this.scheduleBackground(BG_GAP_MS);
      return;
    }
    scene.park();
    this.cache.set(job.map.id, scene);
    this.enforceCap();
    this.scheduleBackground(BG_GAP_MS);
  }

  private logBuild(job: Job): void {
    const m = job.scene.memory();
    const heap = m.heapMB === null ? "n/a" : `${m.heapMB >= 0 ? "+" : ""}${m.heapMB} MB`;
    devLog(
      `[Backdrop3D] built ${job.map.id} in ${m.buildMs} ms (${job.user ? "selected" : "background"}): ` +
        `${m.textures} textures ~${m.textureMB} MB, geometry ~${m.geometryMB} MB, post ~${m.postMB} MB, JS heap ${heap}; ` +
        `cached before: [${[...this.cache.keys()].join(", ")}] cap ${this.cap()}`,
    );
  }

  /**
   * Shows `next` (built, or cached and parked): the old scene keeps rendering while the canvas dips out, then the swap
   * (the old one is parked or disposed, the car moves to the new one), a few warm-up frames under the dip when the
   * post-processing was recreated, then the dip fades back in. Resolves false when it was superseded.
   */
  private async present(next: BackdropScene, token: number, outMs: number, inMs: number): Promise<boolean> {
    this.swaps++;
    try {
      if (this.current && token === this.token && this.active) await this.fadeCanvas(0, outMs); // old map keeps flying
      if (token !== this.token || !this.active || next.disposed) {
        if (this.swaps === 1) void this.fadeCanvas(1, 0);
        return false;
      }
      if (this.pending?.scene === next) this.pending = null;
      const t0 = performance.now();
      const old = this.current;
      const recreated = next.unpark();
      const prior = this.cache.get(next.map.id);
      if (prior && prior !== next) {
        this.cache.delete(next.map.id);
        if (prior !== old) prior.dispose();
      }
      if (old && old !== next) {
        if (this.cache.get(old.map.id) === old && this.fresh(old)) old.park();
        else this.drop(old);
      }
      this.cache.set(next.map.id, next);
      this.current = next;
      next.usedAt = performance.now();
      if (this.carReq) next.setCar(this.carReq.classId, this.carReq.color);
      this.enforceCap();
      if (recreated) {
        await this.waitFrames(SWAP_WARM_FRAMES, SWAP_WARM_TIMEOUT_MS);
        devLog(
          `[Backdrop3D] swapped to ${next.map.id} (post recreated, swap + warm-up ${Math.round(performance.now() - t0)} ms)`,
        );
      }
      void this.fadeCanvas(1, inMs);
      this.scheduleBackground();
      return true;
    } finally {
      this.swaps--;
    }
  }
}
