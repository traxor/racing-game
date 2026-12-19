// loadout: what is mounted on a car (roof / front / rear), as pure data and pure functions. DOM- and Babylon-free.
// A car carries at most one item per mount. Which mount an item takes, how many charges a pickup gives and the cap
// come from TUNING.weapons.items; the lifecycle (what pressing does) lives in pickups/ItemTypes.ts.
import { TUNING } from "../config/tuning";
import type { CarPerk } from "../config/tuning";
import { ITEM_IDS } from "../types";
import type { ItemId } from "../types";

export type MountSlot = "roof" | "front" | "rear";
export const MOUNT_SLOTS: readonly MountSlot[] = ["roof", "front", "rear"];

/** One mounted item. Plain data (JSON-safe): it is part of CarState. */
export interface MountedItem {
  id: ItemId;
  /** Uses left (missile 1, darts 3, ...). The slot clears when it reaches 0. */
  charges: number;
  /** Heat (gatling): 0..1. */
  heat: number;
  /** Shield hit points (front/rear shields). */
  hp: number;
  /** Seconds of life left (shields fall off, deployables); 0 = unlimited. */
  ttl: number;
  /** Seconds until the item can be used again. */
  cooldown: number;
}

export interface Loadout {
  roof: MountedItem | null;
  front: MountedItem | null;
  rear: MountedItem | null;
}

/** Item meta read from TUNING.weapons.items. */
export interface ItemMeta {
  slot: MountSlot;
  button: "primary" | "secondary" | "front" | "none";
  charges: number;
  maxCharges: number;
  /** Bumper shields: hit points, the sector they cover (degrees, centred on the mount: front 0, rear 180) and life. */
  shield?: { hp: number; sectorDeg: number; ttl: number };
}

export function itemMeta(id: ItemId): ItemMeta {
  return TUNING.weapons.items[id] as ItemMeta;
}

/** The meta of `id` for a car with this perk: pickup charges and cap scaled / raised, shield hit points replaced. No perk = `itemMeta`. */
export function itemMetaFor(id: ItemId, perk?: CarPerk | null): ItemMeta {
  const m = itemMeta(id);
  if (!perk) return m;
  const scale = perk.chargeScale?.[id];
  const extra = perk.extraCharges?.[id];
  const shieldHp = perk.shieldHp?.[id];
  if (scale === undefined && extra === undefined && shieldHp === undefined) return m;
  const out: ItemMeta = { ...m };
  if (scale !== undefined) {
    out.charges = Math.round(m.charges * scale);
    out.maxCharges = Math.round(m.maxCharges * scale);
  }
  if (extra !== undefined) {
    out.charges += extra;
    out.maxCharges += extra;
  }
  if (shieldHp !== undefined && m.shield) out.shield = { ...m.shield, hp: shieldHp };
  return out;
}

export function emptyLoadout(): Loadout {
  return { roof: null, front: null, rear: null };
}

/** A fresh mounted item with the pickup's charges (and the shield's hit points / life, if it is one). */
export function mountItem(id: ItemId, perk?: CarPerk | null): MountedItem {
  const m = itemMetaFor(id, perk);
  return { id, charges: m.charges, heat: 0, hp: m.shield?.hp ?? 0, ttl: m.shield?.ttl ?? 0, cooldown: 0 };
}

export function cloneItem(m: MountedItem | null): MountedItem | null {
  return m === null ? null : { id: m.id, charges: m.charges, heat: m.heat, hp: m.hp, ttl: m.ttl, cooldown: m.cooldown };
}

export function cloneLoadout(l: Loadout): Loadout {
  return { roof: cloneItem(l.roof), front: cloneItem(l.front), rear: cloneItem(l.rear) };
}

/** Would `addItem` take `id`? Same item mounted: only while below its charge cap; otherwise its slot must be empty. */
export function canAccept(l: Loadout, id: ItemId, perk?: CarPerk | null): boolean {
  const m = itemMetaFor(id, perk);
  const cur = l[m.slot];
  if (cur === null) return true;
  if (cur.id !== id) return false;
  // a shield picked up again is refreshed: worth a box while it is below full hit points or past `shieldRefreshTtlFrac` of its life
  if (m.shield) return cur.hp < m.shield.hp || cur.ttl <= m.shield.ttl * TUNING.weapons.shieldRefreshTtlFrac;
  return cur.charges < m.maxCharges;
}

/** What a box roll of `id` does to this loadout: top up / fill an empty mount ("add"), swap a different item for it
 *  ("replace") or nothing ("none": the same item already at its cap). */
export type PickupMode = "add" | "replace" | "none";

export function pickupMode(l: Loadout, id: ItemId, perk?: CarPerk | null): PickupMode {
  if (canAccept(l, id, perk)) return "add";
  const cur = l[itemMeta(id).slot];
  return cur !== null && cur.id !== id ? "replace" : "none";
}

/** Roll weight multiplier of `id` for this loadout. Empty mounts come first: while any mount is empty only items for an
 *  empty mount can roll (1). With every mount filled: 1 for a top-up, TUNING.weapons.replaceWeight for a different item
 *  in that mount, 0 for the same item at its cap. */
export function pickupFactor(l: Loadout, id: ItemId, perk?: CarPerk | null): number {
  if (l[itemMeta(id).slot] === null) return 1;
  if (hasEmptyMount(l)) return 0; // fill the empty mount before topping up or replacing anything
  const m = pickupMode(l, id, perk);
  return m === "add" ? 1 : m === "replace" ? TUNING.weapons.replaceWeight : 0;
}

/** Is any mount empty? */
export function hasEmptyMount(l: Loadout): boolean {
  for (const slot of MOUNT_SLOTS) if (l[slot] === null) return true;
  return false;
}

/** Could a box give this loadout anything? false only when every item is capped (a car drives through the box). A full
 *  loadout still takes a box: it swaps one item. */
export function canAcceptAny(l: Loadout, perk?: CarPerk | null): boolean {
  return ITEM_IDS.some((id) => pickupMode(l, id, perk) !== "none");
}

/** Would `addItem` take something (an empty mount or a top-up)? false = every mount holds a fresh item: a box can only swap. */
export function canFillAny(l: Loadout, perk?: CarPerk | null): boolean {
  return ITEM_IDS.some((id) => canAccept(l, id, perk));
}

/** Share of the mounts that are empty (0..1): how much a box is worth to the car (AI item detours). */
export function emptySlotShare(l: Loadout): number {
  let n = 0;
  for (const slot of MOUNT_SLOTS) if (l[slot] === null) n++;
  return n / MOUNT_SLOTS.length;
}

/** Mounts a fresh `id` in its slot, replacing what is there. Returns the item that was displaced (null if the mount was
 *  empty). Pure data: the caller handles side effects (gatling reset, shield debris). */
export function replaceItem(l: Loadout, id: ItemId, perk?: CarPerk | null): MountedItem | null {
  const slot = itemMeta(id).slot;
  const old = l[slot];
  l[slot] = mountItem(id, perk);
  return old;
}

/** Picks `id` up: the same item mounted gains charges (up to its cap; a shield is refreshed to full hp and life), else it fills its empty slot. false = rejected. */
export function addItem(l: Loadout, id: ItemId, perk?: CarPerk | null): boolean {
  if (!canAccept(l, id, perk)) return false;
  const m = itemMetaFor(id, perk);
  const cur = l[m.slot];
  if (cur === null) l[m.slot] = mountItem(id, perk);
  else if (m.shield) {
    cur.hp = m.shield.hp;
    cur.ttl = m.shield.ttl;
  } else cur.charges = Math.min(m.maxCharges, cur.charges + m.charges);
  return true;
}

/** Uses one charge of the item in `slot` (clears the slot at 0). false when the slot is empty. */
export function consumeCharge(l: Loadout, slot: MountSlot): boolean {
  const cur = l[slot];
  if (cur === null) return false;
  cur.charges--;
  if (cur.charges <= 0) l[slot] = null;
  return true;
}

// ------------------------------------------------------------------ shields

/** A shield as the sector logic sees it: its mount, its hit points (reduced in place) and the sector it covers. */
export interface ShieldEntry {
  slot: "front" | "rear";
  hp: number;
  /** Full width of the covered sector, degrees, centred on the mount (front 0, rear 180). */
  sectorDeg: number;
}

/** Smallest absolute difference between two angles, degrees (0..180). */
export function angleDiffDeg(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return Math.abs(d);
}

/** Is a hit from `fromAngleDeg` (car frame: 0 front, 90 right, 180 rear) inside the shield's sector? Edges count. */
export function shieldCovers(s: ShieldEntry, fromAngleDeg: number): boolean {
  const centre = s.slot === "front" ? 0 : 180;
  return angleDiffDeg(fromAngleDeg, centre) <= s.sectorDeg / 2;
}

/**
 * A hit of `hp` from `fromAngleDeg`: every shield covering that angle (in the order given) absorbs what it can and
 * loses that much hit points. Returns the hit points left over for the car (0 when fully absorbed).
 */
export function shieldAbsorb(shields: readonly ShieldEntry[], fromAngleDeg: number, hp: number): number {
  let left = hp;
  for (const s of shields) {
    if (left <= 0) break;
    if (s.hp <= 0 || !shieldCovers(s, fromAngleDeg)) continue;
    const take = Math.min(s.hp, left);
    s.hp -= take;
    left -= take;
  }
  return left;
}

/**
 * shieldAbsorb over the shields mounted in a loadout (items whose meta has `shield`); a shield that reaches 0 hit
 * points breaks (its slot clears). With no shield mounted (every item today) it returns `hp` untouched.
 */
export function loadoutAbsorb(
  l: Loadout,
  fromAngleDeg: number,
  hp: number,
  onShield?: (slot: "front" | "rear", broke: boolean) => void,
): number {
  let entries: ShieldEntry[] | null = null;
  const before = [0, 0];
  const items: (MountedItem | null)[] = [l.front, l.rear];
  for (let i = 0; i < 2; i++) {
    const it = items[i]!;
    if (it === null) continue;
    const sh = itemMeta(it.id).shield;
    if (!sh) continue;
    (entries ??= []).push({ slot: i === 0 ? "front" : "rear", hp: it.hp, sectorDeg: sh.sectorDeg });
    before[i] = it.hp;
  }
  if (entries === null) return hp;
  const left = shieldAbsorb(entries, fromAngleDeg, hp);
  for (const e of entries) {
    const it = l[e.slot];
    if (it === null) continue;
    const was = before[e.slot === "front" ? 0 : 1]!;
    it.hp = e.hp;
    if (it.hp <= 0) l[e.slot] = null;
    if (onShield && e.hp < was) onShield(e.slot, e.hp <= 0);
  }
  return left;
}

/** Is the item in `slot` a shield (a bumper addon with hit points)? */
export function isShield(m: MountedItem | null): boolean {
  return m !== null && itemMeta(m.id).shield !== undefined;
}
