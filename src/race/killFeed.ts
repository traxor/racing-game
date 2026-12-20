// Kill feed (Counter-Strike style "KILLER [icon] VICTIM" lines, top right of the HUD). Pure, DOM-free, deterministic:
// what wrecked a car (`resolveKill`), its wire code (the `kill` net event, broadcast to every client) and the feed's list
// (`KillFeedModel`: newest first, capped, each line fades out after a while). The view is ui/hud/KillFeed.ts.
import type { ItemId } from "../types";
import { ITEM_IDS } from "../types";
import type { DamageEvent } from "../vehicle/Damage";
import type { MapDefinition } from "../maps/types";

/** What a car was wrecked by that is not a weapon: the world, the road, the car's own driving. */
export const ENV_KILL_CAUSES = [
  "crash", // a crash nobody is credited with (a wall, a tree, another car's bumper)
  "water", // deep water
  "ice", // sank through a hole in the ice
  "fall", // fell into a jump's gap / off the world
  "train",
  "aircraft",
  "bridge", // a bascule leaf
  "container", // a crane's container
  "rockfall",
  "world", // any other world event (a map event of a kind added later)
  "wreck", // nothing better known
] as const;
export type EnvKillCause = (typeof ENV_KILL_CAUSES)[number];
export type KillCause = ItemId | EnvKillCause;

/** One wreck: `killer` = the credited racer, -1 = nobody (the world, the car's own doing). */
export interface KillEvent {
  victim: number;
  killer: number;
  cause: KillCause;
}

/** The wire code of a cause (`kill.c`): the item ids first (ITEM_IDS order), then ENV_KILL_CAUSES. Append only. */
export function killCauseCode(c: KillCause): number {
  const i = (ITEM_IDS as readonly string[]).indexOf(c);
  return i >= 0 ? i : ITEM_IDS.length + ENV_KILL_CAUSES.indexOf(c as EnvKillCause);
}

/** The cause of a wire code, null for anything out of range (an old or forged event). */
export function killCauseFromCode(code: unknown): KillCause | null {
  if (typeof code !== "number" || !Number.isInteger(code) || code < 0) return null;
  if (code < ITEM_IDS.length) return ITEM_IDS[code]!;
  return ENV_KILL_CAUSES[code - ITEM_IDS.length] ?? null;
}

export function isWeaponCause(c: KillCause): c is ItemId {
  return (ITEM_IDS as readonly string[]).includes(c);
}

/** The cause of a world hit (WorldHazards `hit`): `src` 0 = event `index` of the map's `events`, 1 = a rockfall boulder. */
export function worldHitCause(map: Pick<MapDefinition, "events">, src: 0 | 1, index: number): EnvKillCause {
  if (src === 1) return "rockfall";
  const kind = map.events?.[index]?.kind;
  if (kind === "train" || kind === "aircraft") return kind;
  if (kind === "bascule") return "bridge";
  if (kind === "crane") return "container";
  return "world";
}

/** Only the fields of a car that decide a wreck nobody's damage event explains. */
export interface WreckFacts {
  /** Car.wreckCause: a wreck with no damage event (sank through the ice, fell into a jump's gap). */
  wreckCause: "drowned" | "fell" | null;
  /** Ice hole owner when it sank (-1 = nobody). */
  sunkBy: number;
  /** The world event that hit it this tick (worldHitCause), if any. */
  worldCause: EnvKillCause | null;
}

/**
 * What wrecked car `victim`: `wrecking` = the damage event that took it to a wreck (null when none did: sinking through the
 * ice sets the health to 0 directly). The car's own wreck cause (sank, fell) wins over the event.
 * The killer is credited as the damage ledger credits a KO (a car's own doing and the world credit nobody); a weapon shows
 * its icon even when the KO came from the crash it caused (a knock's credited roof landing).
 */
export function resolveKill(victim: number, wrecking: Readonly<DamageEvent> | null, f: WreckFacts): KillEvent {
  if (f.wreckCause === "drowned")
    return { victim, killer: f.sunkBy >= 0 && f.sunkBy !== victim ? f.sunkBy : -1, cause: "ice" };
  if (f.wreckCause === "fell") return { victim, killer: -1, cause: "fall" };
  if (!wrecking) return { victim, killer: -1, cause: f.worldCause ?? "wreck" };
  const killer = wrecking.source >= 0 && wrecking.source !== victim ? wrecking.source : -1;
  if (wrecking.kind === "world") return { victim, killer, cause: f.worldCause ?? "world" };
  if (wrecking.item) return { victim, killer, cause: wrecking.item };
  switch (wrecking.kind) {
    case "spikes":
      return { victim, killer, cause: "spikes" };
    case "water":
      return { victim, killer, cause: "water" };
    case "fall":
      return { victim, killer, cause: "fall" }; // into a jump's gap (CarHealth.fall)
    case "crash":
      return { victim, killer, cause: "crash" };
    case "missile":
    case "rocket":
    case "bullet":
      return { victim, killer, cause: "wreck" }; // a weapon hit without an item id (debug hits)
  }
  return { victim, killer, cause: "wreck" };
}

/** One line on the feed. */
export interface KillFeedLine extends KillEvent {
  /** Stable id (the view reuses a row by it). */
  id: number;
  /** Seconds since it was added. */
  age: number;
  /** The local player is the killer or the victim (the line is highlighted and stays a little longer). */
  mine: boolean;
  /** v40 arena: this wreck took the victim's last life (the line ends with ELIMINATED). */
  out?: boolean;
}

export interface KillFeedTuning {
  /** Lines shown at most (the oldest drops off). */
  maxLines: number;
  /** Seconds a line stays. */
  lifeS: number;
  /** Seconds a line with the local player stays. */
  mineLifeS: number;
  /** Seconds of fade at the end of a line's life. */
  fadeS: number;
}

/** The feed's list: newest first, at most `maxLines`, lines removed when their life is over. */
export class KillFeedModel {
  readonly lines: KillFeedLine[] = [];
  private nextId = 1;

  constructor(private readonly t: KillFeedTuning) {}

  push(k: KillEvent, local: number): KillFeedLine {
    const line: KillFeedLine = {
      ...k,
      id: this.nextId++,
      age: 0,
      mine: local >= 0 && (k.killer === local || k.victim === local),
    };
    this.lines.unshift(line);
    if (this.lines.length > this.t.maxLines) this.lines.length = this.t.maxLines;
    return line;
  }

  /** Ages every line by `dt` seconds; drops the expired ones. Returns whether the list changed (a line left). */
  update(dt: number): boolean {
    let changed = false;
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i]!;
      l.age += dt;
      if (l.age >= this.life(l)) {
        this.lines.splice(i, 1);
        changed = true;
      }
    }
    return changed;
  }

  /** 1 while shown, falling to 0 over the last `fadeS` of its life. */
  alpha(l: KillFeedLine): number {
    const left = this.life(l) - l.age;
    return Math.max(0, Math.min(1, left / Math.max(1e-6, this.t.fadeS)));
  }

  clear(): void {
    this.lines.length = 0;
  }

  private life(l: KillFeedLine): number {
    return l.mine ? this.t.mineLifeS : this.t.lifeS;
  }
}
