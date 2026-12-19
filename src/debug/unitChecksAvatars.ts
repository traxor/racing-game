// unit: avatars (race/avatars.ts): the catalogue and its picture files, the name mapping, settings, the wire fields.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { parseSettings, storedAvatarValid } from "../app/Settings";
import { sanitizeLobby, sanitizeRaceResult } from "../net/lobbyInfo";
import {
  AVATAR_ANIMALS,
  AVATAR_DRIVERS,
  AVATAR_GROUPS,
  AVATAR_IDS,
  AVATAR_MASKED,
  DEFAULT_AVATAR,
  DRIVER_AVATARS,
  avatarForName,
  avatarImg,
  avatarKind,
  randomAvatar,
  avatarLabel,
  avatarUrl,
  isAvatarId,
  sanitizeAvatar,
} from "../race/avatars";
import { DRIVER_NAMES } from "../race/drivers";
import { buildBotRacers } from "../race/botField";
import { removeBotNameAt, shuffleDriverNames, syncBotNames } from "../race/botNames";
import { buildSetupModel } from "../ui/menu/raceSetupModel";
import { parseClientMessage } from "../server/validate";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DIR = join(process.cwd(), "public", "assets", "avatars");

function art(r: UnitRecorder): void {
  r.eq("30 avatars with unique ids", [AVATAR_IDS.length, new Set(AVATAR_IDS).size], [30, 30]);
  r.eq(
    "counts per kind (20 drivers, 6 animals, 4 masked), in picker order",
    AVATAR_GROUPS.map((g) => [g.title, g.kind, g.entries.length, g.entries.every((e) => avatarKind(e.id) === g.kind)]),
    [
      ["Drivers", "driver", 20, true],
      ["Animals", "animal", 6, true],
      ["Masked", "masked", 4, true],
    ],
  );
  r.eq(
    "drivers: 11 women, 9 men; animals and masked have no gender",
    [
      AVATAR_DRIVERS.filter((a) => a.gender === "woman").length,
      AVATAR_DRIVERS.filter((a) => a.gender === "man").length,
      [...AVATAR_ANIMALS, ...AVATAR_MASKED].filter((a) => a.gender).length,
    ],
    [11, 9, 0],
  );
  r.eq(
    "every id is pNN and has a label",
    AVATAR_IDS.filter((id) => !/^p\d\d$/.test(id) || !avatarLabel(id)),
    [],
  );
  r.eq(
    "every id has a picture file",
    AVATAR_IDS.filter((id) => !existsSync(join(DIR, `${id}.webp`))),
    [],
  );
  r.eq(
    "no picture file without an id",
    readdirSync(DIR).filter((f) => f.endsWith(".webp") && !isAvatarId(f.slice(0, -5))),
    [],
  );
  const big = AVATAR_IDS.filter((id) => {
    const f = join(DIR, `${id}.webp`);
    return existsSync(f) && statSync(f).size > 40 * 1024;
  });
  r.eq("each picture stays small (under 40 KB)", big, []);
  r.eq("the url", avatarUrl("p08"), "/assets/avatars/p08.webp");
  r.eq("an unknown id shows the default picture", avatarUrl("zz"), avatarUrl(DEFAULT_AVATAR));
  const img = avatarImg("p03", 28);
  r.ok(
    "the img tag has size, empty alt and async decoding",
    img.startsWith("<img ") &&
      img.includes('width="28" height="28"') &&
      img.includes('alt=""') &&
      img.includes("async"),
  );
  r.ok("the default is a known avatar", isAvatarId(DEFAULT_AVATAR));
}

function mapping(r: UnitRecorder): void {
  const women = ["Mara Okonkwo", "Juno Ferreira", "Tess Nakamura", "Sable Quinn"];
  const men = ["Kasper Voss", "Dex Harlan", "Rio Castellan", "Odin Brandt"];
  r.eq(
    "every driver name is mapped",
    DRIVER_NAMES.filter((n) => !DRIVER_AVATARS[n]),
    [],
  );
  r.eq(
    "only driver names are mapped",
    Object.keys(DRIVER_AVATARS).filter((n) => !DRIVER_NAMES.includes(n)),
    [],
  );
  r.eq("mapped avatars are distinct", new Set(DRIVER_NAMES.map(avatarForName)).size, DRIVER_NAMES.length);
  r.eq(
    "the women's names map to women",
    women.map((n) => AVATAR_DRIVERS.find((a) => a.id === avatarForName(n))?.gender),
    women.map(() => "woman"),
  );
  r.eq(
    "the men's names map to men",
    men.map((n) => AVATAR_DRIVERS.find((a) => a.id === avatarForName(n))?.gender),
    men.map(() => "man"),
  );
  r.eq("the owner's mapping", Object.entries(DRIVER_AVATARS), [
    ["Kasper Voss", "p01"],
    ["Mara Okonkwo", "p23"],
    ["Dex Harlan", "p05"],
    ["Juno Ferreira", "p06"],
    ["Rio Castellan", "p15"],
    ["Tess Nakamura", "p02"],
    ["Odin Brandt", "p11"],
    ["Sable Quinn", "p18"],
  ]);
  r.ok(
    "the picker accepts animal and masked ids",
    isAvatarId("p08") && isAvatarId("p30") && !isAvatarId("p31") && !isAvatarId("p00"),
  );
  r.eq("sanitize keeps an animal id", sanitizeAvatar("p27"), "p27");
  r.eq(
    "old drawn ids fall back to the default",
    ["a05", "b03", "c07"].map((v) => sanitizeAvatar(v)),
    ["p01", "p01", "p01"],
  );
  const hashed = ["Bot 1", "Bot 2", "Driver 9", "Tester", "", "名前"];
  r.eq("hashed names are stable", hashed.map(avatarForName), hashed.map(avatarForName));
  r.eq("a fixed name hashes to a fixed avatar", avatarForName("Bot 1"), "p14");
  r.ok(
    "inherited object keys are hashed like any name",
    ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"].every(
      (n) => avatarKind(avatarForName(n)) === "driver",
    ),
  );
  r.ok(
    "hashed names give known DRIVER avatars only",
    Array.from({ length: 200 }, (_, i) => avatarForName(`Racer ${i}`))
      .concat(hashed.map(avatarForName))
      .every((id) => avatarKind(id) === "driver"),
  );
  r.range(
    "hashing spreads over the avatars",
    new Set(Array.from({ length: 40 }, (_, i) => avatarForName(`Bot ${i}`))).size,
    10,
    20,
  );
}

function settings(r: UnitRecorder): void {
  r.eq("default setting", DEFAULT_SETTINGS.avatar, DEFAULT_AVATAR);
  r.eq("sanitize: valid", sanitizeAvatar("p14"), "p14");
  r.eq(
    "sanitize: garbage",
    [sanitizeAvatar("x"), sanitizeAvatar(7), sanitizeAvatar(null), sanitizeAvatar({})],
    Array(4).fill(DEFAULT_AVATAR),
  );
  r.eq("parse: kept", parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, avatar: "p12" })).avatar, "p12");
  r.eq(
    "parse: unknown id falls back",
    parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, avatar: "nope" })).avatar,
    DEFAULT_AVATAR,
  );
  r.eq(
    "parse: an old drawn id migrates to the default",
    ["a05", "b04", "c01"].map((av) => parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, avatar: av })).avatar),
    [DEFAULT_AVATAR, DEFAULT_AVATAR, DEFAULT_AVATAR],
  );
  // never chosen: a random DRIVER, injected (sanitize stays pure); a chosen one is kept
  const fixed = (v: number) => () => v;
  r.eq(
    "random: unset gives a driver id",
    [0, 0.5, 0.999999].map((v) => avatarKind(sanitizeAvatar(undefined, fixed(v)))),
    ["driver", "driver", "driver"],
  );
  r.eq(
    "random: the pick follows the injected number",
    [randomAvatar(fixed(0)), randomAvatar(fixed(0.999999))],
    ["p01", "p29"],
  );
  r.eq("random: a valid id is kept", sanitizeAvatar("p27", fixed(0)), "p27");
  r.eq("random: old drawn ids get a random driver", sanitizeAvatar("b04", fixed(0)), "p01");
  r.eq(
    "random: every driver is reachable",
    new Set(Array.from({ length: 200 }, (_, i) => randomAvatar(fixed(i / 200)))).size,
    20,
  );
  r.eq(
    "random: parse without a stored avatar uses it",
    parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, avatar: "nope" }), fixed(0.5)).avatar,
    randomAvatar(fixed(0.5)),
  );
  r.eq(
    "random: parse with no stored settings uses it",
    parseSettings(null, fixed(0.5)).avatar,
    randomAvatar(fixed(0.5)),
  );
  r.eq(
    "random: parse keeps a stored avatar",
    parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, avatar: "p12" }), fixed(0.5)).avatar,
    "p12",
  );
  r.eq(
    "stored avatar check (decides whether to save once)",
    [null, "{}", '{"avatar":"a05"}', '{"avatar":"p12"}', "{bad"].map(storedAvatarValid),
    [false, false, false, true, false],
  );
  const { avatar: _drop, ...old } = DEFAULT_SETTINGS;
  void _drop;
  r.eq("parse: an old file without it", parseSettings(JSON.stringify(old)).avatar, DEFAULT_AVATAR);
}

function wire(r: UnitRecorder): void {
  const hello = (extra: object): unknown =>
    parseClientMessage(JSON.stringify({ type: "hello", version: 14, name: "A", ...extra }));
  r.eq("hello keeps a known avatar", (hello({ av: "p03" }) as { av?: string }).av, "p03");
  r.eq(
    "hello keeps an animal / object avatar",
    [(hello({ av: "p08" }) as { av?: string }).av, (hello({ av: "p30" }) as { av?: string }).av],
    ["p08", "p30"],
  );
  r.eq(
    "setAvatar accepts every id on the wire",
    AVATAR_IDS.every(
      (id) => (parseClientMessage(JSON.stringify({ type: "setAvatar", av: id })) as { av?: string } | null)?.av === id,
    ),
    true,
  );
  r.eq("hello drops an unknown avatar (no violation)", (hello({ av: "zz" }) as { av?: string }).av, undefined);
  r.eq("hello drops a non-string avatar", (hello({ av: 5 }) as { av?: string }).av, undefined);
  r.eq("hello without it is fine", (hello({}) as { av?: string } | null)?.av, undefined);
  r.eq("setAvatar parses", parseClientMessage(JSON.stringify({ type: "setAvatar", av: "p22" })), {
    type: "setAvatar",
    av: "p22",
  });
  r.eq(
    "setAvatar with a non-string is invalid",
    parseClientMessage(JSON.stringify({ type: "setAvatar", av: 3 })),
    null,
  );
  r.eq(
    "setAvatar with a long string is invalid",
    parseClientMessage(JSON.stringify({ type: "setAvatar", av: "x".repeat(40) })),
    null,
  );
  const lobby = sanitizeLobby({
    players: [
      { id: 1, name: "A", inRace: true, carClass: "striker", color: [0.2, 0.2, 0.2], av: "p10" },
      { id: 2, name: "B", inRace: true, carClass: "striker", color: [0.2, 0.2, 0.2], av: "bogus" },
      { id: 3, name: "C", inRace: true, carClass: "striker", color: [0.2, 0.2, 0.2] },
    ],
    hostId: 1,
    mapId: "pinewood-ridge",
    laps: 3,
    phase: "lobby",
  });
  const res = sanitizeRaceResult({
    standings: [{ name: "A", avatar: "p04" }, { name: "B", avatar: "zz" }, { name: "C" }],
  });
  r.eq(
    "result parse: avatars",
    res?.standings.map((s) => s.avatar),
    ["p04", undefined, undefined],
  );
  r.eq(
    "lobby parse: known avatar kept, unknown / absent dropped",
    lobby?.players.map((p: { av?: string }) => p.av),
    ["p10", undefined, undefined],
  );
}

function model(r: UnitRecorder): void {
  const base = {
    mode: "offline" as const,
    maps: [],
    selectedMapId: "x",
    laps: 3,
    bots: { count: 2, difficulty: "easy" as const },
    players: [],
    myId: 0,
    hostId: 0,
    car: { classId: "striker" as const, look: DEFAULT_SETTINGS.carLook, isDefault: true },
  };
  const rows = (m: ReturnType<typeof buildSetupModel>): (string | null)[] =>
    m.field.map((f) => (f.kind === "player" ? f.avatar : null));
  const off = rows(buildSetupModel({ ...base, avatar: "p14" }));
  r.eq("offline field: your avatar, then hashed bot avatars", off.slice(0, 3), [
    "p14",
    avatarForName("Bot 1"),
    avatarForName("Bot 2"),
  ]);
  const on = rows(
    buildSetupModel({
      ...base,
      mode: "host",
      myId: 1,
      hostId: 1,
      avatar: "p17",
      players: [
        { id: 1, name: "Me", color: [0.2, 0.2, 0.2], carClass: "striker", inRace: true, av: "p02" },
        { id: 2, name: "Kasper Voss", color: [0.2, 0.2, 0.2], carClass: "striker", inRace: true, bot: "easy" },
        { id: 3, name: "Pal", color: [0.2, 0.2, 0.2], carClass: "striker", inRace: true, av: "p19" },
      ],
    }),
  );
  r.eq("lobby field: own setting wins, bot mapped, human's av", on.slice(0, 3), ["p17", "p01", "p19"]);
}

function botNames(r: UnitRecorder): void {
  const seq = (seed: number) => {
    let x = seed;
    return () => (x = (x * 1664525 + 1013904223) >>> 0) / 0x100000000;
  };
  const order = shuffleDriverNames(seq(7));
  r.eq("the shuffle is a permutation of the driver names", [...order].sort(), [...DRIVER_NAMES].sort());
  r.eq("the shuffle is stable for a seed", shuffleDriverNames(seq(7)), order);
  r.ok("another seed gives another order", shuffleDriverNames(seq(8)).join() !== order.join());
  const five = syncBotNames([], order, 5);
  r.eq("five bots: the first five of the order, unique", [five, new Set(five).size], [order.slice(0, 5), 5]);
  r.eq("adding one keeps the others and adds the next name", syncBotNames(five, order, 6), order.slice(0, 6));
  r.eq("lowering the count trims the end", syncBotNames(five, order, 3), order.slice(0, 3));
  const gone = removeBotNameAt(five, 1);
  r.eq("removing a bot keeps the others' names", gone, [order[0], order[2], order[3], order[4]]);
  const again = syncBotNames(gone, order, 5);
  r.eq(
    "adding after a removal brings the first unused name of the order (the freed one), no repeats",
    [again.slice(0, 4), again[4], new Set(again).size],
    [gone, order[1], 5],
  );
  const seven = syncBotNames([], order, 7);
  r.eq(
    "seven bots are unique driver names",
    [new Set(seven).size, seven.every((n) => DRIVER_NAMES.includes(n))],
    [7, true],
  );
  const base = {
    mode: "offline" as const,
    maps: [],
    selectedMapId: "x",
    laps: 3,
    players: [],
    myId: 0,
    hostId: 0,
    car: { classId: "striker" as const, look: DEFAULT_SETTINGS.carLook, isDefault: true },
  };
  const m = buildSetupModel({ ...base, bots: { count: 3, difficulty: "easy" as const, names: five.slice(0, 3) } });
  const rows = m.field.filter((f) => f.kind === "player" && f.bot);
  r.eq(
    "setup rows show the names with their mapped avatars",
    rows.map((f) => f.kind === "player" && [f.name, f.avatar]),
    five.slice(0, 3).map((n) => [n, avatarForName(n)]),
  );
  const field = buildBotRacers(5, "easy", 123, undefined, five);
  r.eq(
    "the race uses the setup's names",
    field.map((f) => f.name),
    five,
  );
  r.eq(
    "without names the seeded pick stands (same seed, same field)",
    buildBotRacers(5, "easy", 123).map((f) => f.name),
    buildBotRacers(5, "easy", 123).map((f) => f.name),
  );
  r.eq(
    "names do not change classes or paints",
    field.map((f) => [f.carClass, f.color]),
    buildBotRacers(5, "easy", 123).map((f) => [f.carClass, f.color]),
  );
}

export function avatarSuites(): UnitSuite[] {
  return [
    { name: "unit: avatar catalogue and pictures", run: art },
    { name: "unit: avatar name mapping", run: mapping },
    { name: "unit: avatar setting", run: settings },
    { name: "unit: avatar wire fields", run: wire },
    { name: "unit: avatar in the setup field", run: model },
    { name: "unit: bot names at setup", run: botNames },
  ];
}
