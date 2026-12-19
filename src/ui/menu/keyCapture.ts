// Settings > Controls key capture: after a click on a key slot, the next key press is the new key. While it waits, the
// menu's own keyboard handling (MenuUi: Esc = Back, arrows move focus) and the race (App, Input) see nothing: this
// listener sits on window in the capture phase and stops the event. It ends by itself once the listening slot is gone
// from the page (the screen was left), so a stale capture can never swallow the menu's keys.

/** The class of the slot button that waits for a key. */
export const LISTENING_CLASS = "keybind--listening";

export interface KeyCaptureHandlers {
  /** A key to bind (KeyboardEvent.code). */
  onKey: (code: string) => void;
  /** Esc, or a click outside the key slots. */
  onCancel: () => void;
}

let current: KeyCaptureHandlers | null = null;

/** A slot on screen waits (a hidden menu, e.g. the pause overlay closed by the pad's Start, does not count). */
function listening(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.querySelector(`.${LISTENING_CLASS}`);
  return el !== null && el.getClientRects().length > 0;
}

const onKeyDown = (e: KeyboardEvent): void => {
  const h = current;
  if (!h) return;
  if (!listening()) {
    stopKeyCapture();
    return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.repeat) return; // the held Enter that opened the slot
  if (e.code === "Escape") {
    stopKeyCapture();
    h.onCancel();
    return;
  }
  stopKeyCapture();
  h.onKey(e.code);
};

const onPointerDown = (e: PointerEvent): void => {
  const h = current;
  if (!h) return;
  const t = e.target as HTMLElement | null;
  if (t?.closest?.(".keybind")) return; // another slot: its click starts a new capture
  stopKeyCapture();
  h.onCancel();
};

export function startKeyCapture(handlers: KeyCaptureHandlers): void {
  if (current === null) {
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
  }
  current = handlers;
}

export function stopKeyCapture(): void {
  if (current === null) return;
  current = null;
  window.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("pointerdown", onPointerDown, true);
}

/** True while a key slot waits for a key (MenuUi leaves the keyboard alone then). */
export function keyCaptureActive(): boolean {
  if (current === null) return false;
  if (listening()) return true;
  stopKeyCapture();
  return false;
}
