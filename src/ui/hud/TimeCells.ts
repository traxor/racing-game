// A running clock drawn in fixed-width cells: Saira Condensed has proportional figures and Babylon GUI cannot set
// font-variant-numeric, so every digit gets a cell as wide as the widest digit and the separators their own cells; the
// text of a cell changes, its position never does. Built once (before raceReady): `set` only changes cell text.
import type { Control } from "@babylonjs/gui/2D/controls/control";
import type { TextBlock } from "@babylonjs/gui/2D/controls/textBlock";
import { measureText } from "./ButtonPrompt";
import { splitTimeCells } from "./timeFormat";

export class TimeCells {
  /** [minute tens (shown from 10 min), minute ones, ':', seconds tens, seconds ones, '.', three decimals] */
  readonly cells: TextBlock[];
  /** Width of the always-present cells (m:ss.mmm). */
  readonly width: number;
  private readonly digitW: number;
  private last = "";

  /** `make(text, widthPx)` builds one centred TextBlock (the caller adds nothing; `attach` adds them). `font` is the CSS font of the cells. */
  constructor(make: (txt: string, widthPx: number) => TextBlock, font: string) {
    let dw = 0;
    for (let d = 0; d < 10; d++) dw = Math.max(dw, measureText(String(d), font));
    dw = Math.ceil(dw) + 1;
    const cw = Math.ceil(measureText(":", font)) + 2;
    const pw = Math.ceil(measureText(".", font)) + 2;
    this.digitW = dw;
    this.width = 6 * dw + cw + pw;
    const ws = [dw, dw, cw, dw, dw, pw, dw, dw, dw];
    const txt = ["", "0", ":", "0", "0", ".", "0", "0", "0"];
    this.cells = ws.map((w, i) => make(txt[i]!, w));
  }

  /** Adds the cells to `parent`, the block's centre `cx` px right of the parent's centre (the main cells centred on it). */
  attach(parent: { addControl(c: Control): unknown }, cx: number): void {
    const dw = this.digitW;
    const c = this.cells;
    const widths = c.map((t) => t.widthInPixels);
    let x = cx - this.width / 2;
    const centres: number[] = [];
    centres[1] = x + widths[1]! / 2;
    x += widths[1]!;
    for (const i of [2, 3, 4, 5, 6, 7, 8]) {
      centres[i] = x + widths[i]! / 2;
      x += widths[i]!;
    }
    centres[0] = centres[1]! - dw;
    for (let i = 0; i < c.length; i++) {
      c[i]!.leftInPixels = centres[i]!;
      parent.addControl(c[i]!);
    }
  }

  setVisible(on: boolean): void {
    for (const t of this.cells) t.isVisible = on;
  }

  setColor(color: string): void {
    for (const t of this.cells) t.color = color;
  }

  /** Shows "m:ss.mmm" (or "mm:ss.mmm"); only the cells whose character changed are touched. */
  set(time: string): void {
    if (time === this.last) return;
    this.last = time;
    const p = splitTimeCells(time);
    const v = p ? [p.m10, p.m1, ":", p.s10, p.s1, ".", ...p.d] : ["", "-", ":", "-", "-", ".", "-", "-", "-"];
    for (let i = 0; i < 9; i++) if (this.cells[i]!.text !== v[i]) this.cells[i]!.text = v[i]!;
  }
}
