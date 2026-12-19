// Keeps the engine's drawing buffer the size of the canvas. A window `resize` alone is not enough on phones: after a
// rotation (iOS `100dvh`, Android's fullscreen + landscape lock) the event can fire before the canvas has its new size,
// the engine then keeps the portrait buffer under a landscape canvas and the whole picture is stretched sideways until
// the next resize. A ResizeObserver on the canvas fires once its box really changed; the orientation events also
// re-check a little later for browsers without one.

/** Re-checks after an orientation change, ms: the browser may still be laying out the new viewport at the event. */
export const ORIENTATION_RECHECK_MS: readonly number[] = [0, 150, 500, 1000];

/** Calls `resize` whenever the canvas box or the window / viewport / orientation changes. Returns a disposer. */
export function installCanvasResize(canvas: HTMLElement, resize: () => void, win: Window = window): () => void {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const onResize = (): void => resize();
  const onOrientation = (): void => {
    for (const t of timers) clearTimeout(t);
    timers.length = 0;
    for (const ms of ORIENTATION_RECHECK_MS) timers.push(setTimeout(onResize, ms));
  };
  const Observer = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  const observer = Observer ? new Observer(onResize) : null;
  observer?.observe(canvas);
  win.addEventListener("resize", onResize);
  win.visualViewport?.addEventListener("resize", onResize); // iOS toolbars show / hide
  win.addEventListener("orientationchange", onOrientation);
  const orientation = typeof screen !== "undefined" ? screen.orientation : undefined;
  orientation?.addEventListener?.("change", onOrientation);
  win.document.addEventListener("fullscreenchange", onOrientation);
  return () => {
    observer?.disconnect();
    for (const t of timers) clearTimeout(t);
    win.removeEventListener("resize", onResize);
    win.visualViewport?.removeEventListener("resize", onResize);
    win.removeEventListener("orientationchange", onOrientation);
    orientation?.removeEventListener?.("change", onOrientation);
    win.document.removeEventListener("fullscreenchange", onOrientation);
  };
}
