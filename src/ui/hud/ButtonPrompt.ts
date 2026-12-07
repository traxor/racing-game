// ButtonPrompt: a GUI control that draws one button prompt (keycap, pad face button, bumper pill, HOLD tag or PASSIVE
// tag) on the GUI canvas. It only redraws when the prompt changes.
import { Control } from "@babylonjs/gui/2D/controls/control";
import type { PadStyle } from "../../input/InputDevice";
import { HUD_FONT } from "./hudFont";
import type { Prompt } from "./itemPrompt";

const FACE_COLORS: Record<string, string> = { A: "#3fb34f", B: "#e0453a", X: "#3a7ee0", Y: "#e8c12e" };
const GENERIC_FACE = "#5b6270";
const PS_BASE = "#2a2f38";
const PS_SHAPES: Record<string, string> = { CROSS: "#8fb4ff", CIRCLE: "#ff7a8a", SQUARE: "#e59ad8", TRIANGLE: "#4fd1b0" };
const PILL_LABELS = new Set(["LB", "RB", "LT", "RT", "L1", "R1", "L2", "R2"]);

type Ctx = CanvasRenderingContext2D;

let measureCtx: CanvasRenderingContext2D | null = null;
export function measureText(text: string, font: string): number {
  if (typeof document === "undefined") return text.length * 10;
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 10;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

export class ButtonPrompt extends Control {
  private prompt: Prompt | null = null;
  private cacheKey = "";
  /** Content width in ideal px (excluding nothing: the control's own width). */
  private contentW: number;

  /** `glyph`: height of the glyph in (1080p) GUI pixels. */
  constructor(
    name: string,
    private readonly glyph: number,
    /** Draw the HOLD tag after the glyph instead of before it. */
    private readonly holdAfter = false,
  ) {
    super(name);
    this.contentW = glyph;
    this.height = `${glyph}px`;
    this.width = `${glyph}px`;
    this.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    this.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    this.isHitTestVisible = false;
  }

  protected override _getTypeName(): string {
    return "ButtonPrompt";
  }

  /** Current width in GUI px (for placing neighbours). */
  get contentWidth(): number {
    return this.contentW;
  }

  /** Sets what to draw; redraws only when something changed. */
  set(prompt: Prompt, extraDim: boolean): void {
    const key = `${prompt.kind}|${prompt.label}|${prompt.padStyle ?? ""}|${prompt.hold ? 1 : 0}|${prompt.dim || extraDim ? 1 : 0}`;
    if (key === this.cacheKey) return;
    this.cacheKey = key;
    this.prompt = prompt;
    this.alpha = prompt.dim || extraDim ? 0.35 : 1;
    this.contentW = this.layoutWidth();
    this.width = `${Math.ceil(this.contentW)}px`;
    this._markAsDirty();
  }

  private labelFont(): string {
    return `800 ${Math.round(this.glyph * 0.62)}px ${HUD_FONT}`;
  }
  private tagFont(): string {
    return `700 ${Math.round(this.glyph * 0.46)}px ${HUD_FONT}`;
  }

  private glyphWidth(p: Prompt): number {
    const H = this.glyph;
    if (p.kind === "passive") return measureText("PASSIVE", this.tagFont());
    if (p.kind === "key") return Math.max(H, measureText(p.label, this.labelFont()) + H * 0.55);
    if (PILL_LABELS.has(p.label)) return Math.max(H, measureText(p.label, this.labelFont()) + H * 0.6);
    return H;
  }

  private holdWidth(p: Prompt): number {
    return p.hold && p.kind !== "passive" ? measureText("HOLD", this.tagFont()) + this.glyph * 0.2 : 0;
  }

  private layoutWidth(): number {
    const p = this.prompt;
    if (!p) return this.glyph;
    return Math.ceil(this.holdWidth(p) + this.glyphWidth(p));
  }

  override _draw(ctx: unknown): void {
    const context = ctx as Ctx;
    const p = this.prompt;
    if (!p) return;
    const m = this._currentMeasure;
    const H = this.glyph;
    const s = m.height / H;
    context.save();
    context.translate(m.left, m.top);
    context.scale(s, s);
    context.textBaseline = "middle";
    context.textAlign = "left";
    let x = 0;
    if (p.kind === "passive") {
      context.font = this.tagFont();
      context.fillStyle = "#8a96a8";
      context.fillText("PASSIVE", 0, H / 2 + 1);
      context.restore();
      return;
    }
    const w = this.glyphWidth(p);
    if (p.hold) {
      context.font = this.tagFont();
      context.fillStyle = "#c7d0dc";
      if (this.holdAfter) context.fillText("HOLD", w + this.glyph * 0.2, H / 2 + 1);
      else {
        context.fillText("HOLD", 0, H / 2 + 1);
        x = this.holdWidth(p);
      }
    }
    if (p.kind === "key") this.drawKey(context, x, w, H, p.label);
    else if (PILL_LABELS.has(p.label)) this.drawPill(context, x, w, H, p.label);
    else this.drawFace(context, x, H, p.label, p.padStyle ?? "generic");
    context.restore();
  }

  private drawKey(c: Ctx, x: number, w: number, H: number, label: string): void {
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
    c.font = this.labelFont();
    c.textAlign = "center";
    c.fillStyle = "#1b2230";
    c.fillText(label, x + w / 2, (H - lip) / 2 + 1);
    c.textAlign = "left";
  }

  private drawPill(c: Ctx, x: number, w: number, H: number, label: string): void {
    const h = H * 0.8;
    const y = (H - h) / 2;
    c.fillStyle = "#2f3541";
    rr(c, x, y, w, h, h / 2);
    c.fill();
    c.strokeStyle = "#6b7585";
    c.lineWidth = 1.5;
    rr(c, x + 0.75, y + 0.75, w - 1.5, h - 1.5, h / 2);
    c.stroke();
    c.font = this.labelFont();
    c.textAlign = "center";
    c.fillStyle = "#ffffff";
    c.fillText(label, x + w / 2, H / 2 + 1);
    c.textAlign = "left";
  }

  private drawFace(c: Ctx, x: number, H: number, label: string, style: PadStyle): void {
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
      this.drawShape(c, cx, cy, H * 0.26, label);
      return;
    }
    c.font = this.labelFont();
    c.textAlign = "center";
    c.fillStyle = "#ffffff";
    c.fillText(label, cx, cy + 1);
    c.textAlign = "left";
  }

  private drawShape(c: Ctx, cx: number, cy: number, r: number, label: string): void {
    c.strokeStyle = PS_SHAPES[label] ?? "#ffffff";
    c.lineWidth = Math.max(1.8, this.glyph * 0.085);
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
