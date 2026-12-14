// Floating damage numbers (ui/hud/damageNumberModel.ts has the pure model: tiers, merging, pool animation, edge clamp).
// A pool of labels in the HUD's fullscreen AdvancedDynamicTexture, built once with the HUD (nothing is created during the
// race) and placed by hand every frame with the ACTIVE camera on the target car's live render position, so a number rides
// along with a fast car. Dealt numbers float over the struck car and clamp to the screen edge (with a chevron) when it is
// off screen or behind; taken numbers float over your own car, a little left, and pin to the bottom centre in Look back.
import type { Scene } from "@babylonjs/core/scene";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import type { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture";
import { Control } from "@babylonjs/gui/2D/controls/control";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock";
import { TUNING } from "../../config/tuning";
import type { Car } from "../../vehicle/Car";
import { measureText } from "./ButtonPrompt";
import { DamageNumberPool, edgeClamp, numberText, projectSigned, shieldText } from "./damageNumberModel";
import type { DamageEntry, DamageKind, DamageSide, DamageTier } from "./damageNumberModel";
import { damageNumbersMode } from "./damageNumberMode";
import { HUD_FONT } from "./hudFont";
import { tagScale } from "./nametagMath";

/** What the HUD needs per damage event (the race session maps the sim's damage events onto this). */
export interface DamageNumberInput {
  side: DamageSide;
  /** The car the number floats above (for taken: your own car). */
  target: Car;
  /** HP actually lost. */
  lost: number;
  /** HP a shield took. */
  absorbed: number;
  kind: DamageKind;
  /** This hit wrecked the target. */
  wrecked: boolean;
  /** A hit a spawn-protected car ignored: shows IMMUNE. */
  immune?: boolean;
}

/** Glyph of the edge chevron (U+25B6 BLACK RIGHT-POINTING TRIANGLE, rotated to point at the car). */
export const CHEVRON_GLYPH = "▶";

const DEALT_COLOR: Record<DamageTier, string> = {
  small: "#f4eaa3", // pale yellow
  normal: "#ffffff",
  big: "#ff9a2e", // orange
  wreck: "#ff3b30", // red
  blocked: "#52a8ff", // blue
  immune: "#c4c8cf", // grey
};
const TAKEN_COLOR: Record<DamageTier, string> = {
  small: "#b85050", // dim red
  normal: "#ee4a42", // red
  big: "#ff1f1f", // bright red
  wreck: "#ff1f1f", // unused: a taken wreck shows no number
  blocked: "#52a8ff",
  immune: "#c4c8cf",
};
const SHIELD_COLOR = "#5ab0ff";
const OUTLINE = "rgba(0,0,0,0.9)";
const GAP_PX = 10;
const BOX_W = 520;
const BOX_H = 80;
const CHEVRON_PX = 38;
const CHEVRON_OFFSET_PX = 52;

interface Slot {
  box: Rectangle;
  main: TextBlock;
  sub: TextBlock;
  chevron: TextBlock;
  /** the entry revision the label shows (-1: nothing), and whether the box is on screen */
  rev: number;
  shown: boolean;
  chevronShown: boolean;
}

export class DamageNumbers {
  private readonly pool: DamageNumberPool;
  private readonly slots: Slot[] = [];
  private readonly cars: readonly { readonly car: Car; readonly isPlayer: boolean }[];
  private readonly scene: Scene;
  private readonly adt: AdvancedDynamicTexture;
  private readonly viewProj = new Matrix();
  private readonly proj = { x: 0, y: 0, behind: false };
  private readonly mark: Uint8Array;
  private scale = 1;
  private lastMode: "all" | "dealt" | "off" = "all";
  private hidden = false;

  constructor(
    adt: AdvancedDynamicTexture,
    scene: Scene,
    cars: readonly { readonly car: Car; readonly isPlayer: boolean }[],
  ) {
    this.adt = adt;
    this.scene = scene;
    this.cars = cars;
    const T = TUNING.hud.damageNumbers;
    this.pool = new DamageNumberPool(T.pool);
    this.mark = new Uint8Array(T.pool);
    for (let i = 0; i < T.pool; i++) {
      const box = new Rectangle(`dmgNum${i}`);
      box.thickness = 0;
      box.widthInPixels = BOX_W;
      box.heightInPixels = BOX_H;
      box.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
      box.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
      box.isHitTestVisible = false;
      box.isVisible = false;
      const main = label(`dmgNumText${i}`, T.fontSize.normal);
      const sub = label(`dmgNumShield${i}`, T.fontSize.shield);
      sub.color = SHIELD_COLOR;
      sub.isVisible = false;
      box.addControl(main);
      box.addControl(sub);
      adt.addControl(box);
      const chevron = label(`dmgNumChevron${i}`, CHEVRON_PX);
      chevron.text = CHEVRON_GLYPH;
      chevron.widthInPixels = CHEVRON_PX + 10;
      chevron.heightInPixels = CHEVRON_PX + 10;
      chevron.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
      chevron.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
      chevron.isVisible = false;
      adt.addControl(chevron);
      this.slots.push({ box, main, sub, chevron, rev: -1, shown: false, chevronShown: false });
    }
  }

  /** Font scale of the layout (the touch layout is a little smaller). */
  setScale(s: number): void {
    this.scale = s;
  }

  /** Adds one damage event (ignored while the setting hides its side, or for a dealt hit on a car out of range). */
  spawn(input: DamageNumberInput): void {
    const mode = damageNumbersMode();
    if (mode === "off" || (mode === "dealt" && input.side === "taken")) return;
    const target = this.cars.findIndex((c) => c.car === input.target);
    if (target < 0) return;
    if (input.side === "dealt") {
      const cam = this.scene.activeCamera;
      if (cam) {
        const p = input.target.renderPosition;
        const g = cam.globalPosition;
        const dx = p.x - g.x;
        const dy = p.y - g.y;
        const dz = p.z - g.z;
        const max = TUNING.hud.damageNumbers.maxDistM;
        if (dx * dx + dy * dy + dz * dz > max * max) return;
      }
    }
    this.pool.spawn({
      side: input.side,
      target,
      lost: input.lost,
      absorbed: input.absorbed,
      kind: input.kind,
      wrecked: input.wrecked,
      immune: input.immune,
    });
  }

  /** Hides the numbers while the Tab scoreboard covers them: they keep ageing (and expire) but are not drawn. */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) this.hideAll();
  }

  /** Hides and forgets every number (setting off, HUD hidden). */
  hide(): void {
    this.pool.clear();
    this.hideAll();
  }

  private hideAll(): void {
    for (const s of this.slots) {
      if (s.shown) {
        s.shown = false;
        s.box.isVisible = false;
      }
      if (s.chevronShown) {
        s.chevronShown = false;
        s.chevron.isVisible = false;
      }
    }
  }

  update(dt: number): void {
    const mode = damageNumbersMode();
    if (mode === "off") {
      if (this.lastMode !== "off") this.hide();
      this.lastMode = mode;
      return;
    }
    if (mode === "dealt" && this.lastMode !== "dealt") this.pool.clearSide("taken");
    this.lastMode = mode;
    const live = this.pool.step(dt);
    if (this.hidden) return;
    const cam = this.scene.activeCamera;
    if (!cam || live.length === 0) {
      this.hideAll();
      return;
    }
    const T = TUNING.hud.damageNumbers;
    cam.getViewMatrix().multiplyToRef(cam.getProjectionMatrix(), this.viewProj);
    const camPos = cam.globalPosition;
    const size = this.adt.getSize();
    const W = size.width;
    const H = size.height;
    const vp = { w: W, h: H };
    const m = this.viewProj.m;

    // slots of expired entries go dark (a slot is live when its entry is in this frame's list)
    this.mark.fill(0);
    for (const e of live) this.mark[e.slot] = 1;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]!;
      if (this.mark[i]) continue;
      if (s.shown) {
        s.shown = false;
        s.box.isVisible = false;
      }
      if (s.chevronShown) {
        s.chevronShown = false;
        s.chevron.isVisible = false;
      }
    }

    for (const e of live) {
      const s = this.slots[e.slot]!;
      const car = this.cars[e.target]!.car;
      const p = car.renderPosition;
      const dx = p.x - camPos.x;
      const dy = p.y - camPos.y;
      const dz = p.z - camPos.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const taken = e.side === "taken";
      projectSigned(p.x, p.y + car.spec.height + (taken ? T.takenLiftM : T.liftM + e.riseM), p.z, m, W, H, this.proj);
      const k = e.scale * (e.side === "dealt" ? tagScale(dist, T.nearM, T.maxDistM, T.minScale) : 1) * this.scale;
      const rise01 = T.riseM > 0 ? e.riseM / T.riseM : 0;
      let x = this.proj.x + e.jitter * T.jitterPx;
      let y = this.proj.y;
      let angle: number | null = null;
      if (e.side === "dealt") {
        const ec = edgeClamp(this.proj.x, this.proj.y, this.proj.behind, vp, T.edgeMarginPx);
        if (ec.angle !== null) {
          angle = ec.angle;
          x = ec.x + e.jitter * T.jitterPx * 0.5;
          y = ec.y - rise01 * 30;
        }
      } else if (this.proj.behind) {
        // Look back: your car is behind the camera, so the numbers pin to a fixed spot at the bottom centre
        x = W / 2 + e.jitter * T.jitterPx;
        y = H - T.fixedBottomPx - rise01 * T.fixedRisePx;
      } else {
        x += T.takenOffsetPx * this.scale;
        y -= rise01 * T.fixedRisePx;
        y = Math.min(Math.max(y, T.edgeMarginPx), H - T.edgeMarginPx);
        x = Math.min(Math.max(x, T.edgeMarginPx), W - T.edgeMarginPx);
      }
      if (s.rev !== e.rev) this.setText(s, e);
      s.shown = true;
      s.box.isVisible = true;
      s.box.alpha = e.alpha;
      s.box.scaleX = k;
      s.box.scaleY = k;
      s.box.leftInPixels = Math.round(x - W / 2);
      s.box.topInPixels = Math.round(y - H / 2);
      if (angle !== null) {
        s.chevronShown = true;
        s.chevron.isVisible = true;
        s.chevron.alpha = e.alpha;
        s.chevron.rotation = angle;
        s.chevron.color = this.colorOf(e);
        const off = CHEVRON_OFFSET_PX * k;
        s.chevron.leftInPixels = Math.round(x + Math.cos(angle) * off - W / 2);
        s.chevron.topInPixels = Math.round(y + Math.sin(angle) * off - H / 2);
      } else if (s.chevronShown) {
        s.chevronShown = false;
        s.chevron.isVisible = false;
      }
    }
  }

  private colorOf(e: DamageEntry): string {
    return (e.side === "dealt" ? DEALT_COLOR : TAKEN_COLOR)[e.tier];
  }

  /** Rewrites a label for a new / merged entry: text, colour, size, and the shield sub-label beside it. */
  private setText(s: Slot, e: DamageEntry): void {
    const F = TUNING.hud.damageNumbers.fontSize;
    s.rev = e.rev;
    const text = numberText(e);
    const shield = shieldText(e);
    const size = F[e.tier];
    s.main.text = text;
    s.main.fontSize = size;
    s.main.color = this.colorOf(e);
    s.main.heightInPixels = Math.ceil(size * 1.3);
    const w1 = Math.ceil(measureText(text, `700 ${size}px ${HUD_FONT}`)) + 8;
    s.main.widthInPixels = w1;
    if (shield) {
      const w2 = Math.ceil(measureText(shield, `700 ${F.shield}px ${HUD_FONT}`)) + 8;
      s.sub.text = shield;
      s.sub.widthInPixels = w2;
      s.sub.heightInPixels = Math.ceil(F.shield * 1.3);
      s.sub.isVisible = true;
      const total = w1 + GAP_PX + w2;
      s.main.leftInPixels = Math.round(-total / 2 + w1 / 2);
      s.sub.leftInPixels = Math.round(-total / 2 + w1 + GAP_PX + w2 / 2);
      s.sub.topInPixels = Math.round(size * 0.12);
    } else {
      s.sub.isVisible = false;
      s.main.leftInPixels = 0;
    }
  }
}

function label(name: string, fontSize: number): TextBlock {
  const t = new TextBlock(name);
  t.fontFamily = HUD_FONT;
  t.fontWeight = "800";
  t.fontSize = fontSize;
  t.color = "#ffffff";
  t.outlineWidth = 5;
  t.outlineColor = OUTLINE;
  t.shadowColor = "rgba(0,0,0,0.6)";
  t.shadowBlur = 4;
  t.shadowOffsetX = 0;
  t.shadowOffsetY = 2;
  t.textWrapping = false;
  t.isHitTestVisible = false;
  t.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
  t.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
  return t;
}
