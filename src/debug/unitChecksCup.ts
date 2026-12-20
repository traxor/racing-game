// Unit suites: the Grand Prix model (race/cup.ts, cups.ts), its saved run and records, and the same field across races.
import { cupSetupFor } from "../race/cup";
import { memoryStore, getCupRecord, submitCup, CUP_RECORDS_STORAGE_KEY } from "../app/Records";
import { clearCupRun, CUP_RUN_STORAGE_KEY, loadCupRun, saveCupRun } from "../app/cupStore";
import type { RaceResult, Standing } from "../app/AppState";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { mapScale } from "../maps/scale";
import { approxLapSeconds } from "../ui/menu/mapCard";
import { trackLength } from "../ui/menu/menuLogic";
import { dealBots } from "../race/botField";
import {
  applyRace,
  cupTable,
  isCupDone,
  newCupRun,
  nextCupMap,
  playerPlace,
  podium,
  raceScore,
  sanitizeCupRun,
} from "../race/cup";
import type { CupDef, CupRun } from "../race/cup";
import { CUPS, getCup } from "../race/cups";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const NAMES = ["Ann", "Bo", "Cy"];

function standing(name: string, position: number, over: Partial<Standing> = {}): Standing {
  return {
    name,
    isPlayer: name === "You",
    position,
    finished: true,
    totalTime: 60 + position,
    bestLap: 20 + position,
    lapsCompleted: 3,
    gap: position === 1 ? "" : "+1.000",
    stats: { dealt: 0, wrecks: 0, taken: 0, hits: 0 },
    ...over,
  };
}

function result(mapId: string, standings: Standing[]): RaceResult {
  return { mapId, laps: 3, totalTime: 60, lapTimes: [], bestLap: 20, position: 1, standings };
}

const four = (over: Partial<Record<string, Partial<Standing>>> = {}): Standing[] =>
  ["You", ...NAMES].map((n, i) => standing(n, i + 1, over[n]));

const DEF: CupDef = { id: "rookie", name: "t", mapIds: ["test-oval", "test-oval"], laps: [1, 1] };

function fresh(): CupRun {
  return newCupRun(getCup("rookie")!, {
    runId: "r1",
    fieldSeed: 7,
    botNames: NAMES,
    difficulty: "medium",
    carClass: "wasp",
  });
}

function points(r: UnitRecorder): void {
  const t = TUNING.cup;
  r.eq("table 12-9-7-5-4-3-2-1", t.positionPoints, [12, 9, 7, 5, 4, 3, 2, 1]);
  const s = raceScore(four());
  r.eq(
    "positions score the table (+ fastest lap for the first: best lap 21)",
    [s.You!.position, s.Ann!.position, s.Bo!.position, s.Cy!.position],
    [12, 9, 7, 5],
  );
  r.eq("fastest lap bonus goes to the best lap", [s.You!.fastestLap, s.Ann!.fastestLap], [1, 0]);
  r.eq("total = position + bonuses", s.You!.total, 13);
  const ko = raceScore(four({ Cy: { stats: { dealt: 5, wrecks: 9, taken: 0, hits: 1 } } }));
  r.eq("KO bonus is capped", ko.Cy!.ko, t.koCap * t.koBonus);
  r.eq("the most damage dealt scores the bonus", ko.Cy!.damage, 1);
  const tie = raceScore(
    four({
      Bo: { stats: { dealt: 40, wrecks: 0, taken: 0, hits: 1 } },
      Cy: { stats: { dealt: 40, wrecks: 0, taken: 0, hits: 1 } },
    }),
  );
  r.eq("damage tie: the better position", [tie.Bo!.damage, tie.Cy!.damage], [1, 0]);
  r.eq("nobody dealt damage: no bonus", [s.You!.damage, s.Ann!.damage, s.Bo!.damage, s.Cy!.damage], [0, 0, 0, 0]);
  const dnf = raceScore(four({ Cy: { finished: false, gap: "DNF", bestLap: null } }));
  r.eq("a DNF scores no position points", dnf.Cy!.position, 0);
  const early = raceScore(four({ Cy: { finished: false, gap: "Lap 2/3", bestLap: 5 } }));
  r.eq(
    "placed by progress after an early end: keeps the points, no fastest lap",
    [early.Cy!.position, early.Cy!.fastestLap],
    [5, 0],
  );
  const koDnf = raceScore(
    four({ Cy: { finished: false, gap: "DNF", bestLap: null, stats: { dealt: 0, wrecks: 2, taken: 0, hits: 0 } } }),
  );
  r.eq("a DNF keeps its KO bonus", koDnf.Cy!.total, 2);
  const nine = Array.from({ length: 9 }, (_, i) => standing(`P${i}`, i + 1));
  r.eq("beyond the table: 0", raceScore(nine).P8!.position, 0);
}

function tables(r: UnitRecorder): void {
  const run0 = fresh();
  r.eq(
    "a new run has the player and the bots",
    run0.rows.map((x) => x.name),
    ["You", ...NAMES],
  );
  r.eq("next map of a fresh run", nextCupMap(run0), "pinewood-ridge");
  const run1 = applyRace(run0, result("pinewood-ridge", four()), 0);
  r.eq("applyRace advances", run1.raceIndex, 1);
  r.ok("applyRace is pure", run0.raceIndex === 0 && run0.rows[0]!.points === 0);
  r.same("the same race again changes nothing", applyRace(run1, result("pinewood-ridge", four()), 0), run1);
  r.same("a wrong index is refused", applyRace(run1, result("container-port", four()), 3), run1);
  r.same("the wrong map is refused", applyRace(run1, result("sunset-canyon", four()), 1), run1);
  r.eq("next map after one race", nextCupMap(run1), "container-port");
  // tie-breaks: equal points -> wins -> best finish -> damage -> name
  const mk = (rows: Array<Partial<CupRun["rows"][number]> & { name: string }>): CupRun => ({
    ...run0,
    rows: rows.map((x) => ({ isPlayer: false, points: 10, wins: 0, kos: 0, dealt: 0, bestPos: 3, perRace: [], ...x })),
  });
  r.eq(
    "points first",
    cupTable(
      mk([
        { name: "A", points: 5 },
        { name: "B", points: 9 },
      ]),
    ).map((x) => x.name),
    ["B", "A"],
  );
  r.eq(
    "then wins",
    cupTable(mk([{ name: "A" }, { name: "B", wins: 1 }])).map((x) => x.name),
    ["B", "A"],
  );
  r.eq(
    "then best finish",
    cupTable(
      mk([
        { name: "A", bestPos: 3 },
        { name: "B", bestPos: 2 },
      ]),
    ).map((x) => x.name),
    ["B", "A"],
  );
  r.eq(
    "then damage",
    cupTable(
      mk([
        { name: "A", dealt: 10 },
        { name: "B", dealt: 50 },
      ]),
    ).map((x) => x.name),
    ["B", "A"],
  );
  r.eq(
    "then name",
    cupTable(mk([{ name: "B" }, { name: "A" }])).map((x) => x.name),
    ["A", "B"],
  );
  // a whole cup
  let run = run0;
  for (const id of getCup("rookie")!.mapIds) run = applyRace(run, result(id, four()), run.raceIndex);
  r.ok("four races finish the rookie cup", isCupDone(run) && nextCupMap(run) === null && run.raceIndex === 4);
  r.eq(
    "You: four wins of 13",
    [run.rows[0]!.points, run.rows[0]!.wins, run.rows[0]!.perRace],
    [52, 4, [13, 13, 13, 13]],
  );
  r.eq(
    "podium order",
    podium(run).map((x) => x.name),
    ["You", "Ann", "Bo"],
  );
  r.eq("player place", playerPlace(run), 1);
  r.ok(
    "a test def finishes by its own length",
    isCupDone(applyRace({ ...run0, cupId: "rookie" }, result("test-oval", four()), 0, DEF), DEF) === false,
  );
  const setup = cupSetupFor(run1, { mapId: "", laps: 1, mode: "singlePlayer", color: [1, 0, 0] });
  r.eq(
    "the cup setup: next map, locked class, same bots",
    [setup?.mapId, setup?.carClass, setup?.bots?.names, setup?.bots?.dealSeed, setup?.cup?.raceIndex],
    ["container-port", "wasp", NAMES, 7, 1],
  );
  r.eq("the cup setup uses the map's default laps", setup?.laps, getMap("container-port")!.defaultLaps);
  r.eq("no setup once the cup is done", cupSetupFor(run, { mapId: "", laps: 1, mode: "singlePlayer" }), null);
}

function sanitize(r: UnitRecorder): void {
  const run = applyRace(fresh(), result("pinewood-ridge", four()), 0);
  const back = sanitizeCupRun(JSON.parse(JSON.stringify(run)));
  r.eq("a stored run round trips", back, run);
  const bad = (name: string, mut: (o: Record<string, unknown>) => void): void => {
    const o = JSON.parse(JSON.stringify(run)) as Record<string, unknown>;
    mut(o);
    r.eq(`sanitize drops: ${name}`, sanitizeCupRun(o), null);
  };
  r.eq(
    "garbage",
    [sanitizeCupRun(null), sanitizeCupRun("x"), sanitizeCupRun(42), sanitizeCupRun({})],
    [null, null, null, null],
  );
  bad("unknown cup", (o) => (o.cupId = "nope"));
  bad("version", (o) => (o.version = 99));
  bad("race index too high", (o) => (o.raceIndex = 9));
  bad("NaN points", (o) => ((o.rows as Array<Record<string, unknown>>)[0]!.points = Number.NaN));
  bad("perRace length", (o) => ((o.rows as Array<Record<string, unknown>>)[1]!.perRace = []));
  bad("a row for another name", (o) => ((o.rows as Array<Record<string, unknown>>)[2]!.name = "Zed"));
  bad("bot count", (o) => (o.botCount = 5));
  bad("difficulty", (o) => (o.difficulty = "godlike"));
  bad("car class", (o) => (o.carClass = "tank"));
  bad("negative seed", (o) => (o.fieldSeed = -1));
  bad("no run id", (o) => (o.runId = ""));
  bad("player name as a bot", (o) => (o.botNames = ["You", "Bo", "Cy"]));
}

function storage(r: UnitRecorder): void {
  const store = memoryStore();
  r.eq("no saved run", loadCupRun(store), null);
  const run = applyRace(fresh(), result("pinewood-ridge", four()), 0);
  saveCupRun(store, run);
  r.eq("saved run loads", loadCupRun(store), run);
  clearCupRun(store);
  r.eq("cleared", loadCupRun(store), null);
  store.setItem(CUP_RUN_STORAGE_KEY, "{not json");
  r.eq("unreadable save", loadCupRun(store), null);
  r.eq("own keys", [CUP_RUN_STORAGE_KEY, CUP_RECORDS_STORAGE_KEY], ["racing-game.cup-run", "racing-game.cups"]);
}

function records(r: UnitRecorder): void {
  const s = memoryStore();
  r.eq("no record yet", getCupRecord(s, "rookie", "medium"), null);
  const a = submitCup(s, { cupId: "rookie", difficulty: "medium", carClass: "wasp" }, 40, 2);
  r.eq("the first run is the best", [a.isBest, a.previousBestPoints], [true, null]);
  const b = submitCup(s, { cupId: "rookie", difficulty: "medium", carClass: "lance" }, 30, 1);
  r.eq(
    "fewer points is not a best, but the place and win count",
    [b.isBest, b.record.bestPoints, b.record.bestPlace, b.record.timesWon, b.record.played, b.record.bestClass],
    [false, 40, 1, 1, 2, "wasp"],
  );
  const c = submitCup(s, { cupId: "rookie", difficulty: "medium", carClass: "lance" }, 50, 1);
  r.eq(
    "more points: best with its class",
    [c.isBest, c.record.bestPoints, c.record.bestClass, c.record.timesWon],
    [true, 50, "lance", 2],
  );
  r.eq("records are per difficulty", getCupRecord(s, "rookie", "hard"), null);
  r.eq("and per cup", getCupRecord(s, "city", "medium"), null);
  r.eq("read back", getCupRecord(s, "rookie", "medium")?.played, 3);
  s.setItem(CUP_RECORDS_STORAGE_KEY, "garbage");
  r.eq("a broken store reads empty", getCupRecord(s, "rookie", "medium"), null);
}

function budgets(r: UnitRecorder): void {
  r.eq(
    "four cups",
    CUPS.map((c) => c.id),
    ["rookie", "city", "hazard", "endurance"],
  );
  for (const c of CUPS) {
    r.eq(`${c.id}: four maps`, c.mapIds.length, 4);
    const maps = c.mapIds.map((id) => getMap(id));
    r.ok(
      `${c.id}: every map exists and is a menu map`,
      maps.every((m) => m !== undefined),
    );
    const grand = maps.filter((m) => m && mapScale(m) === "grand").length;
    r.ok(`${c.id}: at most ${TUNING.cup.maxGrandMaps} grand map`, grand <= TUNING.cup.maxGrandMaps, String(grand));
    let seconds = 0;
    maps.forEach((m, i) => {
      if (m) seconds += approxLapSeconds(trackLength(m.controlPoints)) * (c.laps?.[i] ?? m.defaultLaps);
    });
    r.ok(
      `${c.id}: total racing time ${Math.round(seconds / 60)} min within ${TUNING.cup.maxCupMinutes}`,
      seconds <= TUNING.cup.maxCupMinutes * 60 && seconds >= 8 * 60,
      String(seconds),
    );
  }
}

function field(r: UnitRecorder): void {
  const run = fresh();
  const base = {
    mapId: "",
    laps: 1,
    mode: "singlePlayer" as const,
    color: [0.1, 0.2, 0.3] as [number, number, number],
  };
  const a = cupSetupFor(run, base)!;
  const b = cupSetupFor(applyRace(run, result("pinewood-ridge", four()), 0), base)!;
  const deal = (s: typeof a, seed: number) =>
    dealBots(s.bots!, s.color, () => seed).map((x) => [x.name, x.carClass, x.color, x.look]);
  r.eq("same field across races: names, classes, paints, looks (whatever the fresh seed)", deal(a, 1), deal(b, 999));
  const plain = { count: 3, difficulty: "medium" as const, names: NAMES };
  r.ok(
    "without a deal seed the fresh seed changes the field",
    JSON.stringify(dealBots(plain, undefined, () => 1)) !== JSON.stringify(dealBots(plain, undefined, () => 2)),
  );
  r.eq(
    "bots wear the cup's names",
    dealBots(a.bots!, undefined, () => 1).map((x) => x.name),
    NAMES,
  );
}

export function cupSuites(): UnitSuite[] {
  return [
    { name: "unit: cup points and bonuses", run: points },
    { name: "unit: cup applyRace, table and tie-breaks", run: tables },
    { name: "unit: cup sanitize", run: sanitize },
    { name: "unit: cup saved run", run: storage },
    { name: "unit: cup records", run: records },
    { name: "unit: cup map budget", run: budgets },
    { name: "unit: cup same field across races", run: field },
  ];
}
