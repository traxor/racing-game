// HUD item artwork (inline SVG strings, 128x128): the colour-coded glyphs (glyphs.ts), the Grapple's mode badges and the
// outlines of empty mounts.
import type { ItemId } from "../../../types";
import { ITEM_IDS } from "../../../types";
import { GRAPPLE_MODE_SVG } from "./grapple";
import { glyphBody, wrapSvg } from "./glyphs";

export type MountKind = "roof" | "front" | "rear";

export const ITEM_ICONS = Object.fromEntries(ITEM_IDS.map((id) => [id, wrapSvg(glyphBody(id))])) as Record<
  ItemId,
  string
>;

/** The front slot's artwork per Grapple mode (what a press would do right now). */
export const GRAPPLE_MODE_ICONS: Record<"harpoon" | "anchor" | "miss", string> = GRAPPLE_MODE_SVG;

const wrap = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128"><g fill="none" stroke="#d6dde6" stroke-opacity="0.38" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;

/** Faint outlines for empty mounts: roof rail, front bumper, rear hitch. */
export const MOUNT_ICONS: Record<MountKind, string> = {
  roof: wrap(
    `<path d="M14 84 H114"/><path d="M24 84 V66 M104 84 V66"/><path d="M24 66 H104"/><path d="M40 66 V84 M64 66 V84 M88 66 V84" stroke-opacity="0.6" stroke-width="2.4"/><path d="M10 96 H118" stroke-dasharray="4 6"/>`,
  ),
  front: wrap(
    `<path d="M14 92 C14 62 34 50 64 50 C94 50 114 62 114 92"/><path d="M26 92 H102"/><path d="M34 74 H94" stroke-opacity="0.6" stroke-width="2.4"/><circle cx="26" cy="74" r="5"/><circle cx="102" cy="74" r="5"/>`,
  ),
  rear: wrap(
    `<path d="M14 54 H114 V84 H14Z"/><path d="M52 84 V98 H76 V84"/><circle cx="64" cy="106" r="7"/><path d="M24 64 H44 M84 64 H104" stroke-opacity="0.6" stroke-width="2.4"/>`,
  ),
};
