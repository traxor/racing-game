// What one item mount shows, as plain data (pure, DOM-free): the Babylon HUD item panel and the touch overlay buttons
// both read it, so they always agree on the icon, name, charges, bar and dim state.
import type { InputDevice, PadStyle } from "../../input/InputDevice";
import type { ItemId } from "../../types";
import type { CarPerk } from "../../config/tuning";
import { isShield, itemMetaFor } from "../../weapons/loadout";
import type { MountedItem } from "../../weapons/loadout";
import type { GrappleMode } from "../../weapons/grappleMath";
import { ITEM_KIND, KIND_COLORS } from "./icons/glyphs";
import { promptFor } from "./itemPrompt";
import type { Mount, Prompt } from "./itemPrompt";

export const ITEM_NAMES: Record<ItemId, string> = {
  missile: "SEEKER",
  darts: "DARTS",
  tailgunner: "TAIL-GUN",
  hornet: "HORNET",
  flares: "FLARES",
  gatling: "GATLING",
  ramplate: "RAM PLATE",
  rearguard: "REAR GUARD",
  oil: "OIL",
  spikes: "SPIKES",
  barrier: "BARRIER",
  mine: "MINE",
  boost: "BOOST",
  smoke: "SMOKE",
  chainshot: "CHAIN SHOT",
  grapple: "GRAPPLE",
  skyhammer: "SKYHAMMER",
};

/** What each item does, in a few words: shown beside its name the first times it is picked up. */
export const ITEM_HINTS: Record<ItemId, string> = {
  missile: "Homes in on the car ahead",
  tailgunner: "Homes in on the car behind",
  darts: "Three rockets, straight ahead",
  hornet: "Six small homing missiles",
  skyhammer: "Hits the leader from above",
  gatling: "Hold to fire, aims itself",
  chainshot: "Tangles a car\u2019s wheels",
  grapple: "Hook a car or swing off a post",
  ramplate: "Front shield that rams",
  rearguard: "Shield behind you",
  smoke: "Hides you from missiles",
  flares: "Throws off missiles",
  oil: "Makes the road slippery",
  spikes: "Bursts tyres",
  barrier: "Drops a block on the road",
  mine: "Blows up when touched",
  boost: "Hold to burn fuel",
};

/** Accent colour of each item: the main colour of what it does (attack, protect, trap, speed), like its icon. */
export const ITEM_COLOR = Object.fromEntries(
  Object.entries(ITEM_KIND).map(([id, kind]) => [id, KIND_COLORS[kind].main]),
) as Record<ItemId, string>;

/** Items whose charges are fuel in tenths of a second (shown as a level, never as a count). */
export const isFuel = (id: ItemId): boolean => id === "boost" || id === "smoke";

/** Border colour of the roof slot / the mini slots with nothing mounted. */
export const EMPTY_BORDER = "rgba(255,255,255,0.75)";
export const EMPTY_MINI_BORDER = "rgba(255,255,255,0.55)";

/** Outline colour of a bumper shield at `frac` of its hit points: cyan, yellow below half, red below a quarter. */
export function shieldCss(frac: number): string {
  const f = Math.max(0, Math.min(1, frac));
  const c = f > 0.5 ? [90, 208, 255] : f > 0.25 ? [255, 210, 58] : [255, 59, 48];
  return `rgba(${c[0]},${c[1]},${c[2]},0.95)`;
}

/** Change-detection key of the Grapple mode glyph (added to the charges by `slotNum`). */
const GRAPPLE_MODE_KEY = { none: 0, harpoon: 10, anchor: 20, miss: 30 } as const;

/** The number a slot's display depends on besides the item id (change detection, no strings): shield hit points and
 *  seconds left, boost fuel (burns every tick: re-keyed per 0.1 s), else the charges. */
export function slotNum(m: MountedItem | null, grapple: GrappleMode | null = null): number {
  if (m === null) return 0;
  if (m.id === "grapple") return m.charges + GRAPPLE_MODE_KEY[grapple ?? "none"];
  if (isShield(m)) return Math.ceil(m.hp) * 1000 + Math.ceil(m.ttl);
  if (isFuel(m.id)) return Math.ceil(m.charges);
  return m.charges;
}

/** The charges badge of a mount ("x3", gatling: rounds), "" for none. */
export function chargesText(m: MountedItem | null): string {
  if (m === null || isShield(m)) return "";
  if (m.id === "gatling") return String(m.charges);
  if (isFuel(m.id)) return ""; // fuel shows as a level
  return m.charges > 1 ? `x${m.charges}` : "";
}

/** The count on a HUD tile: shots or rounds left, a shield's seconds; "" for one shot and for fuel. */
export function countText(m: MountedItem | null): string {
  if (m === null) return "";
  return isShield(m) ? `${Math.ceil(m.ttl)}s` : chargesText(m).replace("x", "");
}

/** A mounted shield's hit points as a fraction of full, or null (nothing / not a shield). */
export function shieldFrac(m: MountedItem | null, perk?: CarPerk | null): number | null {
  return m !== null && isShield(m) ? m.hp / itemMetaFor(m.id, perk).shield!.hp : null;
}

/** Gatling heat bar colour: blinking red while locked, orange when hot (`pct` is 0..100). */
export function heatColor(pct: number, locked: boolean, flashOn: boolean): string {
  return locked ? (flashOn ? "#ff2b1f" : "#7a1510") : pct > 70 ? "#ff6a2b" : "#ffb347";
}

export interface SlotBar {
  /** heat: gatling (red while locked); shield: hit points; fuel: boost, smoke. */
  kind: "heat" | "shield" | "fuel";
  /** 0..1 */
  fraction: number;
  color: string;
}

export interface SlotViewCtx {
  device: InputDevice;
  padStyle: PadStyle;
  /** Wrecked or not racing: the slot is greyed out. */
  inactive: boolean;
  /** The Grapple's front-slot glyph: what a Front press would do right now (null: unknown / not the own car). */
  grappleMode?: GrappleMode | null;
  /** The roof gatling is overheated. */
  gunLocked: boolean;
  /** Blink phase of the locked gatling's heat bar (only matters while locked). */
  flashOn: boolean;
  /** The viewed car's perk: a shield's full hit points and the Boost's fuel cap follow it. */
  perk?: CarPerk | null;
}

export interface SlotViewData {
  mount: Mount;
  itemId: ItemId | null;
  /** The artwork: the item id, or the mount for an empty one. */
  icon: { item: ItemId } | { mount: Mount };
  /** Item name, "" for an empty mount. */
  name: string;
  /** The slot's title line: roof: item name (OVERHEAT while locked) or "ROOF"; front / rear: the mount title, with
   *  the shield seconds left or the boost fuel seconds. */
  title: string;
  /** Charges badge text ("" for none). */
  badge: string;
  /** Border / accent colour of a filled mount, else the empty border colour. */
  color: string;
  /** Bar under the item (heat, shield, fuel) or null. */
  bar: SlotBar | null;
  /** Greyed out: wrecked / not racing, or the roof gatling is locked. */
  dim: boolean;
  /** The button prompt (keycap / pad glyph / passive tag), null on touch. */
  prompt: Prompt | null;
  /** The Grapple mode glyph to draw in place of the item icon (a mounted Grapple with a charge left and a mode known), else null. */
  grappleMode: GrappleMode | null;
  /** The roof gatling is overheated. */
  locked: boolean;
}

const MOUNT_TITLE: Record<Mount, string> = { roof: "ROOF", front: "FRONT", rear: "REAR" };

/** Everything a mount displays for `item` under `ctx`. */
export function slotView(mount: Mount, item: MountedItem | null, ctx: SlotViewCtx): SlotViewData {
  const base = MOUNT_TITLE[mount];
  if (item === null) {
    return {
      mount,
      itemId: null,
      icon: { mount },
      name: "",
      title: base,
      badge: "",
      color: mount === "roof" ? EMPTY_BORDER : EMPTY_MINI_BORDER,
      bar: null,
      dim: ctx.inactive,
      prompt: promptFor(mount, null, ctx.device, ctx.padStyle),
      locked: false,
      grappleMode: null,
    };
  }
  const shield = isShield(item);
  const fuel = isFuel(item.id);
  const gun = item.id === "gatling";
  const locked = gun && ctx.gunLocked && mount === "roof";
  const name = ITEM_NAMES[item.id];
  let title: string;
  if (mount === "roof") title = locked ? "OVERHEAT" : name;
  else if (shield) title = `${base} ${Math.ceil(item.ttl)}s`;
  else if (fuel) title = `${base} · HOLD ${(item.charges / 10).toFixed(1)}s`;
  else title = base;
  let bar: SlotBar | null = null;
  if (gun) {
    const heat = Math.min(1, Math.max(0, item.heat));
    bar = { kind: "heat", fraction: heat, color: heatColor(Math.round(heat * 100), ctx.gunLocked, ctx.flashOn) };
  } else if (shield) {
    const f = Math.max(0, Math.min(1, item.hp / itemMetaFor(item.id, ctx.perk).shield!.hp));
    bar = { kind: "shield", fraction: f, color: shieldCss(f) };
  } else if (fuel) {
    const f = Math.max(0, Math.min(1, item.charges / itemMetaFor(item.id, ctx.perk).maxCharges));
    bar = { kind: "fuel", fraction: f, color: ITEM_COLOR[item.id] };
  }
  return {
    mount,
    itemId: item.id,
    icon: { item: item.id },
    name,
    title,
    badge: chargesText(item),
    color: ITEM_COLOR[item.id],
    bar,
    dim: ctx.inactive || locked,
    prompt: promptFor(mount, item, ctx.device, ctx.padStyle),
    locked,
    grappleMode: item.id === "grapple" && item.charges > 0 ? (ctx.grappleMode ?? null) : null,
  };
}
