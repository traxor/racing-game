// `?touchdebug` overlay (browser only, created by TouchControls only when the flag is present): a small log of the last
// pointer / touch / capture / visibility events plus the current pointer assignment, to see on a phone which exit path
// of a touch was missed when the stick sticks. pointer-events: none, so it never takes a touch itself.

const MAX_LINES = 20;
const MOVE_LOG_MS = 250;

export class TouchDebug {
  private readonly el: HTMLPreElement;
  private readonly lines: string[] = [];
  private status = "";
  private lastMoveAt = 0;
  private dirty = false;

  constructor() {
    const el = document.createElement("pre");
    el.id = "touch-debug";
    el.style.cssText =
      "position:fixed;top:2px;left:50%;transform:translateX(-50%);z-index:100000;margin:0;padding:3px 6px;" +
      "pointer-events:none;font:9px/1.15 ui-monospace,Menlo,monospace;color:#9f9;background:rgba(0,0,0,.55);" +
      "max-width:60vw;white-space:pre;overflow:hidden";
    document.body.appendChild(el);
    this.el = el;
  }

  /** The current assignment, e.g. "1:stick 3:drift". */
  setStatus(text: string): void {
    if (text === this.status) return;
    this.status = text;
    this.schedule();
  }

  /** Pointer events: type, id, target and position. Moves are throttled. */
  pointer(e: PointerEvent): void {
    if (e.type === "pointermove") {
      if (e.timeStamp - this.lastMoveAt < MOVE_LOG_MS) return;
      this.lastMoveAt = e.timeStamp;
    }
    this.log(`${e.type} id=${e.pointerId} ${describe(e.target)} ${Math.round(e.clientX)},${Math.round(e.clientY)}`);
  }

  touch(e: TouchEvent): void {
    const t = e.changedTouches[0];
    const at = t ? ` ${Math.round(t.clientX)},${Math.round(t.clientY)}` : "";
    this.log(`${e.type} touches=${e.touches.length} ${describe(e.target)}${at}`);
  }

  note(text: string): void {
    this.log(text);
  }

  dispose(): void {
    this.el.remove();
  }

  private log(line: string): void {
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) this.lines.shift();
    this.schedule();
  }

  private schedule(): void {
    if (this.dirty) return;
    this.dirty = true;
    requestAnimationFrame(() => {
      this.dirty = false;
      this.el.textContent = `assigned: ${this.status || "-"}\n${this.lines.join("\n")}`;
    });
  }
}

function describe(t: EventTarget | null): string {
  if (!(t instanceof Element)) return t === window ? "window" : t === document ? "document" : "?";
  const cls = typeof t.className === "string" ? t.className.split(" ")[0] : "";
  return `${t.tagName.toLowerCase()}${t.id ? "#" + t.id : ""}${cls ? "." + cls : ""}`;
}
