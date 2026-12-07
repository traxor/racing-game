// Boot splash helpers: the splash itself is plain HTML + CSS in index.html (it paints before any JS runs).
// This module updates its status line / bar, fades it out, and shows it again when the menu is re-entered after a race
// (main.ts: the menu maps are rebuilt behind it). Everything is DOM-guarded and idempotent.

const FADE_MS = 400;
/** Whatever happens, the splash goes away after this long (a stuck load must never hide the page forever). */
const FAILSAFE_MS = 30000;

let hidden = false;
let failsafe: ReturnType<typeof setTimeout> | null = null;
let removeTimer: ReturnType<typeof setTimeout> | null = null;

function splash(): HTMLElement | null {
  return typeof document === "undefined" ? null : document.getElementById("boot-splash");
}

/** Arms the failsafe timer (called once from main.ts as soon as the bundle runs). */
export function armBootSplashFailsafe(): void {
  if (typeof window !== "undefined") (window as { __bootSplashJs?: boolean }).__bootSplashJs = true; // see index.html
  if (failsafe !== null || hidden || typeof window === "undefined") return;
  failsafe = setTimeout(hideBootSplash, FAILSAFE_MS);
}

/** Updates the small status line under the progress bar. */
export function setBootStatus(text: string): void {
  if (hidden) return;
  const el = document.getElementById("boot-status");
  if (el) el.textContent = text;
}

/** Switches the bar from the indeterminate slide to a filled fraction (0..1). */
export function setBootProgress(fraction: number): void {
  if (hidden) return;
  const fill = document.querySelector<HTMLElement>("#boot-splash .bs-fill");
  if (!fill) return;
  fill.classList.add("bs-fill--det");
  fill.style.transform = `scaleX(${Math.max(0.04, Math.min(1, fraction))})`;
}

/** True until hideBootSplash was called. */
export function bootSplashVisible(): boolean {
  return !hidden && splash() !== null;
}

/** Fades the splash out (instant with reduced motion), then takes it out of the layout. Safe to call repeatedly. */
export function hideBootSplash(): void {
  if (hidden) return;
  hidden = true;
  if (failsafe !== null) clearTimeout(failsafe);
  failsafe = null;
  const el = splash();
  if (!el) return;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  if (reduced) {
    el.classList.add("boot-splash--gone");
    return;
  }
  el.classList.add("boot-splash--out");
  if (removeTimer !== null) clearTimeout(removeTimer);
  removeTimer = setTimeout(() => {
    removeTimer = null;
    if (hidden) el.classList.add("boot-splash--gone");
  }, FADE_MS + 100);
}

/** Shows the splash again at once (indeterminate bar, `status`), with a fresh failsafe. */
export function showBootSplash(status: string): void {
  const el = splash();
  if (!el) return;
  if (removeTimer !== null) clearTimeout(removeTimer);
  removeTimer = null;
  el.classList.remove("boot-splash--out", "boot-splash--gone");
  const fill = el.querySelector<HTMLElement>(".bs-fill");
  if (fill) {
    fill.classList.remove("bs-fill--det");
    fill.style.transform = "";
  }
  hidden = false;
  setBootStatus(status);
  armBootSplashFailsafe();
}
