// unit: arena zone (v0.61.0, docs/PLAN-v40-battle-arena.md "Endgame zone"): the Last car standing safe zone's radius, phases, damage,
// retreat point and words, and its place in the arena match. Pure logic, no DOM.
import { ArenaMatch, type ArenaHud } from "../arena/arenaMatch";
import type { ArenaOptions } from "../arena/arenaSetup";
import { outsideBy, zoneAt, zoneDamage, zoneRadius, zoneRetreatPoint, zoneWarningText } from "../arena/zone";
import { CUES } from "../audio/sfx/cues";
import { TUNING } from "../config/tuning";
import { spectateTitle } from "../ui/hud/spectateText";
import { SCRAPYARD_SPEC } from "../maps/scrapyardArena";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const Z = TUNING.arena.zone;
const OPTS: ArenaOptions = { lives: 3, durationS: 180 };

function maths(r: UnitRecorder): void {
  r.eq("the whole floor until the start", zoneRadius(0), Z.startR);
  r.eq("... and at the start second", zoneRadius(Z.startS), Z.startR);
  r.eq("closed after the shrink", zoneRadius(Z.startS + Z.shrinkS), Z.endR);
  r.eq("... and for good", zoneRadius(1e6), Z.endR);
  r.ok("halfway it is halfway", Math.abs(zoneRadius(Z.startS + Z.shrinkS / 2) - (Z.startR + Z.endR) / 2) < 1e-9);
  let mono = true;
  for (let t = 0; t < 400; t += 5) if (zoneRadius(t + 5) > zoneRadius(t)) mono = false;
  r.ok("it never grows", mono);
  r.ok("the start radius covers the arena's corners", Z.startR >= Math.hypot(80, 80));
  r.ok("the end circle holds the item rows (radius 30 from the middle)", Z.endR > 32 && Z.endR < 60);
  r.ok("the match cap leaves time after it closes", Z.startS + Z.shrinkS + 60 <= TUNING.arena.capS);

  r.eq("idle before the warning", zoneAt(Z.startS - Z.warnS - 1, 0, 0).phase, "idle");
  r.eq("warning", zoneAt(Z.startS - 1, 0, 0).phase, "warning");
  r.eq("closing", zoneAt(Z.startS + 1, 0, 0).phase, "closing");
  r.eq("closed", zoneAt(Z.startS + Z.shrinkS + 1, 0, 0).phase, "closed");
  const w = zoneAt(Z.startS - 4, 3, -2);
  r.eq("seconds to the start", w.untilStartS, 4);
  r.eq("the centre is kept", [w.cx, w.cz], [3, -2]);
  r.eq("seconds to closed", zoneAt(Z.startS + 30, 0, 0).untilClosedS, Z.shrinkS - 30);

  const z = zoneAt(Z.startS + Z.shrinkS, 0, 0);
  r.ok("a point on the ring is not outside", Math.abs(outsideBy(z, z.r, 0)) < 1e-9);
  r.ok("20 m past the ring is 20 outside", Math.abs(outsideBy(z, 0, -(z.r + 20)) - 20) < 1e-9);
  r.ok("the middle is deep inside", outsideBy(z, 0, 0) === -z.r);

  r.eq("no damage before the start", zoneDamage(zoneAt(Z.startS - 1, 0, 0), true, 1), 0);
  r.eq("no damage inside", zoneDamage(z, false, 1), 0);
  r.ok("outside: dps x dt", Math.abs(zoneDamage(z, true, 0.5) - Z.dps * 0.5) < 1e-9);
  r.ok(
    "a car outside survives long enough to turn round (HP / (dps x scale) >= 8 s)",
    100 / (Z.dps * TUNING.arena.damageScale) >= 8,
  );

  const out = { x: 0, z: 0 };
  zoneRetreatPoint({ cx: 0, cz: 0 }, 34, 60, 0, 10, out);
  r.ok(
    "the retreat point is on the line to the middle, inset inside the ring",
    Math.abs(out.x - 24) < 1e-9 && out.z === 0,
  );
  zoneRetreatPoint({ cx: 0, cz: 0 }, 34, 5, 5, 10, out);
  r.eq("a car already inside stays where it is", [out.x, out.z], [5, 5]);
  zoneRetreatPoint({ cx: 0, cz: 0 }, 8, 60, 0, 10, out);
  r.eq("a tiny zone: the middle", [out.x, out.z], [0, 0]);
}

function words(r: UnitRecorder): void {
  r.eq("nothing while idle", zoneWarningText(zoneAt(0, 0, 0), 0), null);
  r.eq("warning countdown", zoneWarningText(zoneAt(Z.startS - 11.5, 0, 0), 0)?.text, "ZONE CLOSING IN 12");
  r.eq("... calm", zoneWarningText(zoneAt(Z.startS - 5, 0, 0), 0)?.urgent, false);
  r.eq(
    "closing, inside: the seconds left",
    zoneWarningText(zoneAt(Z.startS + 10, 0, 0), -5)?.text,
    `ZONE CLOSING ${Z.shrinkS - 10}s`,
  );
  r.eq("outside: red", zoneWarningText(zoneAt(Z.startS + 10, 0, 0), 3), { text: "OUTSIDE THE ZONE", urgent: true });
  r.eq("closed and inside: nothing to say", zoneWarningText(zoneAt(Z.startS + Z.shrinkS + 5, 0, 0), -5), null);
}

function inMatch(r: UnitRecorder): void {
  const ls = new ArenaMatch("lastStanding", OPTS, SCRAPYARD_SPEC, 6);
  const ko = new ArenaMatch("koRace", OPTS, SCRAPYARD_SPEC, 6);
  r.eq("a KO race has no zone", ko.zone(200), null);
  const z = ls.zone(Z.startS + Z.shrinkS)!;
  r.eq("Last car standing: centred on the arena", [z.cx, z.cz], [0, 0]);
  r.eq("... closed radius", z.r, Z.endR);
  const dt = TUNING.sim.fixedDt;
  const tick = Math.round((Z.startS + Z.shrinkS) / dt);
  const h = ls.hud(0, tick, () => 1, { x: 60, z: 0 });
  r.ok(
    "the HUD carries the zone and how far outside the viewed car is",
    !!h.zone && Math.abs(h.zone.outsideM - (60 - Z.endR)) < 1e-6,
  );
  r.eq("... none in a KO race", ko.hud(0, tick, () => 1, { x: 60, z: 0 }).zone, undefined);
  r.ok("the cap still ends the match", Z.startS + Z.shrinkS < TUNING.arena.capS);
}

function arenaHud(over: Partial<ArenaHud>): ArenaHud {
  return {
    mode: "lastStanding",
    lives: 2,
    maxLives: 3,
    kos: 4,
    deaths: 1,
    rank: 2,
    aliveCount: 5,
    racerCount: 8,
    clockS: 100,
    out: false,
    ...over,
  };
}

function spectate(r: UnitRecorder): void {
  const base = { name: "Odin Brandt", position: 2, lap: 1, totalLaps: 3 };
  r.eq("a race keeps its lap line", spectateTitle(base), "SPECTATING  ODIN BRANDT  ·  P2  ·  LAP 1/3");
  const ls = spectateTitle({ ...base, arena: arenaHud({}) });
  r.eq("Last car standing: place, lives, KOs", ls, "SPECTATING  ODIN BRANDT  ·  2ND  ·  LIVES ●●○  ·  KO 4");
  r.ok("... and no lap word", !/LAP/.test(ls));
  const ko = spectateTitle({ ...base, arena: arenaHud({ mode: "koRace", maxLives: 0, lives: 0, rank: 1, kos: 7 }) });
  r.eq("a KO race: place and KOs", ko, "SPECTATING  ODIN BRANDT  ·  1ST  ·  KO 7");
  r.ok("... no laps either", !/LAP/.test(ko));
  r.ok(
    "a car with no lives left reads OUT",
    spectateTitle({ ...base, arena: arenaHud({ lives: 0, out: true }) }).includes("OUT"),
  );
  r.ok("an unranked car shows a dash", spectateTitle({ ...base, arena: arenaHud({ rank: 0 }) }).includes("·  -  ·"));
}

function zoneCues(r: UnitRecorder): void {
  for (const name of ["zoneWarn", "zoneClose", "zoneAlarm"] as const) r.ok(`cue ${name} exists`, name in CUES);
}

export function arenaZoneSuites(): UnitSuite[] {
  return [
    { name: "unit: arena zone maths", run: maths },
    { name: "unit: arena zone words", run: words },
    { name: "unit: arena zone in the match", run: inMatch },
    { name: "unit: arena spectate title", run: spectate },
    { name: "unit: arena zone cues", run: zoneCues },
  ];
}
