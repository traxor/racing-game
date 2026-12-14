// Hand-authored HUD item artwork (inline SVG strings, 128x128). See docs/PLAN-v5-inventory-hud.md, WP4.
import type { ItemId } from "../../../types";
import { BARRIER_SVG } from "./barrier";
import { BOOST_SVG } from "./boost";
import { DARTS_SVG } from "./darts";
import { FLARES_SVG } from "./flares";
import { GATLING_SVG } from "./gatling";
import { GRAPPLE_MODE_SVG, GRAPPLE_SVG } from "./grapple";
import { HORNET_SVG } from "./hornet";
import { MINE_SVG } from "./mine";
import { MISSILE_SVG } from "./missile";
import { OIL_SVG } from "./oil";
import { RAMPLATE_SVG } from "./ramplate";
import { REARGUARD_SVG } from "./rearguard";
import { CHAINSHOT_SVG } from "./chainshot";
import { SKYHAMMER_SVG } from "./skyhammer";
import { SMOKE_SVG } from "./smoke";
import { SPIKES_SVG } from "./spikes";
import { TAILGUNNER_SVG } from "./tailgunner";

export type MountKind = "roof" | "front" | "rear";

export const ITEM_ICONS: Record<ItemId, string> = {
  missile: MISSILE_SVG,
  darts: DARTS_SVG,
  tailgunner: TAILGUNNER_SVG,
  hornet: HORNET_SVG,
  flares: FLARES_SVG,
  gatling: GATLING_SVG,
  ramplate: RAMPLATE_SVG,
  rearguard: REARGUARD_SVG,
  oil: OIL_SVG,
  spikes: SPIKES_SVG,
  barrier: BARRIER_SVG,
  mine: MINE_SVG,
  boost: BOOST_SVG,
  smoke: SMOKE_SVG,
  chainshot: CHAINSHOT_SVG,
  grapple: GRAPPLE_SVG,
  skyhammer: SKYHAMMER_SVG,
};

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
