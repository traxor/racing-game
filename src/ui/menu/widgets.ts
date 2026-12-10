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
    const b = h(
      "button",
      {
        class: `seg-btn${on ? " seg-btn--on" : ""}`,
        type: "button",
        role: "radio",
        "aria-checked": String(on),
        "data-fid": `${o.fid}:${opt.value}`,
      },
      opt.label,
    );
    b.addEventListener("click", () => o.onPick(opt.value));
    group.append(b);
  }
  return group;
}

export function toggle(fid: string, label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const b = h(
    "button",
    {
      class: `switch${checked ? " switch--on" : ""}`,
      type: "button",
      role: "switch",
      "aria-checked": String(checked),
      "aria-label": label,
      "data-fid": fid,
    },
    h("span", { class: "switch-knob" }),
  );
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
  const fill = (): void =>
    input.style.setProperty("--fill", `${((Number(input.value) - o.min) / (o.max - o.min)) * 100}%`);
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

export interface StepperOpts {
  fid: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
}

/** A "- N +" counter: two real buttons around the value (disabled at the ends). The widget keeps its own current
 *  value between re-renders, so clicks faster than a round trip (online lobby: the server echoes the count) add up
 *  instead of each sending the last rendered value + 1. */
export function stepper(o: StepperOpts): HTMLElement {
  let value = o.value;
  const out = h("output", { class: "step-out", "aria-live": "polite" }, String(value));
  const buttons: HTMLButtonElement[] = [];
  const sync = (): void => {
    out.textContent = String(value);
    buttons[0]!.disabled = value <= o.min;
    buttons[1]!.disabled = value >= o.max;
  };
  const step = (dir: -1 | 1): HTMLButtonElement => {
    const b = h(
      "button",
      {
        class: "step-btn",
        type: "button",
        "aria-label": `${dir < 0 ? "Fewer" : "More"} ${o.label}`,
        "data-fid": `${o.fid}:${dir < 0 ? "minus" : "plus"}`,
      },
      dir < 0 ? "\u2212" : "+",
    ) as HTMLButtonElement;
    b.addEventListener("click", () => {
      const next = Math.max(o.min, Math.min(o.max, value + dir));
      if (next === value) return;
      value = next;
      sync();
      o.onChange(value);
    });
    buttons.push(b);
    return b;
  };
  const el = h("div", { class: "stepper", role: "group", "aria-label": o.label }, step(-1), out, step(1));
  sync();
  return el;
}
