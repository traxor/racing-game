// Garage picker: a view over a (class, colour) pair. A class list and paint swatches on the left, the stat panel on the
// right and an empty middle where the 3D turntable shows. Used by the single player flow now and the online lobby later:
// the caller owns the selection, re-renders and tells the 3D backdrop (App.menuBackdrop.showCar).
import { CAR_CLASSES } from "../../vehicle/CarClass";
import type { CarClassId } from "../../vehicle/CarClass";
import { PAINT_SWATCHES, sameColor } from "../../vehicle/paintSwatches";
import type { LinearColor } from "../../vehicle/paintSwatches";
import { h } from "./dom";
import { TURNTABLE_DRAG_RAD_PER_PX } from "./turntable";
import { CAR_CLASS_INFO, STAT_KEYS, carClassStats } from "./menuLogic";
import type { CarStats, StatKey } from "./menuLogic";

export interface GarageOpts {
  classId: CarClassId;
  color: LinearColor;
  /** Fires on every pick (the new selection); the caller stores it and re-renders. */
  onChange(classId: CarClassId, color: [number, number, number]): void;
  /** Prefix of the data-fid of the buttons (a second picker on the same screen). */
  fidPrefix?: string;
  /** Only the class list and the paint swatches (online lobby): no stage, no stat panel. */
  compact?: boolean;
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
      return `0–100 km/h in ${r.zeroTo100.toFixed(1)} s`;
    case "handling":
      return `grip ${r.gripMu.toFixed(2)} µ`;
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

export function buildGarage(o: GarageOpts): HTMLElement {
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
  const stats = carClassStats(o.classId);
  const rows = STAT_KEYS.map((k) =>
    h(
      "li",
      { class: "garage-stat" },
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
  const info = CAR_CLASS_INFO[o.classId];
  const left = h(
    "div",
    { class: "garage-side garage-side--left panel" },
    h("div", { class: "section-label" }, "Car"),
    h("div", { class: "garage-cars", role: "radiogroup", "aria-label": "Car class" }, ...items),
    h("div", { class: "section-label garage-paint-label" }, "Paint"),
    h("div", { class: "garage-swatches", role: "radiogroup", "aria-label": "Paint colour" }, ...swatches),
  );
  if (o.compact) return h("div", { class: "garage garage--compact" }, left);
  return h(
    "div",
    { class: "garage" },
    left,
    dragStage(o.onDrag),
    h(
      "div",
      { class: "garage-side garage-side--right panel" },
      h("div", { class: "garage-title" }, info.name),
      h("div", { class: "garage-role" }, info.tagline),
      h("ul", { class: "garage-stats" }, ...rows),
    ),
  );
}

/** The garage stage: an empty area over the 3D turntable that turns the car by horizontal pointer drag. */
function dragStage(onDrag?: (deltaRad: number) => void): HTMLElement {
  const stage = h("div", { class: "garage-stage", "aria-hidden": "true" });
  if (!onDrag) return stage;
  let id = -1;
  let lastX = 0;
  stage.addEventListener("pointerdown", (e) => {
    id = e.pointerId;
    lastX = e.clientX;
    stage.setPointerCapture(id);
    stage.classList.add("garage-stage--drag");
    onDrag(0);
  });
  stage.addEventListener("pointermove", (e) => {
    if (e.pointerId !== id) return;
    onDrag((e.clientX - lastX) * TURNTABLE_DRAG_RAD_PER_PX);
    lastX = e.clientX;
  });
  const end = (e: PointerEvent): void => {
    if (e.pointerId !== id) return;
    id = -1;
    stage.classList.remove("garage-stage--drag");
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  return stage;
}
