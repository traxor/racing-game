// The results screen's main button and the Enter / Space presses it takes. Pure (no DOM): `unit: results buttons`.

/** The buttons of the results' bottom row (their `data-fid`). */
export type ResultsButton = "lobby" | "next" | "play-again" | "restart";

/**
 * The one button that goes on: it is drawn as the primary one and takes the focus when the screen opens, so Enter / pad A means
 * "go on". Without a focus of its own the first control on the screen gets it, and that is Upgrades: a press opened the garage.
 */
export function resultsPrimary(o: { online: boolean; next: boolean; cupOver: boolean }): ResultsButton {
  if (o.online) return "lobby";
  if (o.next) return "next";
  return o.cupOver ? "play-again" : "restart";
}

/** How long after a race its results take no confirm: the player is still driving (as the pad's rule in MenuUi.onPadAction). */
export const RESULTS_GUARD_MS = 800;

/**
 * Space is the handbrake and Enter ends the race: a key that is still down from the race, or pressed right as the results open,
 * must not press the button they put the focus on. Only a press that starts on the screen, after `RESULTS_GUARD_MS`, counts.
 */
export class ConfirmGuard {
  private openedAt = -Infinity;
  private began = false;

  /** The results opened (from the race). */
  opened(now: number): void {
    this.openedAt = now;
    this.began = false;
  }

  /** A confirm key went down (`repeat`: it was held already). True = let it through. */
  down(repeat: boolean, now: number): boolean {
    if (!repeat) this.began = now - this.openedAt >= RESULTS_GUARD_MS;
    return this.began;
  }

  /** It came up (a button acts on Space here). True = let it through. */
  up(): boolean {
    const ok = this.began;
    this.began = false;
    return ok;
  }
}
