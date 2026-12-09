// Button prompt drawing (keycap, pad face button, bumper / trigger pill, analogue stick, HOLD tag, PASSIVE tag) on a 2D
// canvas context, in "glyph units": the glyph is `height` tall and everything scales with it. Shared by the Babylon GUI
// ButtonPrompt (the HUD) and by the tutorial overlay (a small <canvas> per prompt), so both look the same.
import type { PadStyle } from "../../input/InputDevice";
import { HUD_FONT } from "./hudFont";
import type { Prompt } from "./itemPrompt";

const FACE_COLORS: Record<string, string> = { A: "#3fb34f", B: "#e0453a", X: "#3a7ee0", Y: "#e8c12e" };
const GENERIC_FACE = "#5b6270";
const PS_BASE = "#2a2f38";
const PS_SHAPES: Record<string, string> = {
  CROSS: "#8fb4ff",
  CIRCLE: "#ff7a8a",
  SQUARE: "#e59ad8",
  TRIANGLE: "#4fd1b0",
};
/** Drawn as a pill: bumpers, triggers and the small centre buttons. */
const PILL_LABELS = new Set(["LB", "RB", "LT", "RT", "L1", "R1", "L2", "R2", "VIEW", "SHARE", "BACK"]);
const STICK_LABELS = new Set(["LEFT STICK", "RIGHT STICK"]);

type Ctx = CanvasRenderingContext2D;

let measureCtx: CanvasRenderingContext2D | null = null;
export function measureText(text: string, font: string): number {
  if (typeof document === "undefined") return text.length * 10;
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 10;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

const labelFont = (H: number): string => `800 ${Math.round(H * 0.62)}px ${HUD_FONT}`;
const tagFont = (H: number): string => `700 ${Math.round(H * 0.46)}px ${HUD_FONT}`;

export function isPillLabel(label: string): boolean {
  return PILL_LABELS.has(label);
}

export function isStickLabel(label: string): boolean {
  return STICK_LABELS.has(label);
}

/** Width of the glyph itself (no HOLD tag) for a glyph `H` tall. */
export function glyphWidth(p: Prompt, H: number): number {
  if (p.kind === "passive") return measureText("PASSIVE", tagFont(H));
  if (p.kind === "key") return Math.max(H, measureText(p.label, labelFont(H)) + H * 0.55);
  if (isStickLabel(p.label)) return H * 2.4;
  if (PILL_LABELS.has(p.label)) return Math.max(H, measureText(p.label, labelFont(H)) + H * 0.6);
  return H;
}

/** Width the HOLD tag takes (with its gap); 0 when the prompt is not a hold. */
export function holdWidth(p: Prompt, H: number): number {
  return p.hold && p.kind !== "passive" ? measureText("HOLD", tagFont(H)) + H * 0.2 : 0;
}

/** Total width of the prompt (HOLD tag + glyph) for a glyph `H` tall. */
export function promptWidth(p: Prompt, H: number): number {
  return Math.ceil(holdWidth(p, H) + glyphWidth(p, H));
}

/**
 * Draws the prompt with its top-left at the context origin, `H` units tall (the caller translates and scales).
 * `holdAfter`: the HOLD tag follows the glyph instead of preceding it.
 */
export function drawPrompt(c: Ctx, p: Prompt, H: number, holdAfter = false): void {
  c.textBaseline = "middle";
  c.textAlign = "left";
  let x = 0;
  if (p.kind === "passive") {
    c.font = tagFont(H);
    c.fillStyle = "#8a96a8";
    c.fillText("PASSIVE", 0, H / 2 + 1);
    return;
  }
  const w = glyphWidth(p, H);
  if (p.hold) {
    c.font = tagFont(H);
    c.fillStyle = "#c7d0dc";
    if (holdAfter) c.fillText("HOLD", w + H * 0.2, H / 2 + 1);
    else {
      c.fillText("HOLD", 0, H / 2 + 1);
      x = holdWidth(p, H);
    }
  }
  if (p.kind === "key") drawKey(c, x, w, H, p.label);
  else if (isStickLabel(p.label)) drawStick(c, x, w, H, p.label);
  else if (PILL_LABELS.has(p.label)) drawPill(c, x, w, H, p.label);
  else drawFace(c, x, H, p.label, p.padStyle ?? "generic");
}

function drawKey(c: Ctx, x: number, w: number, H: number, label: string): void {
  const r = H * 0.22;
  const lip = H * 0.12;
  c.fillStyle = "#6f7886"; // lower lip
  rr(c, x, 0, w, H, r);
  c.fill();
  const g = c.createLinearGradient(0, 0, 0, H - lip);
  g.addColorStop(0, "#f4f6f9");
  g.addColorStop(1, "#cfd5de");
  c.fillStyle = g;
  rr(c, x, 0, w, H - lip, r);
  c.fill();
  c.strokeStyle = "rgba(255,255,255,0.95)"; // 1px top highlight
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(x + r * 0.9, 1.5);
  c.lineTo(x + w - r * 0.9, 1.5);
  c.stroke();
  c.strokeStyle = "rgba(20,26,36,0.55)";
  c.lineWidth = 1;
  rr(c, x + 0.5, 0.5, w - 1, H - 1, r);
  c.stroke();
  c.font = labelFont(H);
  c.textAlign = "center";
  c.fillStyle = "#1b2230";
  c.fillText(label, x + w / 2, (H - lip) / 2 + 1);
  c.textAlign = "left";
}

function drawPill(c: Ctx, x: number, w: number, H: number, label: string): void {
  const h = H * 0.8;
  const y = (H - h) / 2;
  c.fillStyle = "#2f3541";
  rr(c, x, y, w, h, h / 2);
  c.fill();
  c.strokeStyle = "#6b7585";
  c.lineWidth = 1.5;
  rr(c, x + 0.75, y + 0.75, w - 1.5, h - 1.5, h / 2);
  c.stroke();
  c.font = labelFont(H);
  c.textAlign = "center";
  c.fillStyle = "#ffffff";
  c.fillText(label, x + w / 2, H / 2 + 1);
  c.textAlign = "left";
}

/** The analogue stick: a dark cap with a knob, and a small arrow on each side (steering left / right). */
function drawStick(c: Ctx, x: number, w: number, H: number, label: string): void {
  const cx = x + w / 2;
  const cy = H / 2;
  const rad = H / 2 - 1;
  c.beginPath();
  c.arc(cx, cy, rad, 0, Math.PI * 2);
  c.fillStyle = "#2f3541";
  c.fill();
  c.lineWidth = Math.max(1.5, H * 0.07);
  c.strokeStyle = "#6b7585";
  c.stroke();
  c.beginPath();
  c.arc(cx, cy, rad * 0.58, 0, Math.PI * 2);
  c.fillStyle = "#4a5262";
  c.fill();
  c.strokeStyle = "#8b96a8";
  c.lineWidth = Math.max(1, H * 0.04);
  c.stroke();
  c.font = `800 ${Math.round(H * 0.4)}px ${HUD_FONT}`;
  c.textAlign = "center";
  c.fillStyle = "#ffffff";
  c.fillText(label.startsWith("RIGHT") ? "R" : "L", cx, cy + 1);
  c.textAlign = "left";
  // arrows: triangles pointing outward
  const ah = H * 0.17;
  const ax = H * 0.3;
  c.fillStyle = "#e9eef6";
  c.beginPath();
  c.moveTo(x + ax * 0.2, cy);
  c.lineTo(x + ax * 0.2 + ax * 0.8, cy - ah);
  c.lineTo(x + ax * 0.2 + ax * 0.8, cy + ah);
  c.closePath();
  c.fill();
  c.beginPath();
  c.moveTo(x + w - ax * 0.2, cy);
  c.lineTo(x + w - ax * 0.2 - ax * 0.8, cy - ah);
  c.lineTo(x + w - ax * 0.2 - ax * 0.8, cy + ah);
  c.closePath();
  c.fill();
}

function drawFace(c: Ctx, x: number, H: number, label: string, style: PadStyle): void {
  const cx = x + H / 2;
  const cy = H / 2;
  const rad = H / 2 - 1;
  const ps = style === "playstation";
  const fill = ps ? PS_BASE : style === "xbox" ? (FACE_COLORS[label] ?? GENERIC_FACE) : GENERIC_FACE;
  c.beginPath();
  c.arc(cx, cy, rad, 0, Math.PI * 2);
  c.fillStyle = fill;
  c.fill();
  c.lineWidth = Math.max(1.5, H * 0.07);
  c.strokeStyle = ps ? "#586272" : "rgba(0,0,0,0.38)";
  c.stroke();
  if (ps) {
    drawShape(c, cx, cy, H * 0.26, label, H);
    return;
  }
  c.font = labelFont(H);
  c.textAlign = "center";
  c.fillStyle = "#ffffff";
  c.fillText(label, cx, cy + 1);
  c.textAlign = "left";
}

function drawShape(c: Ctx, cx: number, cy: number, r: number, label: string, H: number): void {
  c.strokeStyle = PS_SHAPES[label] ?? "#ffffff";
  c.lineWidth = Math.max(1.8, H * 0.085);
  c.lineCap = "round";
  c.lineJoin = "round";
  c.beginPath();
  if (label === "CROSS") {
    c.moveTo(cx - r, cy - r);
    c.lineTo(cx + r, cy + r);
    c.moveTo(cx + r, cy - r);
    c.lineTo(cx - r, cy + r);
  } else if (label === "CIRCLE") {
    c.arc(cx, cy, r * 1.05, 0, Math.PI * 2);
  } else if (label === "SQUARE") {
    c.rect(cx - r, cy - r, r * 2, r * 2);
  } else {
    c.moveTo(cx, cy - r * 1.15);
    c.lineTo(cx + r * 1.1, cy + r * 0.85);
    c.lineTo(cx - r * 1.1, cy + r * 0.85);
    c.closePath();
  }
  c.stroke();
}

/** Rounded-rectangle path. */
function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + w - r, y);
  c.arcTo(x + w, y, x + w, y + r, r);
  c.lineTo(x + w, y + h - r);
  c.arcTo(x + w, y + h, x + w - r, y + h, r);
  c.lineTo(x + r, y + h);
  c.arcTo(x, y + h, x, y + h - r, r);
  c.lineTo(x, y + r);
  c.arcTo(x, y, x + r, y, r);
  c.closePath();
}
