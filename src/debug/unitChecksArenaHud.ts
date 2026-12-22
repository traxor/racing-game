// unit: arena HUD (docs/PLAN-v40-battle-arena.md WP4): the top-right block's words, the scoreboard cells, the results columns and
// the Mode row of the setup model. Pure logic, no DOM.
import { arenaCashKey, earningsForResult, raceCashKey } from "../app/raceCash";
import type { RaceResult } from "../app/AppState";
import { arenaBoardText, clockText } from "../ui/hud/arenaBoard";
import { wreckBannerSub } from "../ui/hud/Hud";
import { arenaLivesText, buildScoreboardRows } from "../ui/hud/scoreboardModel";
import { arenaHeadline, arenaResultCells, arenaResultColumns } from "../ui/menu/arenaResultsModel";
import { buildSetupModel, setupMapOf } from "../ui/menu/raceSetupModel";
import type { SetupInput, SetupMap } from "../ui/menu/raceSetupModel";
import { SCRAPYARD } from "../maps/scrapyardArena";
import { ARENA_MAPS, DEV_MAPS, MAPS, menuMaps } from "../maps";
import { lobbyMapAllowed } from "../server/GameServer";
import { defaultCarLook } from "../vehicle/carLook";
import type { ArenaHud, ArenaResult } from "../arena/arenaMatch";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const hud = (over: Partial<ArenaHud> = {}): ArenaHud => ({
  mode: "lastStanding",
  lives: 2,
  maxLives: 3,
  kos: 4,
  deaths: 1,
  rank: 2,
  aliveCount: 5,
  racerCount: 8,
  clockS: 125,
  out: false,
  ...over,
});

function board(r: UnitRecorder): void {
  const a = arenaBoardText(hud());
  r.eq("last standing: lives dots and the alive count", [a.top, a.line, a.urgent], ["LIVES ●●○", "5 ALIVE", false]);
  r.eq("rank pieces", [a.rank, a.rankSuffix, a.of], ["2", "nd", "/ 8"]);
  const two = arenaBoardText(hud({ aliveCount: 2 }));
  r.eq("the last two: FINAL TWO, urgent", [two.line, two.urgent], ["FINAL TWO", true]);
  const out = arenaBoardText(hud({ lives: 0, out: true, aliveCount: 2, rank: 5 }));
  r.eq("out of lives reads OUT and no final-two pulse", [out.top, out.urgent], ["OUT", false]);
  const ko = arenaBoardText(hud({ mode: "koRace", maxLives: 0, lives: 0, clockS: 134.2 }));
  r.eq("KO race: KO count and the clock", [ko.top, ko.line, ko.urgent], ["KO 4", "2:15 LEFT", false]);
  r.ok("KO race pulses in the last ten seconds", arenaBoardText(hud({ mode: "koRace", clockS: 9.5 })).urgent);
  r.ok("and not at zero", !arenaBoardText(hud({ mode: "koRace", clockS: 0 })).urgent);
  r.eq("clock rounds up", [clockText(0.2), clockText(61), clockText(-3)], ["0:01", "1:01", "0:00"]);
  r.eq("no rank yet reads a dash", arenaBoardText(hud({ rank: 0 })).rank, "-");
}

function wreckBanner(r: UnitRecorder): void {
  const s = { wrecked: true, wreckRespawnIn: 1.4, phase: "racing" };
  r.eq("a race wreck counts down", wreckBannerSub(s), "Respawning in 2...");
  r.eq("with lives left it counts down too", wreckBannerSub({ ...s, arena: { out: false } }), "Respawning in 2...");
  const out = { ...s, wreckRespawnIn: -5, arena: { out: true } };
  r.eq("out of lives: no countdown", wreckBannerSub(out), "ELIMINATED");
  r.eq("out of lives, match over: no banner under FINISH", wreckBannerSub({ ...out, phase: "finished" }), null);
  r.eq("not wrecked: no banner", wreckBannerSub({ ...s, wrecked: false }), null);
}

function scoreboard(r: UnitRecorder): void {
  r.eq("lives cell", [arenaLivesText("lastStanding", 3, { lives: 2, deaths: 1, out: false })], ["●●○"]);
  r.eq("out cell", arenaLivesText("lastStanding", 3, { lives: 0, deaths: 3, out: true }), "OUT");
  r.eq("KO race shows deaths", arenaLivesText("koRace", 0, { lives: 0, deaths: 4, out: false }), "4");
  const st = (name: string, position: number) => ({
    name,
    position,
    finished: false,
    totalTime: null,
    bestLap: null,
    lapsCompleted: 0,
  });
  const rows = buildScoreboardRows({
    standings: [st("A", 1), st("B", 2)],
    order: [0, 1],
    totalLaps: 1,
    damage: () => ({ dealt: 10, wrecks: 1 }),
    latency: null,
    youRacer: 0,
    viewRacer: 0,
    colors: [],
    arena: {
      mode: "lastStanding",
      maxLives: 3,
      of: (i) =>
        i === 0 ? { lives: 1, deaths: 2, rank: 2, out: false } : { lives: 3, deaths: 0, rank: 1, out: false },
    },
  });
  r.eq(
    "arena rows sort by the arena rank",
    rows.map((x) => x.name),
    ["B", "A"],
  );
  r.eq(
    "arena cells: lives and deaths",
    [rows[1]!.lap, rows[1]!.best, rows[0]!.arenaMode],
    ["●○○", "2", "lastStanding"],
  );
}

function results(r: UnitRecorder): void {
  r.eq(
    "last standing columns",
    arenaResultColumns("lastStanding").map((c) => c.label),
    ["KO", "Deaths", "Survived", "DMG"],
  );
  r.eq(
    "KO race columns",
    arenaResultColumns("koRace").map((c) => c.label),
    ["KO", "Deaths", "DMG"],
  );
  const res: ArenaResult = {
    mode: "lastStanding",
    ending: "last",
    rows: [
      { racer: 1, kos: 5, deaths: 1, lives: 2, outAtS: null, dmg: 300 },
      { racer: 0, kos: 1, deaths: 3, lives: 0, outAtS: 92, dmg: 80 },
    ],
  };
  r.eq("winner row cells", arenaResultCells(res, 0), ["5", "1", "Alive", "300"]);
  r.eq("out row shows when it fell", arenaResultCells(res, 1), ["1", "3", "1:32", "80"]);
  r.eq("no row, no cells", arenaResultCells(res, 9), []);
  r.eq("headline names the winner", arenaHeadline(res, "Ada"), "Ada is the last car standing");
  r.eq("the cap decides", arenaHeadline({ ...res, ending: "cap" }, "Ada"), "Ada wins on lives at the time cap");
  r.eq("KO race headline", arenaHeadline({ ...res, mode: "koRace", ending: "cap" }, "Ada"), "Ada wins on KOs");
  r.eq("ended early", arenaHeadline({ ...res, ending: "early" }, "Ada"), "Match ended early: Ada was ahead");
  r.eq(
    "a KO race ended early",
    arenaHeadline({ ...res, mode: "koRace", ending: "early" }, "Ada"),
    "Match ended early: Ada was ahead",
  );
  r.eq(
    "a draw names both",
    arenaHeadline({ ...res, ending: "draw", drawn: ["Ada", "Bo"] }, "Ada"),
    "Draw: Ada and Bo went out together",
  );
  r.eq(
    "a draw of three",
    arenaHeadline({ ...res, ending: "draw", drawn: ["Ada", "Bo", "Cy"] }, "Ada"),
    "Draw: Ada, Bo and Cy went out together",
  );
  r.eq("solo, out of lives", arenaHeadline({ ...res, ending: "wiped" }, "Ada"), "Ada ran out of lives");
  r.eq("nobody", arenaHeadline(res, null), "No winner");
  r.eq(
    'the player is "You": the verb follows',
    [
      arenaHeadline(res, "You"),
      arenaHeadline({ ...res, ending: "cap" }, "You"),
      arenaHeadline({ ...res, mode: "koRace", ending: "cap" }, "You"),
      arenaHeadline({ ...res, ending: "early" }, "You"),
    ],
    [
      "You are the last car standing",
      "You win on lives at the time cap",
      "You win on KOs",
      "Match ended early: You were ahead",
    ],
  );
}

function setup(r: UnitRecorder): void {
  const race: SetupMap = setupMapOf(SCRAPYARD);
  const base: SetupInput = {
    mode: "offline",
    maps: [race],
    selectedMapId: race.id,
    laps: 3,
    bots: { count: 5, difficulty: "medium" },
    players: [],
    myId: 1,
    hostId: 1,
    car: { classId: "striker", look: defaultCarLook([0.1, 0.2, 0.3]), isDefault: true },
  };
  r.ok("an arena map reads as one on its rail row", buildSetupModel(base).rail[0]!.arena);
  r.eq(
    "its size label is Arena, with no lap time",
    [buildSetupModel(base).rail[0]!.sizeLabel, buildSetupModel(base).rail[0]!.lapText],
    ["Arena", ""],
  );
  r.eq("no arena input, no Mode row", buildSetupModel(base).settings.arena, null);
  const m = buildSetupModel({ ...base, arena: { mode: "koRace", lives: 3, durationS: 180 } });
  r.eq("the mode and options pass through", m.settings.arena, { mode: "koRace", lives: 3, durationS: 180 });
}

/** Online stays free of the arena until WP5: the lobby rail, the server's accepted maps and the next-race rotation. */
function online(r: UnitRecorder): void {
  // every map with an arena, the dev ones too
  const ids = [...ARENA_MAPS, ...DEV_MAPS.filter((m) => m.arena)].map((m) => m.id);
  r.ok("there is a dev arena to refuse", ids.includes("arena-test"));
  r.ok(
    "the lobby / race rail (arena = false) lists no arena map, in debug or not",
    [false, true].every((dbg) =>
      menuMaps(dbg)
        .filter((m) => !m.arena)
        .every((m) => !ids.includes(m.id)),
    ),
  );
  r.ok(
    "the server refuses an arena map for setMap / vote, with or without --debug",
    ids.every((id) => !lobbyMapAllowed(id, false) && !lobbyMapAllowed(id, true)),
  );
  r.ok(
    "the server still accepts every race map",
    MAPS.every((m) => lobbyMapAllowed(m.id, false)),
  );
  r.ok(
    "the next-race rotation (MAPS order) has no arena",
    MAPS.every((m) => !ids.includes(m.id)),
  );
  const m = buildSetupModel({
    mode: "host",
    maps: MAPS.slice(0, 2).map(setupMapOf),
    selectedMapId: MAPS[0]!.id,
    laps: 3,
    bots: { count: 0, difficulty: "medium" },
    players: [],
    myId: 1,
    hostId: 1,
    car: { classId: "striker", look: defaultCarLook([0.1, 0.2, 0.3]), isDefault: true },
  });
  r.eq("the online lobby has no Mode row", m.settings.arena, null);
}

/** An arena match pays KO, damage and a placement line (no Finish / Clean race) under its own key. */
function cash(r: UnitRecorder): void {
  const res = {
    mapId: "scrapyard",
    laps: 1,
    totalTime: 0,
    lapTimes: [],
    bestLap: null,
    position: 1,
    standings: [
      {
        name: "You",
        isPlayer: true,
        position: 1,
        finished: true,
        totalTime: null,
        bestLap: null,
        lapsCompleted: 0,
        gap: "",
      },
      {
        name: "B",
        isPlayer: false,
        position: 2,
        finished: false,
        totalTime: null,
        bestLap: null,
        lapsCompleted: 0,
        gap: "",
      },
    ],
    myStats: { dealt: 200, blocked: 0, hits: 5, wrecks: 4, taken: 30, selfDamage: 0, wrecked: 1, byWeapon: {} },
  } as unknown as RaceResult;
  const e = earningsForResult(res, { gameMode: "lastStanding", matchSeconds: 180 })!;
  const ids = e.lines.map((l) => l.id);
  r.ok(
    "arena lines: position, damage, wrecks",
    ids.includes("position") && ids.includes("damage") && ids.includes("ko"),
  );
  r.ok("no Finish or Clean race line in an arena", !ids.includes("finish") && !ids.includes("clean"));
  const race = earningsForResult(res, {})!;
  r.ok(
    "the same result as a race pays a Finish line",
    race.lines.some((l) => l.id === "finish"),
  );
  r.ok(
    "a better arena standing pays more",
    e.total >
      earningsForResult({ ...res, position: 2 } as RaceResult, { gameMode: "lastStanding", matchSeconds: 180 })!.total,
  );
  r.eq(
    "keys: its own prefix",
    [arenaCashKey("scrapyard", 5), raceCashKey("scrapyard", 5)],
    ["arena:scrapyard:5", "race:scrapyard:5"],
  );
}

export function arenaHudSuites(): UnitSuite[] {
  return [
    { name: "unit: arena HUD board", run: board },
    { name: "unit: arena HUD wreck banner", run: wreckBanner },
    { name: "unit: arena HUD scoreboard", run: scoreboard },
    { name: "unit: arena HUD results", run: results },
    { name: "unit: arena HUD setup", run: setup },
    { name: "unit: arena online stays closed", run: online },
    { name: "unit: arena cash", run: cash },
  ];
}
