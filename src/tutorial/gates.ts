// Tutorial gates (pure, DOM-free): which actions an input sample holds, and the freeze gate reducer.
// A gate counts only on a press that STARTS while the card is up and accepting (a key held from before the freeze, or
// pressed before the card had been up `minCardS`, does not count: it has to be released and pressed again).
import type { Action } from "../input/bindings";
import type { InputState } from "../types";
import type { GateSpec } from "./script";

/** One bit per action (a held set is a small integer mask: no allocation per tick). */
export const ACTION_BIT: Readonly<Record<Action, number>> = {
  throttle: 1,
  brake: 2,
  steerLeft: 4,
  steerRight: 8,
  drift: 16,
  primary: 32,
  secondary: 64,
  lookBack: 128,
  reset: 256,
  front: 512,
};
const ALL_ACTIONS = Object.keys(ACTION_BIT) as Action[];

/** Analogue thresholds above which a pedal / the stick counts as "pressed" (touch sticks give small values). */
export const HELD_THRESHOLD = { throttle: 0.3, brake: 0.3, steer: 0.25 } as const;

/** The actions an input sample holds, as a mask. */
export function heldMask(i: Readonly<InputState>): number {
  let m = 0;
  if (i.throttle > HELD_THRESHOLD.throttle) m |= ACTION_BIT.throttle;
  if (i.brake > HELD_THRESHOLD.brake) m |= ACTION_BIT.brake;
  if (i.steer < -HELD_THRESHOLD.steer) m |= ACTION_BIT.steerLeft;
  if (i.steer > HELD_THRESHOLD.steer) m |= ACTION_BIT.steerRight;
  if (i.drift) m |= ACTION_BIT.drift;
  if (i.useItem) m |= ACTION_BIT.primary;
  if (i.useSecondary) m |= ACTION_BIT.secondary;
  if (i.useFront) m |= ACTION_BIT.front;
  if (i.lookBack) m |= ACTION_BIT.lookBack;
  if (i.reset) m |= ACTION_BIT.reset;
  return m;
}

export function maskOf(actions: readonly Action[] | undefined): number {
  let m = 0;
  if (actions) for (const a of actions) m |= ACTION_BIT[a];
  return m;
}

/** The actions in a mask (for the view's `gateHeld`). */
export function actionsOf(mask: number): Action[] {
  return ALL_ACTIONS.filter((a) => (mask & ACTION_BIT[a]) !== 0);
}

/** The gate's own buttons (a confirm gate has none). */
export function gateOwnMask(gate: GateSpec): number {
  return gate.kind === "confirm" ? 0 : maskOf(gate.all) | maskOf(gate.any);
}

/** The gate itself lists Drift (the drift step): a Drift press is its action, not the "continue" alternative. */
export function gateListsDrift(gate: GateSpec): boolean {
  return (gateOwnMask(gate) & ACTION_BIT.drift) !== 0;
}

/** Every action a gate listens to, for the pressed feedback: its own buttons plus Drift (the "continue" press, v24). */
export function gateMask(gate: GateSpec): number {
  return gateOwnMask(gate) | ACTION_BIT.drift;
}

export interface GateState {
  /** Held mask of the previous sample (the last tick's input at the start of the freeze). */
  prev: number;
  /** Actions pressed (rising edge while accepting) and still held. */
  fresh: number;
  /** Seconds the card has been up. */
  cardS: number;
  /** confirm() was called while accepting. */
  confirmed: boolean;
}

export function newGateState(heldBeforeFreeze: number): GateState {
  return { prev: heldBeforeFreeze, fresh: 0, cardS: 0, confirmed: false };
}

export interface GateResult {
  /** The card has been up long enough for a press to count. */
  accepting: boolean;
  passed: boolean;
  /** How it passed: press = the gate's own buttons; continue = confirm() or a fresh Drift press (any gate but one that lists Drift). */
  via: "press" | "continue" | null;
}

/** Feeds one frozen sample (held mask, `dt` seconds since the previous one). */
export function gateStep(
  g: GateState,
  gate: GateSpec,
  held: number,
  dt: number,
  minCardS: number,
  out?: GateResult,
): GateResult {
  const r = out ?? { accepting: false, passed: false, via: null };
  g.cardS += dt;
  const rising = held & ~g.prev;
  g.prev = held;
  r.accepting = g.cardS >= minCardS;
  r.passed = false;
  r.via = null;
  if (!r.accepting) {
    g.fresh = 0; // a press before the card was fully up is discarded
    return r;
  }
  g.fresh = (g.fresh & held) | rising;
  // v24: confirm() and a fresh Drift press continue ANY card, except a gate that lists Drift itself (the drift step)
  // (and a press gate marked `only`: Flares / Smoke, where a missile is already on the player)
  const only = gate.kind === "press" && gate.only === true;
  const cont = !only && (g.confirmed || ((g.fresh & ACTION_BIT.drift) !== 0 && !gateListsDrift(gate)));
  if (gate.kind === "confirm") {
    r.passed = cont;
    r.via = cont ? "continue" : null;
    return r;
  }
  const all = maskOf(gate.all);
  const any = maskOf(gate.any);
  const heldOk = (held & all) === all && (any === 0 || (held & any) !== 0);
  const own = heldOk && (g.fresh & (all | any)) !== 0;
  r.passed = own || cont;
  r.via = own ? "press" : cont ? "continue" : null;
  return r;
}

/** confirm(): counts only once the card is accepting. */
export function gateConfirm(g: GateState, minCardS: number): void {
  if (g.cardS >= minCardS) g.confirmed = true;
}
