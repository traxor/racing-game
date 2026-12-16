// Backdrop3D: the 3D scenes behind the menu, installed with App.setMenuBackdrop. Two views:
//  - the map (BackdropScene): a lightweight, physics-free scene of one map (road, terrain, scenery, sky/HDR theme,
//    post-processing without SSAO / motion blur) with a slow flyover camera along the track;
//  - the garage (garage/GarageScene.ts): a room with the player's car on a turntable, shown while a car is wanted
//    (showCar: the garage, the race setup, the lobby).
//
// One map per menu visit: show(mapId) when the menu is entered builds both behind the boot splash, and they stay until
// hide(). Picking another map (or moving between menu and lobby) does not touch them, so nothing is built or compiled
// while the menu is visible; changing view is a short canvas dip. Only a graphics settings change rebuilds them: the old
// pair keeps rendering until the new one is ready. hide() disposes everything synchronously (a build in flight too), so
// the race scene and the backdrop are never alive together.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { GraphicsConfig } from "../../app/GraphicsConfig";
import type { MenuBackdrop } from "../../app/App";
import type { AssetLibrary } from "../../assets/AssetLibrary";
import { createEnvironment } from "../../effects/Environment";
import type { Environment } from "../../effects/Environment";
import { PostProcessing } from "../../effects/PostProcessing";
import { applyRenderScale } from "../../effects/RenderScale";
import { getMap } from "../../maps";
import type { MapDefinition } from "../../maps/types";
import { SliceCancelled, Slicer, MENU_SLICE_MS, LOAD_SLICE_MS, yieldToPaint } from "../../core/slicing";
import type { BuildPacing } from "../../core/slicing";
import { Track } from "../../track/Track";
import type { Geometry } from "@babylonjs/core/Meshes/geometry";
import { cameraFar } from "../../vehicle/CarCamera";
import type { CarClassId } from "../../vehicle/CarClass";
import { TurntableSpin } from "./turntable";
import { GarageScene } from "./garage/GarageScene";
import type { Turntable } from "./garage/GarageScene";
import type { CarFrame } from "./garage/garageCamera";
import { devLog } from "../../app/devLog";

/** Fade of a rebuild after a settings change: out (old scene) and in (new scene), ms. */
const FADE_OUT_MS = 160;
const FADE_IN_MS = 260;
/** Frames a view renders under a canvas dip before it fades in. */
const VIEW_WARM_FRAMES = 3;
const WARM_TIMEOUT_MS = 400;
/** Behind the splash each view renders at least this many frames and this long (shader compiles), or until the timeout. */
const SETTLE_FRAMES = 8;
const SETTLE_MS = 250;
const SETTLE_TIMEOUT_MS = 4000;
/** Changing view (map <-> garage): the canvas dips out and in, ms. */
const VIEW_OUT_MS = 120;
const VIEW_IN_MS = 220;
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

/** Rough memory cost of one built scene (GPU numbers are estimates from texture / buffer sizes). */
export interface SceneMemory {
  /** The map's id, or "garage". */
  name: string;
  textures: number;
  textureMB: number;
  geometryMB: number;
  /** Post-processing render targets: screen sized, half-float, ~6 targets. */
  postMB: number;
  totalMB: number;
}

const MB = 1024 * 1024;
const r1 = (v: number): number => Math.round(v * 10) / 10;
const heapUsed = (): number | null => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return m ? m.usedJSHeapSize : null;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Estimated memory of a scene (see SceneMemory). */
function sceneMemory(scene: Scene, name: string, post: boolean): SceneMemory {
  let texBytes = 0;
  let n = 0;
  const seen = new Set<unknown>();
  for (const t of scene.textures) {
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
  for (const m of scene.meshes) {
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
  const e = scene.getEngine();
  const postBytes = post ? e.getRenderWidth() * e.getRenderHeight() * 8 * 6 : 0;
  return {
    name,
    textures: n,
    textureMB: r1(texBytes / MB),
    geometryMB: r1(geoBytes / MB),
    postMB: r1(postBytes / MB),
    totalMB: r1((texBytes + geoBytes + postBytes) / MB),
  };
}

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
  private t = 0;
  private s: number;
  private readonly pos = new Vector3();
  private readonly look = new Vector3();

  constructor(
    engine: AbstractEngine,
    readonly map: MapDefinition,
    readonly graphics: GraphicsConfig,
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
  async build(assets: AssetLibrary | null, pacing: BuildPacing): Promise<boolean> {
    const { scene, map, graphics: g } = this;
    this.env = createEnvironment(scene, g, map.theme);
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
    if (g.post) this.post = new PostProcessing(scene, this.camera, g, map.theme, { backdrop: true });
    // A procedural sky needs this scene to render before its IBL exists, which only happens once it is
    // the visible one; only HDR maps (loaded without rendering) are worth waiting for.
    if (map.theme.envFile) await Promise.race([this.env.ready, sleep(READY_TIMEOUT_MS)]);
    return !this.disposed;
  }

  memory(): SceneMemory {
    return sceneMemory(this.scene, this.map.id, this.post !== null);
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
    this.camera.position.copyFrom(this.pos);
    this.camera.setTarget(this.look);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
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

/** scene.isReady() would prepare every shader in one 100-370 ms block: mesh by mesh in slices, then wait for the rest. */
async function prepareShaders(scene: Scene, slicer: Slicer, gone: () => boolean): Promise<void> {
  slicer.begin();
  for (const m of [...scene.meshes]) {
    if (gone()) return;
    if (m.isDisposed() || !m.isEnabled()) continue;
    m.isReady(true);
    if (slicer.due()) await slicer.yield();
  }
  const t0 = performance.now();
  while (!gone() && !scene.isReady() && performance.now() - t0 < READY_TIMEOUT_MS) await sleep(60);
}

type View = "map" | "garage";
interface CarChoice {
  classId: CarClassId;
  color: readonly [number, number, number];
}

/** The two scenes of a menu visit, built, shown and disposed together. */
class ScenePair {
  disposed = false;
  readonly garage: GarageScene;
  readonly map: BackdropScene;

  constructor(
    private readonly engine: AbstractEngine,
    map: MapDefinition,
    readonly graphics: GraphicsConfig,
    turntable: Turntable,
  ) {
    this.map = new BackdropScene(engine, map, graphics);
    this.garage = new GarageScene(engine, graphics, turntable);
  }

  /** Resolves true when both can render, false when disposed meanwhile (a superseded build stops at a safe point). */
  async build(getAssets: () => Promise<AssetLibrary>, sliceMs: number): Promise<boolean> {
    applyRenderScale(this.engine, this.graphics.renderScale);
    // behind the menu the yield must let the browser paint (see yieldToPaint); behind the splash throughput matters
    const slicer = sliceMs === MENU_SLICE_MS ? new Slicer(sliceMs, yieldToPaint) : new Slicer(sliceMs);
    const gone = (): boolean => this.disposed;
    const pacing: BuildPacing = { slicer, isCancelled: gone };
    let assets: AssetLibrary | null = null;
    try {
      assets = await getAssets();
    } catch (e) {
      console.error("[Backdrop3D] assets unavailable; continuing with placeholder visuals", e);
    }
    if (this.disposed) return false;
    for (const view of [this.map, this.garage]) {
      if (!(await view.build(assets, pacing))) return false;
      await prepareShaders(view.scene, slicer, gone);
    }
    return !this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.map.dispose();
    this.garage.dispose();
  }
}

export class Backdrop3D implements MenuBackdrop {
  private current: ScenePair | null = null;
  /** The pair being built: the first one of a visit, or the replacement after a settings change. */
  private pending: ScenePair | null = null;
  private active = false;
  /** The map of this menu visit. */
  private mapId = "";
  /** The view drawn now, and the one the menu wants (a car is shown: the garage). */
  private view: View = "map";
  private carReq: CarChoice | null = null;
  private switching = false;
  private readonly turntable: Turntable = { spin: new TurntableSpin(), frame: null };
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  /** First-frames tracking (see whenSettled), re-armed each time the menu is entered. */
  private settledDone = false;
  private settledResolve: (() => void) | null = null;
  private settledPromise: Promise<void>;
  private frameTotal = 0;

  constructor(
    private readonly engine: AbstractEngine,
    private readonly getAssets: () => Promise<AssetLibrary>,
    private readonly getGraphics: () => GraphicsConfig,
    /** The player's car: on the turntable before a screen asks for one, so entering the garage builds nothing. */
    private readonly getCar: () => CarChoice,
  ) {
    this.settledPromise = new Promise<void>((r) => (this.settledResolve = r));
  }

  /**
   * Resolves once both views of this menu visit (boot, or back from a race) are built and have rendered a few frames, so
   * their first-frame shader / pipeline stutter is over. Also resolves when the backdrop is hidden first. Read it after
   * show() of the visit.
   */
  whenSettled(): Promise<void> {
    return this.settledPromise;
  }

  /** Map of the flyover (null before it is ready). */
  get readyMapId(): string | null {
    return this.current?.map.map.id ?? null;
  }

  /** Debug: the view being drawn. */
  get shownView(): View {
    return this.view;
  }

  /** A build or a view change is in flight. */
  get busy(): boolean {
    return this.pending !== null || this.switching;
  }

  /** Debug: estimated memory of the two scenes. */
  memoryReport(): SceneMemory[] {
    if (!this.current) return [];
    return [this.current.map.memory(), sceneMemory(this.current.garage.scene, "garage", this.graphicsPost())];
  }

  /** Entering the menu: builds `mapId` and the garage, shown until hide(). No effect while the menu is already shown. */
  show(mapId: string): void {
    if (this.active) return;
    if (this.settledDone) {
      // entering the menu again (hide() disposed everything): a new visit settles anew
      this.settledDone = false;
      this.settledPromise = new Promise<void>((r) => (this.settledResolve = r));
    }
    this.active = true;
    this.mapId = mapId;
    this.startBuild();
  }

  showCar(classId: CarClassId, color: readonly [number, number, number]): void {
    this.carReq = { classId, color };
    this.current?.garage.setCar(classId, color);
    void this.followView();
  }

  frameCar(frame: CarFrame | null): void {
    this.turntable.frame = frame;
  }

  dragYaw(deltaRad: number): void {
    this.turntable.spin.drag(deltaRad);
  }

  hideCar(): void {
    this.carReq = null;
    void this.followView();
  }

  /** Leaving the menu: frees EVERYTHING synchronously (the race needs the GPU memory). */
  hide(): void {
    this.active = false;
    this.carReq = null;
    this.clearTimer();
    this.pending?.dispose();
    this.pending = null;
    this.current?.dispose();
    this.current = null;
    this.markSettled();
    void this.fadeCanvas(1, 0); // the race shares the canvas: never leave it faded
  }

  /** Renders the shown view. Returns true when something was drawn. */
  frame(dt: number): boolean {
    if (!this.active || !this.current) return false;
    this.current[this.view].frame(dt);
    this.frameTotal++;
    return true;
  }

  /** Graphics settings changed: rebuild when they matter to the backdrop (debounced). */
  settingsChanged(): void {
    if (!this.active) return;
    this.clearTimer();
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      const newest = this.pending ?? this.current;
      if (!this.active || !newest) return;
      if (JSON.stringify(newest.graphics) !== JSON.stringify(backdropGraphics(this.getGraphics()))) this.startBuild();
    }, REBUILD_DEBOUNCE_MS);
  }

  dispose(): void {
    this.hide();
  }

  private graphicsPost(): boolean {
    return this.current?.graphics.post ?? false;
  }

  private wantedView(): View {
    return this.carReq ? "garage" : "map";
  }

  /** Moves to the wanted view under a canvas dip; quick screen changes are followed until the view is the wanted one. */
  private async followView(): Promise<void> {
    // while the first frames are drawn behind the splash, settle() owns the view and ends on the wanted one
    if (this.switching || !this.settledDone || !this.current || this.view === this.wantedView()) return;
    this.switching = true;
    while (this.active && this.view !== this.wantedView()) {
      await this.fadeCanvas(0, VIEW_OUT_MS);
      this.view = this.wantedView();
      await this.waitFrames(VIEW_WARM_FRAMES, WARM_TIMEOUT_MS);
    }
    this.switching = false;
    void this.fadeCanvas(1, this.active ? VIEW_IN_MS : 0);
  }

  /** Behind the splash: a few frames of each view, the wanted one last. */
  private async settle(pair: ScenePair): Promise<void> {
    for (const last of [false, true]) {
      const t0 = performance.now();
      const wanted = this.wantedView();
      this.view = last ? wanted : wanted === "map" ? "garage" : "map";
      await this.waitFrames(SETTLE_FRAMES, SETTLE_TIMEOUT_MS);
      await sleep(Math.max(0, SETTLE_MS - (performance.now() - t0)));
      if (this.current !== pair) return; // hidden (or a new visit, which settles itself)
    }
    this.markSettled();
    void this.followView(); // the screen changed during the last frames
  }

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

  private clearTimer(): void {
    if (this.rebuildTimer !== null) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = null;
  }

  /** The canvas dips to the menu background and back instead of a hard cut (CSS opacity, compositor-only;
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

  /** Builds the visit's scenes with the current settings; a build in flight is superseded. */
  private startBuild(): void {
    const map = getMap(this.mapId);
    if (!map) return;
    this.pending?.dispose(); // its build stops at the next safe point
    const pair = new ScenePair(this.engine, map, backdropGraphics(this.getGraphics()), this.turntable);
    this.pending = pair;
    void this.buildAndShow(pair).catch((e: unknown) => {
      console.error("[Backdrop3D] build failed", e);
      if (this.pending === pair) this.pending = null;
      if (this.current !== pair) pair.dispose();
      if (!this.current) this.markSettled(); // no backdrop: the menu still has to come out from behind the splash
      void this.fadeCanvas(1, 0);
    });
  }

  private async buildAndShow(pair: ScenePair): Promise<void> {
    const t0 = performance.now();
    const heap0 = heapUsed();
    // the first pair of a visit builds behind the splash (throughput), a rebuild behind the visible menu (small slices)
    const ok = await pair.build(this.getAssets, this.current ? MENU_SLICE_MS : LOAD_SLICE_MS);
    if (!ok || this.pending !== pair) {
      pair.dispose();
      if (this.pending === pair) this.pending = null;
      return;
    }
    this.logBuild(pair, performance.now() - t0, heap0);
    const swap = this.current !== null;
    if (swap) {
      await this.fadeCanvas(0, FADE_OUT_MS); // the old scenes keep rendering
      if (this.pending !== pair) {
        pair.dispose(); // superseded during the dip: the old pair stays until the newer build is ready
        void this.fadeCanvas(1, 0);
        return;
      }
    }
    this.current?.dispose();
    this.current = pair;
    this.pending = null;
    const car = this.carReq ?? this.getCar();
    pair.garage.setCar(car.classId, car.color);
    if (!swap) return this.settle(pair);
    await this.waitFrames(VIEW_WARM_FRAMES, WARM_TIMEOUT_MS);
    void this.fadeCanvas(1, this.active ? FADE_IN_MS : 0);
  }

  private logBuild(pair: ScenePair, ms: number, heap0: number | null): void {
    const heap1 = heapUsed();
    const heap = heap0 === null || heap1 === null ? "n/a" : `${r1((heap1 - heap0) / MB)} MB`;
    const part = (m: SceneMemory): string =>
      `${m.name}: ${m.textures} textures ~${m.textureMB} MB, geometry ~${m.geometryMB} MB`;
    devLog(
      `[Backdrop3D] built in ${Math.round(ms)} ms, JS heap ${heap}; ${part(pair.map.memory())}; ` +
        part(sceneMemory(pair.garage.scene, "garage", pair.graphics.post)),
    );
  }
}
