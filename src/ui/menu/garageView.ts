// Garage picker: a view over a (class, colour) pair. A class list and paint swatches on the left, the stat panel on the
// right and an empty middle where the 3D turntable shows. The pieces (garagePicker, garageStats, garageStage) are shared
// by the single player garage (buildGarage) and the online lobby, which puts its own panel on the left and the picker
// plus the stats on the right. The caller owns the selection, re-renders and tells the 3D backdrop
// (App.menuBackdrop.showCar).
import { CAR_CLASSES } from "../../vehicle/CarClass";
import type { CarClassId } from "../../vehicle/CarClass";
import { PAINT_SWATCHES, sameColor } from "../../vehicle/paintSwatches";
import type { LinearColor } from "../../vehicle/paintSwatches";
import { h } from "./dom";
import { TURNTABLE_DRAG_RAD_PER_PX } from "./turntable";
import { CAR_CLASS_INFO, STAT_KEYS, carClassStats, listScrollHints } from "./menuLogic";
import type { CarStats, StatKey } from "./menuLogic";

export interface GarageOpts {
  classId: CarClassId;
  color: LinearColor;
  /** Fires on every pick (the new selection); the caller stores it and re-renders. */
  onChange(classId: CarClassId, color: [number, number, number]): void;
  /** Prefix of the data-fid of the buttons (a second picker on the same screen). */
  fidPrefix?: string;
  /** Drag on the stage (the empty middle where the 3D turntable shows): car yaw delta in radians (0 on pointer down). */
  onDrag?: (deltaRad: number) => void;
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
      return `${Math.round(r.effectiveHp)} HP · wrecked by ${r.missilesToWreck} missiles`;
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
 * Wraps the car list with its scroll cues: the edge that has more cars fades out and shows a "▲ / ▼ N more" pill that
 * scrolls a page on click. Updated on scroll and on resize; the observer lets go once the list leaves the page.
 */
function scrollingCarList(list: HTMLElement): HTMLElement {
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
  const wrap = h("div", { class: "garage-cars-wrap" }, list, up, down);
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
    up.textContent = `▲ ${above} more`;
    down.textContent = `▼ ${below} more`;
  };
  list.addEventListener("scroll", update, { passive: true });
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (!list.isConnected) ro.disconnect();
      else update();
    });
    ro.observe(list);
  }
  requestAnimationFrame(update);
  return wrap;
}

/** The class list and the paint swatches (the garage's left panel content). */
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
    );
    b.addEventListener("click", () => o.onChange(id, [...o.color]));
    return b;
  });
  const swatches = PAINT_SWATCHES.map((sw) => {
    const on = sameColor(sw.color, o.color);
    const b = h("button", {
      class: `garage-swatch${on ? " garage-swatch--on" : ""}`,
      type: "button",
      role: "radio",
      "aria-checked": String(on),
      "aria-label": sw.name,
      title: sw.name,
      "data-fid": `${fid}paint:${sw.id}`,
    });
    b.style.background = linearToCss(sw.color);
    b.addEventListener("click", () => o.onChange(o.classId, [...sw.color]));
    return b;
  });
  return [
    h("div", { class: "section-label" }, "Car"),
    scrollingCarList(h("div", { class: "garage-cars", role: "radiogroup", "aria-label": "Car class" }, ...items)),
    h("div", { class: "section-label garage-paint-label" }, "Paint"),
    h("div", { class: "garage-swatches", role: "radiogroup", "aria-label": "Paint colour" }, ...swatches),
  ];
}

/** The stat bars alone (label, bar, raw number as the title); the setup screen's car column and the garage use it. */
export function garageStatRows(classId: CarClassId): HTMLElement {
  const stats = carClassStats(classId);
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
export function garageStats(classId: CarClassId): HTMLElement[] {
  const info = CAR_CLASS_INFO[classId];
  return [
    h("div", { class: "garage-title" }, info.name),
    h("div", { class: "garage-role" }, info.tagline),
    garageStatRows(classId),
  ];
}

/** The single player garage: picker left, the stage (3D turntable behind it) in the middle, stats right. */
export function buildGarage(o: GarageOpts): HTMLElement {
  return h(
    "div",
    { class: "garage" },
    h("div", { class: "garage-side garage-side--left panel" }, ...garagePicker(o)),
    garageStage(o.onDrag),
    h("div", { class: "garage-side garage-side--right panel" }, ...garageStats(o.classId)),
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
