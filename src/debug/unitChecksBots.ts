// Unit suite: the single-player bot field (names, classes, paints) and the saved bot count / difficulty. Pure logic.
import { DEFAULT_SETTINGS } from "../app/AppState";
import { parseSettings } from "../app/Settings";
import { BOT_DIFFICULTIES } from "../ai/types";
import { MAX_BOTS, buildBotRacers, sanitizeBotCount } from "../race/botField";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { PAINT_SWATCHES, sameColor } from "../vehicle/paintSwatches";
import { TUNING } from "../config/tuning";
import { missileLockTarget } from "../weapons/locks";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function botChecks(r: UnitRecorder): void {
  // settings: count and difficulty validate on their own and never reset the rest
  const parse = (o: Record<string, unknown>) => parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, ...o }));
  r.eq("defaults: 5 bots, medium", [DEFAULT_SETTINGS.botCount, DEFAULT_SETTINGS.botDifficulty], [5, "medium"]);
  r.eq(
    "valid bots are kept",
    [parse({ botCount: 2, botDifficulty: "expert" }).botCount, parse({ botDifficulty: "hard" }).botDifficulty],
    [2, "hard"],
  );
  r.eq("count is clamped to 0..7", [parse({ botCount: 99 }).botCount, parse({ botCount: -4 }).botCount], [MAX_BOTS, 0]);
  r.eq("fractional count rounds", parse({ botCount: 2.6 }).botCount, 3);
  r.eq(
    "bad count types -> default",
    ["x", null, NaN, {}].map((v) => sanitizeBotCount(v)),
    [5, 5, 5, 5],
  );
  r.eq(
    "unknown difficulty -> medium",
    [parse({ botDifficulty: "godlike" }).botDifficulty, parse({ botDifficulty: 3 }).botDifficulty],
    ["medium", "medium"],
  );
  r.eq(
    "old settings without bots -> defaults, rest kept",
    parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, botCount: undefined, botDifficulty: undefined, lastLaps: 4 }))
      .lastLaps,
    4,
  );

  // the field builder
  const player = PAINT_SWATCHES[0]!.color;
  for (const n of [0, 1, 5, 7]) {
    const f = buildBotRacers(n, "hard", 1234 + n, player);
    r.eq(`count respected (${n})`, f.length, n);
    r.ok(`names unique and not You (${n})`, new Set([...f.map((b) => b.name), "You"]).size === n + 1);
    r.ok(
      `ai control, difficulty, valid class (${n})`,
      f.every((b) => b.control === "ai" && b.ai?.difficulty === "hard" && CAR_CLASSES.includes(b.carClass!)),
    );
    r.ok(
      `no bot wears the player's paint (${n})`,
      f.every((b) => !sameColor(b.color!, player)),
    );
  }
  r.eq("count above 7 is clamped", buildBotRacers(20, "easy", 1, player).length, MAX_BOTS);
  r.eq("same seed, same field", buildBotRacers(7, "medium", 99, player), buildBotRacers(7, "medium", 99, player));
  r.ok(
    "different seeds differ",
    JSON.stringify(buildBotRacers(7, "medium", 1, player)) !== JSON.stringify(buildBotRacers(7, "medium", 2, player)),
  );
  // v37: eight classes and at most seven bots: one deck has no repeat, and every class turns up over a few seeds
  r.ok(
    "a field of 7 has 7 different classes (one deck, no repeat)",
    new Set(buildBotRacers(7, "medium", 5, player).map((b) => b.carClass)).size === Math.min(7, CAR_CLASSES.length),
  );
  r.ok(
    "all classes appear over fields of 7 from a few seeds",
    new Set([1, 2, 3, 4, 5, 6].flatMap((sd) => buildBotRacers(7, "medium", sd, player).map((b) => b.carClass))).size ===
      CAR_CLASSES.length,
  );
  r.ok("unknown difficulty falls back", buildBotRacers(1, "nope" as never, 1)[0]!.ai?.difficulty === "medium");
  r.ok("difficulties are a known list", BOT_DIFFICULTIES.length === 4);
}

/** The missile lock query the bots share with HomingMissile: range, cone, nearest, never the owner. */
function lockChecks(r: UnitRecorder): void {
  const car = (x: number, z: number, fx = 0, fz = 1) => ({ position: { x, z }, forward: { x: fx, z: fz } });
  const me = car(0, 0);
  const range = TUNING.missile.lockRange;
  const cone = TUNING.missile.lockConeDeg;
  const at = (dist: number, deg: number) =>
    car(Math.sin((deg * Math.PI) / 180) * dist, Math.cos((deg * Math.PI) / 180) * dist);
  const ahead = at(50, 0);
  r.ok("a car straight ahead is locked", missileLockTarget(me, [me, ahead]) === ahead);
  r.ok("never the owner", missileLockTarget(me, [me]) === null);
  r.ok("behind: no lock", missileLockTarget(me, [me, at(50, 180)]) === null);
  r.ok("beside at 90 degrees: no lock", missileLockTarget(me, [me, at(30, 90)]) === null);
  r.ok("inside the cone edge", missileLockTarget(me, [me, at(60, cone - 1)]) !== null);
  r.ok("outside the cone edge", missileLockTarget(me, [me, at(60, cone + 1)]) === null);
  r.ok("inside the range", missileLockTarget(me, [me, at(range - 1, 0)]) !== null);
  r.ok("outside the range", missileLockTarget(me, [me, at(range + 1, 0)]) === null);
  const near = at(40, 10);
  const far = at(90, 0);
  r.ok("the nearest of two wins", missileLockTarget(me, [me, far, near]) === near);
  const turned = car(0, 0, 1, 0); // facing +x
  r.ok(
    "the cone follows the owner's heading",
    missileLockTarget(turned, [turned, at(50, 90)]) !== null && missileLockTarget(turned, [turned, ahead]) === null,
  );
}

export function lockSuite(): UnitSuite {
  return { name: "unit: missile lock query", run: lockChecks };
}

export function botFieldSuite(): UnitSuite {
  return { name: "unit: bot field and settings", run: botChecks };
}
