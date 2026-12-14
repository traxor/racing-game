// Babylon GUI rasterises text into a canvas and never redraws when a web font arrives, so the HUD waits for its faces
// before the first draw. Browser only: with no `document.fonts` (sim, server) it resolves at once and changes nothing.
import { devLog } from "../../app/devLog";
import { HUD_FONT_FACES } from "../theme";

export const HUD_FONT_TIMEOUT_MS = 1500;

/** Resolves true when every HUD face loaded, false on timeout or failure (the fallback stack is then used). Never rejects. */
export async function loadHudFonts(timeoutMs = HUD_FONT_TIMEOUT_MS): Promise<boolean> {
  if (typeof document === "undefined" || !document.fonts) return true;
  const fonts = document.fonts;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((res) => {
    timer = setTimeout(() => res(false), timeoutMs);
  });
  const loaded = Promise.all(HUD_FONT_FACES.map((f) => fonts.load(f)))
    .then(() => true as const)
    .catch(() => false as const);
  const ok = await Promise.race([loaded, timeout]);
  clearTimeout(timer);
  if (!ok) devLog("[hud] fonts not ready in time, using the fallback until they arrive");
  return ok;
}

/** After a timed-out wait: calls `cb` once when the document's fonts settle (so the HUD can redraw its text). */
export function onHudFontsLate(cb: () => void): void {
  if (typeof document === "undefined" || !document.fonts) return;
  void document.fonts.ready.then(cb, () => undefined);
}
