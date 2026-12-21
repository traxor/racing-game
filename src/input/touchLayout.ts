// Where the touch overlay's bottom-corner buttons and the stick sit (pure; no DOM). One table for both readers: the CSS
// (touchControlsCss.ts generates its position rules from it) and the HUD, which keeps the speed readout clear of them
// (ui/hud/hudLayout.ts `fitSpeedPose`). Sizes are css px, from TUNING.input.touch.
import { TUNING } from "../config/tuning";
import type { PedalDriftMode } from "./touchMath";

const T = TUNING.input.touch;

/** The settings the button and stick positions depend on. */
export interface TouchLayoutOptions {
  scheme: "joystick" | "pedals";
  pedalDrift: PedalDriftMode;
  buttonSize: "s" | "m" | "l";
  leftHanded: boolean;
}

/** A length as multiples of: the gap, the DRIFT / item / small button diameters, and the pedal's height. */
interface Term {
  g?: number;
  d?: number;
  i?: number;
  s?: number;
  ph?: number;
}

export type CornerButton = "drift" | "rear" | "pedal" | "roof" | "front" | "lookBack" | "specNext" | "specPrev";

interface Rule {
  /** "" = every scheme; then the Pedals scheme; then Pedals with a separate DRIFT button (later rules win). */
  when: "" | "tc-pedals" | "tc-pd-button";
  button: CornerButton;
  /** distance from the button side's edge and from the bottom edge */
  x?: Term;
  y?: Term;
}

/** FRONT (v23): above REAR; BACK sits left of REAR on the bottom row (Joystick and Pedals). Pedals, Brake + steer: no
 *  DRIFT button, ROOF above the taller pedal. Pedals, Separate button: DRIFT left of the pedal, REAR above DRIFT, FRONT
 *  left of DRIFT on the bottom row. Spectating: NEXT takes the ROOF spot, PREV the REAR spot, in every scheme. */
const RULES: readonly Rule[] = [
  { when: "", button: "drift", x: { g: 1 }, y: { g: 1 } },
  { when: "", button: "rear", x: { g: 2.5, d: 1 }, y: { g: 1 } },
  { when: "", button: "pedal", x: { g: 1 }, y: { g: 1 } },
  { when: "", button: "roof", x: { g: 1, d: 0.2 }, y: { g: 2, d: 1 } },
  { when: "", button: "front", x: { g: 2.5, d: 1 }, y: { g: 2, i: 1 } },
  { when: "", button: "lookBack", x: { g: 3, d: 1, i: 1 }, y: { g: 1 } },
  { when: "", button: "specNext", x: { g: 1, d: 0.2 }, y: { g: 2, d: 1 } },
  { when: "", button: "specPrev", x: { g: 2.5, d: 1 }, y: { g: 1 } },
  { when: "tc-pedals", button: "roof", y: { g: 2, ph: 1 } },
  { when: "tc-pedals", button: "specNext", y: { g: 2, ph: 1 } },
  { when: "tc-pd-button", button: "drift", x: { g: 2, d: 1 }, y: { g: 1 } },
  { when: "tc-pd-button", button: "rear", x: { g: 2, d: 1.5, i: -0.5 }, y: { g: 2, d: 1 } },
  { when: "tc-pd-button", button: "roof", x: { g: 1, d: 0.5, i: -0.5 }, y: { g: 2, ph: 1 } },
  { when: "tc-pd-button", button: "front", x: { g: 3, d: 2 }, y: { g: 1 } },
  { when: "tc-pd-button", button: "lookBack", x: { g: 3, d: 1.5, i: 0.5 }, y: { g: 2, d: 1 } },
  { when: "tc-pd-button", button: "specPrev", x: { g: 2, d: 1.5, i: -0.5 }, y: { g: 2, d: 1 } },
  { when: "tc-pd-button", button: "specNext", x: { g: 1, d: 0.5, i: -0.5 }, y: { g: 2, ph: 1 } },
];

const SIZE_OF: Record<CornerButton, "d" | "i" | "s"> = {
  drift: "d",
  pedal: "d",
  rear: "i",
  roof: "i",
  front: "i",
  lookBack: "s",
  specNext: "i",
  specPrev: "i",
};

const CSS_VAR: Record<keyof Term, string> = {
  g: "var(--tc-gap)",
  d: "var(--tc-d)",
  i: "var(--tc-i)",
  s: "var(--tc-s)",
  ph: "var(--tc-d) * var(--tc-pedal-h)",
};

function cssLength(t: Term): string {
  const parts = (Object.keys(CSS_VAR) as (keyof Term)[])
    .filter((k) => t[k])
    .map((k, n) => {
      const c = t[k]!;
      const sign = c < 0 ? " - " : n > 0 ? " + " : "";
      const a = Math.abs(c);
      return `${sign}${CSS_VAR[k]}${a === 1 ? "" : ` * ${a}`}`;
    });
  return parts.length === 1 && !parts[0]!.includes("*") ? parts[0]! : `calc(${parts.join("")})`;
}

/** The `--tc-size` / `--tc-x` / `--tc-y` rules of the corner buttons. */
export function cornerButtonCss(): string {
  return RULES.map((r) => {
    const decl: string[] = [];
    if (r.when === "") decl.push(`--tc-size: var(--tc-${SIZE_OF[r.button]});`);
    if (r.x) decl.push(`--tc-x: ${cssLength(r.x)};`);
    if (r.y) decl.push(`--tc-y: ${cssLength(r.y)};`);
    return `${r.when ? `.${r.when} ` : ""}.tc-${r.button} { ${decl.join(" ")} }`;
  }).join("\n");
}

/** The viewport in css px. */
export interface Viewport {
  width: number;
  height: number;
}

/** A box in viewport css px. */
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ButtonBox extends Box {
  button: CornerButton;
}

/** The driving buttons a scheme shows (FRONT too: it comes and goes with the item, and nothing may move with it). */
export function shownButtons(o: TouchLayoutOptions): CornerButton[] {
  const pedals = o.scheme === "pedals";
  const out: CornerButton[] = ["rear", "roof", "front", "lookBack"];
  if (pedals) out.push("pedal");
  if (!pedals || o.pedalDrift === "button") out.push("drift");
  return out;
}

/** The bounding box of each shown button (the spectate arrows take the REAR / ROOF spots, so these cover them). */
export function cornerButtonBoxes(
  view: Viewport,
  safe: { left: number; right: number; bottom: number },
  o: TouchLayoutOptions,
): ButtonBox[] {
  const pedals = o.scheme === "pedals";
  const active = [
    "",
    ...(pedals ? ["tc-pedals"] : []),
    ...(pedals && o.pedalDrift === "button" ? ["tc-pd-button"] : []),
  ];
  const vmin = Math.min(view.width, view.height) / 100;
  const scale = T.buttonScale[o.buttonSize] * vmin;
  const u = {
    g: T.gapVmin * vmin,
    d: T.driftSizeVmin * scale,
    i: T.itemSizeVmin * scale,
    s: T.smallSizeVmin * scale,
    ph: T.driftSizeVmin * scale * T.pedalHeight,
  };
  const len = (t: Term): number => (Object.keys(u) as (keyof Term)[]).reduce((sum, k) => sum + (t[k] ?? 0) * u[k], 0);
  return shownButtons(o).map((button) => {
    let x: Term = {};
    let y: Term = {};
    for (const r of RULES) {
      if (r.button !== button || !active.includes(r.when)) continue;
      x = r.x ?? x;
      y = r.y ?? y;
    }
    const w = u[SIZE_OF[button]];
    const h = button === "pedal" ? u.ph : w;
    const left = o.leftHanded ? safe.left + len(x) : view.width - safe.right - len(x) - w;
    const bottom = view.height - safe.bottom - len(y);
    return { button, left, right: left + w, top: bottom - h, bottom };
  });
}

/** The (fixed) stick centre in viewport px. */
export function stickCentre(view: Viewport, leftHanded: boolean): { x: number; y: number } {
  const x = view.width * (leftHanded ? 1 - T.defaultStickX : T.defaultStickX);
  const lo = T.edgeMargin + T.stickRadius;
  return { x: Math.max(lo, Math.min(view.width - lo, x)), y: view.height * T.defaultStickY };
}
