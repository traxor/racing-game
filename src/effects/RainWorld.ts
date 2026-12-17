// RainWorld (v31 WP5, docs/PLAN-v31-maps.md section 5): the render side of a rain map, owned by the RaceSession (browser only:
// the headless sim and the server never load it; the handling reads the rain through `CarEnvironment.wetness`).
// One object so the session needs only a few hook calls:
//  - the rain overlay + lens droplets (effects/Rainfall.ts, `GraphicsConfig.rain` / `rainLens`),
//  - the wet road look: the shared NightLightHub's `rain` follows the rain's wetness (roads darken, gloss and show puddles in
//    scenery/TrackShadingPlugin.ts; independent of the rain setting: switching the overlay off keeps the wet road),
//  - the tyre spray and mist (effects/Particles.ts setRain).
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { Scene } from "@babylonjs/core/scene";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { WeatherSpec } from "../maps/types";
import { nightLightHub } from "../scenery/NightLightMap";
import type { TrackLayout } from "../track/TrackLayout";
import type { Car } from "../vehicle/Car";
import type { Particles } from "./Particles";
import { Rainfall } from "./Rainfall";
import { roadWetness } from "./rainMath";

type Rain = NonNullable<WeatherSpec["rain"]>;

export class RainWorld {
  private rainfall: Rainfall | null = null;
  private readonly hub;
  /** The road's visual wetness (follows the rain with TUNING.weather.wet.riseS). */
  private wet = 0;
  private started = false;

  constructor(
    private readonly scene: Scene,
    private readonly rain: Rain,
    private g: GraphicsConfig,
    private readonly track: TrackLayout & { readonly length: number },
    private camera: Camera,
    private readonly particles: Particles | null,
    private readonly night: boolean,
    /** The direction the sunlight travels now (the rainbow stands opposite the sun). */
    private readonly sun?: () => { x: number; y: number; z: number } | null | undefined,
  ) {
    this.hub = nightLightHub(scene);
    this.syncPass();
  }

  /** Overlay layers drawn now (0 when off). */
  get layers(): number {
    return this.rainfall?.layers ?? 0;
  }

  /** Lens droplet wetness 0..1 (debug). */
  get lensWetness(): number {
    return this.rainfall?.lensWetness ?? 0;
  }

  /** The road's visual wetness 0..1. */
  get wetness(): number {
    return this.wet;
  }

  /** A graphics change (live): rebuilds the pass for another quality and toggles the lens. */
  setGraphics(g: GraphicsConfig): void {
    this.g = g;
    this.syncPass();
  }

  /** The post chain was rebuilt: the rain pass goes last again. */
  reattach(camera: Camera): void {
    this.camera = camera;
    this.rainfall?.dispose();
    this.rainfall = null;
    this.syncPass();
  }

  private syncPass(): void {
    if (this.g.rain === "off") {
      this.rainfall?.dispose();
      this.rainfall = null;
      return;
    }
    if (this.rainfall) {
      this.rainfall.setQuality(this.g.rain);
      this.rainfall.setLens(this.g.rainLens);
    } else {
      this.rainfall = new Rainfall(
        this.scene,
        {
          wind: this.rain.wind,
          brightness: this.night ? 0.3 : 1,
          rainbow: this.night ? 0 : (this.rain.rainbow ?? 0),
          sun: this.sun,
        },
        this.g.rain,
        this.g.rainLens,
        this.track,
        this.camera,
      );
    }
  }

  /** Once per frame. `intensity` is the rain now (0..1, the session's curve or the debug override), `view` the car the camera follows. */
  update(dt: number, camera: Camera, view: Car | null, intensity: number): void {
    const target = roadWetness(intensity);
    if (!this.started) {
      this.wet = target; // the first frame starts wet, a front later arrives gradually
      this.started = true;
    } else this.wet += (target - this.wet) * (1 - Math.exp(-dt / Math.max(0.1, TUNING.weather.wet.riseS)));
    this.hub.rain = this.wet;
    this.hub.rainTime += dt;
    const rf = this.rainfall;
    if (rf) {
      rf.intensity = intensity;
      rf.update(dt, camera, view ? view.renderSpeedKmh / 3.6 : 0);
    }
    this.particles?.setRain(this.wet, this.g.rain, camera.globalPosition, view);
  }

  dispose(): void {
    this.rainfall?.dispose();
    this.rainfall = null;
    this.hub.rain = 0;
    this.particles?.setRain(0, "off", null, null);
  }
}
