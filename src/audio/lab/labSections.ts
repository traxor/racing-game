// Section registry for the audio lab page (?audiolab). The engine, music and SFX work each register their own section;
// audioLab.ts builds every registered section after "Start audio" (a user gesture is needed for the AudioContext).
// To add one: in your lab file call `registerLabSection("Music", (root, ctx, out) => { ... })` and import that file
// from audioLab.ts (a side-effect import near the top).
export type LabBuild = (root: HTMLElement, ctx: AudioContext, out: AudioNode) => void;

export interface LabSection {
  readonly name: string;
  readonly build: LabBuild;
}

const sections: LabSection[] = [];

/** Registers a section; `out` is the lab's master bus (feeds the analyser and the speakers): connect your nodes to it. */
export function registerLabSection(name: string, build: LabBuild): void {
  const i = sections.findIndex((s) => s.name === name);
  if (i >= 0) sections[i] = { name, build };
  else sections.push({ name, build });
}

export function labSections(): readonly LabSection[] {
  return sections;
}

/** Small DOM helpers shared by lab sections. */
export function labEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  Object.assign(el, props);
  for (const k of kids) el.append(k);
  return el;
}

export function labButton(label: string, onClick: () => void): HTMLButtonElement {
  const b = labEl("button", { textContent: label });
  b.style.cssText = "margin:2px 4px 2px 0;padding:6px 10px;font:inherit;cursor:pointer";
  b.addEventListener("click", onClick);
  return b;
}

export function labSlider(
  root: HTMLElement,
  label: string,
  min: number,
  max: number,
  value: number,
  step: number,
  onInput: (v: number) => void,
): { el: HTMLInputElement; set(v: number): void } {
  const row = labEl("label");
  row.style.cssText = "display:flex;align-items:center;gap:8px;margin:3px 0";
  const name = labEl("span", { textContent: label });
  name.style.cssText = "width:90px";
  const input = labEl("input", {
    type: "range",
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(value),
  });
  input.style.cssText = "flex:1;max-width:420px";
  const out = labEl("span", { textContent: String(value) });
  out.style.cssText = "width:60px;text-align:right";
  input.addEventListener("input", () => {
    out.textContent = String(Math.round(Number(input.value) * 100) / 100);
    onInput(Number(input.value));
  });
  row.append(name, input, out);
  root.append(row);
  return {
    el: input,
    set(v) {
      input.value = String(v);
      out.textContent = String(Math.round(v * 100) / 100);
    },
  };
}
