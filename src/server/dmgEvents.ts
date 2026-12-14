// Per-slot `dmg` event filter (docs/PLAN-v15-nametags-damage-numbers.md section 3). Pure: the server runs it once per
// snapshot and slot. A racer only learns about hits it was part of (as the attacker or the victim), and a Gatling burst,
// a long scrape or deep water collapse into one entry per (src, car, kind) so the bandwidth stays flat.
import { DMG_KINDS } from "../net/protocol";
import type { NetEvent } from "../net/protocol";

type DmgEvent = Extract<NetEvent, { type: "dmg" }>;

/** Kinds whose events merge within one snapshot (bullet, crash, water); rockets, missiles and spikes are single hits. */
const MERGEABLE = new Set<number>([
  DMG_KINDS.indexOf("bullet"),
  DMG_KINDS.indexOf("crash"),
  DMG_KINDS.indexOf("water"),
]);

const round1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * The events racer `racer` receives: every non-dmg event unchanged (same order), the dmg events with `src === racer` or
 * `car === racer`, mergeable ones summed per (src, car, k) at the first one's place (the wreck flag ORed), hp / ab
 * rounded to 0.1. An entry that rounds to nothing and wrecked nothing is dropped. Never mutates its input (the events
 * are shared between slots); returns `events` itself when there is no dmg event.
 */
export function filterDmgEvents(events: readonly NetEvent[], racer: number): readonly NetEvent[] {
  if (!events.some((e) => e.type === "dmg")) return events;
  const out: (NetEvent | null)[] = [];
  const merged = new Map<string, DmgEvent>();
  for (const e of events) {
    if (e.type !== "dmg") {
      out.push(e);
      continue;
    }
    if (e.src !== racer && e.car !== racer) continue;
    if (MERGEABLE.has(e.k)) {
      const key = `${e.src}:${e.car}:${e.k}:${e.i ?? -1}:${e.im ?? 0}`;
      const into = merged.get(key);
      if (into) {
        into.hp += e.hp;
        into.ab += e.ab;
        if (e.w) into.w = 1;
        continue;
      }
      const copy: DmgEvent = { ...e };
      merged.set(key, copy);
      out.push(copy);
    } else {
      out.push({ ...e });
    }
  }
  const result: NetEvent[] = [];
  for (const e of out) {
    if (e && e.type === "dmg") {
      e.hp = round1(e.hp);
      e.ab = round1(e.ab);
      if (e.hp === 0 && e.ab === 0 && !e.w && !e.im) continue; // an immune hit (v28) carries no hit points on purpose
    }
    if (e) result.push(e);
  }
  return result;
}
