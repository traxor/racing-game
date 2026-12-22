// Unit suites: slotView (the per-mount HUD view shared by the Babylon panel and the touch buttons), the touch slot feeder,
// the touch HUD layout poses and the safe-area conversion. Pure logic.
import { HUD_IDEAL_HEIGHT, NO_SAFE_AREA, safeAreaToHud } from "../ui/hud/safeArea";
import type { SafeArea } from "../ui/hud/safeArea";
import { SPEED_FIT, TOUCH, fitSpeedPose, touchClockDrop, touchPoses } from "../ui/hud/hudLayout";
import type { Pose } from "../ui/hud/hudLayout";
import { HUD_MARGIN, SPEED_BOX_H, SPEED_BOX_W } from "../ui/hud/hudStyle";
import { cornerButtonBoxes, cornerButtonCss, stickCentre } from "../input/touchLayout";
import type { TouchLayoutOptions, Viewport } from "../input/touchLayout";
import { ITEM_COLOR, ITEM_HINTS, ITEM_NAMES, chargesText, countText, slotNum, slotView } from "../ui/hud/slotView";
import { DIAGRAM_HEIGHT } from "../ui/hud/DamageDiagram";
import { hintDue } from "../ui/hud/itemStrip";
import { REV_BARS, revBars } from "../ui/hud/strikePanels";
import { ITEM_ICONS } from "../ui/hud/icons";
import { ITEM_KIND, KIND_COLORS } from "../ui/hud/icons/glyphs";
import type { SlotViewCtx } from "../ui/hud/slotView";
import { TouchSlotFeeder, frontChip, touchSlotView } from "../ui/hud/touchSlots";
import type { SlotSink } from "../ui/hud/touchSlots";
import type { SlotName, SlotView } from "../input/TouchControls";
import { clampToRim, northOnRim, radarScale, worldToRadar } from "../ui/hud/minimapMath";
import { effectiveMinimapMode } from "../ui/hud/minimapMode";
import { sanitizeMinimap } from "../app/Settings";
import { PressLatch, emptyAssignment, held, pointerDown, pointerMove, pointerUp } from "../input/touchMath";
import { TUNING } from "../config/tuning";
import { ITEM_IDS } from "../types";
import { cloneItem, itemMeta, mountItem } from "../weapons/loadout";
import type { Loadout } from "../weapons/loadout";
import type { Mount } from "../ui/hud/itemPrompt";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const CTX: SlotViewCtx = { device: "touch", padStyle: "generic", inactive: false, gunLocked: false, flashOn: false };
const ctx = (o: Partial<SlotViewCtx> = {}): SlotViewCtx => ({ ...CTX, ...o });

function slotViewChecks(r: UnitRecorder): void {
  for (const id of ITEM_IDS) {
    const mount = itemMeta(id).slot as Mount;
    const m = mountItem(id);
    const v = slotView(mount, m, ctx());
    r.eq(`${id}: icon is the item`, v.icon, { item: id });
    r.eq(`${id}: name`, v.name, ITEM_NAMES[id]);
    r.eq(`${id}: colour`, v.color, ITEM_COLOR[id]);
    r.eq(`${id}: badge`, v.badge, chargesText(m));
    r.ok(`${id}: not dim while racing`, !v.dim);
    r.ok(`${id}: no prompt on touch`, v.prompt === null);
    r.eq(`${id}: dim when inactive`, slotView(mount, m, ctx({ inactive: true })).dim, true);
    const kind =
      id === "gatling" ? "heat" : id === "boost" || id === "smoke" ? "fuel" : itemMeta(id).shield ? "shield" : null;
    r.eq(`${id}: bar kind`, v.bar?.kind ?? null, kind);
    if (v.bar) r.ok(`${id}: bar fraction in 0..1`, v.bar.fraction >= 0 && v.bar.fraction <= 1);
    // keyboard / pad contexts still produce the desktop prompt (desktop HUD unchanged)
    const kb = slotView(mount, m, ctx({ device: "kbm" }));
    r.ok(`${id}: kbm prompt present`, kb.prompt !== null);
  }
  for (const mount of ["roof", "front", "rear"] as const) {
    const v = slotView(mount, null, ctx());
    r.eq(`empty ${mount}: icon is the mount`, v.icon, { mount });
    r.eq(`empty ${mount}: no name`, v.name, "");
    r.eq(`empty ${mount}: title`, v.title, mount.toUpperCase());
    r.eq(`empty ${mount}: no badge`, v.badge, "");
    r.ok(`empty ${mount}: no bar`, v.bar === null);
    r.ok(`empty ${mount}: no itemId`, v.itemId === null);
  }
  // titles
  const boost = mountItem("boost");
  r.eq("boost title shows fuel seconds", slotView("rear", boost, ctx()).title.startsWith("REAR · HOLD "), true);
  const guard = mountItem("rearguard");
  r.eq("rear guard title shows seconds", slotView("rear", guard, ctx()).title, `REAR ${Math.ceil(guard.ttl)}s`);
  r.eq("roof title is the item name", slotView("roof", mountItem("missile"), ctx()).title, "SEEKER");
  // gatling: heat bar, locked state
  const gun = mountItem("gatling");
  gun.heat = 0.5;
  const g1 = slotView("roof", gun, ctx());
  r.near("gatling heat fraction", g1.bar!.fraction, 0.5);
  r.ok("gatling cool colour", g1.bar!.color === "#ffb347" && !g1.locked);
  gun.heat = 0.9;
  r.eq("gatling hot colour", slotView("roof", gun, ctx()).bar!.color, "#ff6a2b");
  const g2 = slotView("roof", gun, ctx({ gunLocked: true, flashOn: true }));
  r.ok(
    "gatling locked: red, locked, dim, OVERHEAT",
    g2.locked && g2.dim && g2.title === "OVERHEAT" && g2.bar!.color === "#ff2b1f",
  );
  r.eq("gatling locked off phase", slotView("roof", gun, ctx({ gunLocked: true })).bar!.color, "#7a1510");
  r.ok("locked gun on the rear mount is not locked", !slotView("rear", gun, ctx({ gunLocked: true })).locked);
  // boost fuel fraction follows the charges
  const b2 = mountItem("boost");
  b2.charges = itemMeta("boost").maxCharges / 2;
  r.near("boost fuel fraction", slotView("rear", b2, ctx()).bar!.fraction, 0.5);
  // shield fraction
  const sh = mountItem("rearguard");
  sh.hp = itemMeta("rearguard").shield!.hp * 0.2;
  r.near("shield bar fraction", slotView("rear", sh, ctx()).bar!.fraction, 0.2);
  r.ok("shield bar red below a quarter", slotView("rear", sh, ctx()).bar!.color.includes("255,59,48"));
  // slotNum changes with what the slot shows
  const d3 = mountItem("darts");
  const n3 = slotNum(d3);
  d3.charges -= 1;
  r.ok("slotNum changes with charges", slotNum(d3) !== n3);
  r.eq("slotNum of empty", slotNum(null), 0);
}

/** The desktop tiles: icons and colours by kind, counts, pickup hints, rev bars. */
function tileChecks(r: UnitRecorder): void {
  for (const id of ITEM_IDS) {
    const svg = ITEM_ICONS[id];
    r.ok(`${id}: icon drawn, no colour left open`, svg.startsWith("<svg") && !svg.includes("@"));
    r.ok(`${id}: icon in the colour of what it does`, svg.includes(KIND_COLORS[ITEM_KIND[id]].main));
    r.ok(`${id}: has a short hint`, ITEM_HINTS[id].length > 0 && ITEM_HINTS[id].length <= 32, ITEM_HINTS[id]);
  }
  const count = (id: (typeof ITEM_IDS)[number]): string => countText(mountItem(id));
  r.eq("tile counts: shots and rounds", [count("darts"), count("gatling"), count("missile")], ["3", "80", ""]);
  r.eq("tile counts: a shield's seconds", count("rearguard"), "25s");
  r.eq("tile counts: fuel is a level", [count("boost"), count("smoke"), countText(null)], ["", "", ""]);
  const counts = new Map<(typeof ITEM_IDS)[number], number>();
  const due = Array.from({ length: 5 }, () => hintDue("oil", counts));
  r.eq("pickup hint: the first pickups only", due.filter(Boolean).length, TUNING.hud.pickupLabel.hintTimes);
  r.ok("pickup hint: counted per item", hintDue("mine", counts));
  r.eq(
    "rev bars",
    [revBars(0), revBars(0.5), revBars(1), revBars(1.4), revBars(NaN)],
    [0, REV_BARS / 2, REV_BARS, REV_BARS, 0],
  );
}

class Sink implements SlotSink {
  calls: { slot: SlotName; view: SlotView }[] = [];
  setSlot(slot: SlotName, view: SlotView): void {
    this.calls.push({ slot, view });
  }
}

const EMPTY: Loadout = { roof: null, front: null, rear: null };
const state = (
  loadout: Loadout,
  o: { wrecked?: boolean; phase?: "racing" | "countdown"; gunLocked?: boolean } = {},
) => ({
  loadout,
  gunLocked: o.gunLocked ?? false,
  wrecked: o.wrecked ?? false,
  phase: o.phase ?? ("racing" as const),
  padStyle: "generic" as const,
});

function feederChecks(r: UnitRecorder): void {
  const sink = new Sink();
  const f = new TouchSlotFeeder();
  f.update(sink, state(EMPTY), 0);
  r.eq(
    "first update draws the three buttons",
    sink.calls.map((c) => c.slot),
    ["roof", "rear", "front"],
  );
  r.ok(
    "empty buttons are dim, no flash",
    sink.calls.every((c) => c.view.dim && !c.view.flash),
  );
  sink.calls.length = 0;
  for (let i = 0; i < 20; i++) f.update(sink, state(EMPTY), 16 * i);
  r.eq("no calls while nothing changes", sink.calls.length, 0);
  // pick up a missile on the roof and a ram plate on the front
  const lo: Loadout = { roof: mountItem("missile"), front: mountItem("ramplate"), rear: null };
  f.update(sink, state(lo), 100);
  r.eq(
    "pickup updates the roof button and the (hidden: passive item) front button",
    sink.calls.map((c) => c.slot),
    ["roof", "front"],
  );
  r.ok("the FRONT button is hidden while the front item is passive", sink.calls[1]!.view.hidden === true);
  const v = sink.calls[0]!.view;
  r.ok(
    "pickup: icon, label, flash, chip, not dim",
    !!v.iconUrl && v.label === "SEEKER" && v.flash === true && v.chip === "RAM" && !v.dim,
  );
  sink.calls.length = 0;
  f.update(sink, state(lo), 116);
  r.eq("steady loadout: no calls", sink.calls.length, 0);
  // use the charge-less item: a swap to another item flashes again
  const lo2: Loadout = { roof: mountItem("darts"), front: lo.front, rear: null };
  f.update(sink, state(lo2), 200);
  r.ok(
    "swap flashes",
    sink.calls.length === 1 && sink.calls[0]!.view.flash === true && sink.calls[0]!.view.badge === "x3",
  );
  sink.calls.length = 0;
  // darts charge counts down: redraw, no flash
  const used = cloneItem(lo2.roof)!;
  used.charges = 2;
  f.update(sink, state({ ...lo2, roof: used }), 300);
  r.ok(
    "charge change redraws without flash",
    sink.calls.length === 1 && sink.calls[0]!.view.badge === "x2" && !sink.calls[0]!.view.flash,
  );
  sink.calls.length = 0;
  // wrecked / countdown greys both
  f.update(sink, state({ ...lo2, roof: used }, { wrecked: true }), 400);
  r.ok(
    "wrecked dims the loaded roof button",
    sink.calls.some((c) => c.slot === "roof" && c.view.dim),
  );
  sink.calls.length = 0;
  // gatling heat: ring in 2% steps, locked flashes between red shades
  const gun = mountItem("gatling");
  const lg: Loadout = { roof: gun, front: null, rear: null };
  f.update(sink, state(lg), 500);
  sink.calls.length = 0;
  gun.heat = 0.004;
  f.update(sink, state(lg), 510);
  r.eq("sub-step heat change is not redrawn", sink.calls.length, 0);
  gun.heat = 0.5;
  f.update(sink, state(lg), 520);
  r.ok("heat ring updates", sink.calls.length === 1 && Math.abs(sink.calls[0]!.view.ring! - 0.5) < 1e-9);
  sink.calls.length = 0;
  f.update(sink, state(lg, { gunLocked: true }), 600);
  r.ok(
    "locked: OVERHEAT, dim",
    sink.calls.length === 1 && sink.calls[0]!.view.label === "OVERHEAT" && sink.calls[0]!.view.dim,
  );
  sink.calls.length = 0;
  f.update(sink, state(lg, { gunLocked: true }), 600 + 160);
  r.eq("locked blink redraws the ring colour", sink.calls.length, 1);
  // rear boost: label BOOST with a fuel ring, no chip on the rear button
  const boost = mountItem("boost");
  const lb: Loadout = { roof: null, front: mountItem("ramplate"), rear: boost };
  sink.calls.length = 0;
  f.update(sink, state(lb), 900);
  const rear = sink.calls.find((c) => c.slot === "rear")!.view;
  r.ok(
    "boost button: BOOST label, fuel ring, no chip",
    rear.label === "BOOST" && rear.ring !== null && Math.abs(rear.ring - 30 / 45) < 1e-9 && rear.chip === null,
  );
  // reset forces a redraw
  f.reset();
  sink.calls.length = 0;
  f.update(sink, state(lb), 1000);
  r.eq("reset redraws all three", sink.calls.length, 3);
  // pure mapping
  const tv = touchSlotView(slotView("rear", null, ctx()), "X", "rear", false);
  r.ok(
    "empty rear: mount icon, title label, dim, no chip on rear",
    !!tv.iconUrl && tv.label === "REAR" && tv.dim && tv.chip === null,
  );
  r.eq("front chip names", [frontChip(null), frontChip(mountItem("ramplate"))], [null, "RAM"]);
}

function layoutChecks(r: UnitRecorder): void {
  const d = { topRightTop: 30 };
  const p = touchPoses(NO_SAFE_AREA, d);
  const W = 2340; // a landscape phone in HUD units
  // speed block: lower centre, scaled down
  r.ok("speed is centre-bottom", p.speed.h === "center" && p.speed.v === "bottom" && p.speed.scale < 1);
  const speedHalf = (420 * p.speed.scale) / 2;
  const speedLeft = W / 2 + p.speed.left - speedHalf;
  const speedRight = W / 2 + p.speed.left + speedHalf;
  r.ok(
    "speed clears the left thumb zone (x >= 45%)",
    speedLeft >= W * 0.45 - 20,
    String(speedLeft),
    `>= ${W * 0.45 - 20}`,
  );
  r.ok("speed clears the right thumb zone (x <= 65%)", speedRight <= W * 0.65, String(speedRight), `<= ${W * 0.65}`);
  r.ok("speed top offset is negative (up from the bottom edge)", p.speed.top < 0);
  // minimap sits right of the pause button
  r.ok(
    "minimap is top-left, right of the pause button",
    p.minimap.h === "left" && p.minimap.v === "top" && p.minimap.left >= 170,
  );
  r.eq(
    "race clock: beside the health on phones, under it on a 4:3 tablet",
    [touchClockDrop(844, 390, NO_SAFE_AREA), touchClockDrop(1024, 768, NO_SAFE_AREA) > 0],
    [0, true],
  );
  r.ok("fixed minimap is smaller", touchPoses(NO_SAFE_AREA, d, false).minimap.scale < 1);
  const diameter = TUNING.hud.minimapSizePx * p.minimap.scale;
  r.ok("radar is 300-340 HUD units across", diameter >= 300 && diameter <= 340, String(diameter), "300..340");
  // the radar stays out of the bottom thumb zone (y >= 45% of 1080) and clear of the pause / reset column
  r.ok("radar ends above the thumb zone", p.minimap.top + diameter <= 1080 * 0.45, String(p.minimap.top + diameter));
  r.ok("radar is right of the pause / reset buttons", p.minimap.left >= 170);
  // the top bar: health + damage are at the top, right of centre, left of the lap / position block
  const rbLeft = W + p.health.left - TOUCH.healthWidth; // left edge of the HP bar
  const lapLeft = W - TOUCH.topRightMargin - TOUCH.topRightWidth * TOUCH.topRightScale;
  r.ok("HP bar is at the top", p.health.v === "top" && p.health.h === "right");
  r.ok("HP bar is right of centre", rbLeft > W / 2 + 100, String(rbLeft), `> ${W / 2 + 100}`);
  r.ok("HP bar ends before the lap block", W + p.health.left <= lapLeft, String(W + p.health.left), `<= ${lapLeft}`);
  const carBottom = p.damage.top + DIAGRAM_HEIGHT * p.damage.scale;
  r.ok("damage diagram is at the top", p.damage.v === "top" && carBottom < 1080 * 0.3, String(carBottom), "< 324");
  r.ok(
    "nothing moved into the bottom corners",
    [p.health, p.healthText, p.damage, p.repair, p.minimap, p.topRight].every((x) => x.v === "top"),
  );
  // safe area pushes things in
  const safe = { left: 60, right: 80, top: 10, bottom: 30 };
  const q = touchPoses(safe, d);
  r.near("safe left shifts the minimap", q.minimap.left - p.minimap.left, 60);
  r.near("safe right shifts the HP bar", q.health.left - p.health.left, -80);
  r.near("safe right shifts lap block", q.topRight.left - p.topRight.left, -80);
  r.near("safe top shifts the top bar", q.health.top - p.health.top, 10);
  r.near("safe bottom lifts the speed block", q.speed.top - p.speed.top, -30);
}

/** The drawn box (css px) of a speed pose (bottom-centre anchored, scaled about its own centre). */
function speedBoxCss(pose: Pose, view: Viewport): { left: number; right: number; top: number; bottom: number } {
  const k = view.height / HUD_IDEAL_HEIGHT;
  const cx = view.width / 2 + pose.left * k;
  const cy = view.height + (pose.top - SPEED_BOX_H / 2) * k;
  const w = SPEED_BOX_W * pose.scale * k;
  const h = SPEED_BOX_H * pose.scale * k;
  return { left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2 };
}

/** What the readout covers of the overlay: button names (bounding boxes) and "stick" (the rim's circle). */
function speedHits(pose: Pose, view: Viewport, safe: SafeArea, o: TouchLayoutOptions): string[] {
  const k = view.height / HUD_IDEAL_HEIGHT;
  const box = speedBoxCss(pose, view);
  const css = { left: safe.left * k, right: safe.right * k, bottom: safe.bottom * k };
  const eps = 1e-6;
  const hits: string[] = cornerButtonBoxes(view, css, o)
    .filter(
      (b) =>
        b.left < box.right - eps && b.right > box.left + eps && b.top < box.bottom - eps && b.bottom > box.top + eps,
    )
    .map((b) => b.button);
  const s = stickCentre(view, o.leftHanded);
  const dx = s.x - Math.max(box.left, Math.min(box.right, s.x));
  const dy = s.y - Math.max(box.top, Math.min(box.bottom, s.y));
  if (Math.hypot(dx, dy) < TUNING.input.touch.stickRadius - eps) hits.push("stick");
  return hits;
}

function speedFitChecks(r: UnitRecorder): void {
  const d = { topRightTop: 30 };
  const views: [number, number][] = [
    [1024, 768],
    [1180, 820],
    [1366, 1024],
    [932, 430],
    [844, 390],
    [740, 360],
    [667, 375],
  ];
  const schemes: Pick<TouchLayoutOptions, "scheme" | "pedalDrift">[] = [
    { scheme: "joystick", pedalDrift: "brake" },
    { scheme: "pedals", pedalDrift: "brake" },
    { scheme: "pedals", pedalDrift: "button" },
  ];
  // no insets, then the device's own: a notched phone's sides and home indicator, a tablet's home indicator only
  const phone = { left: 47, right: 47, top: 0, bottom: 21 };
  const tabletInsets = { left: 0, right: 0, top: 24, bottom: 20 };
  for (const [width, height] of views) {
    const view = { width, height };
    const insets: [string, SafeArea][] = [
      ["", NO_SAFE_AREA],
      [" + safe area", safeAreaToHud(height < 500 ? phone : tabletInsets, height)],
    ];
    for (const [insetName, safe] of insets) {
      const base = touchPoses(safe, d).speed;
      const bad: string[] = [];
      for (const sc of schemes)
        for (const buttonSize of ["s", "m", "l"] as const)
          for (const leftHanded of [false, true]) {
            const o: TouchLayoutOptions = { ...sc, buttonSize, leftHanded };
            const p = fitSpeedPose(base, view, safe, o);
            const hits = speedHits(p, view, safe, o);
            const box = speedBoxCss(p, view);
            const k = height / HUD_IDEAL_HEIGHT;
            const tag = `${sc.scheme}/${sc.pedalDrift}/${buttonSize}/${leftHanded ? "lh" : "rh"}`;
            if (hits.length) bad.push(`${tag} covers ${hits.join(",")}`);
            if (p.scale < SPEED_FIT.minScale - 1e-9 || p.scale > base.scale + 1e-9) bad.push(`${tag} scale ${p.scale}`);
            if (box.left < -1e-6 || box.right > width + 1e-6) bad.push(`${tag} off screen`);
            if (Math.abs(height - box.bottom - (HUD_MARGIN + safe.bottom) * k) > 1e-6) bad.push(`${tag} left its line`);
          }
      r.ok(`speed readout clear at ${width}x${height}${insetName}`, bad.length === 0, bad.join("; ") || "clear");
    }
  }
  const std: TouchLayoutOptions = { scheme: "joystick", pedalDrift: "brake", buttonSize: "m", leftHanded: false };
  const base = touchPoses(NO_SAFE_AREA, d).speed;
  // the bug this pins: the usual pose covers BACK and REAR on a 4:3 tablet
  const tablet = { width: 1024, height: 768 };
  r.eq("the usual pose covers BACK and REAR at 1024x768", speedHits(base, tablet, NO_SAFE_AREA, std).sort(), [
    "lookBack",
    "rear",
  ]);
  r.ok("... so it moves", fitSpeedPose(base, tablet, NO_SAFE_AREA, std).left < base.left);
  for (const [width, height] of views.slice(3)) {
    const p = fitSpeedPose(base, { width, height }, NO_SAFE_AREA, std);
    r.eq(`the pose is unchanged on a ${width}x${height} phone (size M, joystick, right-handed)`, p, base);
  }
  // the table the CSS and the HUD share
  const boxes = cornerButtonBoxes(tablet, { left: 0, right: 0, bottom: 0 }, std);
  r.near("BACK's left edge at 1024x768", boxes.find((b) => b.button === "lookBack")!.left, 547.84, 1e-6);
  r.near("REAR's left edge at 1024x768", boxes.find((b) => b.button === "rear")!.left, 647.68, 1e-6);
  const css = cornerButtonCss();
  for (const line of [
    ".tc-rear { --tc-size: var(--tc-i); --tc-x: calc(var(--tc-gap) * 2.5 + var(--tc-d)); --tc-y: var(--tc-gap); }",
    ".tc-pedals .tc-roof { --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d) * var(--tc-pedal-h)); }",
    ".tc-pd-button .tc-roof { --tc-x: calc(var(--tc-gap) + var(--tc-d) * 0.5 - var(--tc-i) * 0.5); --tc-y: calc(var(--tc-gap) * 2 + var(--tc-d) * var(--tc-pedal-h)); }",
  ])
    r.ok(`css rule ${line.slice(0, line.indexOf("{")).trim()}`, css.includes(line), css);
}

function safeAreaChecks(r: UnitRecorder): void {
  // iPhone landscape: 390 css px tall, insets 47 left / right and 21 bottom (home indicator)
  const hud = safeAreaToHud({ left: 47, right: 47, top: 0, bottom: 21 }, 390);
  const k = HUD_IDEAL_HEIGHT / 390;
  r.eq("css px to HUD units", hud, {
    left: Math.round(47 * k),
    right: Math.round(47 * k),
    top: 0,
    bottom: Math.round(21 * k),
  });
  r.eq("no viewport: no insets", safeAreaToHud({ left: 5, right: 5, top: 5, bottom: 5 }, 0), NO_SAFE_AREA);
  r.eq("negative / NaN insets are ignored", safeAreaToHud({ left: -4, right: NaN, top: 0, bottom: 1 }, 1080), {
    left: 0,
    right: 0,
    top: 0,
    bottom: 1,
  });
}

function radarChecks(r: UnitRecorder): void {
  const o = { x: 0, y: 0 };
  const px = 140;
  const py = 160;
  const k = 0.5;
  // facing north (heading 0): +Z is up, +X is right
  worldToRadar(0, 100, 0, k, px, py, o);
  r.near("north of a north-facing car is up", o.y, py - 50);
  r.near("... on the pivot column", o.x, px);
  worldToRadar(100, 0, 0, k, px, py, o);
  r.near("east is right", o.x, px + 50);
  // facing east (heading +90 deg): east is up, north is left
  worldToRadar(100, 0, Math.PI / 2, k, px, py, o);
  r.near("ahead (east) is up", o.y, py - 50);
  r.near("ahead stays on the pivot column", o.x, px);
  worldToRadar(0, 100, Math.PI / 2, k, px, py, o);
  r.near("north is to the left when facing east", o.x, px - 50);
  // whatever the heading, a point straight ahead is up at its distance
  for (const h of [0.3, 1.9, -2.4, 3.1]) {
    worldToRadar(Math.sin(h) * 80, Math.cos(h) * 80, h, k, px, py, o);
    r.near(`heading ${h}: 80 m ahead is 40 units up`, py - o.y, 40);
    r.near(`heading ${h}: and centred`, o.x, px);
  }
  // north marker: heading 0 -> top of the rim; facing east -> left
  const n = { x: 0, y: 0 };
  northOnRim(0, 100, 100, 50, n);
  r.near("N at the top (x)", n.x, 100);
  r.near("N at the top (y)", n.y, 50);
  northOnRim(Math.PI / 2, 100, 100, 50, n);
  r.near("N at the left facing east (x)", n.x, 50);
  r.near("N at the left facing east (y)", n.y, 100);
  // rim clamping: inside stays, outside lands on the circle along the ray from the pivot
  const c = { x: 0, y: 0 };
  r.eq("inside is not clamped", clampToRim(120, 130, 100, 120, 100, 100, 80, c), false);
  r.eq("... and unchanged", [c.x, c.y], [120, 130]);
  r.eq("outside is clamped", clampToRim(100, -400, 100, 120, 100, 100, 80, c), true);
  r.near("clamped point is on the rim", Math.hypot(c.x - 100, c.y - 100), 80);
  r.near("straight-up ray keeps its column", c.x, 100);
  r.near("... and hits the top", c.y, 20);
  clampToRim(500, 300, 100, 120, 100, 100, 80, c);
  r.near("diagonal clamp is on the rim", Math.hypot(c.x - 100, c.y - 100), 80);
  const a1 = Math.atan2(300 - 120, 500 - 100);
  const a2 = Math.atan2(c.y - 120, c.x - 100);
  r.near("diagonal clamp keeps the direction seen from the pivot", a2, a1, 1e-6);
  r.eq("a point on the pivot is not clamped", clampToRim(100, 120, 100, 120, 100, 100, 80, c), false);
  r.near("scale", radarScale(135, 230), 135 / 230);
  r.ok(
    "pivot below centre keeps the car inside the rim",
    TUNING.hud.minimap.pivotDown > 0 && TUNING.hud.minimap.pivotDown < 0.5,
  );
}

function minimapSettingChecks(r: UnitRecorder): void {
  r.eq("auto on touch is the radar", effectiveMinimapMode("auto", true), "rotating");
  r.eq("auto on desktop is the full map", effectiveMinimapMode("auto", false), "fixed");
  r.eq("explicit radar on desktop", effectiveMinimapMode("rotating", false), "rotating");
  r.eq("explicit full map on touch", effectiveMinimapMode("fixed", true), "fixed");
  r.eq(
    "parse: valid values",
    [sanitizeMinimap("rotating"), sanitizeMinimap("fixed"), sanitizeMinimap("auto")],
    ["rotating", "fixed", "auto"],
  );
  r.eq(
    "parse: junk falls back to auto",
    [sanitizeMinimap(undefined), sanitizeMinimap(3), sanitizeMinimap("x")],
    ["auto", "auto", "auto"],
  );
}

function resetButtonChecks(r: UnitRecorder): void {
  // a tap shorter than a tick (down and up before the next sample) still reaches one sample
  const latch = new PressLatch();
  latch.press();
  r.eq("quick tap: first sample sees the press", latch.sample(false), true);
  r.eq("quick tap: only one sample", latch.sample(false), false);
  latch.press();
  r.eq("held press stays true", latch.sample(true), true);
  r.eq("... until released", latch.sample(false), false);
  latch.press();
  latch.clear();
  r.eq("cleared latch is empty", latch.sample(false), false);
  // the small button is a plain button: held while pressed, and not a slide target
  let a = pointerDown(emptyAssignment(), 1, "resetBtn");
  r.ok("a pointer can hold resetBtn", held(a, "resetBtn"));
  a = pointerMove(a, 1, "roof");
  r.ok("it does not slide onto the roof button", held(a, "resetBtn") && !held(a, "roof"));
  let d = pointerDown(emptyAssignment(), 2, "drift");
  d = pointerMove(d, 2, "resetBtn");
  r.ok("a drift thumb does not slide onto resetBtn", held(d, "drift") && !held(d, "resetBtn"));
  r.ok("release lets go", !held(pointerUp(a, 1), "resetBtn"));
}

export function hudTouchSuites(): UnitSuite[] {
  return [
    { name: "unit: hud radar maths", run: radarChecks },
    { name: "unit: hud minimap setting", run: minimapSettingChecks },
    { name: "unit: touch reset button", run: resetButtonChecks },
    { name: "unit: hud slot view (every item, empty mounts)", run: slotViewChecks },
    { name: "unit: hud weapon tiles", run: tileChecks },
    { name: "unit: hud touch slot feeder", run: feederChecks },
    { name: "unit: hud touch layout poses", run: layoutChecks },
    { name: "unit: hud touch speed readout clear of the controls", run: speedFitChecks },
    { name: "unit: hud safe area", run: safeAreaChecks },
  ];
}
