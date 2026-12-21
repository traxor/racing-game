// HazardWarning: the small reusable HUD strip for "the road ahead is about to be closed" (TRAIN 4s, AIRCRAFT, BRIDGE UP,
// ROCKFALL; later the other v31 hazards). DOM, created on the first warning, nothing while hidden. The text comes from the pure
// `race/hazardWarnings.ts` (`warningText`); this piece only shows it: a plate at the top centre in the warning colour that
// pulses, and is gone a moment after the text clears. One instance per race (RaceSession), browser only.

const STYLE_ID = "hazard-warning-style";
const CSS = `
.hazard-warning{position:fixed;left:50%;top:17%;transform:translateX(-50%);z-index:20;pointer-events:none;
  padding:.28em .9em;border-radius:var(--tf-radius,.4em);border:2px solid var(--tf-warn,#ffb224);
  background:var(--tf-glass-strong,rgba(12,18,30,.9));color:var(--tf-warn,#ffb224);
  font:700 clamp(18px,3.2vh,34px)/1.1 var(--tf-font-display,system-ui,sans-serif);letter-spacing:.08em;
  text-transform:uppercase;white-space:nowrap;opacity:0;transition:opacity 120ms}
.hazard-warning[data-on="1"]{opacity:1;animation:hazard-warning-pulse .7s ease-in-out infinite alternate}
.hazard-warning[data-urgent="1"]{border-color:var(--tf-bad,#ff5a6b);color:var(--tf-bad,#ff5a6b)}
html[data-touch] .hazard-warning{top:26%;font-size:clamp(14px,3vh,26px)}
@keyframes hazard-warning-pulse{from{box-shadow:0 0 0 0 transparent}to{box-shadow:0 0 18px 2px currentColor}}
@media (prefers-reduced-motion:reduce){.hazard-warning[data-on="1"]{animation:none}}
`;

export class HazardWarning {
  private el: HTMLDivElement | null = null;
  private text = "";
  private hideAt = 0;

  /** Shows `text` (null / "" hides it). `urgent`: the hazard is there now (red) rather than coming (amber). Call every frame; cheap. */
  set(text: string | null, urgent: boolean, nowMs = performance.now()): void {
    if (!text) {
      if (this.el && this.text !== "" && nowMs >= this.hideAt) this.hide();
      return;
    }
    this.hideAt = nowMs + 250;
    if (!this.el) this.build();
    const el = this.el!;
    if (text !== this.text) {
      el.textContent = text;
      this.text = text;
    }
    el.dataset.on = "1";
    el.dataset.urgent = urgent ? "1" : "0";
  }

  private hide(): void {
    if (!this.el) return;
    this.el.dataset.on = "0";
    this.text = "";
  }

  private build(): void {
    if (!document.getElementById(STYLE_ID)) {
      const st = document.createElement("style");
      st.id = STYLE_ID;
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    const el = document.createElement("div");
    el.className = "hazard-warning";
    el.setAttribute("role", "alert");
    el.dataset.on = "0";
    document.body.appendChild(el);
    this.el = el;
  }

  /** The text shown now ("" while hidden): tests and the debug probe read it. */
  get shown(): string {
    return this.el?.dataset.on === "1" ? this.text : "";
  }

  dispose(): void {
    this.el?.remove();
    this.el = null;
  }
}
