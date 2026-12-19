// TutorialOverlay: the DOM layer of the tutorial (docs/PLAN-v16-tutorial.md): dim + spotlight, the freeze card with the
// device's button prompts, the objective strip, hint toasts and notices. A view over TutorialView; browser only.
//
// Cheap per frame: update() compares a few cached keys and numbers and writes to the DOM only when one changed. The
// spotlight rectangles are polled at ~10 Hz while a spotlight is up. The root takes no pointer events (the touch buttons
// under the dim layer must stay usable: the freeze waits for their press); a card that is accepting takes taps (Continue).
import { keyMapRevision } from "../../input/keymap";
import type { TouchSettings } from "../../app/AppState";
import type { InputDevice, PadStyle } from "../../input/InputDevice";
import type { TouchControls } from "../../input/TouchControls";
import { CHAPTER_TITLES, TUTORIAL_STEPS, TUTORIAL_TUNING } from "../../tutorial/script";
import type { HudSpot, TutorialStep } from "../../tutorial/script";
import {
  cardFor,
  doneObjectiveText,
  hintText,
  noticeText,
  objectiveText,
  stripPrompt,
} from "../../tutorial/tutorialText";
import type { PromptItem, StripPart, TutorialCard } from "../../tutorial/tutorialText";
import type { Action } from "../../input/bindings";
import type { TutorialView } from "../../tutorial/types";
import { drawPrompt, promptWidth } from "./promptGlyph";
import type { Prompt } from "./itemPrompt";
import { TUTORIAL_OVERLAY_CSS } from "./tutorialOverlayCss";

export interface TutorialOverlayDeps {
  /** The touch overlay when touch controls are on (spotlights its buttons), else null. */
  touch: TouchControls | null;
  /** HUD part rectangles in viewport CSS px (RaceSession.hudScreenRect). */
  hudRect: (part: HudSpot) => { x: number; y: number; w: number; h: number } | null;
  /** Enter key / tap on any accepting freeze card (v24: Continue). */
  onConfirm: () => void;
}

export interface TutorialOverlayContext {
  device: InputDevice;
  padStyle: PadStyle;
  touch: Pick<TouchSettings, "scheme" | "pedalDrift">;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const DIM_MAX = 0.55;
const MAX_HOLES = 3;
const SPOT_PAD = 10;
const POLL_MS = 100;
const GLYPH_PX = 56;
const GLYPH_PX_TOUCH = 44;
const FOOT_PX = 28;
const FOOT_PX_TOUCH = 24;
const STRIP_PX = 30;
const STRIP_PX_TOUCH = 26;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

let maskCounter = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

const stepById = new Map<string, TutorialStep>(TUTORIAL_STEPS.map((s) => [s.id, s]));

export class TutorialOverlay {
  readonly root: HTMLDivElement;
  private visible = true;

  private readonly dim: SVGSVGElement;
  private readonly holes: SVGRectElement[] = [];
  private readonly spotLayer: HTMLDivElement;
  private readonly rings: HTMLDivElement[] = [];
  private readonly arrowSvg: SVGSVGElement;
  private readonly arrowPath: SVGPathElement;
  private readonly arrowHead: SVGPolygonElement;
  private readonly cardEl: HTMLDivElement;
  private readonly chapterEl: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly promptsEl: HTMLDivElement;
  private readonly footerEl: HTMLDivElement;
  private readonly objEl: HTMLDivElement;
  private readonly objText: HTMLSpanElement;
  private readonly objBar: HTMLDivElement;
  private readonly objPrompt: HTMLSpanElement;
  private readonly hintEl: HTMLDivElement;
  private readonly noticeEl: HTMLDivElement;
  private readonly fadeEl: HTMLDivElement;

  // what the DOM shows now (every write below is guarded by one of these)
  private cardKey = "";
  private card: TutorialCard | null = null;
  private glyphs: { el: HTMLCanvasElement; actions: readonly Action[] }[] = [];
  private pressedKey = "";
  private cardOpacity = -1;
  private dimOpacity = -1;
  private accepting = false;
  private tappable = false;
  private cardPos = "";
  private touchMode = false;
  private spotKey = "\0";
  private holeKey = "";
  private arrowKey = "";
  private lastPoll = -1e9;
  private objKey = "";
  private objPromptKey = "\0";
  private objRemind = false;
  private objDone = false;
  private objOn = false;
  private objBarQ = -2;
  private objTone: "normal" | "good" | "warn" = "normal";
  private hintKey = "";
  private hintOpacity = -1;
  private noticeKey = "";
  private noticeOpacity = -1;
  private fadeOpacity = -1;
  private confirmReady = false;

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.code !== "Enter" || e.repeat || !this.visible || !this.confirmReady) return;
    e.preventDefault(); // not also a focused button
    this.deps.onConfirm();
  };

  constructor(
    parent: HTMLElement,
    private readonly deps: TutorialOverlayDeps,
  ) {
    if (!document.getElementById("tutorial-overlay-css")) {
      const style = document.createElement("style");
      style.id = "tutorial-overlay-css";
      style.textContent = TUTORIAL_OVERLAY_CSS;
      document.head.appendChild(style);
    }
    this.root = el("div", "tut-root");

    // dim layer: one full-screen rect with a mask that cuts a hole per spotlit rect
    const maskId = `tut-mask-${maskCounter++}`;
    this.dim = svgEl("svg", { class: "tut-dim" });
    const defs = svgEl("defs");
    const mask = svgEl("mask", {
      id: maskId,
      maskUnits: "userSpaceOnUse",
      x: "0",
      y: "0",
      width: "100%",
      height: "100%",
    });
    mask.appendChild(svgEl("rect", { x: "0", y: "0", width: "100%", height: "100%", fill: "#fff" }));
    for (let i = 0; i < MAX_HOLES; i++) {
      const h = svgEl("rect", { fill: "#000", width: "0", height: "0" });
      h.style.display = "none";
      mask.appendChild(h);
      this.holes.push(h);
    }
    defs.appendChild(mask);
    this.dim.append(
      defs,
      svgEl("rect", { x: "0", y: "0", width: "100%", height: "100%", fill: "#000", mask: `url(#${maskId})` }),
    );

    this.spotLayer = el("div", "tut-spotlayer");
    for (let i = 0; i < MAX_HOLES; i++) {
      const r = el("div", "tut-ring");
      r.hidden = true;
      this.rings.push(r);
      this.spotLayer.appendChild(r);
    }
    this.arrowSvg = svgEl("svg", { class: "tut-arrows" });
    this.arrowPath = svgEl("path", { class: "tut-arrow-path", d: "" });
    this.arrowHead = svgEl("polygon", { class: "tut-arrow-head", points: "" });
    this.arrowSvg.append(this.arrowPath, this.arrowHead);
    this.spotLayer.appendChild(this.arrowSvg);

    this.cardEl = el("div", "tut-card");
    this.cardEl.hidden = true;
    this.chapterEl = el("div", "tut-chapter");
    this.titleEl = el("div", "tut-title");
    this.bodyEl = el("div", "tut-body");
    this.promptsEl = el("div", "tut-prompts");
    this.footerEl = el("div", "tut-footer");
    this.cardEl.append(this.chapterEl, this.titleEl, this.bodyEl, this.promptsEl, this.footerEl);
    this.cardEl.addEventListener("click", () => {
      if (this.tappable) this.deps.onConfirm();
    });

    this.objEl = el("div", "tut-objective");
    this.objText = el("span", "tut-obj-text");
    this.objPrompt = el("span", "tut-obj-prompt");
    this.objBar = el("div", "tut-obj-bar");
    this.objBar.hidden = true;
    this.objEl.append(el("span", "tut-obj-tick", "✓"), this.objText, this.objPrompt, this.objBar);
    this.hintEl = el("div", "tut-hint");
    this.noticeEl = el("div", "tut-notice");
    this.fadeEl = el("div", "tut-fade");

    this.root.append(this.dim, this.spotLayer, this.cardEl, this.objEl, this.hintEl, this.noticeEl, this.fadeEl);
    parent.appendChild(this.root);
    window.addEventListener("keydown", this.onKey);
  }

  /** Every rendered frame while the tutorial race is up (also while paused: the card stays under the pause menu). */
  update(view: TutorialView, ctx: TutorialOverlayContext): void {
    if (!this.visible) return;
    const step = view.step;
    const live = step !== null && !view.finished;
    const now = performance.now();

    // ---- the freeze card
    const carded =
      live &&
      view.freeze > 0.001 &&
      (view.phase === "easingOut" || view.phase === "frozen" || view.phase === "easingIn");
    let spotCard: TutorialCard | null = null;
    if (live && step) {
      const key = `${step.id}|${ctx.device}|${ctx.padStyle}|${ctx.touch.scheme}|${ctx.touch.pedalDrift}|${keyMapRevision()}`;
      if (key !== this.cardKey) {
        this.cardKey = key;
        this.buildCard(step, ctx);
      }
      spotCard = this.card;
    }
    const cardOpacity = carded ? (view.phase === "frozen" ? 1 : view.freeze) : 0;
    this.setCardOpacity(cardOpacity, carded);
    const accepting = carded && view.accepting;
    // v24: Continue (Enter / tap) works on every freeze card once it is accepting
    const itemOnly = step?.gate?.kind === "press" && step.gate.only === true; // Flares / Smoke: no Continue
    this.confirmReady = carded && !itemOnly && view.phase === "frozen" && view.accepting;
    if (accepting !== this.accepting) {
      this.accepting = accepting;
      this.root.classList.toggle("tut-wait", carded && !accepting);
    } else if (carded && !accepting && !this.root.classList.contains("tut-wait")) this.root.classList.add("tut-wait");
    const tappable = this.confirmReady;
    if (tappable !== this.tappable) {
      this.tappable = tappable;
      this.cardEl.classList.toggle("tut-tap", tappable);
    }
    this.updatePressed(carded ? view.gateHeld : null);

    // ---- dim and spotlight (a hint on touch may spotlight a control without freezing)
    this.setDim(carded ? view.freeze : 0);
    const hintSpot =
      !carded && live && !!step && view.hint !== null && step.spot !== undefined && ctx.device === "touch";
    this.updateSpot(
      carded || hintSpot ? spotCard : null,
      ctx.device,
      now,
      hintSpot ? Math.min(1, view.hint!.age * 4) : cardOpacity,
    );

    // ---- objective strip, hint toast, notices
    this.updateObjective(view, live, ctx);
    this.updateHint(view, ctx);
    this.updateNotice(view);
  }

  /** Hidden under the pause menu / results without being disposed. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.root.style.display = visible ? "" : "none";
    if (!visible) {
      this.deps.touch?.spotlightAll([]);
      this.spotKey = "\0"; // reapplied when shown again
    }
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKey);
    this.deps.touch?.spotlightAll([]);
    this.root.remove();
  }

  // ------------------------------------------------------------------ card

  private buildCard(step: TutorialStep, ctx: TutorialOverlayContext): void {
    const card = cardFor(step, ctx.device, ctx.padStyle, ctx.touch);
    this.card = card;
    const touch = ctx.device === "touch";
    if (touch !== this.touchMode) {
      this.touchMode = touch;
      this.root.classList.toggle("tut-touch", touch);
    }
    this.chapterEl.textContent = `CHAPTER ${step.chapter} · ${CHAPTER_TITLES[step.chapter].toUpperCase()}`;
    this.titleEl.textContent = card.title;
    this.bodyEl.textContent = card.body;
    this.promptsEl.replaceChildren();
    this.glyphs = [];
    this.pressedKey = "";
    const H = touch ? GLYPH_PX_TOUCH : GLYPH_PX;
    if (card.lead)
      this.promptsEl.appendChild(el("span", card.confirm && touch ? "tut-word tut-tapline" : "tut-word", card.lead));
    if (touch && card.hold) this.promptsEl.appendChild(el("span", "tut-hold", "HOLD"));
    for (const item of card.prompts) this.promptsEl.appendChild(this.itemNode(item, H));
    if (card.tail) this.promptsEl.appendChild(el("span", "tut-word", card.tail));
    // the small "to continue" line under the gate prompt (press cards; a confirm card's own prompt row is that line)
    this.footerEl.replaceChildren();
    const f = card.footer;
    if (f) {
      const FH = touch ? FOOT_PX_TOUCH : FOOT_PX;
      if (f.lead) this.footerEl.appendChild(el("span", "tut-word", f.lead));
      for (const item of f.items) this.footerEl.appendChild(this.itemNode(item, FH));
      if (f.tail) this.footerEl.appendChild(el("span", "tut-word", f.tail));
    }
    this.cardPos = "\0"; // re-place the new card (desktop raise / touch side)
    this.spotKey = "\0"; // the spotlit controls follow the card
    this.lastPoll = -1e9;
  }

  private itemNode(item: PromptItem, H: number): HTMLElement {
    if ("joiner" in item) return el("span", item.joiner === "" ? "tut-joiner tut-pair" : "tut-joiner", item.joiner);
    const c = glyphCanvas(item.prompt, H);
    this.glyphs.push({ el: c, actions: item.actions });
    return c;
  }

  private setCardOpacity(o: number, carded: boolean): void {
    const q = Math.round(o * 50) / 50;
    if (q === this.cardOpacity) return;
    this.cardOpacity = q;
    this.cardEl.hidden = !carded && q === 0;
    this.cardEl.style.opacity = String(q);
  }

  private updatePressed(held: readonly Action[] | null): void {
    const key = held && held.length > 0 ? held.join(",") : "";
    if (key === this.pressedKey) return;
    this.pressedKey = key;
    for (const g of this.glyphs)
      g.el.classList.toggle("tut-pressed", !!held && g.actions.some((a) => held.includes(a)));
  }

  // ------------------------------------------------------------------ dim and spotlight

  private setDim(freeze: number): void {
    const q = Math.round(Math.min(1, freeze) * DIM_MAX * 100) / 100;
    if (q === this.dimOpacity) return;
    this.dimOpacity = q;
    this.dim.style.opacity = String(q);
  }

  /** Spotlights the card's touch controls or HUD part: holes in the dim, pulse rings, the touch arrow. Rects are polled. */
  private updateSpot(card: TutorialCard | null, device: InputDevice, now: number, opacity: number): void {
    const q = String(Math.round(opacity * 50) / 50);
    if (this.spotLayer.style.opacity !== q) this.spotLayer.style.opacity = q;
    const touch = device === "touch";
    let key = "";
    if (card) {
      if (touch && this.deps.touch && card.touchControls.length > 0) key = `t:${card.touchControls.join(",")}`;
      else if (card.spot) key = `h:${card.spot}`;
    }
    if (key !== this.spotKey) {
      this.spotKey = key;
      this.lastPoll = -1e9;
      if (!key.startsWith("t:")) this.deps.touch?.spotlightAll([]);
    }
    if (key === "") {
      this.applyHoles([], false);
      this.placeCard([], touch); // no spotlight: centred on touch, bottom centre on desktop
      return;
    }
    if (now - this.lastPoll < POLL_MS) return;
    this.lastPoll = now;
    const boxes: Box[] = [];
    let round = false;
    if (key.startsWith("t:")) {
      round = true;
      for (const r of this.deps.touch!.spotlightAll(card!.touchControls))
        boxes.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    } else {
      const r = this.deps.hudRect(card!.spot!);
      if (r) boxes.push(r);
    }
    this.applyHoles(boxes, round);
    this.placeCard(boxes, touch);
  }

  private applyHoles(boxes: Box[], round: boolean): void {
    const k =
      boxes.map((b) => `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)},${Math.round(b.h)}`).join("|") +
      (round ? "r" : "");
    if (k === this.holeKey) return;
    this.holeKey = k;
    for (let i = 0; i < MAX_HOLES; i++) {
      const hole = this.holes[i]!;
      const ring = this.rings[i]!;
      const b = boxes[i];
      if (!b) {
        hole.style.display = "none";
        ring.hidden = true;
        continue;
      }
      const x = b.x - SPOT_PAD;
      const y = b.y - SPOT_PAD;
      const w = b.w + SPOT_PAD * 2;
      const h = b.h + SPOT_PAD * 2;
      const rx = round ? Math.min(w, h) / 2 : 16;
      hole.style.display = "";
      hole.setAttribute("x", String(x));
      hole.setAttribute("y", String(y));
      hole.setAttribute("width", String(w));
      hole.setAttribute("height", String(h));
      hole.setAttribute("rx", String(rx));
      ring.hidden = false;
      ring.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:${rx}px`;
    }
  }

  /** Touch: the card goes on the side away from the spotlit control, with an arrow towards it. Desktop: bottom centre (CSS). */
  private placeCard(boxes: Box[], touch: boolean): void {
    if (!touch) {
      // desktop: bottom centre, unless a spotlit HUD part (the damage diagram on a narrow window) sits under that spot:
      // then the card moves up. Tested against the default spot, so it does not flip back and forth.
      const W = window.innerWidth;
      const H = window.innerHeight;
      const ch = this.cardEl.offsetHeight;
      const cw = Math.min(520, W - 32);
      const bottom = H - Math.max(0.05 * H, 28);
      const left = (W - cw) / 2;
      const hit = boxes.some((b) => b.x < left + cw && b.x + b.w > left && b.y < bottom && b.y + b.h > bottom - ch);
      const pos = hit ? "tut-pos-raised" : "";
      if (pos !== this.cardPos) {
        this.cardEl.classList.toggle("tut-pos-raised", hit);
        this.cardPos = pos;
      }
      return;
    }
    const b = boxes[0];
    let pos = "tut-pos-center";
    if (b) pos = b.x + b.w / 2 < window.innerWidth / 2 ? "tut-pos-right" : "tut-pos-left";
    if (pos !== this.cardPos) {
      this.cardEl.classList.remove("tut-pos-left", "tut-pos-right", "tut-pos-center");
      this.cardEl.classList.add(pos);
      this.cardPos = pos;
    }
    this.drawArrow(b, pos);
  }

  private drawArrow(b: Box | undefined, pos: string): void {
    if (!b || pos === "tut-pos-center" || this.cardEl.hidden) {
      this.setArrow("", "");
      return;
    }
    const c = this.cardEl.getBoundingClientRect();
    const x0 = pos === "tut-pos-right" ? c.left : c.right;
    const y0 = c.top + c.height / 2;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const dx = cx - x0;
    const dy = cy - y0;
    const len = Math.hypot(dx, dy);
    const stop = Math.max(b.w, b.h) / 2 + SPOT_PAD + 12;
    if (len < stop + 24) {
      this.setArrow("", "");
      return;
    }
    const ux = dx / len;
    const uy = dy / len;
    const x1 = cx - ux * stop;
    const y1 = cy - uy * stop;
    const s = 11;
    const head = `${x1},${y1} ${x1 - ux * s * 1.6 - uy * s},${y1 - uy * s * 1.6 + ux * s} ${x1 - ux * s * 1.6 + uy * s},${y1 - uy * s * 1.6 - ux * s}`;
    this.setArrow(`M${x0.toFixed(1)} ${y0.toFixed(1)} L${(x1 - ux * s).toFixed(1)} ${(y1 - uy * s).toFixed(1)}`, head);
  }

  private setArrow(d: string, head: string): void {
    const k = d + head;
    if (k === this.arrowKey) return;
    this.arrowKey = k;
    this.arrowPath.setAttribute("d", d);
    this.arrowHead.setAttribute("points", head);
  }

  // ------------------------------------------------------------------ objective, hint, notices

  private updateObjective(view: TutorialView, live: boolean, ctx: TutorialOverlayContext): void {
    const step = view.step;
    let text = "";
    let done = false;
    let on = false;
    let frac = -1;
    let tone: "normal" | "good" | "warn" = "normal";
    let parts: StripPart[] | null = null;
    let pkey = "";
    if (live && step && view.objective && step.objective && (view.phase === "active" || view.phase === "easingIn")) {
      text = objectiveText(step, view.objective, view.playground);
      done = view.objective.done;
      frac = view.objective.fraction;
      tone = view.objective.tone;
      on = text !== "";
      if (on) {
        pkey = `${step.id}|${ctx.device}|${ctx.padStyle}|${ctx.touch.scheme}|${ctx.touch.pedalDrift}|${view.reminder ? 1 : 0}|${keyMapRevision()}`;
        if (pkey !== this.objPromptKey) parts = stripPrompt(step, ctx.device, ctx.padStyle, ctx.touch, view.reminder);
      }
    } else if (view.notice?.kind === "done" && view.notice.age < 1.2) {
      // the step already moved on: keep the strip up with its tick for a moment
      const ns = view.notice.step;
      text = ns?.objective ? doneObjectiveText(ns, view.playground) : noticeText(view.notice);
      done = true;
      frac = 1;
      tone = "good";
      on = text !== "";
    }
    if (on !== this.objOn) {
      this.objOn = on;
      this.objEl.classList.toggle("tut-on", on);
      if (!on) this.objKey = "";
    }
    if (!on) return;
    if (pkey !== this.objPromptKey && pkey !== "") {
      this.objPromptKey = pkey;
      this.buildStrip(parts, ctx.device === "touch");
    } else if (pkey === "" && this.objPromptKey !== "") {
      this.objPromptKey = "";
      this.buildStrip(null, false); // the finished objective's tick: no prompt
    }
    const remind = view.reminder && pkey !== "" && this.objPrompt.childElementCount > 0;
    if (remind !== this.objRemind) {
      this.objRemind = remind;
      this.objPrompt.classList.toggle("tut-remind", remind);
    }
    if (text !== this.objKey) {
      this.objKey = text;
      this.objText.textContent = text;
    }
    const q = frac < 0 ? -1 : Math.round(frac * 100);
    if (q !== this.objBarQ) {
      this.objBarQ = q;
      this.objBar.hidden = q < 0;
      if (q >= 0) this.objBar.style.transform = `scaleX(${q / 100})`;
    }
    if (tone !== this.objTone) {
      this.objTone = tone;
      this.objEl.classList.toggle("tut-warn", tone === "warn");
      this.objEl.classList.toggle("tut-good", tone === "good");
    }
    if (done !== this.objDone) {
      this.objDone = done;
      this.objEl.classList.toggle("tut-done", done);
      if (done) {
        this.objEl.classList.remove("tut-flash");
        void this.objEl.offsetWidth; // restart the animation
        this.objEl.classList.add("tut-flash");
      }
    }
  }

  /** The objective strip's button prompt (glyphs / words); null hides it. */
  private buildStrip(parts: StripPart[] | null, touch: boolean): void {
    this.objPrompt.replaceChildren();
    this.objPrompt.hidden = !parts || parts.length === 0;
    if (!parts) return;
    const H = touch ? STRIP_PX_TOUCH : STRIP_PX;
    for (const part of parts) {
      if ("text" in part) this.objPrompt.appendChild(el("span", "tut-word", part.text));
      else if ("joiner" in part) this.objPrompt.appendChild(el("span", "tut-joiner", part.joiner));
      else this.objPrompt.appendChild(glyphCanvas(part.prompt, H));
    }
  }

  private updateHint(view: TutorialView, ctx: TutorialOverlayContext): void {
    const h = view.hint;
    let text = "";
    let opacity = 0;
    if (h) {
      const step = stepById.get(h.stepId);
      text = (step && hintText(step, ctx.device, ctx.padStyle, ctx.touch)) || "";
      const fadeIn = Math.min(1, h.age / 0.25);
      const fadeOut = Math.min(1, Math.max(0, (TUTORIAL_TUNING.hintS - h.age) / 0.4));
      opacity = Math.min(fadeIn, fadeOut);
    }
    const key = `${h?.stepId ?? ""}|${text}`;
    if (key !== this.hintKey) {
      this.hintKey = key;
      this.hintEl.textContent = text;
      this.hintEl.classList.toggle("tut-on", text !== "");
      this.hintOpacity = -1;
    }
    const q = Math.round(opacity * 50) / 50;
    if (q !== this.hintOpacity) {
      this.hintOpacity = q;
      this.hintEl.style.opacity = String(q);
    }
  }

  private updateNotice(view: TutorialView): void {
    const n = view.notice;
    let text = "";
    let opacity = 0;
    let soft = false;
    let fade = 0;
    if (n && n.kind === "retry") {
      text = noticeText(n);
      const half = TUTORIAL_TUNING.retryFadeS / 2;
      fade = Math.max(0, 1 - Math.abs(n.age / half - 1)); // 0 -> 1 -> 0, black at the midpoint (the teleport)
      opacity = Math.min(1, n.age / 0.15) * (1 - Math.max(0, (n.age - half * 1.4) / (half * 0.6)));
    } else if (n && n.kind === "passAnyway") {
      text = noticeText(n);
      soft = true;
      opacity = Math.min(1, n.age / 0.2) * Math.min(1, Math.max(0, (3 - n.age) / 0.5));
    }
    const key = `${text}|${soft ? 1 : 0}`;
    if (key !== this.noticeKey) {
      this.noticeKey = key;
      this.noticeEl.textContent = text;
      this.noticeEl.classList.toggle("tut-on", text !== "");
      this.noticeEl.classList.toggle("tut-soft", soft);
      this.noticeOpacity = -1;
    }
    const q = Math.round(opacity * 50) / 50;
    if (q !== this.noticeOpacity) {
      this.noticeOpacity = q;
      this.noticeEl.style.opacity = String(q);
    }
    const f = Math.round(fade * 50) / 50;
    if (f !== this.fadeOpacity) {
      this.fadeOpacity = f;
      this.fadeEl.style.opacity = String(f);
    }
  }
}

/** One prompt as a small canvas at devicePixelRatio, drawn by the same code as the HUD's button prompts. */
function glyphCanvas(p: Prompt, H: number): HTMLCanvasElement {
  const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const w = promptWidth(p, H);
  const c = el("canvas", "tut-glyph");
  c.width = Math.ceil(w * dpr);
  c.height = Math.ceil(H * dpr);
  c.style.width = `${w}px`;
  c.style.height = `${H}px`;
  const g = c.getContext("2d");
  if (g) {
    g.scale(dpr, dpr);
    drawPrompt(g, p, H);
  }
  return c;
}
