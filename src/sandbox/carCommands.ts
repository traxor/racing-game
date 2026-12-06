// Car-level scenario commands applied to a DebugApi: shared by OfflineTarget (local session) and ServerRace.applyDebug
// (the server's session, reached through the debug channel), so both run the same code. DOM-free.
import type { DebugApi } from "../types";
import type { TrackLayout } from "../track/TrackLayout";
import type { TargetCommand, TeleportTarget } from "./scenario";

/** A teleport target as a world pose: a checkpoint target is on the centreline `offset` m (default 0) past the gate,
 *  facing the driving direction. */
export function resolveTeleport(track: TrackLayout, to: TeleportTarget): { x: number; z: number; heading: number } {
  if ("checkpoint" in to) {
    const gate = track.checkpoints[to.checkpoint];
    if (!gate) throw new Error(`No checkpoint ${to.checkpoint} (${track.checkpoints.length} gates)`);
    const L = track.length;
    const d = (((gate.distance + (to.offset ?? 0)) % L) + L) % L;
    const spot = track.spotAt(d, 0);
    return { x: spot.position.x, z: spot.position.z, heading: spot.heading };
  }
  return to;
}

/** Applies a car command (teleport, health, item, useItem, input, release, autopilot, mark) to `debug`. Returns an error
 *  text, or null when applied. Client commands (link, silence, stall, disconnect) are not car commands: an error. */
export function applyCarCommand(debug: DebugApi, cmd: TargetCommand): string | null {
  try {
    switch (cmd.do) {
      case "teleport": {
        const p = resolveTeleport(debug.track(), cmd.to);
        debug.teleportCar(cmd.car, p.x, p.z, p.heading, (cmd.speedKmh ?? 0) / 3.6);
        return null;
      }
      case "health":
        debug.setCarHealth(cmd.car, cmd.hp);
        return null;
      case "damage":
        debug.setCarDamage(cmd.car, cmd.part, cmd.value);
        return null;
      case "impact":
        debug.applyImpactAt(cmd.car, cmd.angle, cmd.hp);
        return null;
      case "item":
        debug.giveItemTo(cmd.car, cmd.item);
        return null;
      case "useItem":
        debug.pressUseItem(cmd.car, cmd.button);
        return null;
      case "input":
        debug.setRacerInput(cmd.car, cmd.input);
        return null;
      case "release":
        debug.setRacerInput(cmd.car, null);
        return null;
      case "autopilot":
        debug.setRacerAutopilot(cmd.car, cmd.on, cmd.speedKmh);
        return null;
      case "mark":
        return null;
      default:
        return `"${cmd.do}" is not a car command`;
    }
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
