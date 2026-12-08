// Unit suites: slotView (the per-mount HUD view shared by the Babylon panel and the touch buttons), the touch slot feeder,
// the touch HUD layout poses and the safe-area conversion. Pure logic.
import { HUD_IDEAL_HEIGHT, NO_SAFE_AREA, safeAreaToHud } from "../ui/hud/safeArea";
import { TOUCH, touchPoses } from "../ui/hud/hudLayout";
import { ITEM_COLOR, ITEM_NAMES, chargesText, slotNum, slotView } from "../ui/hud/slotView";
import type { SlotViewCtx } from "../ui/hud/slotView";
import { TouchSlotFeeder, frontChip, touchSlotView } from "../ui/hud/touchSlots";
import type { SlotSink } from "../ui/hud/touchSlots";
import type { SlotName, SlotView } from "../input/TouchControls";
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
    const kind = id === "gatling" ? "heat" : id === "boost" ? "fuel" : itemMeta(id).shield ? "shield" : null;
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
    "first update draws both buttons",
    sink.calls.map((c) => c.slot),
    ["roof", "rear"],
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
    "pickup updates the roof button only",
    sink.calls.map((c) => c.slot),
    ["roof"],
  );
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
  r.eq("reset redraws both", sink.calls.length, 2);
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
  r.ok("minimap is smaller", p.minimap.scale < 1 && p.minimap.scale > 0.4);
  // the top bar: health + damage are at the top, right of centre, left of the lap / position block
  const rbLeft = W + p.health.left - TOUCH.healthWidth; // left edge of the HP bar
  const lapLeft = W - TOUCH.topRightMargin - TOUCH.topRightWidth * TOUCH.topRightScale;
  r.ok("HP bar is at the top", p.health.v === "top" && p.health.h === "right");
  r.ok("HP bar is right of centre", rbLeft > W / 2 + 100, String(rbLeft), `> ${W / 2 + 100}`);
  r.ok("HP bar ends before the lap block", W + p.health.left <= lapLeft, String(W + p.health.left), `<= ${lapLeft}`);
  r.ok("damage diagram is at the top", p.damage.v === "top" && p.damage.scale < 1);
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

export function hudTouchSuites(): UnitSuite[] {
  return [
    { name: "unit: hud slot view (every item, empty mounts)", run: slotViewChecks },
    { name: "unit: hud touch slot feeder", run: feederChecks },
    { name: "unit: hud touch layout poses", run: layoutChecks },
    { name: "unit: hud safe area", run: safeAreaChecks },
  ];
}
