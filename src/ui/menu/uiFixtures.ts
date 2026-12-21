// UI fixtures (debug mode only): `?uifixture=<name>` renders the race setup view with fake data and no server, so every
// state can be looked at without networking. A fixture is a small mutable state (lobby or offline field, chat lines)
// that feeds the same model + view as the real screens; it never touches the real settings.
import type { BotDifficulty } from "../../ai/types";
import { classDefaultLook, defaultCarLook } from "../../vehicle/carLook";
import type { CarLook } from "../../vehicle/carLook";
import type { ChatLine, LobbyInfo, LobbyPlayer } from "../../net/protocol";
import type { MapDefinition } from "../../maps/types";
import type { RaceResult } from "../../app/AppState";
import { awardCash, buyStage, readProgress } from "../../app/Progress";
import type { Progress } from "../../app/Progress";
import { memoryStore } from "../../app/Records";
import { applyRace, newCupRun } from "../../race/cup";
import type { CupRun } from "../../race/cup";
import { CUPS } from "../../race/cups";
import { PAINT_SWATCHES } from "../../vehicle/paintSwatches";
import type { CarClassId } from "../../vehicle/CarClass";
import { MAX_BOTS } from "../../race/botField";
import { ChatFeed } from "./chatModel";
import type { LobbyNames } from "./chatModel";
import type { ChatSource } from "./chatPanel";
import { CAR_CLASS_INFO } from "./menuLogic";
import { setupMapOf, sameCar } from "./raceSetupModel";
import type { SetupInput, SetupMap, SetupMode, TrackSort } from "./raceSetupModel";
import type { ChatBinding, SetupActions } from "./raceSetupView";

export const FIXTURE_NAMES = [
  "setup-offline",
  "setup-offline-tutorialcard",
  "lobby-host",
  "lobby-host-8",
  "lobby-guest",
  "lobby-racing",
  "maps-20",
  "chat-busy",
  "chat-unsupported",
  "results-cash",
  "results-arena",
  "garage-upgrades",
  "cup-standings",
  "cup-picker",
  "cup-podium",
  "cup-continue",
  "setup-arena",
  "setup-koRace",
] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];

export function isFixtureName(v: unknown): v is FixtureName {
  return typeof v === "string" && (FIXTURE_NAMES as readonly string[]).includes(v);
}

const ME = 1;
const DEFAULT_CAR = { classId: "striker" as CarClassId, look: defaultCarLook(PAINT_SWATCHES[0]!.color) };
const colorOf = (i: number): [number, number, number] => [...PAINT_SWATCHES[i % PAINT_SWATCHES.length]!.color];

function human(
  id: number,
  name: string,
  ci: number,
  carClass: CarClassId,
  extra: Partial<LobbyPlayer> = {},
): LobbyPlayer {
  return { id, name, inRace: true, carClass, color: colorOf(ci), rttMs: 20 + ((id * 37) % 160), ...extra };
}
function bot(id: number, name: string, ci: number, carClass: CarClassId, d: BotDifficulty): LobbyPlayer {
  return { id, name, inRace: true, carClass, color: colorOf(ci), bot: d };
}

export class UiFixture {
  mode: SetupMode;
  readonly myId = ME;
  maps: SetupMap[];
  selectedMapId: string;
  laps = 3;
  sort: TrackSort = "default";
  sortDesc = false;
  bots: { count: number; difficulty: BotDifficulty } = { count: 5, difficulty: "medium" };
  lobby: LobbyInfo | null = null;
  car: { classId: CarClassId; look: CarLook } = { ...DEFAULT_CAR };
  banner = false;
  /** A results fixture (`results-cash`): the results screen over this fake result replaces the setup view. */
  results: RaceResult | null = null;
  /** A garage fixture (`garage-upgrades`): the garage on the Upgrades tab over this fake progress; buying changes nothing. */
  garageProgress: Progress | null = null;
  /** The Grand Prix picker fixture (`cup-picker`): the cup screen replaces the setup view. */
  cupPicker = false;
  /** `cup-continue`: the picker with a cup in progress (the Continue / Start new prompt). */
  cupSaved: CupRun | null = null;
  /** Offline setup: the Upgrades row and the Mode row (arena options) the single player screen shows; null = not shown. */
  arenaSetup: { mode: "race" | "lastStanding" | "koRace"; lives: number; durationS: number } | null = {
    mode: "race",
    lives: 3,
    durationS: 180,
  };
  notice: string | null = null;
  chat: ChatBinding | null = null;
  private net: ChatLine[] = [];
  private listeners = new Set<() => void>();
  private nextId = 1;
  readonly realMaps = new Map<string, MapDefinition>();
  private nextPlayerId = 100;

  constructor(
    readonly name: FixtureName,
    menuMaps: readonly MapDefinition[],
  ) {
    this.maps = menuMaps.map(setupMapOf);
    for (const m of menuMaps) this.realMaps.set(m.id, m);
    this.selectedMapId = this.maps[1]?.id ?? this.maps[0]!.id;
    this.mode = "offline";
  }

  /** The map whose outline a rail id draws (fake maps borrow a real one). */
  mapFor(id: string): MapDefinition | undefined {
    return this.realMaps.get(id);
  }

  names(): LobbyNames {
    return {
      mapName: (id) => this.maps.find((m) => m.id === id)?.name ?? id,
      className: (c) => CAR_CLASS_INFO[c].name,
    };
  }

  input(): SetupInput {
    const best: Record<string, number> = {};
    this.maps.forEach((m, i) => {
      if (i % 3 !== 2) best[m.id] = 80 + i * 7.123;
    });
    return {
      mode: this.mode,
      maps: this.maps,
      selectedMapId: this.selectedMapId,
      laps: this.lobby?.laps ?? this.laps,
      bots: this.lobby
        ? {
            count: this.lobby.players.filter((p) => p.bot).length,
            difficulty: this.lobby.players.find((p) => p.bot)?.bot ?? this.bots.difficulty,
          }
        : this.bots,
      players: this.lobby?.players ?? [],
      myId: this.myId,
      hostId: this.lobby?.hostId ?? this.myId,
      car: { ...this.car, isDefault: sameCar(this.car, DEFAULT_CAR) },
      bestTimes: best,
      sort: this.sort,
      sortDesc: this.sortDesc,
      muted: this.chat?.feed.muted,
      ...(this.mode === "offline"
        ? { upgrades: true, ...(this.arenaSetup ? { arena: { ...this.arenaSetup } } : {}) }
        : {}),
    };
  }

  private notify(): void {
    for (const cb of [...this.listeners]) cb();
  }

  private say(from: number, name: string, t: string): void {
    this.net.push({ id: this.nextId++, from, name, t, at: Date.now() });
  }

  buildChat(supported: boolean, lines: readonly [number, string, string][]): void {
    for (const [from, name, t] of lines) this.say(from, name, t);
    const source: ChatSource = {
      supported,
      myId: this.myId,
      lines: () => this.net,
      send: (t) => {
        this.say(this.myId, this.lobby?.players.find((p) => p.id === this.myId)?.name ?? "You", t);
        this.notify();
      },
      rateLimitedAt: () => 0,
      subscribe: (cb) => {
        this.listeners.add(cb);
        return () => this.listeners.delete(cb);
      },
    };
    const feed = new ChatFeed();
    this.chat = { feed, source };
  }

  /** A few system lines from a lobby diff, so the feed shows what the real one derives. */
  seedSystemLines(before: LobbyInfo, after: LobbyInfo): void {
    const feed = this.chat?.feed;
    if (!feed) return;
    const last = (): number => (this.net.length ? this.net[this.net.length - 1]!.id : 0);
    feed.feedLobby(before, last(), Date.now(), this.names());
    feed.feedLobby(after, last(), Date.now(), this.names());
  }

  /** Actions that change the fake state and ask for a redraw. */
  actions(
    rerender: () => void,
    base: Pick<SetupActions, "drag" | "prefetch" | "customize" | "setAvatar" | "setSort">,
  ): SetupActions {
    const me = (): LobbyPlayer | undefined => this.lobby?.players.find((p) => p.id === this.myId);
    return {
      ...base,
      back: () => {
        this.notice = "Fixture: Back / Leave does nothing here";
        rerender();
      },
      setMode: (m) => {
        if (this.arenaSetup) this.arenaSetup = { ...this.arenaSetup, mode: m };
        rerender();
      },
      setLives: (n) => {
        if (this.arenaSetup) this.arenaSetup = { ...this.arenaSetup, lives: n };
        rerender();
      },
      setDuration: (sec) => {
        if (this.arenaSetup) this.arenaSetup = { ...this.arenaSetup, durationS: sec };
        rerender();
      },
      setUpgrades: () => rerender(),
      setSort: (sort, desc) => {
        this.sort = sort; // the fixture's own: the real settings stay untouched
        this.sortDesc = desc;
        rerender();
      },
      pickTrack: (id) => {
        this.selectedMapId = id;
        if (this.lobby) this.lobby = { ...this.lobby, mapId: id };
        rerender();
      },
      vote: (id) => {
        const m = me();
        if (m) m.vote = m.vote === id ? undefined : id;
        rerender();
      },
      pickMostVoted: () => {
        const counts = new Map<string, number>();
        for (const p of this.lobby?.players ?? []) if (p.vote) counts.set(p.vote, (counts.get(p.vote) ?? 0) + 1);
        const top = this.maps.map((m) => m.id).sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))[0];
        if (top) this.selectedMapId = top;
        if (this.lobby && top) this.lobby = { ...this.lobby, mapId: top };
        rerender();
      },
      setLaps: (n) => {
        this.laps = n;
        if (this.lobby) this.lobby = { ...this.lobby, laps: n };
        rerender();
      },
      setBots: (n) => {
        if (!this.lobby) this.bots = { ...this.bots, count: Math.max(0, Math.min(MAX_BOTS, n)) };
        else this.setLobbyBots(n);
        rerender();
      },
      setDifficulty: (d) => {
        this.bots = { ...this.bots, difficulty: d };
        if (this.lobby) for (const p of this.lobby.players) if (p.bot) p.bot = d;
        rerender();
      },
      addBot: () => {
        if (this.lobby) this.setLobbyBots(this.lobby.players.filter((p) => p.bot).length + 1);
        else this.bots = { ...this.bots, count: Math.min(MAX_BOTS, this.bots.count + 1) };
        rerender();
      },
      carChange: (classId) => {
        const look = classDefaultLook(classId); // each class has its own style
        this.car = { classId, look };
        const m = me();
        if (m) {
          m.carClass = classId;
          m.color = [...look.paint];
        }
        rerender();
      },
      setDefault: () => {
        Object.assign(DEFAULT_CAR, { classId: this.car.classId, look: this.car.look });
        rerender();
      },
      start: () => {
        this.notice = "Fixture: Start does nothing here";
        rerender();
      },
      spectate: () => {
        this.notice = "Fixture: Spectate does nothing here";
        rerender();
      },
      toggleMute: (id) => {
        this.chat?.feed.toggleMute(id);
        rerender();
      },
      tutorial: () => {
        this.notice = "Fixture: the tutorial does not start here";
        rerender();
      },
      dismissTutorial: () => {
        this.banner = false;
        rerender();
      },
    };
  }

  private setLobbyBots(n: number): void {
    const lobby = this.lobby;
    if (!lobby) return;
    const humans = lobby.players.filter((p) => !p.bot);
    const want = Math.max(0, Math.min(8 - humans.length, n));
    const bots = lobby.players.filter((p) => p.bot);
    const keep = bots.slice(0, want);
    const classes: CarClassId[] = ["striker", "bulwark", "wasp", "lance"];
    while (keep.length < want) {
      const i = keep.length;
      keep.push(bot(this.nextPlayerId++, `Bot ${this.nextPlayerId}`, i + 2, classes[i % 4]!, this.bots.difficulty));
    }
    this.lobby = { ...lobby, players: [...humans, ...keep] };
  }
}

const LONG_WORD = "Supercalifragilisticexpialidocious".repeat(6).slice(0, 200);

const CHAT_SHORT: [number, string, string][] = [
  [2, "Marek", "pinewood again? \u{1F605}"],
  [3, "Juno", "ice lane or nothing"],
  [2, "Marek", "fine. but I'm bringing the skyhammer"],
];

export function createFixture(name: FixtureName, menuMaps: readonly MapDefinition[]): UiFixture {
  const fx = new UiFixture(name, menuMaps);
  const baseLobby = (players: LobbyPlayer[], hostId: number, phase: LobbyInfo["phase"] = "lobby"): LobbyInfo => ({
    players,
    hostId,
    mapId: fx.selectedMapId,
    laps: 3,
    phase,
  });
  const trio = (): LobbyPlayer[] => [
    human(1, "Hilda", 0, "striker"),
    human(2, "Marek", 2, "lance"),
    human(3, "Juno", 4, "wasp"),
    bot(4, "Kestrel", 1, "bulwark", "medium"),
  ];
  switch (name) {
    case "setup-offline":
      break;
    case "setup-offline-tutorialcard":
      fx.banner = true;
      break;
    case "results-cash":
      fx.results = fakeResult();
      break;
    case "results-arena":
      fx.results = fakeArenaResult();
      break;
    case "garage-upgrades": {
      const store = memoryStore();
      awardCash(store, "fixture", [{ id: "fixture", label: "fixture", amount: 6000 }]);
      buyStage(store, "striker", "tyres");
      buyStage(store, "striker", "engine");
      buyStage(store, "striker", "engine");
      fx.garageProgress = readProgress(store);
      break;
    }
    case "cup-standings":
      fx.results = fakeCupResult();
      break;
    case "cup-podium":
      fx.results = fakeCupResult(true);
      break;
    case "cup-picker":
      fx.cupPicker = true;
      break;
    case "cup-continue":
      fx.cupPicker = true;
      fx.cupSaved = fakeCupResult().cup!.run;
      break;
    case "setup-arena":
    case "setup-koRace":
      fx.arenaSetup = { mode: name === "setup-arena" ? "lastStanding" : "koRace", lives: 3, durationS: 180 };
      fx.maps = fx.maps.filter((m) => m.arena);
      fx.selectedMapId = fx.maps[0]?.id ?? fx.selectedMapId;
      break;
    case "maps-20": {
      const real = [...menuMaps];
      const fake: SetupMap[] = Array.from({ length: 20 }, (_, i) => {
        const src = real[i % real.length]!;
        const m = setupMapOf(src);
        return {
          ...m,
          id: `fake-${i + 1}`,
          name: i === 4 ? "The Extraordinarily Long Winding Mountain Pass Of Doom" : `${src.name} ${i + 1}`,
          dev: i === 18,
        };
      });
      fx.maps = fake;
      fake.forEach((m, i) => fx.realMaps.set(m.id, real[i % real.length]!));
      fx.selectedMapId = "fake-13";
      break;
    }
    case "lobby-host": {
      fx.mode = "host";
      const players = trio();
      players[1]!.vote = menuMaps[0]!.id;
      players[2]!.vote = menuMaps[3]?.id ?? menuMaps[0]!.id;
      fx.lobby = baseLobby(players, 1);
      fx.buildChat(true, CHAT_SHORT);
      const before = baseLobby(players.slice(0, 2), 1);
      fx.seedSystemLines(before, fx.lobby);
      break;
    }
    case "lobby-host-8": {
      fx.mode = "host";
      const players: LobbyPlayer[] = [
        human(1, "Hilda the Extraordinary Racing Driver", 0, "striker"),
        human(2, "\u{1F3CE}️\u{1F4A8} DriftKing", 1, "lance", { vote: menuMaps[2]?.id }),
        human(3, "山田太郎", 2, "wasp", { vote: menuMaps[2]?.id }),
        human(4, "مرحبا بالعالم", 3, "bulwark", { vote: menuMaps[1]?.id }),
        human(5, "Αλέξανδρος_Παπαδόπουλος", 4, "striker", { rttMs: 310 }),
        bot(6, "Kestrel", 5, "bulwark", "easy"),
        bot(7, "Nova", 1, "wasp", "hard"),
        bot(8, "Rook", 0, "lance", "expert"),
      ];
      fx.lobby = baseLobby(players, 1);
      fx.buildChat(true, [
        [2, "\u{1F3CE}️\u{1F4A8} DriftKing", "let's go \u{1F680}\u{1F680}\u{1F680}"],
        [3, "山田太郎", "よろしくお願いします"],
        [4, "مرحبا بالعالم", "مرحبا بالجميع، هل نبدأ السباق الآن؟"],
      ]);
      fx.seedSystemLines(baseLobby(players.slice(0, 5), 1), fx.lobby);
      break;
    }
    case "lobby-guest": {
      fx.mode = "guest";
      const players = trio();
      players[0] = human(1, "Hilda", 0, "striker", { vote: menuMaps[2]?.id ?? menuMaps[0]!.id });
      players[1] = human(2, "Marek", 2, "lance", { vote: menuMaps[0]!.id });
      players[2] = human(3, "Juno", 4, "wasp", { vote: menuMaps[2]?.id ?? menuMaps[0]!.id });
      // the host is Marek; the viewer is player 1
      fx.lobby = baseLobby(players, 2);
      fx.buildChat(true, CHAT_SHORT);
      fx.seedSystemLines(baseLobby(players.slice(0, 2), 2), fx.lobby);
      break;
    }
    case "lobby-racing": {
      fx.mode = "racing";
      const players = trio().map((p) => (p.id === 1 ? { ...p, inRace: false } : p));
      fx.lobby = baseLobby(players, 2, "race");
      fx.buildChat(true, CHAT_SHORT);
      break;
    }
    case "chat-busy": {
      fx.mode = "host";
      fx.lobby = baseLobby(trio(), 1);
      const lines: [number, string, string][] = [];
      for (let i = 0; i < 60; i++) {
        const who = [2, 3, 1][i % 3]!;
        const nm = ["Marek", "Juno", "Hilda"][i % 3]!;
        let t = `message number ${i + 1}, racing is fun`;
        if (i === 40) t = LONG_WORD;
        if (i === 45) t = "שלום לכולם, אפשר להתחיל? مرحبا";
        if (i === 50) t = "x".repeat(60) + " " + "y".repeat(60);
        lines.push([who, nm, t]);
      }
      fx.buildChat(true, lines);
      fx.seedSystemLines(baseLobby(trio().slice(0, 2), 1), fx.lobby);
      break;
    }
    case "chat-unsupported": {
      fx.mode = "guest";
      fx.lobby = baseLobby(trio(), 2);
      fx.buildChat(false, []);
      fx.seedSystemLines(baseLobby(trio().slice(0, 2), 2), fx.lobby);
      break;
    }
  }
  return fx;
}

/** A finished race with a paid receipt: 3rd of 6 on Pinewood Ridge, 3 laps, two wrecks credited. */
/** Race two of the Rookie Cup: the table after it and the table before (the points panel's arrows). */
function fakeCupResult(finish = false): RaceResult {
  const first = fakeResult();
  const bots = first.standings.filter((x) => !x.isPlayer).map((x) => x.name);
  const run0 = newCupRun(CUPS[0]!, {
    runId: "fixture",
    fieldSeed: 7,
    botNames: bots,
    difficulty: "medium",
    carClass: "striker",
  });
  const run1 = applyRace(run0, first);
  const second: RaceResult = {
    ...first,
    mapId: "container-port",
    position: 1,
    standings: [...first.standings]
      .reverse()
      .map((x, i) => ({ ...x, position: i + 1, gap: i === 0 ? "" : `+${(i * 1.7).toFixed(3)}` })),
  };
  const run2 = applyRace(run1, second);
  if (!finish) return { ...second, cup: { run: run2, before: run1 } };
  // the last race of the cup: the table after four races (the same two results twice), the record line and the cup's pay
  const run3 = applyRace(run2, { ...first, mapId: CUPS[0]!.mapIds[2]! }, 2);
  const run4 = applyRace(run3, { ...second, mapId: CUPS[0]!.mapIds[3]! }, 3);
  return {
    ...second,
    mapId: CUPS[0]!.mapIds[3]!,
    cup: {
      run: run4,
      before: run3,
      record: { isBest: true, bestPoints: 41, previousBestPoints: 35 },
      cash: {
        key: "cup:fixture",
        lines: [{ id: "cupDone", label: "Cup completed", amount: 480 }],
        total: 480,
        balance: 5800,
      },
    },
  };
}

/** A Last car standing result (`results-arena`): the arena table in place of the lap-time one. */
function fakeArenaResult(): RaceResult {
  const base = fakeResult();
  const names = ["Kestrel", "You", "Vega", "Marek", "Juno", "Rook"];
  return {
    ...base,
    mapId: "scrapyard",
    laps: 1,
    lapTimes: [],
    bestLap: 0,
    position: 2,
    record: undefined,
    standings: names.map((name, i) => ({
      name,
      isPlayer: name === "You",
      position: i + 1,
      finished: i === 0,
      totalTime: null,
      bestLap: null,
      lapsCompleted: 0,
      gap: "",
      stats: { dealt: 300 - i * 45, wrecks: Math.max(0, 5 - i), taken: 20 + i * 5, hits: 4 },
    })),
    arena: {
      mode: "lastStanding",
      ending: "last",
      rows: names.map((_, i) => ({
        racer: i,
        kos: Math.max(0, 5 - i),
        deaths: i === 0 ? 1 : 3,
        lives: i === 0 ? 2 : 0,
        outAtS: i === 0 ? null : 200 - i * 25,
        dmg: 300 - i * 45,
      })),
    },
  };
}

function fakeResult(): RaceResult {
  const names = ["Kestrel", "Vega", "You", "Marek", "Juno", "Rook"];
  return {
    mapId: "pinewood-ridge",
    laps: 3,
    totalTime: 203.412,
    lapTimes: [68.2, 67.1, 68.1],
    bestLap: 67.1,
    position: 3,
    carClass: "striker",
    standings: names.map((name, i) => ({
      name,
      isPlayer: name === "You",
      position: i + 1,
      finished: true,
      totalTime: 199.2 + i * 2.1,
      bestLap: 66.4 + i * 0.5,
      lapsCompleted: 3,
      gap: i === 0 ? "" : `+${(i * 2.1).toFixed(3)}`,
      stats: { dealt: 60 - i * 8, wrecks: name === "You" ? 2 : i % 2, taken: 20 + i * 5, hits: 4 },
    })),
    myStats: {
      dealt: 44,
      blocked: 6,
      hits: 5,
      wrecks: 2,
      taken: 35,
      selfDamage: 0,
      wrecked: 0,
      byWeapon: { missile: 44 },
    },
    record: {
      previousBest: 205.1,
      previousBestLap: 68,
      previousBestClass: "striker",
      isNewRecord: true,
      isNewBestLap: false,
    },
    earnings: {
      key: "race:pinewood-ridge:1",
      lines: [
        { id: "finish", label: "Finish", amount: 240 },
        { id: "position", label: "Position", amount: 168 },
        { id: "damage", label: "Damage dealt", amount: 106 },
        { id: "ko", label: "Wrecks", amount: 192 },
      ],
      total: 706,
      balance: 5320,
    },
  };
}
