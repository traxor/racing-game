// Backdrop3D: the 3D scene behind the menu. A lightweight, physics-free scene of the selected map
// (road, terrain, scenery, sky/HDR theme, post-processing without SSAO / motion blur) with a slow
// flyover camera along the track. Installed with App.setMenuBackdrop.
//
// Lifecycle (see App): show(mapId) when the menu is entered or the selection changes, hide() when
// leaving the menu. hide() disposes everything synchronously, including a build that is still in
// flight, so the race scene and the backdrop are never alive together. Switching maps builds the new
// scene first and keeps rendering the old one until the new one is ready (no flash), then disposes it.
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
import { getMap } from "../../maps";
import type { MapDefinition } from "../../maps/types";
import { SliceCancelled, Slicer, MENU_SLICE_MS } from "../../core/slicing";
import type { BuildPacing } from "../../core/slicing";
import { Track } from "../../track/Track";
import { cameraFar } from "../../vehicle/CarCamera";
import type { CarClassId } from "../../vehicle/CarClass";
import { buildShowroomCar } from "../../vehicle/Showroom";
import type { ShowroomCar } from "../../vehicle/Showroom";

/** Map switch fade: out (old map) and in (new map), ms. */
const FADE_OUT_MS = 160;
const FADE_IN_MS = 260;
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
} as const;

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
  private t = 0;
  private s: number;
  /** Garage car: shown while `carWanted`; the camera blends flyover <-> car with `carMix` (0..1). */
  private car: ShowroomCar | null = null;
  private carWanted = false;
  private carMix = 0;
  private spin = 0;
  private readonly carPos = new Vector3();
  private readonly carLook = new Vector3();
  private readonly pos = new Vector3();
  private readonly look = new Vector3();

  constructor(
    private readonly engine: AbstractEngine,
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
  async build(getAssets: () => Promise<AssetLibrary>): Promise<boolean> {
    const { scene, map, graphics: g } = this;
    applyRenderScale(this.engine, g.renderScale);
    this.env = createEnvironment(scene, g, map.theme);
    // Everything heavy is time-sliced (core/slicing.ts, a small budget) so the previous backdrop keeps animating while
    // this one builds; a superseded build (dispose) stops at its next safe point.
    const pacing: BuildPacing = { slicer: new Slicer(MENU_SLICE_MS), isCancelled: () => this.disposed };
    let assets: AssetLibrary | null = null;
    try {
      assets = await getAssets();
    } catch (e) {
      console.error("[Backdrop3D] assets unavailable; continuing with placeholder visuals", e);
    }
    if (this.disposed) return false;
    try {
      const dataCache = assets ? await assets.memo("trackData", () => Promise.resolve(new Map<string, unknown>())) : undefined;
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
    this.spin += TURNTABLE_SPIN * dt;
    car.root.position.copyFrom(spot.position);
    car.root.rotation.y = h + this.spin;
    car.update();
    // Framed for 16:9 with the menu panels at the sides; narrower windows back the camera off so the car stays clear
    // of the panels (the vertical fov is fixed, so the visible width shrinks with the aspect ratio).
    const aspect = this.scene.getEngine().getAspectRatio(this.camera);
    const k = Math.min(CAR_CAM.maxPullBack, Math.max(1, CAR_CAM.refAspect / Math.max(0.5, aspect)));
    const px = spot.position.x + (fx * CAR_CAM.ahead + fz * CAR_CAM.side) * k;
    const pz = spot.position.z + (fz * CAR_CAM.ahead - fx * CAR_CAM.side) * k;
    const py = Math.max(
      spot.position.y + CAR_CAM.height * (0.5 + 0.5 * k),
      track.heightAt(px, pz, spot.position.y) + 1,
    );
    this.carPos.set(px, py, pz);
    this.carLook.set(spot.position.x, spot.position.y + CAR_CAM.lookHeight, spot.position.z);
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

export class Backdrop3D implements MenuBackdrop {
  private current: BackdropScene | null = null;
  private pending: BackdropScene | null = null;
  private active = false;
  private mapId = "";
  private carReq: { classId: CarClassId; color: readonly [number, number, number] } | null = null;
  private token = 0;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly engine: AbstractEngine,
    private readonly getAssets: () => Promise<AssetLibrary>,
    private readonly getGraphics: () => GraphicsConfig,
  ) {}

  /** Map of the scene being shown (null before the first one is ready). */
  get readyMapId(): string | null {
    return this.current && !this.current.disposed ? this.current.map.id : null;
  }

  /** A new scene is being built behind the shown one. */
  get busy(): boolean {
    return this.pending !== null;
  }

  /** Debug: how many backdrop scenes exist right now (current + one being built). */
  get sceneCount(): number {
    return (this.current ? 1 : 0) + (this.pending ? 1 : 0);
  }

  show(mapId: string): void {
    this.active = true;
    this.mapId = mapId;
    if (this.current && !this.current.disposed && this.current.map.id === mapId && !this.pending) return;
    if (this.pending?.map.id === mapId) return;
    this.start(mapId);
  }

  showCar(classId: CarClassId, color: readonly [number, number, number]): void {
    this.carReq = { classId, color };
    this.current?.setCar(classId, color);
  }

  hideCar(): void {
    this.carReq = null;
    this.current?.clearCar();
  }

  hide(): void {
    this.active = false;
    this.carReq = null;
    this.token++;
    this.clearTimer();
    this.pending?.dispose();
    this.pending = null;
    this.current?.dispose();
    this.current = null;
    void this.fadeCanvas(1, 0); // the race shares the canvas: never leave it faded
  }

  /** Renders the backdrop. Returns true when something was drawn. */
  frame(dt: number): boolean {
    if (!this.active || !this.current) return false;
    this.current.frame(dt);
    return true;
  }

  /** Graphics settings changed: rebuild (debounced) when the backdrop-relevant config differs. */
  settingsChanged(): void {
    if (!this.active || !this.current) return;
    this.clearTimer();
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      if (!this.active || !this.current) return;
      const next = JSON.stringify(backdropGraphics(this.getGraphics()));
      if (next !== JSON.stringify(this.current.graphics)) this.start(this.mapId);
    }, REBUILD_DEBOUNCE_MS);
  }

  dispose(): void {
    this.hide();
  }

  private clearTimer(): void {
    if (this.rebuildTimer !== null) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = null;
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

  private start(mapId: string): void {
    const map = getMap(mapId);
    if (!map) return;
    const token = ++this.token;
    this.pending?.dispose();
    const next = new BackdropScene(this.engine, map, backdropGraphics(this.getGraphics()));
    this.pending = next;
    void next
      .build(this.getAssets)
      .then(async (ok) => {
        if (ok && this.current && token === this.token && this.active) await this.fadeCanvas(0, FADE_OUT_MS); // old map keeps flying
        if (this.pending === next) this.pending = null;
        if (!ok || token !== this.token || !this.active) {
          next.dispose();
          void this.fadeCanvas(1, 0);
          return;
        }
        const old = this.current;
        this.current = next;
        if (this.carReq) next.setCar(this.carReq.classId, this.carReq.color);
        old?.dispose();
        void this.fadeCanvas(1, FADE_IN_MS);
      })
      .catch((e: unknown) => {
        console.error("[Backdrop3D] build failed", e);
        if (this.pending === next) this.pending = null;
        next.dispose();
      });
  }
}
