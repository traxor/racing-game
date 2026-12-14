// Reset confirmation (v28): the reset button must be pressed twice within a window; the first press only arms it.
// A pure reducer (`step`, unit-tested) plus a small shared controller the Input and the session talk to. Local player's
// input path only: the sim, server, bots and protocol still see one `reset` press.
import { TUNING } from "../config/tuning";

export interface ResetConfirmState {
  /** Time (s) the armed window ends; 0 = not armed. */
  armedUntil: number;
  /** The button was down at the last step (a press is "fresh" only after a release). */
  prevPressed: boolean;
  /** A reset fired on the current press and the button is still held: keep `fire` true until release (the sim edge-detects). */
  firing: boolean;
}

export interface ResetConfirmOptions {
  /** Setting "Confirm reset"; off = the first press fires. */
  enabled: boolean;
  /** The first press fires (stuck hint showing, a tutorial card gate). */
  bypass: boolean;
  /** Disarm now (pause, wrecked, race over, spectating). */
  cancel: boolean;
  /** Seconds the window lasts. */
  windowS: number;
}

export const INITIAL_RESET_CONFIRM: ResetConfirmState = { armedUntil: 0, prevPressed: false, firing: false };

export function stepResetConfirm(
  s: ResetConfirmState,
  pressed: boolean,
  nowS: number,
  o: ResetConfirmOptions,
): { state: ResetConfirmState; fire: boolean } {
  let armedUntil = s.armedUntil;
  if (o.cancel || (armedUntil > 0 && nowS >= armedUntil)) armedUntil = 0;
  const fresh = pressed && !s.prevPressed;
  let firing = s.firing && pressed;
  if (fresh) {
    if (!o.enabled || o.bypass || armedUntil > 0) {
      firing = true;
      armedUntil = 0;
    } else armedUntil = nowS + o.windowS;
  }
  return { state: { armedUntil, prevPressed: pressed, firing }, fire: firing };
}

/** Seconds left of the armed window (0 = not armed). */
export function resetArmedLeft(s: ResetConfirmState, nowS: number): number {
  return s.armedUntil > nowS ? s.armedUntil - nowS : 0;
}

/** Stateful wrapper shared by every Input (offline session input, online App input) and the session / HUD. */
export class ResetConfirm {
  enabled = true;
  private state: ResetConfirmState = INITIAL_RESET_CONFIRM;
  private bypass = false;
  private cancelNow = false;

  /** Called each frame by the session: `bypass` = first press fires, `cancel` = disarm. */
  setContext(ctx: { bypass: boolean; cancel: boolean }): void {
    this.bypass = ctx.bypass;
    if (ctx.cancel) this.cancelNow = true;
  }

  cancel(): void {
    this.cancelNow = true;
  }

  /** Filters the merged reset bit. */
  filter(pressed: boolean, nowS: number): boolean {
    const r = stepResetConfirm(this.state, pressed, nowS, {
      enabled: this.enabled,
      bypass: this.bypass,
      cancel: this.cancelNow,
      windowS: TUNING.input.resetConfirmS,
    });
    this.cancelNow = false;
    this.state = r.state;
    return r.fire;
  }

  /** Seconds left, 0 when not armed (also 0 after the window ran out, even if no poll happened since). */
  armedLeft(nowS: number): number {
    return this.cancelNow ? 0 : resetArmedLeft(this.state, nowS);
  }
}

let shared: ResetConfirm | null = null;
export function sharedResetConfirm(): ResetConfirm {
  return (shared ??= new ResetConfirm());
}
