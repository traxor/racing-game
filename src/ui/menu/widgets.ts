// Reusable form widgets for the menu: segmented radio group, switch, slider. All real <button>/<input>.
import { h } from "./dom";

export interface SegmentedOpts<T extends string | number> {
  fid: string;
  label: string;
  options: { value: T; label: string }[];
  /** Value of the selected option; undefined selects none. */
  value: T | undefined;
  onPick: (v: T) => void;
}

export function segmented<T extends string | number>(o: SegmentedOpts<T>): HTMLElement {
  const group = h("div", { class: "seg", role: "radiogroup", "aria-label": o.label });
  for (const opt of o.options) {
    const on = opt.value === o.value;
    const b = h("button", { class: `seg-btn${on ? " seg-btn--on" : ""}`, type: "button", role: "radio", "aria-checked": String(on), "data-fid": `${o.fid}:${opt.value}` }, opt.label);
    b.addEventListener("click", () => o.onPick(opt.value));
    group.append(b);
  }
  return group;
}

export function toggle(fid: string, label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const b = h("button", { class: `switch${checked ? " switch--on" : ""}`, type: "button", role: "switch", "aria-checked": String(checked), "aria-label": label, "data-fid": fid }, h("span", { class: "switch-knob" }));
  b.addEventListener("click", () => onChange(!checked));
  return b;
}

export interface SliderOpts {
  fid: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format: (v: number) => string;
  /** Fires continuously while dragging. */
  onInput: (v: number) => void;
  /** Fires on release / keyboard step (use for re-rendering). */
  onCommit?: () => void;
}

export function slider(o: SliderOpts): HTMLElement {
  const out = h("output", { class: "slider-out" }, o.format(o.value));
  const input = h("input", {
    class: "slider",
    type: "range",
    min: String(o.min),
    max: String(o.max),
    step: String(o.step),
    value: String(o.value),
    "aria-label": o.label,
    "data-fid": o.fid,
  });
  const fill = (): void => input.style.setProperty("--fill", `${((Number(input.value) - o.min) / (o.max - o.min)) * 100}%`);
  fill();
  input.addEventListener("input", () => {
    const v = Number(input.value);
    out.textContent = o.format(v);
    fill();
    o.onInput(v);
  });
  input.addEventListener("change", () => o.onCommit?.());
  return h("div", { class: "slider-wrap" }, input, out);
}
