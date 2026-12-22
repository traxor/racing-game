// Garage picker: a view over a (class, look) pair. A class list (Car tab) or the look (Style tab) on the left, the stat panel on the
// right and an empty middle where the 3D turntable shows. The pieces (garagePicker, garageStats, garageStage) are shared
// by the single player garage (buildGarage) and the online lobby, which puts its own panel on the left and the picker
// plus the stats on the right. The caller owns the selection, re-renders and tells the 3D backdrop
// (App.menuBackdrop.showCar).
import { CAR_CLASSES } from "../../vehicle/CarClass";
import type { CarClassId } from "../../vehicle/CarClass";
import { PAINT_SWATCHES, sameColor } from "../../vehicle/paintSwatches";
import type { LinearColor } from "../../vehicle/paintSwatches";
import {
  CAR_FINISHES,
  CAR_LIVERIES,
  FINISH_NAMES,
  LIVERY_NAMES,
  MAX_CAR_NUMBER,
  RIM_SWATCHES,
  SECONDARY_SWATCHES,
  cloneLook,
  parseLookColor,
} from "../../vehicle/carLook";
import type { CarLook } from "../../vehicle/carLook";
import { h } from "./dom";
import { slider, stepper } from "./widgets";
import { TURNTABLE_DRAG_RAD_PER_PX } from "./turntable";
import { CAR_CLASS_INFO, STAT_KEYS, carClassStats, listScrollHints } from "./menuLogic";
import type { CarStats, StatKey } from "./menuLogic";
import { upgradesPanel } from "./upgradesView";
import type { UpgradesOpts } from "./upgradesView";
import { isStockTune, tuneTotal } from "../../vehicle/carTune";
import type { CarTune } from "../../vehicle/carTune";
import { tuneOf } from "../../app/Progress";

export interface GarageOpts {
  classId: CarClassId;
  /** The car's whole look (paint, finish, second colour, livery, number, rims, tint). */
  look: CarLook;
  /**
   * Fires on every pick (the new selection); the caller stores it and re-renders. `live` is a value still being dragged (the
   * slider, the colour well): the caller updates the 3D car and its draft but must NOT re-render, or the control is lost.
   */
  onChange(classId: CarClassId, look: CarLook, live?: boolean): void;
  /** Prefix of the data-fid of the buttons (a second picker on the same screen). */
  fidPrefix?: string;
  /** Drag on the stage (the empty middle where the 3D turntable shows): car yaw delta in radians (0 on pointer down). */
  onDrag?: (deltaRad: number) => void;
  /** The Upgrades tab (v37 WP6c): absent = no tab, no stage totals, stock stats (the online lobby until WP6e, and while the feature is hidden). */
  upgrades?: UpgradesOpts;
}

const STAT_LABELS: Record<StatKey, string> = {
  topSpeed: "Top speed",
  acceleration: "Acceleration",
  handling: "Handling",
  offRoad: "Off-road",
  durability: "Durability",
};

/** The raw number shown under each bar. */
function statDetail(k: StatKey, s: CarStats): string {
  const r = s.raw;
  switch (k) {
    case "topSpeed":
      return `${Math.round(r.topSpeedKmh)} km/h`;
    case "acceleration":
      return `0–100 km/h in ${r.zeroTo100.toFixed(2)} s`;
    case "handling":
      return `cornering ${(r.lateralMs2 / 9.81).toFixed(2)} g`;
    case "offRoad":
      return `${Math.round(r.offRoadKmh)} km/h on grass`;
    case "durability":
      return `${Math.round(r.effectiveHp)} health · wrecked by ${r.missilesToWreck} missiles`;
  }
}

/** Linear (0..1) -> "#rrggbb" in sRGB, for swatch backgrounds. */
export function linearToCss(c: LinearColor): string {
  const hex = (v: number): string => {
    const g = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, g)) * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${hex(c[0])}${hex(c[1])}${hex(c[2])}`;
}

/**
 * Wraps a scrolling list (the car list, the Style tab, the race setup's track rail) with its scroll cues: the edge that has more cars fades out and shows a "▲ / ▼ (N) more" pill that
 * scrolls a page on click. Updated on scroll and on resize; the observer lets go once the list leaves the page.
 */
export function scrollingList(list: HTMLElement, counted = true, wrapClass = ""): HTMLElement {
  const up = h("button", {
    class: "garage-more garage-more--up",
    type: "button",
    tabindex: "-1",
    "aria-hidden": "true",
  });
  const down = h("button", {
    class: "garage-more garage-more--down",
    type: "button",
    tabindex: "-1",
    "aria-hidden": "true",
  });
  const wrap = h(
    "div",
    { class: `garage-cars-wrap${counted ? "" : " garage-cars-wrap--fill"}${wrapClass ? ` ${wrapClass}` : ""}` },
    list,
    up,
    down,
  );
  const page = (dir: number): void => list.scrollBy({ top: dir * list.clientHeight * 0.8, behavior: "smooth" });
  up.addEventListener("click", () => page(-1));
  down.addEventListener("click", () => page(1));
  const update = (): void => {
    const listTop = list.getBoundingClientRect().top - list.scrollTop;
    const cards = [...list.children].map((c) => {
      const r = c.getBoundingClientRect();
      return { top: r.top - listTop, bottom: r.bottom - listTop };
    });
    const { above, below } = listScrollHints(list.scrollTop, list.clientHeight, cards);
    wrap.classList.toggle("garage-cars-wrap--above", above > 0);
    wrap.classList.toggle("garage-cars-wrap--below", below > 0);
    // a pill that hides fades out: it keeps its last count ("▲ 1 more"), never shows "0 more" while it fades
    if (above > 0 || !up.textContent) up.textContent = counted ? `▲ ${Math.max(1, above)} more` : "▲ more";
    if (below > 0 || !down.textContent) down.textContent = counted ? `▼ ${Math.max(1, below)} more` : "▼ more";
  };
  list.addEventListener("scroll", update, { passive: true });
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (!list.isConnected) ro.disconnect();
      else update();
    });
    ro.observe(list);
  }
  // a re-render (another car picked, a lobby message) builds a new list: its first state shows at once, without the pills' fade,
  // so a pill that was showing does not blink out and back in; later changes (scrolling) fade as usual
  wrap.classList.add("garage-cars-wrap--instant");
  requestAnimationFrame(() => {
    update();
    requestAnimationFrame(() => wrap.classList.remove("garage-cars-wrap--instant"));
  });
  return wrap;
}

/** The garage's left panel: the Car tab (the class list) or the Style tab (paint, finish, livery, rims, tint). */
export function garagePicker(o: GarageOpts): HTMLElement[] {
  const fid = o.fidPrefix ?? "";
  const items = CAR_CLASSES.map((id) => {
    const on = id === o.classId;
    const info = CAR_CLASS_INFO[id];
    const b = h(
      "button",
      {
        class: `garage-car${on ? " garage-car--on" : ""}`,
        type: "button",
        role: "radio",
        "aria-checked": String(on),
        "data-fid": `${fid}car:${id}`,
        "data-autofocus": on,
      },
      h("span", { class: "garage-car-name" }, info.name),
      h("span", { class: "garage-car-role" }, info.tagline),
      o.upgrades && tuneTotal(tuneOf(o.upgrades.progress, id)) > 0
        ? h(
            "span",
            { class: "garage-car-stages", title: "Upgrade stages bought" },
            `${tuneTotal(tuneOf(o.upgrades.progress, id))}/12`,
          )
        : null,
    );
    b.addEventListener("click", () => o.onChange(id, cloneLook(o.look)));
    return b;
  });
  const tab = (id: GarageTab, label: string): HTMLElement => {
    const on = garageTab === id;
    const b = h(
      "button",
      {
        class: `seg-btn${on ? " seg-btn--on" : ""}`,
        type: "button",
        role: "tab",
        "aria-selected": String(on),
        "data-fid": `${fid}tab:${id}`,
      },
      label,
    );
    b.addEventListener("click", () => {
      garageTab = id;
      o.onChange(o.classId, cloneLook(o.look)); // a re-render shows the other tab
    });
    return b;
  };
  if (garageTab === "upgrades" && !o.upgrades) garageTab = "car";
  const tabs = h(
    "div",
    { class: "seg garage-tabs", role: "tablist" },
    tab("car", "Car"),
    tab("style", "Style"),
    o.upgrades ? tab("upgrades", "Upgrades") : null,
  );
  if (garageTab === "style") return [tabs, garageStyle(o)];
  if (garageTab === "upgrades" && o.upgrades) return [tabs, scrollingList(upgradesPanel(o.classId, o.upgrades), false)];
  return [
    tabs,
    // the paint is on the Style tab with the rest of the look
    scrollingList(h("div", { class: "garage-cars", role: "radiogroup", "aria-label": "Car class" }, ...items)),
  ];
}

type GarageTab = "car" | "style" | "upgrades";
/** Opens the garage's left panel on a tab (the customize link from the setup screens opens it on Style). */
export function setGarageTab(tab: GarageTab): void {
  garageTab = tab;
}
/** The left panel's tab outlives the re-render a pick causes (the screen is rebuilt on every change). */
let garageTab: GarageTab = "car";

/** "#rrggbb" (sRGB) -> linear 0..1, clamped to the look's colour limits. */
export function cssToLinear(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const v = parseInt(m[1]!, 16);
  const lin = (c: number): number => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return parseLookColor([lin((v >> 16) & 255), lin((v >> 8) & 255), lin(v & 255)]);
}

/** A row of round colour swatches, optionally followed by a free colour well (an <input type=color>). */
function colorRow(o: {
  label: string;
  fid: string;
  swatches: readonly { id: string; name: string; color: LinearColor | null }[];
  value: LinearColor | null;
  onPick(color: [number, number, number] | null, live: boolean): void;
  custom?: boolean;
}): HTMLElement {
  const row = h("div", { class: "garage-swatches garage-swatches--small", role: "radiogroup", "aria-label": o.label });
  let matched = false;
  for (const sw of o.swatches) {
    const on = sw.color === null ? o.value === null : o.value !== null && sameColor(sw.color, o.value);
    matched ||= on;
    const b = h("button", {
      class: `garage-swatch${on ? " garage-swatch--on" : ""}${sw.color === null ? " garage-swatch--stock" : ""}`,
      type: "button",
      role: "radio",
      "aria-checked": String(on),
      "aria-label": sw.name,
      title: sw.name,
      "data-fid": `${o.fid}:${sw.id}`,
    });
    if (sw.color) b.style.background = linearToCss(sw.color);
    b.addEventListener("click", () => o.onPick(sw.color ? [...sw.color] : null, false));
    row.append(b);
  }
  if (o.custom) {
    const input = h("input", {
      class: `garage-swatch garage-swatch--custom${!matched && o.value ? " garage-swatch--on" : ""}`,
      type: "color",
      "aria-label": `${o.label}: custom colour`,
      title: "Custom colour",
      "data-fid": `${o.fid}:custom`,
    });
    input.value = o.value ? linearToCss(o.value) : "#808080";
    if (!matched && o.value) input.style.background = linearToCss(o.value);
    input.addEventListener("input", () => {
      const c = cssToLinear(input.value);
      if (c) o.onPick(c, true);
    });
    input.addEventListener("change", () => {
      const c = cssToLinear(input.value);
      if (c) o.onPick(c, false);
    });
    row.append(input);
  }
  return row;
}

function chips<T extends string>(
  label: string,
  fid: string,
  ids: readonly T[],
  names: Record<T, string>,
  value: T,
  onPick: (v: T) => void,
): HTMLElement {
  const row = h("div", { class: "garage-chips", role: "radiogroup", "aria-label": label });
  for (const id of ids) {
    const on = id === value;
    const b = h(
      "button",
      {
        class: `garage-chip${on ? " garage-chip--on" : ""}`,
        type: "button",
        role: "radio",
        "aria-checked": String(on),
        "data-fid": `${fid}:${id}`,
      },
      names[id],
    );
    b.addEventListener("click", () => onPick(id));
    row.append(b);
  }
  return row;
}

/** The Style tab: everything about the car's looks (carLook.ts), scrolling in the narrow column. */
function garageStyle(o: GarageOpts): HTMLElement {
  const fid = o.fidPrefix ?? "";
  const look = o.look;
  // the look as last picked in this render: a live drag (slider, colour well) does not re-render, so a later pick builds on it
  let cur = cloneLook(look);
  const set = (patch: Partial<CarLook>, live = false): void => {
    cur = { ...cur, ...patch };
    o.onChange(o.classId, cloneLook(cur), live);
  };
  const label = (t: string): HTMLElement => h("div", { class: "section-label garage-style-label" }, t);
  const parts: HTMLElement[] = [
    label("Paint"),
    colorRow({
      label: "Paint colour",
      fid: `${fid}paint`,
      swatches: PAINT_SWATCHES,
      value: look.paint,
      custom: true,
      onPick: (c, live) => c && set({ paint: c }, live),
    }),
    label("Finish"),
    chips("Paint finish", `${fid}finish`, CAR_FINISHES, FINISH_NAMES, look.finish, (finish) => set({ finish })),
    label("Livery"),
    chips("Livery", `${fid}livery`, CAR_LIVERIES, LIVERY_NAMES, look.livery, (livery) => set({ livery })),
  ];
  if (look.livery === "roundel")
    parts.push(
      h(
        "div",
        { class: "garage-number" },
        h("span", { class: "garage-number-label" }, "Number"),
        stepper({
          fid: `${fid}number`,
          label: "race number",
          min: 0,
          max: MAX_CAR_NUMBER,
          value: look.number,
          onChange: (number) => set({ number }),
        }),
      ),
    );
  if (look.livery !== "none") {
    parts.push(
      label("Second colour"),
      colorRow({
        label: "Second colour",
        fid: `${fid}second`,
        swatches: SECONDARY_SWATCHES,
        value: look.secondary,
        custom: true,
        onPick: (c, live) => c && set({ secondary: c }, live),
      }),
    );
  }
  parts.push(
    label("Rims"),
    colorRow({
      label: "Rim colour",
      fid: `${fid}rim`,
      swatches: RIM_SWATCHES,
      value: look.rim,
      custom: true,
      onPick: (c, live) => set({ rim: c }, live),
    }),
    label("Window tint"),
    slider({
      fid: `${fid}tint`,
      label: "Window tint",
      min: 0,
      max: 1,
      step: 0.05,
      value: look.tint,
      format: (v) => `${Math.round(v * 100)}%`,
      onInput: (tint) => set({ tint }, true),
      onCommit: () => set({}),
    }),
  );
  return scrollingList(h("div", { class: "garage-style" }, ...parts), false);
}

/** The stat bars alone (label, bar, raw number as the title); the setup screen's car column and the garage use it. */
export function garageStatRows(classId: CarClassId, tune?: CarTune | null): HTMLElement {
  const tuned = !!tune && !isStockTune(tune);
  const stats = carClassStats(classId, tune);
  const stock = tuned ? carClassStats(classId) : null; // the ghost: where the bar stood before the upgrades
  const rows = STAT_KEYS.map((k) =>
    h(
      "li",
      { class: "garage-stat", title: statDetail(k, stats) },
      h("span", { class: "garage-stat-label" }, STAT_LABELS[k]),
      h(
        "span",
        {
          class: "garage-bar",
          role: "meter",
          "aria-label": STAT_LABELS[k],
          "aria-valuemin": "0",
          "aria-valuemax": "1",
          "aria-valuenow": stats.rating[k].toFixed(2),
        },
        h("span", { class: "garage-bar-fill", style: `width:${Math.round(stats.rating[k] * 100)}%` }),
        stock && stock.rating[k] < stats.rating[k]
          ? h("span", { class: "garage-bar-ghost", style: `left:${Math.round(stock.rating[k] * 100)}%` })
          : null,
      ),
      h("span", { class: "garage-stat-raw" }, statDetail(k, stats)),
    ),
  );
  return h(
    "ul",
    { class: "garage-stats" },
    ...rows,
    h("li", { class: "garage-perk" }, h("span", { class: "garage-perk-tag" }, "Perk"), CAR_CLASS_INFO[classId].perk),
  );
}

/** The class's name, tagline and stat bars (the garage's right panel content); the numbers come from carClassStats. */
export function garageStats(classId: CarClassId, tune?: CarTune | null): HTMLElement[] {
  const info = CAR_CLASS_INFO[classId];
  return [
    h("div", { class: "garage-title" }, info.name),
    h("div", { class: "garage-role" }, info.tagline),
    garageStatRows(classId, tune),
  ];
}

/** The single player garage: picker left, the stage (3D turntable behind it) in the middle, stats right. */
export function buildGarage(o: GarageOpts): HTMLElement {
  return h(
    "div",
    { class: "garage" },
    h("div", { class: "garage-side garage-side--left panel" }, ...garagePicker(o)),
    garageStage(o.onDrag),
    h(
      "div",
      { class: "garage-side garage-side--right panel" },
      ...garageStats(o.classId, o.upgrades ? tuneOf(o.upgrades.progress, o.classId) : null),
    ),
  );
}

/**
 * The garage stage: an empty area over the 3D turntable that turns the car by horizontal pointer drag. The drag is
 * followed on the window, so it survives the stage being replaced by a re-render mid-drag (the online lobby re-renders
 * on every lobby message).
 */
export function garageStage(onDrag?: (deltaRad: number) => void): HTMLElement {
  const stage = h("div", { class: "garage-stage", "aria-hidden": "true" });
  if (!onDrag) return stage;
  stage.addEventListener("pointerdown", (e) => {
    const id = e.pointerId;
    let lastX = e.clientX;
    try {
      stage.setPointerCapture(id); // released if a re-render removes the stage: the window listeners carry on
    } catch {
      /* not an active pointer (synthetic event): the window listeners still follow it */
    }
    stage.classList.add("garage-stage--drag");
    onDrag(0);
    const move = (ev: PointerEvent): void => {
      if (ev.pointerId !== id) return;
      onDrag((ev.clientX - lastX) * TURNTABLE_DRAG_RAD_PER_PX);
      lastX = ev.clientX;
    };
    const end = (ev: PointerEvent): void => {
      if (ev.pointerId !== id) return;
      stage.classList.remove("garage-stage--drag");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  });
  return stage;
}
