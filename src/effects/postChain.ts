// postChain: takes a post-process out of the camera's chain while it has nothing to do, and puts it back in the same slot.
//
// Not camera.attachPostProcess / detachPostProcess: both mark the pre-pass renderer dirty, and its rebuild flips
// imageProcessingConfiguration.applyByPostProcess off and on and marks every material dirty (~140 ms on Thames Reach).
// Only for passes that read no pre-pass texture and do no image processing: their slot is swapped and the framebuffers
// are invalidated.
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";

export interface ChainSlot {
  readonly pass: PostProcess;
  index: number;
  attached: boolean;
}

interface CameraChain {
  _postProcesses: (PostProcess | null)[];
  _cascadePostProcessesToRigCams(): void;
}

/** The slot of a pass that is attached now; null when it is not in the camera's chain. */
export function chainSlot(camera: Camera, pass: PostProcess): ChainSlot | null {
  const index = (camera as unknown as CameraChain)._postProcesses.indexOf(pass);
  return index < 0 ? null : { pass, index, attached: true };
}

/** Puts the pass into its slot or takes it out. Does nothing when it already is as wanted. */
export function setPassInChain(camera: Camera, slot: ChainSlot, want: boolean): void {
  if (want === slot.attached) return;
  const cam = camera as unknown as CameraChain;
  const list = cam._postProcesses;
  if (want) {
    if (list[slot.index] === null) list[slot.index] = slot.pass;
    else slot.index = camera.attachPostProcess(slot.pass, slot.index); // slot taken: the safe (slow) path
  } else {
    const at = list.indexOf(slot.pass);
    if (at >= 0) {
      slot.index = at; // the pipelines behind it may have moved it since
      list[at] = null;
    }
  }
  cam._cascadePostProcessesToRigCams();
  slot.attached = want;
}
