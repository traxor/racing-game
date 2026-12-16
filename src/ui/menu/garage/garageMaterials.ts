// Materials of the garage: a few PBR families (the tint comes from vertex colours) plus emissive ones for lamps, the
// neon sign and the screen. Everything static is frozen once the room is final (freezeAll).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Material } from "@babylonjs/core/Materials/material";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import type { AssetLibrary } from "../../../assets/AssetLibrary";
import {
  TelemetryScreen,
  brushedNormal,
  decorAtlas,
  floorDecalTexture,
  hazardTexture,
  neonSignTexture,
  pegboardTexture,
  peelNormal,
  treadNormal,
  woodTexture,
} from "./garageTextures";

const TEX = "/assets/textures/";
const FLOOR_SET = `${TEX}concrete_floor_worn_001/concrete_floor_worn_001`;
const WALL_SET = `${TEX}grey_plaster_02/grey_plaster_02`;

/** Metres per repeat of the photo textures (geometry UVs are metric). */
export const PHOTO_TILE = { floor: 2.4, wall: 1.1 } as const;

/** The photo files the garage reads (AssetLibrary.preload warms them). */
export function garagePhotoUrls(highTextures: boolean): string[] {
  const urls = [`${FLOOR_SET}_diff_1k.jpg`, `${FLOOR_SET}_nor_gl_1k.jpg`, `${WALL_SET}_diff_1k.jpg`];
  if (highTextures) urls.push(`${WALL_SET}_nor_gl_1k.jpg`);
  return urls;
}

/** Emissive material names and their colour; "flicker" and "led" are animated, so they are never frozen. */
const EMISSIVES: Record<string, [number, number, number]> = {
  eWhite: [1, 0.97, 0.9],
  eWarm: [1, 0.78, 0.5],
  eAmber: [1, 0.46, 0.1],
  eCyan: [0.2, 0.85, 1],
  eGreen: [0.2, 1, 0.45],
  eFlicker: [1, 0.94, 0.8],
  eLed: [1, 0.12, 0.08],
  eNight: [0.06, 0.14, 0.34],
};

export interface GarageMaterials {
  /** By key, as used by GeoSet.mat(key). */
  readonly byKey: ReadonlyMap<string, Material>;
  readonly floor: PBRMaterial;
  readonly decal: StandardMaterial;
  readonly telemetry: TelemetryScreen;
  /** Emissive materials the room animates. */
  readonly flicker: PBRMaterial;
  readonly led: PBRMaterial;
  /** Every texture made here (disposed with the room). */
  readonly textures: BaseTexture[];
  /** Materials that never change after the build. */
  freezeAll(): void;
  dispose(): void;
}

export interface MaterialOptions {
  /** Texture size scale: 1 on high, 0.5 on low. */
  texScale: number;
  highTextures: boolean;
}

export function createGarageMaterials(
  scene: Scene,
  assets: AssetLibrary | null,
  opts: MaterialOptions,
): GarageMaterials {
  const s = opts.texScale;
  const textures: BaseTexture[] = [];
  const keep = <T extends BaseTexture>(t: T): T => {
    textures.push(t);
    return t;
  };
  const photo = (url: string): Texture | null => (assets ? assets.texture(scene, url) : null);

  const brushed = keep(brushedNormal(scene));
  const peel = keep(peelNormal(scene));
  const tread = keep(treadNormal(scene));
  const hazard = keep(hazardTexture(scene, s));
  const wood = keep(woodTexture(scene, s));
  const decor = keep(decorAtlas(scene, s * 0.75));
  const peg = keep(pegboardTexture(scene, s));
  const neon = keep(neonSignTexture(scene, s));
  const telemetry = new TelemetryScreen(scene, s);
  keep(telemetry.texture);
  const floorDecal = keep(floorDecalTexture(scene, s));

  const byKey = new Map<string, Material>();
  const pbr = (key: string, f: (m: PBRMaterial) => void): PBRMaterial => {
    const m = new PBRMaterial(`garage_${key}`, scene);
    m.albedoColor = new Color3(1, 1, 1);
    m.metallic = 0;
    m.roughness = 0.6;
    m.maxSimultaneousLights = 4;
    m.usePhysicalLightFalloff = false;
    m.environmentIntensity = 1;
    f(m);
    byKey.set(key, m);
    return m;
  };

  // ---- structure
  const wallDiff = photo(`${WALL_SET}_diff_1k.jpg`);
  const wallNor = opts.highTextures ? photo(`${WALL_SET}_nor_gl_1k.jpg`) : null;
  pbr("wall", (m) => {
    m.albedoTexture = wallDiff;
    m.bumpTexture = wallNor;
    m.roughness = 0.93;
    m.albedoColor = new Color3(0.4, 0.45, 0.55);
    if (m.bumpTexture) m.bumpTexture.level = 0.5;
  });
  const floorDiff = photo(`${FLOOR_SET}_diff_1k.jpg`);
  const floorNor = photo(`${FLOOR_SET}_nor_gl_1k.jpg`);
  // the floor's ARM map would cost 5 MB for a surface that is mostly mirror: a flat roughness does the job
  const floorArm: Texture | null = null;
  pbr("conc", (m) => {
    m.albedoTexture = floorDiff;
    m.bumpTexture = floorNor;
    m.roughness = 0.9;
    m.albedoColor = new Color3(0.55, 0.57, 0.6);
  });
  const floor = pbr("floor", (m) => {
    m.albedoTexture = floorDiff;
    m.bumpTexture = floorNor;
    if (m.bumpTexture) m.bumpTexture.level = 0.7;
    if (floorArm) {
      m.metallicTexture = floorArm;
      m.useRoughnessFromMetallicTextureGreen = true;
      m.useMetallnessFromMetallicTextureBlue = true;
      m.useAmbientOcclusionFromMetallicTextureRed = true;
      m.roughness = 0.5;
    } else m.roughness = 0.42;
    m.albedoColor = new Color3(0.34, 0.36, 0.4);
    m.ambientColor = new Color3(0.06, 0.065, 0.08);
  });

  // ---- metal, paint, rubber, plastic
  pbr("paint", (m) => {
    m.metallic = 0.25;
    m.roughness = 0.42;
  });
  pbr("steel", (m) => {
    m.metallic = 1;
    m.roughness = 0.34;
    m.albedoColor = new Color3(0.8, 0.82, 0.86);
    m.bumpTexture = brushed;
    m.bumpTexture.level = 0.45;
  });
  pbr("darkMetal", (m) => {
    m.metallic = 0.85;
    m.roughness = 0.5;
    m.albedoColor = new Color3(0.28, 0.29, 0.31);
    m.bumpTexture = peel;
    m.bumpTexture.level = 0.4;
  });
  pbr("galv", (m) => {
    m.metallic = 1;
    m.roughness = 0.46;
    m.albedoColor = new Color3(0.62, 0.64, 0.68);
  });
  pbr("rubber", (m) => {
    m.roughness = 0.9;
    m.albedoColor = new Color3(0.07, 0.07, 0.075);
  });
  pbr("plastic", (m) => {
    m.roughness = 0.48;
    m.bumpTexture = peel;
    m.bumpTexture.level = 0.15;
  });
  pbr("tread", (m) => {
    m.metallic = 0.85;
    m.roughness = 0.48;
    m.albedoColor = new Color3(0.075, 0.08, 0.09);
    m.bumpTexture = tread;
    m.bumpTexture.level = 1.4;
  });
  pbr("wood", (m) => {
    m.albedoTexture = wood;
    m.roughness = 0.72;
  });
  pbr("cardboard", (m) => {
    m.roughness = 0.95;
    m.albedoColor = new Color3(0.62, 0.46, 0.3);
  });
  pbr("hazard", (m) => {
    m.albedoTexture = hazard;
    m.roughness = 0.55;
  });
  pbr("decor", (m) => {
    m.albedoTexture = decor;
    m.roughness = 0.55;
  });
  pbr("peg", (m) => {
    m.albedoTexture = peg;
    m.roughness = 0.7;
  });

  // ---- emissive
  const emissive = (key: string, rgb: readonly [number, number, number], k: number): PBRMaterial =>
    pbr(key, (m) => {
      m.albedoColor = new Color3(0, 0, 0);
      m.emissiveColor = new Color3(rgb[0] * k, rgb[1] * k, rgb[2] * k);
      m.disableLighting = true;
      m.environmentIntensity = 0;
    });
  const E_K: Record<string, number> = {
    eWhite: 5.5,
    eWarm: 5,
    eAmber: 4.5,
    eCyan: 1.8,
    eGreen: 3,
    eFlicker: 7,
    eLed: 5,
    eNight: 0.8,
  };
  for (const [k, c] of Object.entries(EMISSIVES)) emissive(k, c, E_K[k] ?? 4);
  const flicker = byKey.get("eFlicker") as PBRMaterial;
  const led = byKey.get("eLed") as PBRMaterial;
  pbr("neon", (m) => {
    m.albedoColor = new Color3(0.02, 0.02, 0.025);
    m.emissiveTexture = neon;
    m.emissiveColor = new Color3(1, 1, 1);
    m.emissiveIntensity = 1.5;
    m.disableLighting = true;
    m.environmentIntensity = 0;
  });
  const screen = pbr("screen", (m) => {
    m.albedoColor = new Color3(0, 0, 0);
    m.emissiveTexture = telemetry.texture;
    m.emissiveColor = new Color3(1, 1, 1);
    m.emissiveIntensity = 1.6;
    m.disableLighting = true;
    m.environmentIntensity = 0;
  });
  screen.name = "garage_screen";

  // ---- floor decals: a lit, alpha-blended layer just above the floor
  const decal = new StandardMaterial("garage_decal", scene);
  decal.diffuseTexture = floorDecal;
  decal.diffuseTexture.hasAlpha = true;
  decal.useAlphaFromDiffuseTexture = true;
  decal.specularColor = new Color3(0.02, 0.02, 0.02);
  decal.specularPower = 24;
  decal.ambientColor = new Color3(0.06, 0.065, 0.08);
  decal.maxSimultaneousLights = 4;
  decal.zOffset = -2;
  decal.backFaceCulling = true;
  byKey.set("decal", decal);

  return {
    byKey,
    floor,
    decal,
    telemetry,
    flicker,
    led,
    textures,
    freezeAll(): void {
      for (const [k, m] of byKey) {
        if (m === flicker || m === led || k === "screen") continue;
        m.freeze();
      }
    },
    dispose(): void {
      for (const m of byKey.values()) m.dispose(false, false);
      byKey.clear();
      for (const t of textures) t.dispose();
      textures.length = 0;
    },
  };
}
