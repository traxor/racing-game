// The idle warning over the pause / settings overlay (online, v19 WP3 step 4). An online race cannot pause: while the
// menu is open the client sends neutral input and the server's idle clock runs, so the warning must show over the menu
// too (in the race view the Babylon HUD banner shows it). One fixed DOM line above the menu, built on first use, text
// written only on change. Also says why the player is now spectating once the server has retired them.

export class IdleWarningOverlay {
  private el: HTMLDivElement | null = null;
  private shown = "";

  /** `line`: the text to show, or null to hide. `alarm`: the red warning look (else the calmer retired note). */
  set(line: string | null, alarm = true): void {
    const key = line === null ? "" : `${alarm ? 1 : 0}${line}`;
    if (key === this.shown) return;
    this.shown = key;
    if (line === null) {
      if (this.el) this.el.hidden = true;
      return;
    }
    if (!this.el) {
      const el = document.createElement("div");
      el.className = "idle-warning";
      el.setAttribute("role", "alert");
      document.body.appendChild(el);
      this.el = el;
    }
    this.el.textContent = line;
    this.el.classList.toggle("idle-warning--note", !alarm);
    this.el.hidden = false;
  }

  dispose(): void {
    this.el?.remove();
    this.el = null;
    this.shown = "";
  }
}
