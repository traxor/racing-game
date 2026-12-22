// Unit suites: the Grand Prix model (race/cup.ts, cups.ts), its saved run and records, and the same field across races.
import { cupBotCount, cupHasOpponents, cupSetupFor } from "../race/cup";
import { memoryStore, getCupRecord, submitCup, cupRecordKey, CUP_RECORDS_STORAGE_KEY } from "../app/Records";
import {
  clearCupRun,
  CUP_RUN_STORAGE_KEY,
  finishCup,
  cupHintSeen,
  loadCupRun,
  markCupHintSeen,
  saveCupRun,
} from "../app/cupStore";
import { DEFAULT_SETTINGS } from "../app/AppState";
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
  cupReplayArgs,
  cupUpgrades,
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
import { FEATURE_PREVIEW, featureVisible } from "../app/featurePreview";
import {
  cupCards,
  cupBestText,
  cupResultsActions,
  continueLabel,
  nextRaceLabel,
  standingsPanelModel,
} from "../ui/menu/cupModel";
import { cupEarnings } from "../race/cupCash";
import { ordinalWord } from "../race/cupText";
import { cupHintLines, podiumModel } from "../ui/menu/cupModel";
import { awardCash } from "../app/Progress";
import { classDefaultLook } from "../vehicle/carLook";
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

function viewModel(r: UnitRecorder): void {
  const cards = cupCards();
  r.eq(
    "a card per cup",
    cards.map((c) => c.id),
    CUPS.map((c) => c.id),
  );
  r.ok(
    "every card lists its four races with laps and a lap time",
    cards.every((c) => c.races.length === 4 && c.races.every((x) => x.laps >= 1 && /^\d+:\d\d$/.test(x.lapText))),
  );
  r.ok(
    "minutes are within the cup budget",
    cards.every((c) => c.minutes >= 8 && c.minutes <= TUNING.cup.maxCupMinutes + 1),
  );
  const hazard = cards.find((c) => c.id === "hazard")!;
  r.eq(
    "hazard cup laps follow its override",
    hazard.races.map((x) => x.laps),
    [4, 2, 2, 3],
  );

  const run0 = fresh();
  const rookie = getCup("rookie")!;
  const m0 = rookie.mapIds[0]!;
  r.eq("no panel before the first race", standingsPanelModel(run0, run0), null);
  const run1 = applyRace(run0, result(m0, four()));
  const p1 = standingsPanelModel(run1, run0)!;
  r.eq(
    "after race one: no arrows",
    p1.rows.map((x) => x.changeText),
    ["", "", "", ""],
  );
  r.eq(
    "race one: the winner leads with the split",
    [p1.rows[0]!.name, p1.rows[0]!.place, p1.rows[0]!.parts.startsWith("12")],
    ["You", 1, true],
  );
  r.eq("next label", p1.nextText, nextRaceLabel(run1));
  r.eq("next label text", nextRaceLabel(run1), `Next: ${getMap(rookie.mapIds[1]!)!.name} (race 2 of 4)`);
  // race two: the last place wins, the table turns over
  const flipped = ["Cy", "Bo", "Ann", "You"].map((n, i) => standing(n, i + 1));
  const run2 = applyRace(run1, result(rookie.mapIds[1]!, flipped));
  const p2 = standingsPanelModel(run2, run1)!;
  const you = p2.rows.find((x) => x.name === "You")!;
  r.eq("the player's place", [you.place, p2.rows.length], [playerPlace(run2), 4]);
  r.eq(
    "rows sorted by points",
    p2.rows.map((x) => x.points),
    [...p2.rows.map((x) => x.points)].sort((a, b) => b - a),
  );
  const cy = p2.rows.find((x) => x.name === "Cy")!;
  r.ok("a car that rose shows an up arrow", cy.change > 0 && cy.changeText.startsWith("\u25b2"), cy.changeText);
  r.eq(
    "the arrows add up to zero",
    p2.rows.reduce((a, x) => a + x.change, 0),
    0,
  );
  r.eq("not done after race two", [p2.done, p2.raceNo], [false, 2]);
  const finalRun = { ...run2, raceIndex: 4 };
  r.eq(
    "done: no next text",
    [standingsPanelModel(finalRun, run2, rookie)!.done, nextRaceLabel(finalRun)],
    [true, null],
  );

  r.eq("results footer mid cup", cupResultsActions(run1), {
    next: true,
    restart: false,
    playAgain: false,
    leaveLabel: "Leave cup",
    leavePrimary: false,
  });
  r.eq("results footer at the end: no Next, no Restart", cupResultsActions(finalRun), {
    next: false,
    restart: false,
    playAgain: true,
    leaveLabel: "Back to Menu",
    leavePrimary: true,
  });
  r.eq("continue line", continueLabel(run1), "Rookie Cup \u00b7 race 2 of 4");
  r.eq("no record: no line", cupBestText(null), null);
  r.eq(
    "best text",
    cupBestText({ bestPoints: 41, bestPlace: 1, timesWon: 2, played: 5 }),
    "Best 41 pts \u00b7 1st \u00b7 won 2 of 5",
  );
  r.eq(
    "the best text names the class that set it",
    cupBestText({ bestPoints: 41, bestPlace: 1, timesWon: 2, played: 5, bestClass: "striker" }),
    "Best 41 pts \u00b7 1st \u00b7 Striker \u00b7 won 2 of 5",
  );
}

function hint(r: UnitRecorder): void {
  const store = memoryStore();
  r.eq("the hint is unseen on a fresh profile", cupHintSeen(store), false);
  markCupHintSeen(store);
  r.eq("... seen once a cup was started", cupHintSeen(store), true);
  const lines = cupHintLines();
  r.eq("three hint lines", lines.length, 3);
  const t = TUNING.cup;
  r.ok(
    "the hint quotes the tuning numbers",
    lines[0]!.includes(`${t.positionPoints[0]}, ${t.positionPoints[1]}`) &&
      lines[1]!.includes(`+${t.koBonus}`) &&
      lines[1]!.includes(`${t.koCap} a race`),
    lines.join(" | "),
  );
}

function podiumAndCash(r: UnitRecorder): void {
  r.eq("ordinals", [1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinalWord), [
    "1st",
    "2nd",
    "3rd",
    "4th",
    "11th",
    "12th",
    "13th",
    "21st",
    "22nd",
  ]);
  const win = cupEarnings(1, "hard");
  r.eq(
    "1st: completion plus the winner's pay at hard (x1)",
    win.map((l) => [l.id, l.amount]),
    [
      ["cupDone", 600],
      ["cupPlace", 2000],
    ],
  );
  r.eq(
    "2nd and 3rd are paid less",
    [cupEarnings(2, "hard")[1]!.amount, cupEarnings(3, "hard")[1]!.amount],
    [1200, 700],
  );
  r.eq(
    "4th and below: completion only",
    cupEarnings(4, "hard").map((l) => l.id),
    ["cupDone"],
  );
  r.ok(
    "easy pays less than expert",
    cupEarnings(1, "easy").reduce((a, l) => a + l.amount, 0) <
      cupEarnings(1, "expert").reduce((a, l) => a + l.amount, 0),
  );
  r.ok(
    "every line is a whole number >= 0",
    [1, 2, 3, 8].every((p) => cupEarnings(p, "medium").every((l) => Number.isInteger(l.amount) && l.amount >= 0)),
  );
  const s = memoryStore();
  const a = awardCash(s, "cup:r1", cupEarnings(1, "medium"));
  const b = awardCash(s, "cup:r1", cupEarnings(1, "medium"));
  r.eq("paid once per run id", [a.total, b.total, b.balance], [a.total, a.total, a.balance]);

  // a finished cup: the player wins both races, then the table is final
  const run0 = fresh();
  const maps = getCup("rookie")!.mapIds;
  let run = run0;
  maps.forEach((id, i) => (run = applyRace(run, result(id, four()), i)));
  const pm = podiumModel(run, { isBest: true, bestPoints: 48, previousBestPoints: null });
  r.eq(
    "podium: the player on top",
    [pm.spots.map((x) => x.name)[0], pm.spots.length, pm.spots[0]!.isPlayer],
    ["You", 3, true],
  );
  r.eq("player line", pm.playerLine, `You finished 1st with ${run.rows.find((x) => x.isPlayer)!.points} points`);
  r.eq("first record line", pm.recordLine, "First cup record: 48 pts");
  r.eq(
    "better record line",
    podiumModel(run, { isBest: true, bestPoints: 48, previousBestPoints: 35 }).recordLine,
    "New cup record: 48 pts (was 35)",
  );
  r.eq(
    "no new best",
    podiumModel(run, { isBest: false, bestPoints: 52, previousBestPoints: 52 }).recordLine,
    "Cup best: 52 pts",
  );
  r.eq("no stored record", podiumModel(run).recordLine, null);
}

function lookInRun(r: UnitRecorder): void {
  const look = classDefaultLook("lance");
  const run = newCupRun(getCup("rookie")!, {
    runId: "l1",
    fieldSeed: 1,
    botNames: NAMES,
    difficulty: "medium",
    carClass: "lance",
    look,
  });
  r.eq("the look is stored in the run", run.look, look);
  r.ok("... as a copy", run.look !== look);
  const s = memoryStore();
  saveCupRun(s, run);
  r.eq("... and survives the saved run", loadCupRun(s)?.look, look);
  r.eq(
    "a run without a look (saved before WP3) still loads",
    sanitizeCupRun({ ...fresh(), look: undefined })?.look,
    undefined,
  );
  r.ok(
    "a broken look is repaired, never a crash",
    sanitizeCupRun({ ...run, look: { paint: "x" } })?.look !== undefined,
  );
}

function upgradesChoice(r: UnitRecorder): void {
  const on = fresh();
  r.eq("a new run is upgraded by default", [on.upgrades, cupUpgrades(on)], [true, true]);
  const stock = newCupRun(getCup("rookie")!, {
    runId: "r2",
    fieldSeed: 7,
    botNames: NAMES,
    difficulty: "medium",
    carClass: "wasp",
    upgrades: false,
  });
  r.eq("a stock run keeps its choice", [stock.upgrades, cupUpgrades(stock)], [false, false]);
  r.eq("Play again replays a stock cup as stock", cupReplayArgs(stock), [stock.cupId, false]);
  r.eq("... and an upgraded one upgraded", cupReplayArgs(on), [on.cupId, true]);
  r.eq("the choice survives a save and load", sanitizeCupRun(JSON.parse(JSON.stringify(stock)))?.upgrades, false);
  const old = JSON.parse(JSON.stringify(on)) as Record<string, unknown>;
  delete old.upgrades;
  const loaded = sanitizeCupRun(old);
  r.eq(
    "a run saved before the choice loads as on",
    [loaded?.upgrades, loaded ? cupUpgrades(loaded) : null],
    [true, true],
  );
  r.eq("... and the saved store keeps stock stock", loadCupRun(saveAndStore(stock))?.upgrades, false);
  // the setup follows the run, whatever the setting is later
  const base = { mapId: "", laps: 1, mode: "singlePlayer" as const, upgrades: !cupUpgrades(stock) };
  r.eq("cupSetupFor applies a stock run over a setup that says on", cupSetupFor(stock, base, DEF)?.upgrades, false);
  r.eq(
    "cupSetupFor applies an upgraded run over a setup that says stock",
    cupSetupFor(on, { ...base, upgrades: false }, DEF)?.upgrades,
    true,
  );
  r.eq(
    "... for every race of the cup",
    [0, 1].map((i) => cupSetupFor({ ...stock, raceIndex: i }, base, DEF)?.upgrades),
    [false, false],
  );
  // records: stock and upgraded are separate per cup, old records are upgraded
  const s = memoryStore();
  submitCup(s, { cupId: "rookie", difficulty: "medium", carClass: "wasp" }, 40, 2);
  r.eq(
    "an upgraded cup is the plain record (old records count as upgraded)",
    getCupRecord(s, "rookie", "medium", true)?.bestPoints,
    40,
  );
  r.eq("stock has none yet", getCupRecord(s, "rookie", "medium", false), null);
  const st = submitCup(s, { cupId: "rookie", difficulty: "medium", carClass: "lance", upgrades: false }, 25, 3);
  r.eq("the first stock cup is a best of its own", [st.isBest, st.previousBestPoints], [true, null]);
  r.eq(
    "the two records stay apart",
    [getCupRecord(s, "rookie", "medium", true)?.bestPoints, getCupRecord(s, "rookie", "medium", false)?.bestPoints],
    [40, 25],
  );
  r.eq("a record made with no field is upgraded", cupRecordKey("rookie", "medium"), "rookie:medium");
  r.eq(
    "the records line says which one",
    [
      cupBestText({ bestPoints: 9, bestPlace: 2, timesWon: 0, played: 1 }, false),
      cupBestText({ bestPoints: 9, bestPlace: 2, timesWon: 0, played: 1 }, true),
    ],
    ["Best 9 pts \u00b7 2nd \u00b7 won 0 of 1 \u00b7 Stock", "Best 9 pts \u00b7 2nd \u00b7 won 0 of 1 \u00b7 Upgraded"],
  );
  r.eq("the continue line names a stock cup", continueLabel(stock).endsWith("\u00b7 Stock"), true);
}

function saveAndStore(run: CupRun): ReturnType<typeof memoryStore> {
  const s = memoryStore();
  saveCupRun(s, run);
  return s;
}

function opponents(r: UnitRecorder): void {
  r.eq("no bots in the settings: a cup takes the default field, else the player's count", [0, 1, 7].map(cupBotCount), [
    DEFAULT_SETTINGS.botCount,
    1,
    7,
  ]);
  r.ok("... and the default is a field", DEFAULT_SETTINGS.botCount > 0);

  const maps = getCup("rookie")!.mapIds;
  const finish = (names: string[]): { run: CupRun; paid: string[]; store: ReturnType<typeof memoryStore> } => {
    let run = newCupRun(getCup("rookie")!, {
      runId: "solo",
      fieldSeed: 1,
      botNames: names,
      difficulty: "expert",
      carClass: "striker",
    });
    const field = ["You", ...names].map((n, i) => standing(n, i + 1));
    maps.forEach((id, i) => (run = applyRace(run, result(id, field), i)));
    return { run, paid: [], store: saveAndStore(run) };
  };
  const pay =
    (paid: string[], store: ReturnType<typeof memoryStore>) =>
    (key: string, lines: Parameters<typeof awardCash>[2]) => {
      paid.push(key);
      return awardCash(store, key, lines);
    };

  // a run saved with no bots before the rule: still loads and finishes
  const solo = finish([]);
  r.eq("a saved run without bots can still be continued", loadCupRun(solo.store)?.botCount, 0);
  r.ok("... but has no opponents", !cupHasOpponents(solo.run));
  const none = finishCup(solo.store, solo.run, pay(solo.paid, solo.store));
  r.eq("no bots: no cup cash, no record", [none, solo.paid], [{}, []]);
  r.eq(
    "... nothing stored, the save is gone",
    [getCupRecord(solo.store, "rookie", "expert"), loadCupRun(solo.store)],
    [null, null],
  );

  const field = finish(NAMES);
  const won = finishCup(field.store, field.run, pay(field.paid, field.store));
  r.eq("with bots: paid once under the run and recorded", [field.paid, won.record?.isBest], [["cup:solo"], true]);
  r.ok("... the receipt is returned", (won.cash?.total ?? 0) > 0);
  r.eq("... the record is stored", getCupRecord(field.store, "rookie", "expert")?.timesWon, 1);
}

function gating(r: UnitRecorder): void {
  r.eq("grandPrix is shown to players", featureVisible("grandPrix", false), !FEATURE_PREVIEW.grandPrix);
  r.ok("... and in debug", featureVisible("grandPrix", true));
  r.eq("the Grand Prix preview flag is off since WP5", FEATURE_PREVIEW.grandPrix, false);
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
    { name: "unit: cup view model", run: viewModel },
    { name: "unit: cup look in the run", run: lookInRun },
    { name: "unit: cup podium and pay", run: podiumAndCash },
    { name: "unit: cup first-time hint", run: hint },
    { name: "unit: cup upgrades choice", run: upgradesChoice },
    { name: "unit: cup opponents", run: opponents },
    { name: "unit: cup feature gating", run: gating },
  ];
}
