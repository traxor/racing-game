// The kill cam's screen furniture (v38): two letterbox bars, a "REPLAY" strip and the white flash of the cut. DOM,
// no texture, no post-process; built on the first replay, hidden otherwise. There is no skip: it plays to the respawn.
const STYLE_ID = "replay-overlay-style";
const CSS = `
.replay-overlay{position:fixed;inset:0;z-index:6;pointer-events:none;user-select:none;font:700 clamp(13px,1.9vh,22px)/1 var(--tf-font-ui,system-ui,sans-serif);
  -webkit-font-smoothing:antialiased}
.replay-overlay[hidden]{display:none}
.replay-overlay .ro-bar{position:absolute;left:0;right:0;height:9vh;background:#000}
.replay-overlay .ro-top{top:0}.replay-overlay .ro-bottom{bottom:0}
.replay-overlay .ro-strip{position:absolute;left:50%;bottom:calc(9vh + 14px);transform:translateX(-50%);display:flex;gap:1.2em;align-items:center;
  padding:.45em 1em;border-radius:.3em;background:rgba(8,13,22,.7);border:1px solid rgba(255,255,255,.12);color:#eef3fb;letter-spacing:.08em;
  text-shadow:0 1px 2px rgba(0,0,0,.8)}
.replay-overlay .ro-rec{color:var(--tf-bad,#ff5a6b)}
.replay-overlay .ro-flash{position:absolute;inset:0;background:#fff;opacity:0}
`;

export class ReplayOverlay {
  private root: HTMLDivElement | null = null;
  private flash: HTMLDivElement | null = null;
  private shown = false;
  private flashAlpha = 0;

  private build(): HTMLDivElement {
    if (this.root) return this.root;
    if (!document.getElementById(STYLE_ID)) {
      const st = document.createElement("style");
      st.id = STYLE_ID;
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    const root = document.createElement("div");
    root.className = "replay-overlay";
    root.hidden = true;
    root.innerHTML =
      '<div class="ro-bar ro-top"></div><div class="ro-bar ro-bottom"></div>' +
      '<div class="ro-strip"><span class="ro-rec">● REPLAY</span></div><div class="ro-flash"></div>';
    this.flash = root.querySelector(".ro-flash");
    document.body.appendChild(root);
    this.root = root;
    return root;
  }

  show(): void {
    const root = this.build();
    root.hidden = false;
    this.shown = true;
  }

  hide(): void {
    if (!this.root) return;
    this.root.hidden = true;
    this.shown = false;
    this.setFlash(0);
  }

  /** White flash 0..1 (only touches the DOM when it changes). */
  setFlash(a: number): void {
    if (!this.flash || a === this.flashAlpha) return;
    this.flashAlpha = a;
    this.flash.style.opacity = String(a);
  }

  get visible(): boolean {
    return this.shown;
  }

  dispose(): void {
    this.root?.remove();
    this.root = null;
    this.flash = null;
    this.shown = false;
  }
}
