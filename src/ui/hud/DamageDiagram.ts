// DamageDiagram: top-down car silhouette (Babylon GUI) showing per-part damage (Damage.ts DAMAGE_PARTS).
// Part colour: 0 neutral, then yellow -> orange (50) -> red (100); a destroyed part (100) blinks at 2 Hz, a part that
// just took damage pulses brighter for PULSE_MS, and a wreck turns the whole diagram red.
import { Control } from "@babylonjs/gui/2D/controls/control";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { DAMAGE_PARTS, PART_MAX } from "../../vehicle/Damage";

export const DIAGRAM_WIDTH = 84;
export const DIAGRAM_HEIGHT = 150;

const PULSE_MS = 400;
const BLINK_HZ = 2;
const NEUTRAL = "rgba(255,255,255,0.22)";
const YELLOW: readonly number[] = [255, 210, 58];
const ORANGE: readonly number[] = [255, 138, 30];
const RED: readonly number[] = [255, 59, 48];

/** Part rectangles {x, y, w, h} in diagram pixels, indexed like DAMAGE_PARTS (fl, fr, rl, rr, front, rear, engine). */
const RECTS: readonly (readonly [number, number, number, number])[] = [
  [0, 24, 12, 30], // fl
  [72, 24, 12, 30], // fr
  [0, 98, 12, 30], // rl
  [72, 98, 12, 30], // rr
  [18, 4, 48, 9], // front bumper
  [18, 137, 48, 9], // rear bumper
  [22, 20, 40, 34], // engine block
];

function lerpRgb(a: readonly number[], b: readonly number[], t: number): number[] {
  return [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t, a[2]! + (b[2]! - a[2]!) * t];
}

/** Base colour of a part at `pct` damage (0..100) as [r, g, b]; null when undamaged. */
function damageRgb(pct: number): number[] | null {
  if (pct <= 0) return null;
  const f = Math.min(pct / PART_MAX, 1);
  return f < 0.5 ? lerpRgb(YELLOW, ORANGE, f / 0.5) : lerpRgb(ORANGE, RED, (f - 0.5) / 0.5);
}

export class DamageDiagram {
  readonly root: Rectangle;
  private readonly body: Rectangle;
  private readonly parts: Rectangle[] = [];
  private readonly last: number[] = DAMAGE_PARTS.map(() => 0);
  private readonly pulseUntil: number[] = DAMAGE_PARTS.map(() => 0);
  private readonly shown: string[] = DAMAGE_PARTS.map(() => "");
  private shownBody = "";

  constructor() {
    const root = new Rectangle();
    root.width = `${DIAGRAM_WIDTH}px`;
    root.height = `${DIAGRAM_HEIGHT}px`;
    root.thickness = 0;
    root.isHitTestVisible = false;
    this.root = root;

    const body = new Rectangle();
    body.left = "14px";
    body.top = "4px";
    body.width = "56px";
    body.height = "142px";
    body.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    body.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    body.cornerRadius = 16;
    body.thickness = 2;
    body.color = "rgba(255,255,255,0.45)";
    body.background = "rgba(0,0,0,0.38)";
    body.isHitTestVisible = false;
    root.addControl(body);
    this.body = body;

    for (let i = 0; i < DAMAGE_PARTS.length; i++) {
      const [x, y, w, h] = RECTS[i]!;
      const r = new Rectangle();
      r.left = `${x}px`;
      r.top = `${y}px`;
      r.width = `${w}px`;
      r.height = `${h}px`;
      r.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
      r.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
      r.thickness = 0;
      r.cornerRadius = i < 4 ? 3 : i === 6 ? 5 : 4;
      r.background = NEUTRAL;
      r.isHitTestVisible = false;
      root.addControl(r);
      this.parts.push(r);
    }
  }

  /** `damage` is Car.damage (0..100 per part); `now` is wall-clock ms (blink and pulse are UI feedback, not sim). */
  update(damage: readonly number[], wrecked: boolean, now: number): void {
    const blinkOn = Math.floor((now / 1000) * BLINK_HZ * 2) % 2 === 0;
    for (let i = 0; i < this.parts.length; i++) {
      const pct = damage[i] ?? 0;
      if (pct > this.last[i]! + 0.5) this.pulseUntil[i] = now + PULSE_MS;
      this.last[i] = pct;

      let css: string;
      const rgb = wrecked ? RED : damageRgb(pct);
      if (!rgb) css = NEUTRAL;
      else {
        let alpha = 0.92;
        let c = rgb;
        const left = this.pulseUntil[i]! - now;
        if (left > 0) c = lerpRgb(rgb, [255, 255, 255], 0.65 * Math.min(1, left / PULSE_MS));
        else if (!wrecked && pct >= PART_MAX && !blinkOn) alpha = 0.3;
        css = `rgba(${Math.round(c[0]!)},${Math.round(c[1]!)},${Math.round(c[2]!)},${alpha})`;
      }
      if (css !== this.shown[i]) {
        this.shown[i] = css;
        this.parts[i]!.background = css;
      }
    }
    const bodyCss = wrecked ? "rgba(255,59,48,0.9)" : "rgba(255,255,255,0.45)";
    if (bodyCss !== this.shownBody) {
      this.shownBody = bodyCss;
      this.body.color = bodyCss;
    }
  }
}
