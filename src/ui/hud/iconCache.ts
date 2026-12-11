// Decodes the HUD item icons (inline SVG strings) once into HTMLImageElements.
// No top-level DOM access: the headless sim can import this safely.
import type { ItemId } from "../../types";
import { GRAPPLE_MODE_ICONS, ITEM_ICONS, MOUNT_ICONS, type MountKind } from "./icons";
import type { GrappleMode } from "../../weapons/grappleMath";

const items = new Map<ItemId, HTMLImageElement>();
const mounts = new Map<MountKind, HTMLImageElement>();
const grappleModes = new Map<GrappleMode, HTMLImageElement>();
const GRAPPLE_MODES: readonly GrappleMode[] = ["harpoon", "anchor", "miss"];

const toUrl = (svg: string): string => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);

async function decode(svg: string): Promise<HTMLImageElement> {
  const img = new Image(128, 128);
  img.src = toUrl(svg);
  await img.decode();
  return img;
}

/** Decode every icon once. Safe to call repeatedly and without a DOM (resolves immediately). */
export async function loadHudIcons(): Promise<void> {
  if (typeof document === "undefined" || typeof Image === "undefined") return;
  const jobs: Promise<void>[] = [];
  for (const id of Object.keys(ITEM_ICONS) as ItemId[]) {
    if (items.has(id)) continue;
    jobs.push(decode(ITEM_ICONS[id]).then((img) => void items.set(id, img)));
  }
  for (const g of GRAPPLE_MODES) {
    if (grappleModes.has(g)) continue;
    jobs.push(decode(GRAPPLE_MODE_ICONS[g]).then((img) => void grappleModes.set(g, img)));
  }
  for (const m of Object.keys(MOUNT_ICONS) as MountKind[]) {
    if (mounts.has(m)) continue;
    jobs.push(decode(MOUNT_ICONS[m]).then((img) => void mounts.set(m, img)));
  }
  await Promise.all(jobs);
}

/** The decoded icon for an item, or null before loadHudIcons() finished. */
export function hudIcon(id: ItemId): HTMLImageElement | null {
  return items.get(id) ?? null;
}

/** The decoded Grapple front-slot icon for `mode`, or null before loadHudIcons() finished. */
export function grappleModeIcon(mode: GrappleMode): HTMLImageElement | null {
  return grappleModes.get(mode) ?? null;
}

/** The decoded empty-mount outline, or null before loadHudIcons() finished. */
export function mountIcon(m: MountKind): HTMLImageElement | null {
  return mounts.get(m) ?? null;
}

const itemUrls = new Map<ItemId, string>();
const mountUrls = new Map<MountKind, string>();

/** The icon of an item as a data URL (CSS `url(...)`, e.g. the touch overlay buttons). Cached; no DOM needed. */
export function itemIconUrl(id: ItemId): string {
  let u = itemUrls.get(id);
  if (u === undefined) itemUrls.set(id, (u = toUrl(ITEM_ICONS[id])));
  return u;
}

const grappleUrls = new Map<GrappleMode, string>();

/** The Grapple mode icon as a data URL (the touch FRONT button). */
export function grappleModeIconUrl(mode: GrappleMode): string {
  let u = grappleUrls.get(mode);
  if (u === undefined) grappleUrls.set(mode, (u = toUrl(GRAPPLE_MODE_ICONS[mode])));
  return u;
}

/** The empty-mount outline as a data URL. */
export function mountIconUrl(m: MountKind): string {
  let u = mountUrls.get(m);
  if (u === undefined) mountUrls.set(m, (u = toUrl(MOUNT_ICONS[m])));
  return u;
}
