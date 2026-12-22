// NightLightMap: the browser side of the baked street-lamp light map (src/track/lampLightMap.ts). A per-scene hub
// holds the texture and its world frame; every night material plugin (TrackShadingPlugin, CityFacadePlugin) reads the
// hub when it binds, so the materials made by dressTrack (which runs BEFORE the city scenery) and the city's own
// materials share one texture without any build-order coupling. Until the city bakes the map the hub holds a 1x1
// black texture (same shader, no light), then `setMap` swaps the texture without a recompile.
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Scene } from "@babylonjs/core/scene";
import type { LampLightMap } from "../track/lampLightMap";
import type { TunnelLightMap } from "../track/tunnelLightMap";

export interface NightLightFrame {
  /** World xz of texel (0, 0)'s corner. */
  originX: number;
  originZ: number;
  /** 1 / extent in metres. */
  invWidth: number;
  invHeight: number;
}

export class NightLightHub {
  /** The light map (or the black placeholder). */
  texture: BaseTexture;
  readonly frame: NightLightFrame = { originX: 0, originZ: 0, invWidth: 1, invHeight: 1 };
  /** 0 = day .. 1 = night; scales the lamp pools and the lit windows. */
  level = 0;
  /** Rain (v31 WP5): the road's visual wetness 0..1 (the wet look's strength with `level`), the puddle threshold shift
   *  (TrackShadingPlugin `trackRain.y`: 0 = the night look's puddles, below it none) and the ripple clock (s). */
  rain = 0;
  puddle = 0;
  rainTime = 0;
  /** A day map's tunnel light map is installed (src/track/tunnelLightMap.ts: R sky, G lamp, B outdoor shade, A road height). */
  tunnelReady = false;
  /** The tunnel map's road-height decode: y = heightMin + A * heightRange. */
  heightMin = 0;
  heightRange = 1;
  /** The scene's hemispheric fill (colour times intensity): tunnel track materials emulate it in the shader, scaled by the
   *  sky visibility, instead of receiving it as a light. */
  readonly fillSky: [number, number, number] = [0, 0, 0];
  readonly fillGround: [number, number, number] = [0, 0, 0];
  private readonly placeholder: RawTexture;
  private owned: RawTexture | null = null;
  /** Which install is current: the token `setMap` returned for it. */
  private installed = 0;

  constructor(scene: Scene) {
    this.placeholder = RawTexture.CreateRGBATexture(
      new Uint8Array(4),
      1,
      1,
      scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
    );
    this.placeholder.name = "nightLightPlaceholder";
    this.texture = this.placeholder;
  }

  /** Installs a baked tunnel map (a day map with tunnels; the same texture path as the night lamp map). It stays for the
   *  scene's life: the track dressing that installs it never clears it. */
  setTunnelMap(m: TunnelLightMap, scene: Scene): void {
    this.setMap(m, scene);
    this.tunnelReady = true;
    this.heightMin = m.heightMin;
    this.heightRange = m.heightRange;
  }

  /** Installs a baked map (the hub takes ownership of the texture it creates). Returns the token `clear` wants: a live
   *  graphics change builds the new city (and installs its map) before the old one is disposed. */
  setMap(m: Pick<LampLightMap, "data" | "width" | "height" | "originX" | "originZ" | "texel">, scene: Scene): number {
    this.release();
    const t = RawTexture.CreateRGBATexture(
      m.data,
      m.width,
      m.height,
      scene,
      false,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
    );
    t.wrapU = Texture.CLAMP_ADDRESSMODE;
    t.wrapV = Texture.CLAMP_ADDRESSMODE;
    t.name = "nightLampLightMap";
    this.owned = t;
    this.texture = t;
    this.frame.originX = m.originX;
    this.frame.originZ = m.originZ;
    this.frame.invWidth = 1 / (m.width * m.texel);
    this.frame.invHeight = 1 / (m.height * m.texel);
    return ++this.installed;
  }

  /** Back to the black placeholder (the city scenery that installed `token` was disposed). Nothing to do when a later
   *  map has replaced it, or for a build that never installed one (undefined). */
  clear(token: number | undefined): void {
    if (token === this.installed) this.release();
  }

  private release(): void {
    this.tunnelReady = false;
    this.texture = this.placeholder;
    this.owned?.dispose();
    this.owned = null;
  }
}

const hubs = new WeakMap<Scene, NightLightHub>();

/** The scene's night light hub (created on first use; the placeholder is disposed with the scene). */
export function nightLightHub(scene: Scene): NightLightHub {
  let h = hubs.get(scene);
  if (!h) {
    h = new NightLightHub(scene);
    hubs.set(scene, h);
  }
  return h;
}
