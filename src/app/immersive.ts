// Immersive mode for touch devices (plan v10 WP0): fullscreen plus a landscape orientation lock, requested from a user
// gesture (both need one). Android Chrome supports both; iPhone Safari neither (the manifest covers Add to Home Screen),
// so every call is feature-detected and failures are silent. Never installed on desktop.

type FsElement = HTMLElement & { webkitRequestFullscreen?: (opts?: FullscreenOptions) => Promise<void> | void };
type FsDocument = Document & { webkitFullscreenElement?: Element | null };
type LockableOrientation = ScreenOrientation & { lock?: (o: "landscape") => Promise<void> };

export function isFullscreen(doc: Document = document): boolean {
  return (doc.fullscreenElement ?? (doc as FsDocument).webkitFullscreenElement ?? null) !== null;
}

/** Fullscreen + landscape lock; resolves true when fullscreen was entered. Must run inside a user gesture. */
export async function enterImmersive(doc: Document = document): Promise<boolean> {
  const el = doc.documentElement as FsElement;
  try {
    if (typeof el.requestFullscreen === "function") await el.requestFullscreen({ navigationUI: "hide" });
    else if (typeof el.webkitRequestFullscreen === "function") await el.webkitRequestFullscreen();
    else return false;
  } catch {
    return false; // no gesture, denied, or not allowed in this context
  }
  try {
    const o = (typeof screen !== "undefined" ? screen.orientation : undefined) as LockableOrientation | undefined;
    await o?.lock?.("landscape");
  } catch {
    // unsupported (desktop, iOS) or refused: the rotate overlay still covers portrait
  }
  return true;
}

/**
 * While not fullscreen, each pointerup / touchend tries to enter immersive mode (so it comes back after the player
 * exits fullscreen, at the next tap). Returns a disposer.
 */
export function installImmersive(doc: Document = document): () => void {
  let busy = false;
  const onGesture = (): void => {
    if (busy || isFullscreen(doc)) return;
    busy = true;
    void enterImmersive(doc).finally(() => {
      busy = false;
    });
  };
  const events = ["pointerup", "touchend"] as const;
  for (const e of events) doc.addEventListener(e, onGesture, true);
  return () => {
    for (const e of events) doc.removeEventListener(e, onGesture, true);
  };
}
