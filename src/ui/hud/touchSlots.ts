// Feeds the touch overlay's ROOF and REAR buttons from slotView (pure logic + a sink interface, so the sim can test it).
// A button is only touched when its small key changes: no per-frame DOM writes while nothing changes.
import type { SlotName, SlotView } from "../../input/TouchControls";
import type { InputDevice, PadStyle } from "../../input/InputDevice";
import type { CarPerk } from "../../config/tuning";
import type { RacePhase } from "../../types";
import type { Loadout, MountedItem } from "../../weapons/loadout";
import { itemMeta } from "../../weapons/loadout";
import { grappleModeIconUrl, itemIconUrl, mountIconUrl } from "./iconCache";
import type { GrappleMode } from "../../weapons/grappleMath";
import { ITEM_NAMES, slotNum, slotView } from "./slotView";
import type { SlotViewCtx, SlotViewData } from "./slotView";

export interface SlotSink {
  setSlot(slot: SlotName, view: SlotView): void;
}

/** The slice of the HUD state the feeder reads. */
export interface TouchSlotState {
  loadout: Loadout;
  perk?: CarPerk | null;
  gunLocked: boolean;
  /** What a Front press would do (the Grapple's FRONT button glyph); absent: unknown. */
  grappleMode?: GrappleMode | null;
  wrecked: boolean;
  phase: RacePhase;
  padStyle: PadStyle;
}

const FLASH_MS = 150;

/** The FRONT mount's chip text on the ROOF button (passive ram plate etc.). */
export function frontChip(front: MountedItem | null): string | null {
  if (front === null || itemMeta(front.id).button === "front") return null; // a button-driven front item has its own FRONT button
  return front.id === "ramplate" ? "RAM" : ITEM_NAMES[front.id];
}

/** The overlay view of one mount (pure). `chip` is the front-mount chip (roof only). */
export function touchSlotView(
  data: SlotViewData,
  chip: string | null,
  mount: "roof" | "rear" | "front",
  flash: boolean,
): SlotView {
  const empty = data.itemId === null;
  return {
    iconUrl:
      data.grappleMode !== null
        ? grappleModeIconUrl(data.grappleMode)
        : data.itemId !== null
          ? itemIconUrl(data.itemId)
          : mountIconUrl(mount),
    label: data.locked ? "OVERHEAT" : empty ? data.title : data.name,
    badge: data.badge,
    ring: data.bar ? data.bar.fraction : null,
    ringColor: data.bar?.color,
    dim: data.dim || empty,
    flash,
    chip: mount === "roof" ? chip : null,
    // the FRONT button shows only while the front mount holds an item driven by it (the passive ram plate is a ROOF chip)
    hidden: mount === "front" && (data.itemId === null || itemMeta(data.itemId).button !== "front"),
  };
}

interface Last {
  id: string | null;
  num: number;
  heat: number;
  locked: boolean;
  inactive: boolean;
  frontId: string | null;
  flashOn: boolean;
}

export class TouchSlotFeeder {
  private readonly last: Last[] = [
    { id: "\0", num: NaN, heat: -1, locked: false, inactive: false, frontId: "\0", flashOn: false },
    { id: "\0", num: NaN, heat: -1, locked: false, inactive: false, frontId: "\0", flashOn: false },
    { id: "\0", num: NaN, heat: -1, locked: false, inactive: false, frontId: "\0", flashOn: false },
  ];
  private readonly ctx: SlotViewCtx = {
    device: "touch" as InputDevice,
    padStyle: "generic",
    inactive: false,
    gunLocked: false,
    flashOn: false,
  };

  /** Forget what is on the buttons (overlay recreated / shown again): the next update redraws both. */
  reset(): void {
    for (const l of this.last) {
      l.id = "\0";
      l.num = NaN;
    }
  }

  update(sink: SlotSink, s: TouchSlotState, nowMs: number): void {
    const inactive = s.wrecked || s.phase !== "racing";
    const front = s.loadout.front;
    const frontId = front === null ? null : front.id;
    for (let k = 0; k < 3; k++) {
      const mount = k === 0 ? "roof" : k === 1 ? "rear" : "front";
      const m = k === 0 ? s.loadout.roof : k === 1 ? s.loadout.rear : front;
      const id = m === null ? null : m.id;
      const num = slotNum(m, k === 2 ? (s.grappleMode ?? null) : null);
      const gun = m !== null && m.id === "gatling";
      const heat = gun ? Math.round(Math.min(1, Math.max(0, m.heat)) * 50) : -1; // 2% steps
      const locked = gun && s.gunLocked && k === 0;
      const flashOn = locked && Math.floor(nowMs / FLASH_MS) % 2 === 0;
      const l = this.last[k]!;
      const fid = k === 0 ? frontId : null;
      if (
        id === l.id &&
        num === l.num &&
        heat === l.heat &&
        locked === l.locked &&
        inactive === l.inactive &&
        (k !== 0 || fid === l.frontId) &&
        flashOn === l.flashOn
      )
        continue;
      const swapped = id !== l.id && id !== null && l.id !== "\0";
      l.id = id;
      l.num = num;
      l.heat = heat;
      l.locked = locked;
      l.inactive = inactive;
      l.frontId = fid;
      l.flashOn = flashOn;
      const ctx = this.ctx;
      ctx.padStyle = s.padStyle;
      ctx.inactive = inactive;
      ctx.gunLocked = s.gunLocked;
      ctx.perk = s.perk ?? null;
      ctx.grappleMode = k === 2 ? (s.grappleMode ?? null) : null;
      ctx.flashOn = flashOn;
      sink.setSlot(mount, touchSlotView(slotView(mount, m, ctx), k === 0 ? frontChip(front) : null, mount, swapped));
    }
  }
}
