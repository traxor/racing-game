// Unit suites: earnings and the progress store (v37 WP6b, docs/PLAN-v37-wp6-upgrades.md), the cash panel's view model and the
// results side-column registry. DOM-free: the panels' own elements are exercised in the browser (ui-shots).
import {
  PROGRESS_STORAGE_KEY,
  awardCash,
  buyStage,
  nextStageCost,
  readProgress,
  stageTotal,
  tuneOf,
} from "../app/Progress";
import { FEATURE_PREVIEW, featureVisible } from "../app/featurePreview";
import type { FeatureId } from "../app/featurePreview";
import { memoryStore } from "../app/Records";
import { earningsForResult, raceCashKey, nextRaceStamp } from "../app/raceCash";
import type { RaceResult } from "../app/AppState";
import { TUNING } from "../config/tuning";
import { difficultyMultiplier, lengthMultiplier, positionPay, raceEarnings } from "../race/earnings";
import type { EarningLine } from "../race/earnings";
import { cashPanelModel, formatCash } from "../ui/menu/cashPanel";
import { resultsUpgradesCar } from "../ui/menu/resultsPanels";
import { carClassStats } from "../ui/menu/menuLogic";
import { partEffect, upgradesModel } from "../ui/menu/upgradesView";
import { STOCK_TUNE, TUNE_PARTS } from "../vehicle/carTune";
import type { CarTune } from "../vehicle/carTune";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { resultsPanels } from "../ui/menu/resultsPanels";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const C = TUNING.cash;
const L = (id: string, amount: number): EarningLine => ({ id, label: id, amount });
const base = { finished: true, position: 4, fieldSize: 6, dealt: 0, wrecks: 0, taken: 100 };

function earnings(r: UnitRecorder): void {
  r.eq("1st of a full grid pays the maximum", positionPay(1, 6), C.position.max);
  r.eq("last pays nothing", positionPay(6, 6), 0);
  r.eq("a field of one pays nothing", positionPay(1, 1), 0);
  r.ok(
    "position pay falls with the place",
    [1, 2, 3, 4, 5, 6].every((p, i, a) => i === 0 || positionPay(p, 6) < positionPay(a[i - 1]!, 6)),
  );
  r.eq("4th of 6", positionPay(4, 6), Math.round(700 * Math.pow(2 / 5, 1.3)));
  r.eq("a bad place never pays negative", [positionPay(0, 6), positionPay(9, 6), positionPay(NaN, 6)], [0, 0, 0]);

  const plain = raceEarnings(base);
  r.eq(
    "finish + position, taken too much for the clean bonus",
    plain.lines.map((l) => l.id),
    ["finish", "position"],
  );
  r.eq(
    "total is the sum of the lines",
    plain.total,
    plain.lines.reduce((a, l) => a + l.amount, 0),
  );
  r.eq("finish pays 300", plain.lines[0]!.amount, 300);
  const dnf = raceEarnings({ ...base, finished: false, taken: 0 });
  r.eq(
    "a DNF pays 100 and no clean bonus",
    [dnf.lines[0]!.id, dnf.lines[0]!.amount, dnf.lines.some((l) => l.id === "clean")],
    ["finish", 100, false],
  );
  r.ok(
    "a clean finish adds the bonus",
    raceEarnings({ ...base, taken: 24 }).lines.some((l) => l.id === "clean" && l.amount === 100),
  );
  r.ok("25 HP taken is not clean", !raceEarnings({ ...base, taken: 25 }).lines.some((l) => l.id === "clean"));
  r.eq("damage 3 per HP", raceEarnings({ ...base, dealt: 50 }).lines.find((l) => l.id === "damage")!.amount, 150);
  r.eq("damage is capped", raceEarnings({ ...base, dealt: 9999 }).lines.find((l) => l.id === "damage")!.amount, 400);
  r.eq("KOs 120 each", raceEarnings({ ...base, wrecks: 2 }).lines.find((l) => l.id === "ko")!.amount, 240);
  r.eq("KOs are capped at 5", raceEarnings({ ...base, wrecks: 40 }).lines.find((l) => l.id === "ko")!.amount, 600);
  r.eq(
    "a field of one: finish only",
    raceEarnings({ ...base, position: 1, fieldSize: 1 }).lines.map((l) => l.id),
    ["finish"],
  );
  r.ok(
    "nothing negative or fractional, whatever the input",
    raceEarnings({
      finished: true,
      position: -3,
      fieldSize: -1,
      dealt: NaN,
      wrecks: -4,
      taken: NaN,
      difficultyMult: NaN,
      lengthMult: -1,
    }).lines.every((l) => Number.isInteger(l.amount) && l.amount > 0),
  );

  const x = raceEarnings({ ...base, difficultyMult: 1.2, lengthMult: 2 });
  r.eq(
    "multipliers scale every line",
    x.lines.map((l) => l.amount),
    plain.lines.map((l) => Math.round(l.amount * 2.4)),
  );
  r.eq(
    "difficulty table",
    ["easy", "medium", "hard", "expert"].map((d) => difficultyMultiplier(d as "easy")),
    [0.6, 0.8, 1, 1.2],
  );
  r.eq("no bots = 1", [difficultyMultiplier(null), difficultyMultiplier([])], [1, 1]);
  r.near("a mixed lobby takes the mean", difficultyMultiplier(["easy", "expert"]), 0.9);
  r.eq(
    "length: 60 s is 1, clamped 0.6..2",
    [lengthMultiplier(60), lengthMultiplier(1), lengthMultiplier(9999), lengthMultiplier(NaN)],
    [1, 0.6, 2, 0.6],
  );

  // typical numbers from the plan: 4th of 6 on a medium circuit about 650, a win with two KOs about 1700
  const typical = raceEarnings({ ...base, difficultyMult: 1, lengthMult: 1, dealt: 80, taken: 10 }).total;
  r.range("4th of 6, some damage, clean: a few hundred", typical, 500, 900);
  const win = raceEarnings({
    ...base,
    position: 1,
    wrecks: 2,
    dealt: 120,
    taken: 5,
    difficultyMult: 1,
    lengthMult: 1.2,
  }).total;
  r.range("a win with two KOs", win, 1500, 2300);

  // arena: placement, damage and KO lines, no finish line, no clean bonus
  const arena = raceEarnings({ ...base, gameMode: "koRace", position: 2, wrecks: 3, dealt: 60, taken: 0 });
  r.eq(
    "arena lines",
    arena.lines.map((l) => l.id),
    ["position", "damage", "ko"],
  );
}

const MAP_RESULT: RaceResult = {
  mapId: "pinewood-ridge",
  laps: 3,
  totalTime: 200,
  lapTimes: [66, 67, 67],
  bestLap: 66,
  position: 2,
  carClass: "striker",
  standings: [
    { name: "A", isPlayer: false, position: 1, finished: true, totalTime: 199, bestLap: 65, lapsCompleted: 3, gap: "" },
    {
      name: "You",
      isPlayer: true,
      position: 2,
      finished: true,
      totalTime: 200,
      bestLap: 66,
      lapsCompleted: 3,
      gap: "+1.000",
    },
    {
      name: "B",
      isPlayer: false,
      position: 3,
      finished: true,
      totalTime: 210,
      bestLap: 68,
      lapsCompleted: 3,
      gap: "+11.000",
    },
  ],
  myStats: { dealt: 40, blocked: 0, hits: 3, wrecks: 1, taken: 10, selfDamage: 0, wrecked: 0, byWeapon: {} },
};

function result(r: UnitRecorder): void {
  const e = earningsForResult(MAP_RESULT, { difficulty: "hard" })!;
  r.ok("a result earns cash", e.total > 0 && e.lines[0]!.id === "finish");
  r.eq(
    "the same result with no bots pays the no-bots rate",
    earningsForResult(MAP_RESULT)!.total,
    earningsForResult(MAP_RESULT, { difficulty: [] })!.total,
  );
  r.ok(
    "easy bots pay less than expert",
    earningsForResult(MAP_RESULT, { difficulty: "easy" })!.total <
      earningsForResult(MAP_RESULT, { difficulty: "expert" })!.total,
  );
  r.eq("a spectator earns nothing", earningsForResult({ ...MAP_RESULT, spectator: true }), null);
  r.eq(
    "a result without damage stats (old data) earns nothing",
    earningsForResult({ ...MAP_RESULT, myStats: undefined }),
    null,
  );
  r.eq("race key", raceCashKey("m", 5), "race:m:5");
}

function progress(r: UnitRecorder): void {
  const s = memoryStore();
  r.eq("empty store: no cash, stock tunes", [readProgress(s).cash, stageTotal(readProgress(s), "striker")], [0, 0]);
  const a = awardCash(s, "race:a:1", [L("finish", 300), L("position", 400)]);
  r.eq("first award", [a.total, a.balance, a.lines.length, a.refused], [700, 700, 2, undefined]);
  const again = awardCash(s, "race:a:1", [L("finish", 300), L("position", 400)]);
  r.eq(
    "the same key pays once and returns the first receipt",
    [again.total, again.balance, readProgress(s).cash],
    [700, 700, 700],
  );
  r.eq("... even with other lines", awardCash(s, "race:a:1", [L("x", 9999)]).total, 700);
  r.eq("a new key pays", awardCash(s, "race:a:2", [L("finish", 100)]).balance, 800);
  r.eq("races and lifetime count", [readProgress(s).races, readProgress(s).lifetime], [2, 800]);
  const bad = awardCash(s, "race:a:3", [
    L("n", -5),
    L("nan", NaN),
    L("f", 10.7),
    { id: "s", label: "s", amount: "9" as unknown as number },
    L("ok", 20),
  ]);
  r.eq(
    "negative, NaN and string lines are dropped, fractions floor",
    bad.lines.map((l) => l.amount),
    [10, 20],
  );
  const big = awardCash(s, "race:big", [L("a", 15000), L("b", 15000)]);
  r.eq("one call pays at most 20000", big.total, C.maxPerAward);
  r.eq(
    "refused in the tutorial",
    [awardCash(s, "t", [L("a", 5)], "tutorial").total, awardCash(s, "t", [L("a", 5)], "tutorial").refused],
    [0, "tutorial"],
  );
  r.eq(
    "refused in the sandbox pays nothing and records nothing",
    [awardCash(s, "sb", [L("a", 5)], "sandbox").total, readProgress(s).receipts.some((x) => x.key === "sb")],
    [0, false],
  );
  // keys: only the last 64 are kept
  const k = memoryStore();
  for (let i = 0; i < 70; i++) awardCash(k, `k${i}`, [L("a", 1)]);
  r.eq("the last 64 keys are kept", [readProgress(k).receipts.length, readProgress(k).receipts[0]!.key], [64, "k6"]);
  r.eq(
    "an old key (forgotten) would pay again, a kept one does not",
    [awardCash(k, "k69", [L("a", 1)]).balance, awardCash(k, "k69", [L("a", 1)]).total],
    [70, 1],
  );

  // buying
  const b = memoryStore();
  r.eq("stage 1 costs 1200", nextStageCost(readProgress(b), "lance", "engine"), 1200);
  const poor = buyStage(b, "lance", "engine");
  r.eq("not enough cash: refused with what is missing", poor.ok ? null : [poor.reason, poor.missing], ["cash", 1200]);
  awardCash(b, "r1", [L("a", 20000)]);
  const got = buyStage(b, "lance", "engine");
  r.eq("buy stage 1", got.ok ? [got.stage, got.cost, got.balance] : null, [1, 1200, 18800]);
  r.eq(
    "the class has it, others do not",
    [
      tuneOf(readProgress(b), "lance").engine,
      tuneOf(readProgress(b), "striker").engine,
      stageTotal(readProgress(b), "lance"),
    ],
    [1, 0, 1],
  );
  buyStage(b, "lance", "engine");
  const third = buyStage(b, "lance", "engine");
  r.eq("stage 3 costs 4400", third.ok ? [third.stage, third.cost] : null, [3, 4400]);
  const maxed = buyStage(b, "lance", "engine");
  r.eq("a maxed part refuses", maxed.ok ? null : maxed.reason, "maxed");
  r.eq("cash after three buys", readProgress(b).cash, 20000 - 1200 - 2600 - 4400);
  r.eq("another part is separate", buyStage(b, "lance", "tyres").ok, true);

  // hostile data
  const hs = memoryStore();
  hs.setItem(
    PROGRESS_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      cash: -5,
      tunes: { lance: { tyres: 9, engine: "x", nitro: 2, suspension: -1 }, nope: { tyres: 3 }, wasp: { tyres: 0 } },
      lifetime: "a",
      races: 1.5,
      receipts: [
        { key: "", lines: [] },
        { key: "ok", lines: [{ id: "a", label: "a", amount: 5 }, { id: 1 }], balance: -1 },
        7,
      ],
    }),
  );
  const hp = readProgress(hs);
  r.eq("hostile: cash, lifetime, races fall to defaults", [hp.cash, hp.lifetime, hp.races], [0, 0, 1]);
  r.eq("hostile: tunes clamp, unknown classes and stock entries drop", hp.tunes, {
    lance: { tyres: 3, engine: 0, nitro: 2, suspension: 0 },
  });
  r.eq(
    "hostile: receipts are cleaned",
    hp.receipts.map((x) => [x.key, x.total, x.balance]),
    [["ok", 5, 0]],
  );
  for (const junk of ["", "not json", "null", "[1]", '{"version":2}', '{"version":1,"cash":"1e99"}']) {
    const j = memoryStore();
    j.setItem(PROGRESS_STORAGE_KEY, junk);
    r.eq(
      `junk store ${JSON.stringify(junk).slice(0, 24)} reads as empty`,
      [readProgress(j).cash, readProgress(j).receipts.length],
      [0, 0],
    );
  }
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
  };
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    r.eq("a throwing store does not throw", awardCash(broken, "x", [L("a", 5)]).total, 5);
  } finally {
    console.warn = warn;
  }
}

function panel(r: UnitRecorder): void {
  r.eq(
    "formatCash groups thousands",
    [formatCash(0), formatCash(999), formatCash(1200), formatCash(1234567), formatCash(-4)],
    ["0", "999", "1 200", "1 234 567", "0"],
  );
  r.eq("no receipt, no panel", cashPanelModel(undefined), null);
  r.eq(
    "a refused receipt, no panel",
    cashPanelModel({ key: "k", lines: [], total: 0, balance: 0, refused: "tutorial" }),
    null,
  );
  const m = cashPanelModel({ key: "k", lines: [L("finish", 300), L("ko", 240)], total: 540, balance: 12340 })!;
  r.eq(
    "model rows",
    [m.lines.map((l) => l.text), m.totalText, m.balanceText, m.empty],
    [["+300", "+240"], "+540", "12 340", false],
  );
  r.eq("an empty receipt says so", cashPanelModel({ key: "k", lines: [], total: 0, balance: 5 })!.empty, true);
  // the balance chip (and every upgrades menu entry) is debug-only while FEATURE_PREVIEW.upgrades is true
  for (const id of Object.keys(FEATURE_PREVIEW) as FeatureId[]) {
    r.ok(`feature ${id}: always visible in debug`, featureVisible(id, true));
    r.eq(
      `feature ${id}: outside debug it is visible only once finished`,
      featureVisible(id, false),
      !FEATURE_PREVIEW[id],
    );
  }
  r.ok(
    "upgrades: a true preview entry hides the chip outside debug",
    !FEATURE_PREVIEW.upgrades || !featureVisible("upgrades", false),
  );
  const ids = resultsPanels().map((p) => p.id);
  r.ok(
    "the registry is sorted by order",
    resultsPanels().every((p, i, a) => i === 0 || a[i - 1]!.order <= p.order),
  );
  r.ok(
    "the cash panel is registered at order 30",
    resultsPanels().some((p) => p.id === "cash" && p.order === 30),
    ids.join(","),
    "cash@30",
  );
}

function upgradesView(r: UnitRecorder): void {
  const store = memoryStore();
  const fresh = readProgress(store);
  const m0 = upgradesModel(fresh, "striker");
  r.eq(
    "four rows, no stages, nothing affordable",
    [m0.rows.length, m0.total, m0.rows.some((x) => x.affordable)],
    [4, 0, false],
  );
  r.eq("the first stage shows what is missing", m0.rows[0]!.action, `Need ${formatCash(C.stageCost[0]!)} more`);
  awardCash(store, "k", [L("a", C.stageCost[0]! + 100)]);
  const m1 = upgradesModel(readProgress(store), "striker");
  r.ok(
    "with cash the rows are affordable",
    m1.rows.every((x) => x.affordable && x.missing === 0),
  );
  r.eq("buy label", m1.rows[0]!.action, `Buy ${formatCash(C.stageCost[0]!)}`);
  r.ok(
    "after one buy the balance, pips and total follow",
    (() => {
      buyStage(store, "striker", "tyres");
      const m = upgradesModel(readProgress(store), "striker");
      const row = m.rows.find((x) => x.part === "tyres")!;
      return (
        m.balance === 100 &&
        m.total === 1 &&
        row.stage === 1 &&
        row.pips.join() === "true,false,false" &&
        !m.rows.some((x) => x.affordable)
      );
    })(),
  );
  r.ok("another class is untouched", upgradesModel(readProgress(store), "wasp").total === 0);
  awardCash(store, "k2", [L("a", 20000)]);
  awardCash(store, "k3", [L("a", 20000)]);
  for (let i = 0; i < 12; i++) for (const part of TUNE_PARTS) buyStage(store, "lance", part);
  const maxed = upgradesModel(readProgress(store), "lance");
  r.eq(
    "a maxed class",
    [maxed.total, maxed.rows.every((x) => x.maxed && x.cost === null && x.action === "Maxed")],
    [12, true],
  );
  r.eq("stage words", [partEffect("tyres", 0), partEffect("tyres", 3)], ["Stock", "Grip +3%"]);
  r.ok(
    "every effect line names a number at stages 1..3",
    TUNE_PARTS.every((p) => [1, 2, 3].every((s) => /\+\d/.test(partEffect(p, s)))),
  );

  // the stat bars follow the tune: the right numbers move the right way and nothing else changes
  const all3: CarTune = { tyres: 3, engine: 3, nitro: 3, suspension: 3 };
  r.ok(
    "stage 3 improves the garage numbers, durability stays",
    CAR_CLASSES.every((id) => {
      const a = carClassStats(id).raw;
      const b = carClassStats(id, all3).raw;
      return (
        b.topSpeedKmh > a.topSpeedKmh &&
        b.zeroTo100 < a.zeroTo100 &&
        b.lateralMs2 > a.lateralMs2 &&
        b.offRoadScore > a.offRoadScore &&
        b.effectiveHp === a.effectiveHp
      );
    }),
  );
  r.eq("a stock tune is the stock stats", carClassStats("striker", STOCK_TUNE).raw, carClassStats("striker").raw);
}

/** An offline Restart is a new race: App.restartInPlace (on a stand-in app) must give it a new cash key. */
async function restartPaysAgain(r: UnitRecorder): Promise<void> {
  r.eq("a new stamp is now", nextRaceStamp(100, 500), 500);
  r.eq("... and never repeats in the same millisecond", nextRaceStamp(500, 500), 501);
  r.eq("... or goes back with the clock", nextRaceStamp(500, 20), 501);
  const { App } = await import("../app/App");
  const proto = App.prototype as unknown as { restartInPlace(this: unknown, setup: unknown): boolean };
  const before = Date.now() + 60_000; // ahead of the clock: only a strictly newer stamp passes
  const app = {
    _session: { map: { id: "pinewood-ridge" }, restartInPlace: () => undefined },
    _sandbox: null,
    raceToken: 0,
    raceStartedAt: before,
    dispatch: () => undefined,
    frameClock: { reset: () => undefined },
    dynRes: { reset: () => undefined },
  };
  r.ok("in-place restart succeeds", proto.restartInPlace.call(app, { mapId: "pinewood-ridge" }));
  r.ok(
    "a restart gets its own cash key",
    raceCashKey("pinewood-ridge", app.raceStartedAt) !== raceCashKey("pinewood-ridge", before),
    String(app.raceStartedAt),
    `> ${before}`,
  );
}

function upgradesButtonCar(r: UnitRecorder): void {
  const none = {} as Parameters<typeof resultsUpgradesCar>[0];
  const o = { online: false, featureOn: true, sessionCar: "wasp" as const };
  r.eq("results Upgrades opens on the raced session car", resultsUpgradesCar(none, o), "wasp");
  const cup = { cup: { run: { carClass: "lance" } } } as unknown as typeof none;
  r.eq("... for a cup on the run's car", resultsUpgradesCar(cup, o), "lance");
  r.eq(
    "no Upgrades button online (the garage would leave the lobby)",
    resultsUpgradesCar(none, { ...o, online: true }),
    null,
  );
  r.eq("no button while the feature is hidden", resultsUpgradesCar(none, { ...o, featureOn: false }), null);
}

export function cashSuites(): UnitSuite[] {
  return [
    {
      name: "unit: earnings",
      run: (r) => {
        earnings(r);
        result(r);
      },
    },
    { name: "unit: progress store", run: progress },
    { name: "unit: cash panel", run: panel },
    { name: "unit: upgrades view", run: upgradesView },
    { name: "unit: cash restart pays again", run: restartPaysAgain },
    { name: "unit: results upgrades button", run: upgradesButtonCar },
  ];
}
