// Pure helpers for HUD redraw throttling (minimap dynamic layer, damage diagram pulse).

/** True when a pending redraw may run now: something is pending and at least `intervalMs` passed since the last one. */
export function redrawDue(pending: boolean, nowMs: number, lastMs: number, intervalMs: number): boolean {
  return pending && nowMs - lastMs >= intervalMs;
}

/** Quantises a time to steps of `stepMs` (a pulse that changes at most 1000 / stepMs times a second). */
export function pulseStepOf(nowMs: number, stepMs: number): number {
  return Math.floor(nowMs / stepMs);
}
