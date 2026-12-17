// The order of the camera's post-process chain after the post pipeline, as pure rules (no Babylon, unit-checked):
//   post chain, snow, rain, smoke veil   (a fresh load builds it in this order; a live rebuild must give the same one)
// Every pass is a PostProcess appended to the camera's chain when it is created, so a pass that is (re)built lands LAST: whenever
// one is, every pass that belongs after it is re-created in turn (`passesAfter`). The smoke veil is also taken out of the chain
// while there is no smoke (`veilPassAction`, `setSlot`).

export const TAIL_PASSES = ["snow", "rain", "veil"] as const;
export type TailPass = (typeof TAIL_PASSES)[number];

const AFTER: Readonly<Record<TailPass | "post", readonly TailPass[]>> = {
  post: TAIL_PASSES,
  snow: ["rain", "veil"],
  rain: ["veil"],
  veil: [],
};

/** The passes to re-create, in this order, after `from` (the post chain or one tail pass) was (re)built. Shared arrays: do not modify. */
export function passesAfter(from: TailPass | "post"): readonly TailPass[] {
  return AFTER[from];
}

export type VeilAction = "attach" | "detach" | "keep";

/**
 * What the smoke veil's pass does this frame. It is needed while it shows (`amount` > 0) or a smoke volume exists (the veil can
 * rise from the next frame on). It is only taken out of the chain while another post-process stays in it: as the only pass,
 * dropping it would switch the camera between the canvas and a render target and rebuild every pipeline.
 */
export function veilPassAction(
  amount: number,
  smokeCount: number,
  attached: boolean,
  othersInChain: boolean,
): VeilAction {
  const needed = amount > 0 || smokeCount > 0;
  if (needed) return attached ? "keep" : "attach";
  return attached && othersInChain ? "detach" : "keep";
}

/**
 * Puts `pass` into / takes it out of its own slot of a camera's `_postProcesses` list (a null hole keeps the slot, so the order of
 * the others never changes; Camera.attachPostProcess / detachPostProcess would mark the pre-pass renderer dirty and every material
 * with it, see SunGlare). Attaching needs the slot to be free and the last one in use: anything after it means the pass would not be
 * the last stage. Returns whether the list was changed.
 */
export function setSlot<T>(list: (T | null)[], pass: T, index: number, attach: boolean): boolean {
  if (attach) {
    if (index < 0 || index >= list.length || list[index] !== null) return false;
    for (let i = index + 1; i < list.length; i++) if (list[i] !== null) return false;
    list[index] = pass;
    return true;
  }
  const at = list.indexOf(pass);
  if (at === -1) return false;
  list[at] = null;
  return true;
}

/** True when the chain holds a pass other than `pass`. */
export function hasOtherPass<T>(list: readonly (T | null)[], pass: T): boolean {
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p !== null && p !== pass) return true;
  }
  return false;
}
