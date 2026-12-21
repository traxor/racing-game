// Unit suites: the race setup model (single player + online lobby), the chat model (system lines, merge, mute, cap,
// unread, placement) and the fixtures' data (v30, ui/menu/raceSetupModel.ts, chatModel.ts). Pure logic, no DOM.
import type { ChatLine, LobbyInfo, LobbyPlayer } from "../net/protocol";
import { defaultCarLook } from "../vehicle/carLook";
import {
  ChatFeed,
  CHAT_ROW_CAP,
  chatPanelHeight,
  chatPlacement,
  diffLobby,
  mergeChatRows,
  unreadCount,
  unreadLabel,
} from "../ui/menu/chatModel";
import type { LobbyNames, SysLine } from "../ui/menu/chatModel";
import {
  buildSetupModel,
  compactTabs,
  initialStepTab,
  mostVotedMap,
  reachStep,
  stepLabel,
  stepPrimary,
  stepRole,
  stepTabAfter,
  stepTabEnabled,
} from "../ui/menu/raceSetupModel";
import type { SetupInput, SetupMap, SetupPlayer } from "../ui/menu/raceSetupModel";
import { FIXTURE_NAMES, createFixture, isFixtureName } from "../ui/menu/uiFixtures";
import { lapsForMap, selectionAfterStart } from "../app/mapSelection";
import { DEV_MAPS, TUTORIAL_MAP_ID, getMap, menuMaps } from "../maps";
import { SetupViewState } from "../ui/menu/raceSetupView";
import { layoutTier } from "../ui/menu/layoutTier";
import { hasMoreBelow } from "../ui/menu/scrollCue";
import { sameSetupVisit, screenKeyFor } from "../ui/menu/screenKey";
import { Scene } from "@babylonjs/core/scene";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { hasOtherPass, passesAfter, setSlot, veilPassAction } from "../effects/passOrder";
import type { TailPass } from "../effects/passOrder";
import { primeNonUniformScale } from "../effects/warmScale";
import { NetClient, isConnectCancelled } from "../net/NetClient";
import type { Transport } from "../net/Transport";
import { Input } from "../input/Input";
import { PadGate, sharedPadGate } from "../input/padGate";
import type { PadView } from "../input/padGate";
import { NEUTRAL_INPUT } from "../types";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const map = (id: string, extra: Partial<SetupMap> = {}): SetupMap => ({
  id,
  name: id.toUpperCase(),
  difficulty: "medium",
  dev: false,
  lengthM: 3100,
  blurb: "b",
  defaultLaps: 3,
  size: "sprint",
  lapText: "~1:25",
  hazards: [],
  ...extra,
});
const MAPS: SetupMap[] = [map("a"), map("b"), map("c"), map("dev", { dev: true })];
const CAR = { classId: "striker" as const, look: defaultCarLook([0.1, 0.2, 0.3]), isDefault: true };

const pl = (id: number, extra: Partial<SetupPlayer> = {}): SetupPlayer => ({
  id,
  name: `P${id}`,
  color: [0.5, 0.5, 0.5],
  carClass: "striker",
  inRace: true,
  rttMs: 30,
  ...extra,
});

function input(extra: Partial<SetupInput> = {}): SetupInput {
  return {
    mode: "offline",
    maps: MAPS,
    selectedMapId: "a",
    laps: 3,
    bots: { count: 5, difficulty: "medium" },
    players: [],
    myId: 1,
    hostId: 1,
    car: CAR,
    ...extra,
  };
}

function screenKeys(r: UnitRecorder): void {
  const sp = screenKeyFor("menu:singlePlayer", false);
  const spC = screenKeyFor("menu:singlePlayer", true);
  r.eq("customize key extends the base", spC, "menu:singlePlayer:customize");
  r.ok("single player -> customize keeps the setup state", sameSetupVisit(spC, sp));
  r.ok("customize -> back keeps the setup state", sameSetupVisit(sp, spC));
  r.ok("lobby -> customize keeps the setup state", sameSetupVisit(screenKeyFor("lobby", true), "lobby"));
  r.ok("another screen resets it", !sameSetupVisit(spC, "lobby") && !sameSetupVisit("lobby:customize", sp));
}

function offline(r: UnitRecorder): void {
  const m = buildSetupModel(input());
  r.eq("offline: title + no chat", [m.title, m.showChat, m.online], ["Single Player", false, false]);
  r.eq(
    "offline: you + 5 bots + one Add bot row",
    [m.field.length, m.field.filter((f) => f.kind === "player").length],
    [7, 6],
  );
  r.eq(
    "offline: slots offer Add bot",
    m.field.filter((f) => f.kind === "slot").map((f) => (f.kind === "slot" ? f.action : "")),
    ["addBot"],
  );
  r.eq("offline: Start enabled", [m.start.kind, m.start.enabled, m.start.label], ["start", true, "Start race"]);
  r.eq(
    "offline: everything editable",
    [m.settings.editable, m.settings.botsEditable, m.railClick, m.carEditable],
    [true, true, "select", true],
  );
  r.eq("offline: field title", m.fieldTitle, "Field · 6 of 8");
  r.eq("offline: bots up to 7", m.settings.botMax, 7);
  const none = buildSetupModel(input({ bots: { count: 0, difficulty: "easy" } }));
  r.eq(
    "0 bots: you + one slot",
    [none.field.filter((f) => f.kind === "player").length, none.field.filter((f) => f.kind === "slot").length],
    [1, 1],
  );
  const full = buildSetupModel(input({ bots: { count: 7, difficulty: "hard" } }));
  r.eq("7 bots: 8 players, no slot", [full.field.length, full.field.some((f) => f.kind === "slot")], [8, false]);
  r.eq(
    "8 racers: Add bot disabled with a reason",
    [full.addBot.visible, full.addBot.enabled, full.addBot.reason],
    [true, false, "Field is full (8 of 8)"],
  );
  r.eq("offline bots show the difficulty", full.field.filter((f) => f.kind === "player" && f.bot === "hard").length, 7);
  r.eq(
    "offline: no votes, no hint, no most voted",
    [m.railHint, m.mostVotedId, m.canPickMostVoted],
    [null, null, false],
  );
  const over = buildSetupModel(input({ bots: { count: 50, difficulty: "easy" } }));
  r.eq("a bot count over the limit never shows 9 rows", over.field.length, 8);
}

function removable(r: UnitRecorder): void {
  const rem = (m: ReturnType<typeof buildSetupModel>): boolean[] =>
    m.field.filter((f) => f.kind === "player" && f.bot).map((f) => (f.kind === "player" ? f.removable : false));
  r.eq(
    "remove: offline, every bot row, none for you",
    [
      rem(buildSetupModel(input())),
      buildSetupModel(input()).field.some((f) => f.kind === "player" && !f.bot && f.removable),
    ],
    [[true, true, true, true, true], false],
  );
  r.eq(
    "remove: offline with 0 bots has none",
    rem(buildSetupModel(input({ bots: { count: 0, difficulty: "easy" } }))),
    [],
  );
  const ps = [pl(1), pl(2), pl(3, { bot: "easy", rttMs: undefined })];
  r.eq(
    "remove: host sees it on bot seats only",
    [
      rem(buildSetupModel(input({ mode: "host", players: ps, myId: 1, hostId: 1 }))),
      buildSetupModel(input({ mode: "host", players: ps })).field.some(
        (f) => f.kind === "player" && !f.bot && f.removable,
      ),
    ],
    [[true], false],
  );
  r.eq("remove: guest never", rem(buildSetupModel(input({ mode: "guest", players: ps, myId: 2, hostId: 1 }))), [false]);
  r.eq(
    "remove: not during a race, host or guest",
    [
      rem(buildSetupModel(input({ mode: "racing", players: ps, myId: 1, hostId: 1 }))),
      rem(buildSetupModel(input({ mode: "racing", players: ps, myId: 2, hostId: 1 }))),
    ],
    [[false], [false]],
  );
}

function rail(r: UnitRecorder): void {
  const m = buildSetupModel(input({ selectedMapId: "b", bestTimes: { a: 83.4567, c: 0 } }));
  r.eq(
    "rail: one row per map, selection marked",
    m.rail.map((x) => x.selected),
    [false, true, false, false],
  );
  r.eq("rail: best time formatted, missing / zero -> dash", m.rail.map((x) => x.bestText).slice(0, 3), [
    "1:23.457",
    "—",
    "—",
  ]);
  r.eq(
    "rail: dev map has no difficulty badge",
    [m.rail[3]!.dev, m.rail[3]!.difficulty, m.rail[0]!.difficulty],
    [true, null, "medium"],
  );
  r.eq("rail: length text", m.rail[0]!.lengthText, "3.1 km");
  const unknown = buildSetupModel(input({ selectedMapId: "gone" }));
  r.eq(
    "a selected map that is not listed falls back to the first",
    unknown.rail.map((x) => x.selected),
    [true, false, false, false],
  );
  const credit = buildSetupModel(input({ maps: [map("x", { credit: "Map data" })] }));
  r.eq("credit passes through", credit.rail[0]!.credit, "Map data");
  const one = buildSetupModel(input({ maps: [map("only")], selectedMapId: "only" }));
  r.eq("1 map", one.rail.length, 1);
}

function online(r: UnitRecorder): void {
  const players = [pl(1, { name: "Hilda" }), pl(2), pl(3, { bot: "easy", rttMs: undefined })];
  const host = buildSetupModel(input({ mode: "host", players, myId: 1, hostId: 1 }));
  r.eq(
    "host: title, chat, editable",
    [host.title, host.showChat, host.settings.editable, host.railClick],
    ["Online Lobby", true, true, "select"],
  );
  r.eq("host: bots 0..(8 - humans)", [host.settings.botMax, host.settings.botCount], [6, 1]);
  r.eq("host: Start enabled with players", [host.start.enabled, host.start.reason], [true, null]);
  r.eq("host: rail hint", host.railHint, "Dots = votes");
  r.eq(
    "host: can hand the host role to the other human only",
    host.field.filter((f) => f.kind === "player" && f.canGiveHost).map((f) => (f.kind === "player" ? f.id : 0)),
    [2],
  );
  r.eq(
    "host: mute shows on the other human, not on you or bots",
    host.field.filter((f) => f.kind === "player" && f.canMute).map((f) => (f.kind === "player" ? f.id : 0)),
    [2],
  );
  r.eq(
    "online: bot rows have no ping, humans do",
    host.field.filter((f) => f.kind === "player").map((f) => (f.kind === "player" ? f.rttMs : 0)),
    [30, 30, null],
  );
  r.eq(
    "online host: one Add bot row, not one per free seat",
    host.field.filter((f) => f.kind === "slot").map((f) => (f.kind === "slot" ? f.action : "")),
    ["addBot"],
  );
  r.eq("online: field title counts players", host.fieldTitle, "Players · 3 of 8");
  const noOne = buildSetupModel(input({ mode: "host", players: [] }));
  r.eq(
    "host with nobody: Start disabled, waiting for players",
    [noOne.start.enabled, noOne.start.reason],
    [false, "Waiting for more players"],
  );

  const guest = buildSetupModel(input({ mode: "guest", players, myId: 2, hostId: 1 }));
  r.eq(
    "guest: settings locked with a note",
    [guest.settings.editable, guest.settings.botsEditable, guest.settings.lockedNote],
    [false, false, "Chosen by the host"],
  );
  r.eq(
    "guest: rail votes, hint says so",
    [guest.railClick, guest.railHint],
    ["vote", "Click a track to vote · the host decides"],
  );
  r.eq(
    "guest: Start is a wait state",
    [guest.start.kind, guest.start.label, guest.start.enabled],
    ["wait", "Waiting for the host", false],
  );
  r.eq(
    "guest: one Open seat hint, Add bot is not shown",
    [
      guest.field.filter((f) => f.kind === "slot").map((f) => (f.kind === "slot" ? f.action : "")),
      guest.addBot.visible,
    ],
    [["open"], false],
  );
  r.eq(
    "guest: no Make host",
    guest.field.some((f) => f.kind === "player" && f.canGiveHost),
    false,
  );
  r.eq("guest: host badge on the host row", guest.field.filter((f) => f.kind === "player" && f.host).length, 1);

  const eight = Array.from({ length: 8 }, (_, i) => pl(i + 1));
  const full = buildSetupModel(input({ mode: "host", players: eight }));
  r.eq(
    "8 humans: no bots possible, Add bot disabled",
    [full.settings.botMax, full.addBot.enabled, full.addBot.reason, full.field.length],
    [0, false, "Field is full (8 of 8)", 8],
  );
  const nine = buildSetupModel(input({ mode: "host", players: [...eight, pl(9)] }));
  r.eq("never 9 rows", nine.field.length, 8);

  const racingLate = buildSetupModel(
    input({ mode: "racing", players: [pl(1, { inRace: false }), pl(2)], myId: 1, hostId: 2 }),
  );
  r.eq(
    "racing late joiner: Spectate",
    [racingLate.start.kind, racingLate.start.enabled, racingLate.carEditable],
    ["spectate", true, false],
  );
  r.eq(
    "racing late joiner: votes, bots locked, status badge",
    [
      racingLate.railClick,
      racingLate.settings.botsEditable,
      racingLate.field.some((f) => f.kind === "player" && f.status === "next"),
    ],
    ["vote", false, true],
  );
  const racingHost = buildSetupModel(input({ mode: "racing", players: [pl(1), pl(2)], myId: 1, hostId: 1 }));
  r.eq(
    "racing host in the race: Start disabled, rail does nothing",
    [racingHost.start.kind, racingHost.start.enabled, racingHost.start.reason, racingHost.railClick],
    ["start", false, "A race is still running", "none"],
  );
  const racingGuest = buildSetupModel(input({ mode: "racing", players: [pl(1), pl(2)], myId: 2, hostId: 1 }));
  r.eq(
    "racing guest in the race waits",
    [racingGuest.start.kind, racingGuest.start.reason],
    ["wait", "A race is in progress. You join the next one."],
  );
  const watching = buildSetupModel(
    input({ mode: "racing", players: [pl(1), pl(2, { inRace: false, spectating: true })], myId: 1, hostId: 1 }),
  );
  r.eq(
    "a watcher shows as Watching",
    watching.field.some((f) => f.kind === "player" && f.status === "watching"),
    true,
  );
}

function votes(r: UnitRecorder): void {
  const base = (
    ps: SetupPlayer[],
    mode: SetupInput["mode"] = "host",
    selected = "a",
  ): ReturnType<typeof buildSetupModel> =>
    buildSetupModel(input({ mode, players: ps, selectedMapId: selected, myId: 1, hostId: 1 }));
  const m = base([pl(1, { vote: "b" }), pl(2, { vote: "b" }), pl(3, { vote: "c" })]);
  r.eq(
    "votes: dots per map with the voter's colour and name",
    m.rail.map((x) => x.votes.length),
    [0, 2, 1, 0],
  );
  r.eq("votes: most voted", [m.mostVotedId, m.rail[1]!.mostVoted, m.rail[2]!.mostVoted], ["b", true, false]);
  r.eq("votes: host can pick the most voted when it differs", m.canPickMostVoted, true);
  r.eq("votes: no pick button when it is already selected", base([pl(1, { vote: "a" })]).canPickMostVoted, false);
  r.eq("votes: no pick button for a guest", base([pl(1, { vote: "b" })], "guest").canPickMostVoted, false);
  const tie = base([pl(1, { vote: "c" }), pl(2, { vote: "b" })]);
  r.eq("votes: a tie goes to the first track in rail order", tie.mostVotedId, "b");
  const unknown = base([pl(1, { vote: "nope" }), pl(2, { vote: "also-nope" })]);
  r.eq(
    "votes: unknown map ids are ignored",
    [unknown.mostVotedId, unknown.rail.every((x) => x.votes.length === 0)],
    [null, true],
  );
  const botVote = base([pl(1), pl(2, { bot: "easy", vote: "c" })]);
  r.eq("votes: bots do not vote", botVote.mostVotedId, null);
  r.eq(
    "votes: none offline",
    buildSetupModel(input()).rail.every((x) => x.votes.length === 0),
    true,
  );
  const eightVoters = base(Array.from({ length: 8 }, (_, i) => pl(i + 1, { vote: "a" })));
  r.eq("votes: at most 8 dots", eightVoters.rail[0]!.votes.length, 8);
  r.eq(
    "mostVotedMap helper",
    [mostVotedMap(["a", "b"], ["b", "b", "a"]), mostVotedMap(["a"], [undefined, "z"])],
    [{ id: "b", count: 2 }, null],
  );
}

// ------------------------------------------------------------------ chat model

const names: LobbyNames = { mapName: (id) => `Map ${id}`, className: (c) => c.toUpperCase() };
const lp = (id: number, extra: Partial<LobbyPlayer> = {}): LobbyPlayer => ({
  id,
  name: `N${id}`,
  inRace: true,
  carClass: "striker",
  color: [0.1, 0.1, 0.1],
  ...extra,
});
const lobby = (players: LobbyPlayer[], extra: Partial<LobbyInfo> = {}): LobbyInfo => ({
  players,
  hostId: 1,
  mapId: "a",
  laps: 3,
  phase: "lobby",
  ...extra,
});
const texts = (a: LobbyInfo | null, b: LobbyInfo): string[] => diffLobby(a, b, names).map((d) => d.text);

function diffs(r: UnitRecorder): void {
  const base = lobby([lp(1), lp(2)]);
  r.eq("first state: no lines", texts(null, base), []);
  r.eq("same state: no lines", texts(base, base), []);
  r.eq("joined", texts(base, lobby([lp(1), lp(2), lp(3)])), ["N3 joined"]);
  r.eq("left", texts(base, lobby([lp(1)])), ["N2 left"]);
  r.eq("a bot seat joining is not a line", texts(base, lobby([lp(1), lp(2), lp(9, { bot: "easy" })])), []);
  r.eq("host changed", texts(base, lobby([lp(1), lp(2)], { hostId: 2 })), ["N2 is now the host"]);
  r.eq("track changed", texts(base, lobby([lp(1), lp(2)], { mapId: "b" })), ["Track: Map b"]);
  // what the lobby screen shows anyway and players change often makes no line (v0.49.1)
  r.eq("laps change is not a line", texts(base, lobby([lp(1), lp(2)], { laps: 5 })), []);
  const withBots = lobby([lp(1), lp(2), lp(8, { bot: "easy" }), lp(9, { bot: "easy" })]);
  r.eq("bot count is not a line", texts(base, withBots), []);
  r.eq(
    "bot difficulty is not a line",
    texts(withBots, lobby([lp(1), lp(2), lp(8, { bot: "hard" }), lp(9, { bot: "hard" })])),
    [],
  );
  r.eq("car change is not a line", texts(base, lobby([lp(1), lp(2, { carClass: "lance" })])), []);
  r.eq("paint change is not a line", texts(base, lobby([lp(1), lp(2, { color: [0.9, 0.9, 0.9] })])), []);
  r.eq("vote is not a line", texts(base, lobby([lp(1), lp(2, { vote: "c" })])), []);
  r.eq("vote removed is not a line", texts(lobby([lp(1), lp(2, { vote: "c" })]), base), []);
  r.eq("race started", texts(base, lobby([lp(1), lp(2)], { phase: "race" })), ["Race started"]);
  r.eq(
    "race ended; the server's vote reset is not a line each",
    texts(lobby([lp(1), lp(2, { vote: "c" })], { phase: "race" }), base),
    ["Race ended"],
  );
  const act = diffLobby(base, lobby([lp(1), lp(2), lp(3)]), names)[0]!;
  r.eq("join line names its actor", act.actorId, 3);
}

const line = (id: number, from: number, t = `t${id}`): ChatLine => ({ id, from, name: `N${from}`, t, at: id });
const sys = (seq: number, afterId: number, kind: SysLine["kind"] = "join", actorId: number | null = null): SysLine => ({
  seq,
  afterId,
  kind,
  text: `s${seq}`,
  actorId,
  at: seq,
});
const keysOf = (rows: ReturnType<typeof mergeChatRows>): string[] => rows.map((x) => x.key);

function merging(r: UnitRecorder): void {
  const net = [line(5, 2), line(6, 3), line(7, 2)];
  r.eq(
    "system lines sit after the network line they follow",
    keysOf(mergeChatRows(net, [sys(2, 6), sys(1, 5), sys(3, 0)], { myId: 1 })),
    ["s3", "c5", "s1", "c6", "s2", "c7"],
  );
  r.eq(
    "two lines after the same one keep their creation order",
    keysOf(mergeChatRows(net, [sys(2, 7), sys(1, 7)], { myId: 1 })),
    ["c5", "c6", "c7", "s1", "s2"],
  );
  r.eq("no network lines: only system lines", keysOf(mergeChatRows([], [sys(1, 0), sys(2, 0)], { myId: 1 })), [
    "s1",
    "s2",
  ]);
  const muted = new Set([2]);
  r.eq(
    "a muted player's chat lines are hidden, system lines about them stay",
    keysOf(mergeChatRows(net, [sys(1, 5, "host", 2), sys(2, 5, "join", 3)], { myId: 1, muted })),
    ["s1", "s2", "c6"],
  );
  r.eq("muting yourself changes nothing", keysOf(mergeChatRows([line(1, 1)], [], { myId: 1, muted: new Set([1]) })), [
    "c1",
  ]);
  const many = Array.from({ length: 130 }, (_, i) => line(i + 1, 2));
  const capped = mergeChatRows(many, [sys(1, 0)], { myId: 1 });
  r.eq("capped at 100, the newest kept", [capped.length, capped[0]!.key, capped[99]!.key], [CAR_CAP, "c31", "c130"]);
  r.eq("the cap constant", CHAT_ROW_CAP, 100);
  const mine = mergeChatRows([line(1, 1)], [], { myId: 1 })[0]!;
  r.eq("own lines are marked", mine.type === "chat" && mine.mine, true);

  const rows = mergeChatRows(net, [], { myId: 2 });
  r.eq("unread: all other players' lines when nothing was seen", unreadCount(rows, null), 1);
  r.eq("unread: after the last seen row", unreadCount(rows, "c5"), 1);
  r.eq("unread: nothing after the newest", unreadCount(rows, "c7"), 0);
  r.eq("unread: a vanished key counts everything", unreadCount(rows, "gone"), 1);
  r.eq(
    "unread label caps at 99+",
    [unreadLabel(5), unreadLabel(99), unreadLabel(100), unreadLabel(1000)],
    ["5", "99", "99+", "99+"],
  );
}
const CAR_CAP = 100;

function feedState(r: UnitRecorder): void {
  const f = new ChatFeed();
  const a = lobby([lp(1), lp(2)]);
  r.eq("feed: first lobby adds nothing", f.feedLobby(a, 0, 1, names), 0);
  r.eq(
    "feed: a join adds one line placed after the newest network line",
    f.feedLobby(lobby([lp(1), lp(2), lp(3)]), 7, 2, names),
    1,
  );
  r.eq("feed: rows show it after c7", keysOf(f.rows([line(6, 2), line(7, 2), line(8, 3)], 1)), [
    "c6",
    "c7",
    "s1",
    "c8",
  ]);
  f.noteRaceStarted(8, 3);
  r.eq("feed: race started once", [f.rows([], 1).filter((x) => x.type === "sys" && x.kind === "race").length], [1]);
  f.noteRaceStarted(8, 4);
  r.eq("feed: not twice", f.rows([], 1).filter((x) => x.type === "sys" && x.kind === "race").length, 1);
  f.feedLobby(lobby([lp(1), lp(2), lp(3)]), 8, 5, names);
  r.eq(
    "feed: the first lobby after our race says it ended",
    f
      .rows([], 1)
      .filter((x) => x.type === "sys")
      .map((x) => (x.type === "sys" ? x.text : "")),
    ["N3 joined", "Race started", "Race ended"],
  );
  const g = new ChatFeed();
  r.eq(
    "feed: rate limit note once per refusal",
    [g.noteRateLimit(0, 0), g.noteRateLimit(1000, 3), g.noteRateLimit(1000, 3), g.noteRateLimit(2000, 3)],
    [false, true, false, true],
  );
  r.eq(
    "feed: the note is a grey line",
    g.rows([], 1).map((x) => (x.type === "sys" ? x.kind : "")),
    ["note", "note"],
  );
  r.eq(
    "feed: mute toggles",
    [g.toggleMute(4), g.muted.has(4), g.toggleMute(4), g.muted.has(4)],
    [true, true, false, false],
  );
  {
    const f = new ChatFeed();
    f.toggleMute(4, "Troll");
    const ids = f.syncMuted([
      { id: 9, name: " troll " },
      { id: 5, name: "Juno" },
    ]);
    r.eq("feed: a muted name stays muted after a rejoin (new id)", [ids.has(9), ids.has(5)], [true, false]);
    r.eq(
      "feed: lines from a muted name are hidden whatever the id (sent before a rejoin)",
      keysOf(
        f.rows(
          [line(1, 4), line(2, 7), line(3, 5)].map((l, i) => ({ ...l, name: ["Troll", "TROLL", "Juno"][i]! })),
          1,
        ),
      ),
      ["c3"],
    );
    r.eq("feed: unmute by the new id clears the name too", [f.toggleMute(9, "Troll"), f.mutedNames.size], [false, 0]);
  }
  const many = new ChatFeed();
  many.feedLobby(a, 0, 1, names);
  for (let i = 0; i < 150; i++)
    many.feedLobby(lobby([lp(1), lp(2)], { laps: 1 + (i % 2 === 0 ? 1 : 0) + 3 * (i % 3) }), 0, i, names);
  r.ok("feed: system lines are capped", many.rows([], 1).length <= CHAT_ROW_CAP);
}

function placement(r: UnitRecorder): void {
  r.eq("placement: tall column = panel", chatPlacement(600, 280, 200), "panel");
  r.eq("placement: exactly enough = panel", chatPlacement(480, 280, 200), "panel");
  r.eq("placement: one pixel short = drawer", chatPlacement(479, 280, 200), "drawer");
  r.eq(
    "placement: tiny / broken heights = drawer",
    [chatPlacement(0, 280, 200), chatPlacement(NaN, 280, 200)],
    ["drawer", "drawer"],
  );
  r.eq("panel height: up to 45% of the column", chatPanelHeight(1000, 300, 200), 450);
  r.eq("panel height: what the rail leaves when that is less", chatPanelHeight(600, 400, 150), 200);
  r.eq("panel height: never below the minimum", chatPanelHeight(500, 300, 220), 220);
}

function steps(r: UnitRecorder): void {
  r.eq(
    "steps: a fresh screen starts at step 1, only Track enabled",
    [stepTabEnabled("track", 0), stepTabEnabled("car", 0), stepTabEnabled("field", 0)],
    [true, false, false],
  );
  r.eq("steps: chat is always enabled", [stepTabEnabled("chat", 0), stepTabEnabled("chat", 2)], [true, true]);
  r.eq(
    "steps: no Start before step 3",
    [stepPrimary("track", 0).kind, stepPrimary("car", 1).kind, stepPrimary("field", 2).kind],
    ["next", "next", "final"],
  );
  r.eq(
    "steps: Next labels",
    [stepPrimary("track", 0), stepPrimary("car", 1)],
    [
      { kind: "next", label: "Next: Car \u203a", to: "car" },
      { kind: "next", label: "Next: Field \u203a", to: "field" },
    ],
  );
  r.eq(
    "steps: reaching a step unlocks it and never goes back",
    [reachStep(0, "car"), reachStep(2, "track"), reachStep(1, "chat")],
    [1, 2, 1],
  );
  r.eq(
    "steps: going back is always allowed once reached",
    [stepTabEnabled("track", 2), stepTabEnabled("car", 2)],
    [true, true],
  );
  const order = ["track", "car", "field", "chat"];
  r.eq(
    "steps: LB/RB never pass the furthest step",
    [
      stepTabAfter(order, "track", 1, 0),
      stepTabAfter(order, "track", 1, 1),
      stepTabAfter(order, "car", 1, 1),
      stepTabAfter(order, "car", -1, 1),
    ],
    ["track", "car", "car", "track"],
  );
  r.eq(
    "steps: the Chat tab's primary goes back to the furthest step, never Start",
    [stepPrimary("chat", 0), stepPrimary("chat", 2)],
    [
      { kind: "back", label: "Back to Track", to: "track" },
      { kind: "back", label: "Back to Field", to: "field" },
    ],
  );
  r.eq(
    "roles: offline / host / guest",
    [
      stepRole({ online: false, isHost: true }),
      stepRole({ online: true, isHost: true }),
      stepRole({ online: true, isHost: false }),
    ],
    ["offline", "host", "guest"],
  );
  r.eq(
    "roles: a guest starts on the players page, everyone else on Track",
    [initialStepTab("guest"), initialStepTab("host"), initialStepTab("offline")],
    ["field", "track", "track"],
  );
  r.eq(
    "roles: a guest has every tab enabled and Start-less final action on all",
    [
      stepTabEnabled("field", 0, false),
      stepTabEnabled("car", 0, false),
      stepPrimary("track", 0, false).kind,
      stepPrimary("car", 0, false).kind,
    ],
    [true, true, "final", "final"],
  );
  r.eq(
    "roles: a guest's LB/RB walk all tabs",
    [
      stepTabAfter(["track", "car", "field"], "field", -1, 0, false),
      stepTabAfter(["track", "car", "field"], "track", 1, 0, false),
    ],
    ["car", "car"],
  );
  r.eq(
    "roles: host gating unchanged (a host that was a guest keeps the tab it is on)",
    [stepTabEnabled("field", reachStep(0, "field")), stepTabEnabled("car", 2)],
    [true, true],
  );
  r.eq(
    "phone tabs: the three steps, never a chat tab; step 3 reads Players online, Field offline",
    [compactTabs().join(","), stepLabel("field", true), stepLabel("field", false), stepLabel("track", true)],
    ["track,car,field", "Players", "Field", "Track"],
  );
  r.eq("steps: a new screen state starts over (furthest 0)", new SetupViewState().furthest, 0);
}

function scrollCues(r: UnitRecorder): void {
  r.eq(
    "scroll cue: only a box with content below it shows one",
    [hasMoreBelow(300, 300, 0), hasMoreBelow(300, 303, 0), hasMoreBelow(300, 650, 0), hasMoreBelow(300, 650, 200)],
    [false, false, true, true],
  );
  r.eq(
    "scroll cue: gone at the bottom (rounding slack), shown just above it",
    [hasMoreBelow(300, 650, 350), hasMoreBelow(300, 650, 349), hasMoreBelow(300, 650, 340)],
    [false, false, true],
  );
}

function tiers(r: UnitRecorder): void {
  r.eq(
    "tier: desktop sizes are wide",
    [
      layoutTier(1280, 720, false),
      layoutTier(1440, 900, false),
      layoutTier(1920, 1080, false),
      layoutTier(2560, 1440, false),
    ],
    ["wide", "wide", "wide", "wide"],
  );
  r.eq(
    "tier: 3440x1440 and 5120x1440 are ultrawide",
    [layoutTier(3440, 1440, false), layoutTier(5120, 1440, false)],
    ["ultrawide", "ultrawide"],
  );
  r.eq(
    "tier: the ultrawide boundary is aspect 2.1 exclusive",
    [layoutTier(2100, 1000, false), layoutTier(2101, 1000, false)],
    ["wide", "ultrawide"],
  );
  r.eq(
    "tier: 900-1199 wide is narrow, 1200 is wide",
    [
      layoutTier(900, 700, false),
      layoutTier(1024, 768, false),
      layoutTier(1199, 800, false),
      layoutTier(1200, 800, false),
    ],
    ["narrow", "narrow", "narrow", "wide"],
  );
  r.eq(
    "tier: under 640 tall is short, 640 is not",
    [layoutTier(1366, 600, false), layoutTier(1366, 639, false), layoutTier(1280, 640, false)],
    ["short", "short", "wide"],
  );
  r.eq(
    "tier: under 900 wide is compact, 900 is not",
    [layoutTier(899, 700, false), layoutTier(900, 700, false), layoutTier(400, 900, false)],
    ["compact", "narrow", "compact"],
  );
  r.eq(
    "tier: a touch phone in landscape is compact, a touch tablet is not",
    [layoutTier(844, 390, true), layoutTier(932, 430, true), layoutTier(1024, 768, true), layoutTier(1180, 499, true)],
    ["compact", "compact", "narrow", "compact"],
  );
  r.eq("tier: touch at 500 tall is not compact by height", layoutTier(1180, 500, true), "short");
  r.eq(
    "tier: compact beats short and ultrawide",
    [layoutTier(800, 300, false), layoutTier(850, 380, true)],
    ["compact", "compact"],
  );
  r.eq("tier: short beats ultrawide", layoutTier(1366, 600, false), "short");
  r.eq(
    "tier: broken sizes fall to compact",
    [layoutTier(0, 0, false), layoutTier(NaN, 800, false)],
    ["compact", "compact"],
  );
}

function fixtures(r: UnitRecorder): void {
  const maps = menuMaps(true);
  for (const name of FIXTURE_NAMES) {
    const fx = createFixture(name, maps);
    const m = buildSetupModel(fx.input());
    r.ok(
      `fixture ${name}: builds a model with a selected track and a full field`,
      m.rail.some((x) => x.selected) && m.field.length >= 2 && m.field.length <= 8,
      `${m.rail.length} rows, ${m.field.length} field`,
      "selected + 2..8 rows",
    );
  }
  r.eq(
    "fixture names are recognised",
    [isFixtureName("lobby-host-8"), isFixtureName("nope"), isFixtureName(null)],
    [true, false, false],
  );
  const twenty = createFixture("maps-20", maps);
  r.eq("maps-20 has 20 rail rows", buildSetupModel(twenty.input()).rail.length, 20);
  const eightFx = createFixture("lobby-host-8", maps);
  r.eq(
    "lobby-host-8 has 8 racers and Add bot is disabled",
    [
      buildSetupModel(eightFx.input()).field.filter((f) => f.kind === "player").length,
      buildSetupModel(eightFx.input()).addBot.enabled,
    ],
    [8, false],
  );
  const unsupported = createFixture("chat-unsupported", maps);
  r.eq("chat-unsupported has a source that says so", unsupported.chat?.source.supported, false);
  const busy = createFixture("chat-busy", maps);
  r.eq("chat-busy has 60 lines", busy.chat?.source.lines().length, 60);
}

function selection(r: UnitRecorder): void {
  const listed = menuMaps(false).map((m) => m.id);
  const pick = listed[1]!;
  r.eq("a listed map becomes the selection", selectionAfterStart(listed, listed[0]!, pick), pick);
  r.eq("the tutorial map never becomes the selection", selectionAfterStart(listed, pick, TUTORIAL_MAP_ID), pick);
  r.eq("a dev map stays out of the player's list", selectionAfterStart(listed, pick, DEV_MAPS[0]!.id), pick);
  r.eq("the tutorial map is hidden from the menu", listed.includes(TUTORIAL_MAP_ID), false);
  const m = getMap(pick)!;
  r.eq("laps: the last race's map keeps its laps", lapsForMap(m, pick, 5), 5);
  r.eq("laps: another map shows its default", lapsForMap(m, listed[0], 5), m.defaultLaps);
  r.eq("laps: no map shows 3", lapsForMap(undefined, pick, 5), 3);
}

class IdleTransport implements Transport {
  closed = 0;
  sent: string[] = [];
  send(text: string): void {
    this.sent.push(text);
  }
  close(): void {
    this.closed++;
  }
  onMessage(): void {}
  onOpen(): void {}
  onClose(): void {}
}

async function connectCancel(r: UnitRecorder): Promise<void> {
  const pending = Symbol("pending");
  const settle = async (p: Promise<void>): Promise<string> =>
    Promise.race([
      p.then(
        () => "resolved",
        (e: unknown) => (isConnectCancelled(e) ? "cancelled" : `rejected: ${String(e)}`),
      ),
      new Promise<symbol>((res) => setTimeout(() => res(pending), 20)),
    ]).then((v) => (v === pending ? "never settles" : String(v)));
  const make = (t: IdleTransport): NetClient =>
    new NetClient({ createTransport: () => t, inputSource: () => ({ ...NEUTRAL_INPUT }) });
  const t1 = new IdleTransport();
  const a = make(t1);
  const first = a.connect("ws://x", "A");
  a.leave();
  r.eq("leave() during connect settles the promise as cancelled", await settle(first), "cancelled");
  r.eq("leave() during connect closes the transport", t1.closed, 1);
  let closeEvents = 0;
  a.on("close", () => closeEvents++);
  a.leave();
  r.eq("a second leave() is harmless and emits nothing", closeEvents, 0);
  // Back, then Connect at once: the new client is independent of the cancelled one
  const t2 = new IdleTransport();
  const b = make(t2);
  const second = b.connect("ws://x", "A");
  const outcome = settle(second);
  r.eq("the new attempt stays pending while the old one was cancelled", await outcome, "never settles");
  b.leave();
  r.eq("and is cancelled by its own leave()", await settle(second), "cancelled");
}

/** A ground ring a race draws at (r, 1, r) must be warmed with the NONUNIFORMSCALING variant: the flag the warm-up's
 *  `isReady(true)` and `warmVariantKey` read is non-uniform from the build on. */
function warmScale(r: UnitRecorder, ctx: UnitContext): void {
  const scene = new Scene(ctx.engine);
  try {
    const mat = new StandardMaterial("m", scene);
    const plain = MeshBuilder.CreateGround("plain", { width: 2, height: 2 }, scene);
    const primed = MeshBuilder.CreateGround("primed", { width: 2, height: 2 }, scene);
    plain.material = primed.material = mat;
    primeNonUniformScale(primed);
    plain.computeWorldMatrix(); // what Mesh.isReady(true) does first (a cached matrix until the scene renders)
    primed.computeWorldMatrix();
    r.eq(
      "an unscaled ring is warmed uniform (the old build: a variant compiled in the race)",
      plain.nonUniformScaling,
      false,
    );
    r.eq("a primed ring is warmed non-uniform", primed.nonUniformScaling, true);
    primed.scaling.set(7.5, 1, 7.5); // what the race draws
    primed.computeWorldMatrix(true);
    r.eq("and stays non-uniform when the race scales it", primed.nonUniformScaling, true);
  } finally {
    scene.dispose();
  }
}

/** The camera chain as a list of names: a created pass is appended, a disposed one leaves a hole (a null slot), as in Babylon. */
class FakeChain {
  readonly list: (string | null)[] = [];
  create(name: string): void {
    this.list.push(name);
  }
  dispose(name: string): void {
    const at = this.list.indexOf(name);
    if (at !== -1) this.list[at] = null;
  }
  get order(): string[] {
    return this.list.filter((p): p is string => p !== null);
  }
  /** What RaceSession.reattachPasses does: every pass after `from` is re-created behind it (the ones that exist). */
  reattach(from: TailPass | "post", exists: ReadonlySet<string>): void {
    for (const p of passesAfter(from)) {
      if (!exists.has(p)) continue;
      this.dispose(p);
      this.create(p);
    }
  }
}

function passOrder(r: UnitRecorder): void {
  const all = new Set<string>(["snow", "rain", "veil"]);
  const fresh = ["post", "snow", "rain", "veil"];
  r.eq("a fresh load's order", [...passesAfter("post")], ["snow", "rain", "veil"]);
  // live rebuild of the post chain: it is created after the old one is gone, then the tail follows in order
  const live = new FakeChain();
  for (const p of fresh) live.create(p);
  live.dispose("post");
  live.create("post");
  r.eq("the new post chain lands last until the tail is re-created", live.order, ["snow", "rain", "veil", "post"]);
  live.reattach("post", all);
  r.eq("after the live rebuild the order is the fresh load's", live.order, fresh);
  // the old live path: the rain pass re-created BEFORE the post chain was rebuilt
  const old = new FakeChain();
  for (const p of fresh) old.create(p);
  old.dispose("rain");
  old.create("rain");
  old.dispose("post");
  old.create("post");
  old.dispose("veil");
  old.create("veil");
  r.eq("(the old order: rain ended up before the post chain)", old.order, ["snow", "rain", "post", "veil"]);
  // only one tail pass changes
  for (const from of ["snow", "rain"] as const) {
    const c = new FakeChain();
    for (const p of fresh) c.create(p);
    c.dispose(from);
    c.create(from); // setQuality / setLens / setGraphics rebuild the pass: it lands last
    c.reattach(from, all);
    r.eq(`${from} rebuilt alone: the order is the fresh load's`, c.order, fresh);
  }
  // a pass created late (an async import that resolved after the veil was built)
  const late = new FakeChain();
  for (const p of ["post", "rain", "veil"]) late.create(p);
  late.create("snow");
  late.reattach("snow", all);
  r.eq("snow created last is moved before rain and the veil", late.order, fresh);
  r.eq("nothing follows the veil", [...passesAfter("veil")], []);
  // a map without rain or snow
  const dry = new FakeChain();
  for (const p of ["post", "veil"]) dry.create(p);
  dry.dispose("post");
  dry.create("post");
  dry.reattach("post", new Set(["veil"]));
  r.eq("only the passes that exist are re-created", dry.order, ["post", "veil"]);
}

function veilPass(r: UnitRecorder): void {
  r.eq("no smoke, no veil, others in the chain: out", veilPassAction(0, 0, true, true), "detach");
  r.eq("no smoke, no veil, the only pass: stays", veilPassAction(0, 0, true, false), "keep");
  r.eq("a smoke volume appears: back before the veil shows", veilPassAction(0, 1, false, true), "attach");
  r.eq("the veil is still showing with no volume left: stays", veilPassAction(0.3, 0, true, true), "keep");
  r.eq("the veil fading out is not cut", veilPassAction(0.01, 0, true, true), "keep");
  r.eq("detached and nothing to show: stays out", veilPassAction(0, 0, false, true), "keep");
  r.eq("smoke and in the chain: stays", veilPassAction(0, 2, true, true), "keep");
  // the slot swap keeps every other pass in its place and the veil last
  const veil = { n: "veil" };
  const a = { n: "post" };
  const b = { n: "rain" };
  const list: ({ n: string } | null)[] = [a, b, veil];
  r.eq("a pass is another pass", hasOtherPass(list, veil), true);
  r.eq("alone it is not", hasOtherPass([null, veil, null], veil), false);
  r.eq("detach changes the list", setSlot(list, veil, 2, false), true);
  r.eq("the others keep their slots", list, [a, b, null]);
  r.eq("detach twice does nothing", setSlot(list, veil, 2, false), false);
  r.eq("attach puts it back in its slot, last", setSlot(list, veil, 2, true), true);
  r.eq("the order is the same", list, [a, b, veil]);
  setSlot(list, veil, 2, false);
  list.push({ n: "snow" }); // a pass created later: the veil's slot is no longer the last
  r.eq("attach refuses when it would not be last (the caller rebuilds the pass)", setSlot(list, veil, 2, true), false);
  r.eq("attach into a taken slot refuses", setSlot([a, b], veil, 1, true), false);
  r.eq("attach out of range refuses", setSlot([a], veil, 3, true), false);
}

const fakePad = (o: Partial<Omit<PadView, "buttons">> & { pressed?: number[] }): PadView => ({
  id: o.id ?? "Pad",
  index: o.index ?? 0,
  connected: o.connected ?? true,
  mapping: o.mapping ?? "standard",
  axes: o.axes ?? [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, (_, i) => ({
    pressed: o.pressed?.includes(i) ?? false,
    value: o.pressed?.includes(i) ? 1 : 0,
  })),
});

function padGate(r: UnitRecorder): void {
  const g = new PadGate();
  const std = fakePad({ axes: [0.9, 0] });
  r.eq("a standard pad is usable at once", g.usable(std), true);
  r.eq("and its axis is read as it is", g.axis(std, 0), 0.9);
  const wheel = fakePad({ id: "Racing Wheel", index: 1, mapping: "", axes: [-1, 0.9, 0, 0] });
  r.eq("a pad that is not standard is ignored", g.usable(wheel), false);
  r.eq(
    "still ignored while its axes move (no deliberate press)",
    g.usable(fakePad({ ...wheel, axes: [-1, 0.9] })),
    false,
  );
  const pressed = fakePad({ id: "Racing Wheel", index: 1, mapping: "", axes: [-1, 0.9, 0, 0], pressed: [0] });
  r.eq("a button press accepts it", g.usable(pressed), true);
  r.eq("the axis resting at -1 is still unusable", g.axis(pressed, 0), 0);
  r.eq("an axis that rests off-centre stays 0 after the press", g.axis(fakePad({ ...wheel, axes: [-1, 0.9] }), 0), 0);
  const centred = fakePad({ id: "Racing Wheel", index: 1, mapping: "", axes: [0.05, 0.9, 0, 0] });
  g.usable(centred);
  r.eq("once seen near 0 the axis is read", g.axis(fakePad({ ...centred, axes: [0.6, 0] }), 0), 0.6);
  r.eq("an axis not yet seen near 0 stays ignored", g.axis(fakePad({ ...centred, axes: [0.6, 0.8] }), 1), 0);
  r.eq("the pad stays accepted", g.usable(wheel), true);
  r.eq("unplugged: not usable", g.usable(fakePad({ ...wheel, connected: false })), false);
  r.eq("plugged in again: ignored until the next press", g.usable(wheel), false);
  r.eq("a different pad in the slot starts over", g.usable(fakePad({ id: "Other", index: 1, mapping: "" })), false);
  r.eq("null is not a pad", g.usable(null), false);
  const list = [null, wheel, std];
  r.eq("first(): the first usable pad, skipping an ignored one", g.first(list), std);
  r.eq("first(): none", new PadGate().first([null, wheel]), null);
}

/** Input.poll with a pad that is not standard must not steer, brake or press anything until a button is pressed on it. */
function padInput(r: UnitRecorder): void {
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let pads: (PadView | null)[] = [];
  Object.defineProperty(globalThis, "navigator", { value: { getGamepads: () => pads }, configurable: true });
  sharedPadGate().reset();
  const input = new Input();
  try {
    pads = [fakePad({ id: "Wheel 046d", mapping: "", axes: [-1, 0, 0, 0] })];
    let s = input.poll();
    r.eq("a resting wheel axis does not steer (old code: steer -1)", s.steer, 0);
    pads = [fakePad({ id: "Wheel 046d", mapping: "", axes: [0.8, 0, 0, 0] })];
    s = input.poll();
    r.eq("a moving axis on an unaccepted non-standard pad does not steer", s.steer, 0);
    pads = [fakePad({ id: "Wheel 046d", mapping: "", axes: [0.8, 0, 0, 0], pressed: [7] })];
    s = input.poll();
    r.eq("a press accepts the pad, and then the throttle trigger reads", s.throttle, 1);
    r.eq("but its axis that was never near 0 still does not steer", s.steer, 0);
    pads = [fakePad({ id: "Wheel 046d", mapping: "", axes: [0, 0, 0, 0] })];
    input.poll();
    pads = [fakePad({ id: "Wheel 046d", mapping: "", axes: [0.8, 0, 0, 0] })];
    s = input.poll();
    r.ok("seen near 0, the axis steers", s.steer > 0.5, String(s.steer));
    pads = [fakePad({ axes: [0.8, 0, 0, 0] })];
    sharedPadGate().reset();
    s = input.poll();
    r.ok("a standard pad steers at once", s.steer > 0.5, String(s.steer));
  } finally {
    input.dispose();
    sharedPadGate().reset();
    if (nav) Object.defineProperty(globalThis, "navigator", nav);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
}

export function setupSuites(): UnitSuite[] {
  return [
    { name: "unit: gamepad gate (standard mapping, button press, resting axes)", run: padGate },
    { name: "unit: Input.poll ignores a non-standard pad", run: padInput },
    { name: "unit: post-process tail order (snow, rain, smoke veil)", run: passOrder },
    { name: "unit: smoke veil leaves the chain without smoke", run: veilPass },
    { name: "unit: warm-up scale of ground rings", run: warmScale },
    { name: "unit: connect cancelled by leave", run: connectCancel },
    { name: "unit: map selection survives the tutorial", run: selection },
    { name: "unit: menu screen keys keep the setup visit through Customize", run: screenKeys },
    { name: "unit: race setup model (offline field, slots, Add bot)", run: offline },
    { name: "unit: race setup model (remove bot)", run: removable },
    { name: "unit: race setup model (rail rows)", run: rail },
    { name: "unit: race setup model (online modes, editability, Start)", run: online },
    { name: "unit: race setup model (votes, most voted, ties)", run: votes },
    { name: "unit: chat model (lobby diff -> system lines)", run: diffs },
    { name: "unit: chat model (merge, mute, cap, unread)", run: merging },
    { name: "unit: chat feed (race lines, rate limit note, cap)", run: feedState },
    { name: "unit: chat placement (panel or drawer)", run: placement },
    { name: "unit: setup steps (phone)", run: steps },
    { name: "unit: menu layout tiers", run: tiers },
    { name: "unit: scroll cues", run: scrollCues },
    { name: "unit: ui fixtures (data)", run: fixtures },
  ];
}
