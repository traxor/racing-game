// Unit suites: the client-side sanitisers of the server's lobby and result messages (src/net/lobbyInfo.ts). Pure logic.
import type { RaceResult } from "../app/AppState";
import { LOBBY_DEFAULT_COLOR, sanitizeLobby, sanitizeRaceResult, sanitizeRaceStart } from "../net/lobbyInfo";
import type { RaceStartInfo } from "../net/lobbyInfo";
import type { LobbyInfo } from "../net/protocol";
import { CAR_CLASS_INFO } from "../ui/menu/menuLogic";
import { NextRacePlan, clampLaps, nextRaceDelayMs } from "../server/nextRace";
import { parseClientMessage } from "../server/validate";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** A lobby as GameServer.lobbyInfo() builds it (same key order): a human with a ping, a waiting human, a bot. */
function goodLobby(): LobbyInfo {
  return {
    players: [
      { id: 1, name: "Mara", inRace: true, carClass: "wasp", color: [0.6, 0.05, 0.02], rttMs: 38 },
      { id: 2, name: "Dex", inRace: false, carClass: "bulwark", color: [0.01, 0.2, 0.9] },
      { id: 3, name: "Kite", inRace: true, carClass: "lance", color: [0.3, 0.3, 0.3], bot: "hard" },
    ],
    hostId: 1,
    mapId: "pinewood-ridge",
    laps: 3,
    phase: "race",
  };
}

const withRow = (row: unknown): unknown => ({ ...goodLobby(), players: [row] });

function lobbyChecks(r: UnitRecorder): void {
  const good = goodLobby();
  r.eq("well-formed lobby comes out unchanged", sanitizeLobby(good), good);
  r.eq("the wire message (type field) gives the same lobby", sanitizeLobby({ type: "lobby", ...good }), good);
  r.eq("no player list -> null", sanitizeLobby({ ...good, players: undefined }), null);
  r.eq("players not an array -> null", sanitizeLobby({ ...good, players: { 0: good.players[0] } }), null);
  r.eq("not an object -> null", [sanitizeLobby(null), sanitizeLobby("lobby"), sanitizeLobby(7)], [null, null, null]);

  const rows = sanitizeLobby({ ...good, players: [null, 5, "x", [1], good.players[0]] });
  r.eq(
    "non-object rows dropped",
    rows?.players.map((p) => p.id),
    [1],
  );
  const noId = sanitizeLobby({
    ...good,
    players: [
      { ...good.players[0], id: "1" },
      { ...good.players[1], id: NaN },
    ],
  });
  r.eq("rows without a numeric id dropped", noId?.players.length, 0);

  const cls = sanitizeLobby(withRow({ ...good.players[0], carClass: "x" }))!.players[0]!;
  r.eq("unknown car class -> default class", cls.carClass, "striker");
  r.ok("the menu can name the coerced class", typeof CAR_CLASS_INFO[cls.carClass].name === "string");
  r.eq(
    "missing car class -> default class",
    sanitizeLobby(withRow({ id: 4, name: "A", inRace: true, color: [0.5, 0.5, 0.5] }))!.players[0]!.carClass,
    "striker",
  );

  const grey = [...LOBBY_DEFAULT_COLOR];
  const colorOf = (c: unknown): unknown => sanitizeLobby(withRow({ ...good.players[0], color: c }))!.players[0]!.color;
  r.eq("missing colour -> grey", colorOf(undefined), grey);
  r.eq("two channels -> grey", colorOf([0.1, 0.2]), grey);
  r.eq("non-number channel -> grey", colorOf([0.1, "a", 0.3]), grey);
  r.eq("NaN channel -> grey", colorOf([0.1, NaN, 0.3]), grey);
  r.eq("colour string -> grey", colorOf("#ff0000"), grey);
  r.eq("out-of-range channels clamped to 0..1", colorOf([-1, 0.5, 7]), [0, 0.5, 1]);

  const nameOf = (n: unknown): unknown => sanitizeLobby(withRow({ ...good.players[0], name: n }))!.players[0]!.name;
  r.eq("long name cut to 16 characters", nameOf("ABCDEFGHIJKLMNOPQRSTUVWXYZ"), "ABCDEFGHIJKLMNOP");
  r.eq("name cut by characters, not UTF-16 units", nameOf("\u{1F600}".repeat(20)), "\u{1F600}".repeat(16));
  r.eq("numeric name stringified", nameOf(42), "42");
  r.eq("object name -> Player", nameOf({ evil: true }), "Player");
  r.eq("missing name -> Player", nameOf(undefined), "Player");

  const rowOf = (over: object) => sanitizeLobby(withRow({ ...good.players[0], ...over }))!.players[0]!;
  r.eq("non-boolean inRace -> true", rowOf({ inRace: "no" }).inRace, true);
  r.eq("unknown bot difficulty left out", "bot" in rowOf({ bot: "godlike" }), false);
  r.eq("known bot difficulty kept", rowOf({ bot: "easy" }).bot, "easy");
  r.eq("string ping left out", "rttMs" in rowOf({ rttMs: "38" }), false);
  r.eq("negative ping left out", "rttMs" in rowOf({ rttMs: -5 }), false);
  r.eq("infinite ping left out", "rttMs" in rowOf({ rttMs: Infinity }), false);

  const top = (over: object): LobbyInfo => sanitizeLobby({ ...good, ...over })!;
  r.eq("non-number hostId -> -1 (nobody)", top({ hostId: "1" }).hostId, -1);
  r.eq("non-string mapId -> empty", top({ mapId: 3 }).mapId, "");
  r.eq("bad laps -> 3", [top({ laps: "5" }).laps, top({ laps: 0 }).laps, top({ laps: NaN }).laps], [3, 3, 3]);
  r.eq("unknown phase -> lobby", top({ phase: "over" }).phase, "lobby");
  r.eq("phase race kept", top({ phase: "race" }).phase, "race");
  const many = top({ players: Array.from({ length: 500 }, (_, i) => ({ ...good.players[1], id: i })) });
  r.range("a huge player list is bounded", many.players.length, 1, 64);
}

/** A result as RaceSession.resultFor builds it for an online racer (no record: App adds that offline only). */
function goodResult(): RaceResult {
  return {
    mapId: "pinewood-ridge",
    laps: 2,
    totalTime: 141.25,
    lapTimes: [71.5, 69.75],
    bestLap: 69.75,
    position: 2,
    standings: [
      {
        name: "Mara",
        isPlayer: false,
        position: 1,
        finished: true,
        totalTime: 139.5,
        bestLap: 68.9,
        lapsCompleted: 2,
        gap: "",
        stats: { dealt: 120, wrecks: 1, taken: 40, hits: 6 },
      },
      {
        name: "You",
        isPlayer: true,
        position: 2,
        finished: true,
        totalTime: 141.25,
        bestLap: 69.75,
        lapsCompleted: 2,
        gap: "+1.750",
        stats: { dealt: 30, wrecks: 0, taken: 120, hits: 2 },
      },
      {
        name: "Dex",
        isPlayer: false,
        position: 3,
        finished: false,
        totalTime: null,
        bestLap: null,
        lapsCompleted: 1,
        gap: "DNF",
      },
    ],
    carClass: "wasp",
    myStats: {
      dealt: 30,
      blocked: 5,
      hits: 2,
      wrecks: 0,
      taken: 120,
      selfDamage: 0,
      wrecked: 1,
      byWeapon: { missile: 30 },
    },
    mostDamage: 0,
  };
}

function resultChecks(r: UnitRecorder): void {
  const good = goodResult();
  r.eq("well-formed result comes out unchanged", sanitizeRaceResult(good), good);
  const withRecord: RaceResult = {
    ...good,
    record: {
      previousBest: 150,
      previousBestLap: 70,
      previousBestClass: "lance",
      isNewRecord: true,
      isNewBestLap: false,
    },
  };
  r.eq("a well-formed record is kept unchanged", sanitizeRaceResult(withRecord), withRecord);
  r.eq("not an object -> null", [sanitizeRaceResult(null), sanitizeRaceResult([good])], [null, null]);

  const res = (over: object): RaceResult => sanitizeRaceResult({ ...good, ...over })!;
  r.eq("unknown car class left out", "carClass" in res({ carClass: "x" }), false);
  r.eq(
    "bad record class -> null",
    res({ record: { ...withRecord.record, previousBestClass: "x" } }).record?.previousBestClass,
    null,
  );
  r.eq("record not an object left out", "record" in res({ record: "yes" }), false);
  r.eq("missing standings -> empty list", res({ standings: undefined }).standings, []);
  r.eq("non-object standings rows dropped", res({ standings: [null, 3, good.standings[0]] }).standings.length, 1);
  const row = res({ standings: [{ name: { x: 1 }, position: "1", totalTime: "fast", gap: 5, stats: { dealt: "a" } }] })
    .standings[0]!;
  r.eq(
    "bad standings row fields fall back",
    [row.name, row.position, row.totalTime, row.bestLap, row.gap, row.finished, row.lapsCompleted],
    ["Driver", 1, null, null, "5", false, 0],
  );
  r.eq("malformed row stats left out", "stats" in row, false);
  r.eq("lapTimes not an array -> empty", res({ lapTimes: "71.5" }).lapTimes, []);
  r.eq("non-number lap times dropped", res({ lapTimes: [71.5, "x", null, 69] }).lapTimes, [71.5, 69]);
  r.eq(
    "bad numbers fall back",
    [res({ totalTime: "x" }).totalTime, res({ position: null }).position, res({ laps: {} }).laps],
    [0, 1, 0],
  );
  r.eq("non-string mapId -> empty", res({ mapId: 1 }).mapId, "");
  r.eq("malformed myStats left out", "myStats" in res({ myStats: { dealt: 1 } }), false);
  r.eq(
    "byWeapon with a non-number left out",
    "myStats" in res({ myStats: { ...good.myStats, byWeapon: { missile: "x" } } }),
    false,
  );
  r.eq("mostDamage out of range left out", "mostDamage" in res({ mostDamage: 7 }), false);
  r.eq("fractional mostDamage left out", "mostDamage" in res({ mostDamage: 0.5 }), false);

  // a spectator's result (RaceSession.spectatorResult): no own row, position 0
  const spec: RaceResult = {
    ...good,
    lapTimes: [],
    bestLap: 0,
    position: 0,
    standings: good.standings.map((s) => ({ ...s, isPlayer: false })),
    spectator: true,
  };
  delete spec.myStats;
  delete spec.carClass;
  r.eq("a spectator's result comes out unchanged", sanitizeRaceResult(spec), spec);
  r.eq(
    "spectator other than true left out",
    ["spectator" in res({ spectator: "yes" }), "spectator" in res({ spectator: 1 }), "spectator" in res({})],
    [false, false, false],
  );
}

/** A raceStart as ServerRace sends it: a racer's, and a spectator's (`spectate: true`). */
function goodRaceStart(): RaceStartInfo {
  return {
    mapId: "test-oval",
    laps: 2,
    racers: [
      { index: 0, playerId: 1, name: "Mara", color: [0.6, 0.05, 0.02], carClass: "wasp" },
      { index: 1, playerId: 4, name: "Kite", color: [0.3, 0.3, 0.3], carClass: "lance", bot: "hard" },
    ],
    startTick: 431,
    gridSeed: 123456789,
  };
}

function raceStartChecks(r: UnitRecorder): void {
  const good = goodRaceStart();
  r.eq("well-formed raceStart comes out unchanged", sanitizeRaceStart(good), good);
  const spec = { ...good, spectate: true as const };
  r.eq("a spectator's raceStart comes out unchanged", sanitizeRaceStart({ type: "raceStart", ...spec }), spec);
  r.eq("spectate other than true left out", "spectate" in sanitizeRaceStart({ ...good, spectate: 1 })!, false);
  const rows = (racers: unknown): RaceStartInfo | null => sanitizeRaceStart({ ...good, racers });
  r.eq(
    "unusable racer lists -> null (missing, empty, not objects, bad / repeated / out-of-range index, huge)",
    [
      sanitizeRaceStart({ ...good, racers: undefined }),
      rows([]),
      rows([null, good.racers[1]]),
      rows([{ ...good.racers[0], index: "0" }, good.racers[1]]),
      rows([good.racers[0], { ...good.racers[1], index: 0 }]),
      rows([good.racers[0], { ...good.racers[1], index: 5 }]),
      rows([{ ...good.racers[0], index: 0.5 }, good.racers[1]]),
      rows([good.racers[0], { ...good.racers[1], playerId: "4" }]),
      rows(Array.from({ length: 500 }, (_, i) => ({ ...good.racers[0], index: i }))),
      sanitizeRaceStart(null),
    ],
    Array(10).fill(null),
  );
  const r0 = rows([
    { ...good.racers[0], carClass: "tank", color: [9, -1, "x"], name: { a: 1 }, bot: "godlike" },
    good.racers[1],
  ])!.racers[0]!;
  r.eq(
    "a racer's bad class / colour / name / bot fall back (never trusted)",
    [r0.carClass, r0.color, r0.name, "bot" in r0],
    ["striker", [...LOBBY_DEFAULT_COLOR], "Driver", false],
  );
  r.eq(
    "an out-of-range colour is clamped to 0..1",
    rows([{ ...good.racers[0], color: [2, -0.5, 0.5] }, good.racers[1]])!.racers[0]!.color,
    [1, 0, 0.5],
  );
  r.eq(
    "racers in any order keep their index",
    rows([good.racers[1], good.racers[0]])!.racers.map((x) => x.index),
    [1, 0],
  );
  const top = (over: object): RaceStartInfo => sanitizeRaceStart({ ...good, ...over })!;
  r.eq(
    "bad map / laps / tick / seed fall back",
    [
      top({ mapId: 5 }).mapId,
      top({ laps: 0 }).laps,
      top({ laps: "2" }).laps,
      top({ startTick: "x" }).startTick,
      top({ gridSeed: NaN }).gridSeed,
    ],
    ["", 1, 1, 0, 0],
  );
  // the lobby row of a spectator
  const lobby = goodLobby();
  lobby.players[1]!.spectating = true;
  r.eq("a spectating lobby row comes out unchanged", sanitizeLobby(lobby), lobby);
  r.eq(
    "spectating other than true left out",
    "spectating" in sanitizeLobby(withRow({ ...lobby.players[1], spectating: "yes" }))!.players[0]!,
    false,
  );
}

function nextRaceChecks(r: UnitRecorder): void {
  const order = ["a", "b", "c"];
  const laps = (id: string): number => ({ a: 3, b: 1, c: 9 })[id] ?? 3;
  const p = new NextRacePlan();
  r.eq("not armed at first", [p.armed, p.inMs(0), p.due(1e9)], [false, null, false]);
  p.hostPick();
  r.eq("a host pick while not armed does nothing", p.hostPicked, false);
  p.arm(1000, 5000, "a");
  r.eq(
    "armed: ms left and due",
    [p.inMs(1000), p.inMs(3500), p.inMs(9000), p.due(5999), p.due(6000)],
    [5000, 2500, 0, false, true],
  );
  r.eq("the first selection is the map after the last one", p.initial(order, laps), { mapId: "b", laps: 1 });
  r.eq("votes move it (laps from the map, clamped)", p.select(order, ["c", "c", "b", null], laps), {
    mapId: "c",
    laps: 6,
  });
  r.eq("no votes: the map after the last one", p.select(order, [null], laps), { mapId: "b", laps: 1 });
  p.hostPick();
  r.eq("a host pick is remembered, the countdown stays", [p.hostPicked, p.armed], [true, true]);
  p.clear();
  r.eq("clear disarms and forgets the pick", [p.armed, p.hostPicked], [false, false]);
  p.arm(0, 10, "c");
  r.eq(
    "re-arming starts without a host pick, ranks from the last map",
    [p.hostPicked, p.initial(order, laps).mapId],
    [false, "a"],
  );
  r.eq(
    "delay = rest of the results display plus the countdown",
    [nextRaceDelayMs(8, 10, 1500), nextRaceDelayMs(1, 3, 1500), nextRaceDelayMs(0, 0, 1500)],
    [16500, 3000, 0],
  );
  r.eq("clampLaps", [clampLaps(0), clampLaps(3.4), clampLaps(99)], [1, 3, 6]);
  r.eq(
    "endRace / cancelNextRace parse (extra fields dropped)",
    [parseClientMessage('{"type":"endRace","x":1}'), parseClientMessage('{"type":"cancelNextRace"}')],
    [{ type: "endRace" }, { type: "cancelNextRace" }],
  );
  const lobby = { ...goodLobby(), phase: "lobby" as const };
  r.eq("the lobby's countdown is kept", sanitizeLobby({ ...lobby, nextRace: { inMs: 4000 } })?.nextRace, {
    inMs: 4000,
  });
  r.eq(
    "a bad countdown is dropped",
    [
      sanitizeLobby({ ...lobby, nextRace: { inMs: -1 } })?.nextRace,
      sanitizeLobby({ ...lobby, nextRace: "x" })?.nextRace,
    ],
    [undefined, undefined],
  );
}

export function lobbySuites(): UnitSuite[] {
  return [
    { name: "unit: lobby sanitiser", run: lobbyChecks },
    { name: "unit: race result sanitiser", run: resultChecks },
    { name: "unit: race start sanitiser (racers, spectate)", run: raceStartChecks },
    { name: "unit: next race countdown (server plan, messages, lobby field)", run: nextRaceChecks },
  ];
}
