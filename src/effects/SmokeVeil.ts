// SmokeVeil: the grey screen veil of weapons/concealment.ts (render only: never in the sim or on the server). One cheap
// full-screen post-process at the END of the camera's chain (like effects/Snowfall.ts: after the tone mapper, so it is neither
// blurred nor graded; the HUD is a GUI layer outside the chain). No meshes, no varyings on any PBR material and no depth
// texture: per frame the CPU asks the concealment volumes two questions and sets ONE uniform (grey colour + amount).
//   * the camera inside smoke: `densityAt(camera)`;
//   * the camera looking through smoke: `segmentOcclusion(camera, camera + view direction * veilReachM)`;
//   the veil is the larger of the two, smoothed (up fast, down slowly) and capped at `veilMax`.
// D4 of docs/PLAN-v23-tether-shadow.md: it does not matter whose smoke it is, so holding Look back over your own trail veils the
// rear view. Your forward view stays clear: the view car's OWN clouds are ignored for `ownForwardGraceS` after the drop unless
// Look back is held (the chase camera flies through the cloud you just dropped behind the car).
// GLSL + WGSL.
import { Constants } from "@babylonjs/core/Engines/constants";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { Concealment } from "../weapons/concealment";
import { hasOtherPass, setSlot, veilPassAction } from "./passOrder";

const NAME = "racingSmokeVeil";

// uV = (grey r, g, b, amount)
const GLSL = `precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec4 uV;
void main(void) {
  vec4 base = texture2D(textureSampler, vUV);
  if (uV.w <= 0.002) { gl_FragColor = base; return; }
  float luma = dot(base.rgb, vec3(0.3, 0.59, 0.11));
  // a soft veil: heavier toward the screen edges, the middle keeps a little of the picture
  vec2 q = vUV * 2.0 - 1.0;
  float edge = clamp(dot(q, q) * 0.5, 0.0, 1.0);
  float a = clamp(uV.w * (0.85 + 0.3 * edge), 0.0, 1.0);
  vec3 veil = uV.rgb * (0.78 + 0.22 * luma);
  gl_FragColor = vec4(mix(base.rgb, veil, a), base.a);
}
`;

const WGSL = `varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
uniform uV: vec4f;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let base = textureSample(textureSampler, textureSamplerSampler, input.vUV);
  if (uniforms.uV.w <= 0.002) { fragmentOutputs.color = base; return fragmentOutputs; }
  let luma = dot(base.rgb, vec3f(0.3, 0.59, 0.11));
  let q = input.vUV * 2.0 - 1.0;
  let edge = clamp(dot(q, q) * 0.5, 0.0, 1.0);
  let a = clamp(uniforms.uV.w * (0.85 + 0.3 * edge), 0.0, 1.0);
  let veil = uniforms.uV.rgb * (0.78 + 0.22 * luma);
  fragmentOutputs.color = vec4f(mix(base.rgb, veil, a), base.a);
}
`;

function registerShaders(): void {
  if (!ShaderStore.ShadersStore[`${NAME}FragmentShader`]) ShaderStore.ShadersStore[`${NAME}FragmentShader`] = GLSL;
  if (!ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`]) ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`] = WGSL;
}

/** Target veil (0..1) from the camera's own density and what lies ahead along its view; pure maths over the queries. */
export function veilTarget(
  smoke: Concealment,
  px: number,
  py: number,
  pz: number,
  fx: number,
  fy: number,
  fz: number,
  skipOwner: number,
  skipUnder: number,
): number {
  const S = TUNING.weapons.smoke;
  if (smoke.count === 0) return 0;
  const inside = smoke.densityAt(px, py, pz, skipOwner, skipUnder);
  const ahead = smoke.segmentOcclusion(
    px,
    py,
    pz,
    px + fx * S.veilReachM,
    py + fy * S.veilReachM,
    pz + fz * S.veilReachM,
    skipOwner,
    skipUnder,
  );
  return Math.min(S.veilMax, Math.max(inside, ahead));
}

/** One smoothing step: rises over `veilRiseS`, falls over `veilFallS` (exponential). */
export function veilStep(cur: number, target: number, dt: number): number {
  const S = TUNING.weapons.smoke;
  const tau = target > cur ? S.veilRiseS : S.veilFallS;
  return cur + (target - cur) * (1 - Math.exp(-dt / Math.max(1e-3, tau)));
}

type Chain = (PostProcess | null)[];

export class SmokeVeil {
  private pp: PostProcess | null = null;
  /** The pass's slot in the camera's chain, and whether it is in it. Out of the chain while there is no smoke (see `veilPassAction`). */
  private passIndex = -1;
  private attached = false;
  private amount = 0;
  private readonly grey = TUNING.weapons.smoke.veilColor;

  constructor(
    private readonly scene: Scene,
    private readonly smoke: Concealment,
    private readonly camera: Camera,
  ) {
    this.build();
  }

  /** The current veil, 0..1 (tests, debug). */
  get level(): number {
    return this.amount;
  }

  /** True while the pass is in the camera's chain (tests, debug). */
  get inChain(): boolean {
    return this.attached;
  }

  private get chain(): Chain {
    return (this.camera as unknown as { _postProcesses: Chain })._postProcesses;
  }

  /**
   * Re-creates the pass so it is the last stage of the camera's chain again (after PostProcessing or an earlier pass was
   * rebuilt). The new pass is in the chain whatever state the old one was in; `update` takes it out again with no smoke.
   */
  reattach(): void {
    this.build();
  }

  /**
   * Warm-up: puts the pass in (`attach`) or out of the chain at once, so both states of the pass before it (a render target, or the
   * canvas) are rendered once. False = nothing changed (no other pass: the veil stays, see `veilPassAction`).
   */
  warmSwap(attach: boolean): boolean {
    return this.swap(attach);
  }

  /** Slot swap, not camera.attachPostProcess / detachPostProcess (SunGlare.update explains: every material is marked dirty). */
  private swap(attach: boolean): boolean {
    const pp = this.pp;
    if (!pp || attach === this.attached) return false;
    const list = this.chain;
    if (!attach && !hasOtherPass(list, pp)) return false; // the only pass stays: canvas <-> render target would rebuild every pipeline
    if (!setSlot(list, pp, this.passIndex, attach)) {
      if (!attach) return false;
      this.build(); // the slot is taken or no longer the last one: a fresh pass at the end (the slow, safe path)
      return true;
    }
    (this.camera as unknown as { _cascadePostProcessesToRigCams(): void })._cascadePostProcessesToRigCams();
    this.attached = attach;
    return true;
  }

  private build(): void {
    this.disposePass();
    registerShaders();
    const engine = this.scene.getEngine();
    const pp = new PostProcess(NAME, NAME, {
      uniforms: ["uV"],
      size: 1,
      camera: this.camera,
      engine,
      textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    });
    pp.onApplyObservable.add((effect) => {
      effect.setFloat4("uV", this.grey[0]!, this.grey[1]!, this.grey[2]!, this.amount);
    });
    this.pp = pp;
    this.passIndex = this.chain.indexOf(pp);
    this.attached = true;
  }

  /**
   * Once per frame before rendering. `viewOwner` = the view car's index (its own fresh clouds are skipped unless
   * `lookBack`), `dt` the frame time (s).
   */
  update(dt: number, viewOwner: number, lookBack: boolean): void {
    const cam = this.camera;
    const pos = cam.globalPosition;
    const w = cam.getWorldMatrix().m;
    let fx = w[8]!;
    let fy = w[9]!;
    let fz = w[10]!;
    const l = Math.hypot(fx, fy, fz) || 1;
    fx /= l;
    fy /= l;
    fz /= l;
    const target = veilTarget(
      this.smoke,
      pos.x,
      pos.y,
      pos.z,
      fx,
      fy,
      fz,
      lookBack ? -2 : viewOwner,
      lookBack ? 0 : TUNING.weapons.smoke.ownForwardGraceS,
    );
    this.amount = veilStep(this.amount, target, Math.min(dt, 0.1));
    if (this.amount < 0.002 && target === 0) this.amount = 0;
    // no smoke anywhere and no veil: the full-screen copy leaves the chain; it is back before the veil can show
    if (this.pp) {
      const act = veilPassAction(this.amount, this.smoke.count, this.attached, hasOtherPass(this.chain, this.pp));
      if (act !== "keep") this.swap(act === "attach");
    }
  }

  private disposePass(): void {
    this.pp?.dispose(this.camera);
    this.pp = null;
  }

  dispose(): void {
    this.disposePass();
  }
}
