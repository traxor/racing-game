// Unit suite for the pure rules behind RaceSession.onWreckResolved (race/wreckHook.ts).
import { DEFAULT_SETTINGS } from "../app/AppState";
import { parseSettings } from "../app/Settings";
import { resolvedWreckItem } from "../race/wreckHook";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function itemSuite(r: UnitRecorder): void {
  // the wrecking event can come a tick before the car counts as wrecked: its item is read from the held event
  r.eq("a held wrecking event names the item", resolvedWreckItem({ item: "seeker" }, undefined), "seeker");
  r.eq("this tick's item is used when nothing is held", resolvedWreckItem(undefined, "mine"), "mine");
  r.eq("the held item wins over a later event's", resolvedWreckItem({ item: "seeker" }, "mine"), "seeker");
  r.eq("no item at all stays none", resolvedWreckItem(undefined, undefined), undefined);
}

function oldSettingSuite(r: UnitRecorder): void {
  // the cancelled kill cam (v38) saved `killCam`: a player's old settings must load and the field is dropped
  const old = JSON.stringify({ ...DEFAULT_SETTINGS, killCam: "on", nametags: false });
  const loaded = parseSettings(old);
  r.eq("old settings with killCam still load", loaded.nametags, false);
  r.ok("the killCam field is ignored", !("killCam" in loaded));
}

export function wreckHookSuites(): UnitSuite[] {
  return [
    { name: "unit: wreck hook held item", run: itemSuite },
    { name: "unit: old kill cam setting is ignored", run: oldSettingSuite },
  ];
}
