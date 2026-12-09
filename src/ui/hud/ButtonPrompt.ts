// ButtonPrompt: a GUI control that draws one button prompt (keycap, pad face button, bumper pill, HOLD tag or PASSIVE
// tag) on the GUI canvas. It only redraws when the prompt changes. The drawing itself lives in promptGlyph.ts (shared
// with the tutorial overlay).
import { Control } from "@babylonjs/gui/2D/controls/control";
import { drawPrompt, measureText, promptWidth } from "./promptGlyph";
import type { Prompt } from "./itemPrompt";

export { measureText };

type Ctx = CanvasRenderingContext2D;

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

  private layoutWidth(): number {
    const p = this.prompt;
    if (!p) return this.glyph;
    return promptWidth(p, this.glyph);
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
    drawPrompt(context, p, H, this.holdAfter);
    context.restore();
  }
}
