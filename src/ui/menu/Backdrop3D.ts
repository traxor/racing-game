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
import { Track } from "../../track/Track";
import { cameraFar } from "../../vehicle/CarCamera";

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
    this.track = new Track(scene, map, { colliders: false });
    this.env.addShadowCasters([...this.track.shadowCasters]);
    this.update(0);
    try {
      const assets = await getAssets();
      if (this.disposed) return false;
      const [{ dressTrack }, { buildScenery }] = await Promise.all([import("../../scenery/TrackMaterials"), import("../../scenery/Scenery")]);
      if (this.disposed) return false;
      const dressing = await dressTrack(scene, this.track.visuals, map, g, assets);
      if (this.disposed) {
        dressing.dispose();
        return false;
      }
      this.dressing = dressing;
      const scenery = await buildScenery(scene, this.track, map, g, assets);
      if (this.disposed) {
        scenery.dispose();
        return false;
      }
      this.scenery = scenery;
      scenery.setShadowGenerator(this.env.shadows);
    } catch (e) {
      console.error("[Backdrop3D] scenery/materials failed; continuing with placeholder visuals", e);
    }
    if (this.disposed) return false;
    if (g.post) this.post = new PostProcessing(scene, this.camera, g, map.theme, { backdrop: true });
    // A procedural sky needs this scene to render before its IBL exists, which only happens once it is
    // the visible one; only HDR maps (loaded without rendering) are worth waiting for.
    if (map.theme.envFile) await Promise.race([this.env.ready, sleep(READY_TIMEOUT_MS)]);
    const t0 = performance.now();
    while (!this.disposed && !this.scene.isReady() && performance.now() - t0 < READY_TIMEOUT_MS) await sleep(60);
    return !this.disposed;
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
    const lateral = (track.halfWidth + 3) * (1 + 0.25 * Math.sin(this.t * 0.13));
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

export class Backdrop3D implements MenuBackdrop {
  private current: BackdropScene | null = null;
  private pending: BackdropScene | null = null;
  private active = false;
  private mapId = "";
  private token = 0;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly engine: AbstractEngine,
    private readonly getAssets: () => Promise<AssetLibrary>,
    private readonly getGraphics: () => GraphicsConfig,
  ) {}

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

  hide(): void {
    this.active = false;
    this.token++;
    this.clearTimer();
    this.pending?.dispose();
    this.pending = null;
    this.current?.dispose();
    this.current = null;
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

  private start(mapId: string): void {
    const map = getMap(mapId);
    if (!map) return;
    const token = ++this.token;
    this.pending?.dispose();
    const next = new BackdropScene(this.engine, map, backdropGraphics(this.getGraphics()));
    this.pending = next;
    void next
      .build(this.getAssets)
      .then((ok) => {
        if (this.pending === next) this.pending = null;
        if (!ok || token !== this.token || !this.active) {
          next.dispose();
          return;
        }
        const old = this.current;
        this.current = next;
        old?.dispose();
      })
      .catch((e: unknown) => {
        console.error("[Backdrop3D] build failed", e);
        if (this.pending === next) this.pending = null;
        next.dispose();
      });
  }
}
