// Unit suite: car tune (v37 WP6a, docs/PLAN-v37-wp6-upgrades.md): sanitize / wire, spec resolution (stock = the same instance,
// cache bounded, each stage moves its fields the right way, nitro through itemMetaFor, assist and tune never stack).
import { TUNING } from "../config/tuning";
import { CAR_CLASSES, effectiveMods, resolveCarSpec, withoutPerk } from "../vehicle/CarClass";
import {
  STOCK_TUNE,
  TUNE_PARTS,
  isStockTune,
  sanitizeTune,
  tuneFromWire,
  tuneKey,
  tuneMultipliers,
  tuneToWire,
  tuneTotal,
} from "../vehicle/carTune";
import type { CarTune, TunePart, TuneStage } from "../vehicle/carTune";
import { itemMetaFor } from "../weapons/loadout";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { parseSettings } from "../app/Settings";
import { BotDriver } from "../ai/BotDriver";
import { BOT_TUNES, botAssist, botTune } from "../ai/skill";
import { BOT_DIFFICULTIES } from "../ai/types";
import { buildBotRacers } from "../race/botField";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const only = (part: TunePart, stage: TuneStage): CarTune => ({ ...STOCK_TUNE, [part]: stage });
const ALL3: CarTune = { tyres: 3, engine: 3, nitro: 3, suspension: 3 };
const EXPERT = TUNING.ai.difficulty.expert.assist;

function wire(r: UnitRecorder): void {
  r.ok("stock is all zero", isStockTune(STOCK_TUNE) && tuneTotal(STOCK_TUNE) === 0);
  r.same("sanitize of nothing is the stock instance", sanitizeTune(undefined), STOCK_TUNE);
  r.same("sanitize of all zeros is the stock instance", sanitizeTune({ tyres: 0, engine: 0 }), STOCK_TUNE);
  r.eq("sanitize clamps and rounds", sanitizeTune({ tyres: 7, engine: -2, nitro: 1.6, suspension: "x" }), {
    tyres: 3,
    engine: 0,
    nitro: 2,
    suspension: 0,
  });
  r.same("sanitize of an array is stock", sanitizeTune([1, 2, 3, 3]), STOCK_TUNE);
  r.same("sanitize of NaN parts is stock", sanitizeTune({ tyres: NaN, engine: Infinity }), STOCK_TUNE);
  r.eq("key", tuneKey({ tyres: 0, engine: 1, nitro: 2, suspension: 3 }), "0123");
  r.eq("wire order is the part order", tuneToWire({ tyres: 0, engine: 1, nitro: 2, suspension: 3 }), [0, 1, 2, 3]);
  r.eq("wire round trip", tuneFromWire(tuneToWire(ALL3)), ALL3);
  r.eq("wire clamps", tuneFromWire([9, -1, 2, 3.4]), { tyres: 3, engine: 0, nitro: 2, suspension: 3 });
  r.same("wire of the wrong length is stock", tuneFromWire([1, 2, 3]), STOCK_TUNE);
  r.same("wire of a string is stock", tuneFromWire("3333"), STOCK_TUNE);
  r.ok("a sanitized tune is frozen", Object.isFrozen(sanitizeTune({ tyres: 1 })));
}

function resolve(r: UnitRecorder): void {
  for (const c of CAR_CLASSES) {
    const stock = resolveCarSpec(c);
    r.same(`${c}: a stock tune is the plain instance`, resolveCarSpec(c, undefined, STOCK_TUNE), stock);
    r.same(
      `${c}: a stock tune with a stock-equal object is the plain instance`,
      resolveCarSpec(c, null, sanitizeTune({})),
      stock,
    );
    r.ok(`${c}: a plain spec has no tune`, stock.tune === undefined);
    const t = resolveCarSpec(c, undefined, ALL3);
    r.same(`${c}: one cached instance per (class, tune)`, resolveCarSpec(c, undefined, { ...ALL3 }), t);
    r.ok(
      `${c}: a tuned spec is another, frozen instance carrying its tune`,
      t !== stock && Object.isFrozen(t) && t.tune?.nitro === 3,
    );
    r.eq(
      `${c}: the plain spec is untouched`,
      [stock.maxSpeedKmh, stock.engineForce],
      [resolveCarSpec(c).maxSpeedKmh, resolveCarSpec(c).engineForce],
    );
    r.ok(
      `${c}: the class and damage are kept`,
      t.classId === c && t.damage.maxHealth === stock.damage.maxHealth && t.damage.armor === stock.damage.armor,
    );
  }
  const s = resolveCarSpec("striker");
  const T = TUNING.tune;
  for (const stage of [1, 2, 3] as const) {
    const ty = resolveCarSpec("striker", null, only("tyres", stage));
    const g = T.tyres.grip[stage]!;
    r.near(`tyres ${stage}: frontMu`, ty.frontMu, s.frontMu * g);
    r.near(`tyres ${stage}: rearMu`, ty.rearMu, s.rearMu * g);
    r.near(`tyres ${stage}: frontGrip`, ty.frontGrip, s.frontGrip * g);
    r.near(`tyres ${stage}: rearGrip`, ty.rearGrip, s.rearGrip * g);
    r.near(`tyres ${stage}: ice grip`, ty.ice.gripFactor, s.ice.gripFactor * g);
    r.near(`tyres ${stage}: wet grip`, ty.wet.gripFactor, s.wet.gripFactor * g);
    r.ok(
      `tyres ${stage}: nothing else moves`,
      ty.engineForce === s.engineForce &&
        ty.maxSpeedKmh === s.maxSpeedKmh &&
        ty.boostForce === s.boostForce &&
        ty.springStiffness === s.springStiffness,
    );
    const en = resolveCarSpec("striker", null, only("engine", stage));
    r.near(`engine ${stage}: engineForce`, en.engineForce, s.engineForce * T.engine.force[stage]!);
    r.near(`engine ${stage}: maxSpeedKmh`, en.maxSpeedKmh, s.maxSpeedKmh * T.engine.topSpeed[stage]!);
    r.near(`engine ${stage}: boostMaxSpeedKmh`, en.boostMaxSpeedKmh, s.boostMaxSpeedKmh * T.engine.topSpeed[stage]!);
    r.near(
      `engine ${stage}: the tach reads as on the plain car`,
      en.gearbox.finalDrive * en.maxSpeedKmh,
      s.gearbox.finalDrive * s.maxSpeedKmh,
    );
    r.ok(`engine ${stage}: grip untouched`, en.frontMu === s.frontMu);
    const ni = resolveCarSpec("striker", null, only("nitro", stage));
    r.near(`nitro ${stage}: boostForce`, ni.boostForce, s.boostForce * T.nitro.force[stage]!);
    r.ok(`nitro ${stage}: top speed untouched`, ni.maxSpeedKmh === s.maxSpeedKmh);
    const su = resolveCarSpec("striker", null, only("suspension", stage));
    r.near(`suspension ${stage}: springStiffness`, su.springStiffness, s.springStiffness * T.suspension.spring[stage]!);
    r.near(`suspension ${stage}: springDamping`, su.springDamping, s.springDamping * T.suspension.spring[stage]!);
    r.near(
      `suspension ${stage}: off-road grip`,
      su.offRoad.gripFactor,
      s.offRoad.gripFactor * T.suspension.offRoadGrip[stage]!,
    );
    r.near(
      `suspension ${stage}: landing grace`,
      su.air.landingGraceDv,
      s.air.landingGraceDv + T.suspension.landingGrace[stage]!,
    );
    r.ok(`suspension ${stage}: engine untouched`, su.engineForce === s.engineForce);
  }
  // every stage table rises (no part lowers anything) and starts at the identity
  const mul = (t: CarTune) => tuneMultipliers(t);
  r.eq("stock multipliers are identity", Object.values(mul(STOCK_TUNE)), [1, 1, 1, 1, 1, 1, 1, 1, 0]);
  for (const p of TUNE_PARTS)
    for (const st of [1, 2, 3] as const) {
      const a = Object.values(mul(only(p, st)));
      const b = Object.values(mul(only(p, (st - 1) as TuneStage)));
      r.ok(
        `${p} stage ${st} is at least as good as ${st - 1} in every number`,
        a.every((v, i) => v >= b[i]!),
      );
    }
  // a full set stays inside the expert bots' own bonus
  const all = mul(ALL3);
  r.ok("all stage 3: top speed within the expert assist", all.topSpeed <= EXPERT.topSpeed + 1e-9);
  r.ok("all stage 3: engine within the expert assist", all.engine <= EXPERT.engine + 1e-9);
  r.ok("all stage 3: grip within the expert assist", all.grip <= EXPERT.grip + 1e-9);
}

function nitro(r: UnitRecorder): void {
  const base = itemMetaFor("boost", resolveCarSpec("lance").perk);
  r.eq("lance stock boost fuel", [base.charges, base.maxCharges], [30, 45]);
  for (const stage of [1, 2, 3] as const) {
    const f = TUNING.tune.nitro.fuel[stage]!;
    const m = itemMetaFor("boost", resolveCarSpec("lance", null, only("nitro", stage)).perk);
    r.eq(`lance nitro ${stage}: pickup fuel`, m.charges, Math.round(30 * f));
    r.eq(`lance nitro ${stage}: cap`, m.maxCharges, Math.round(45 * f));
  }
  const st = itemMetaFor("boost", resolveCarSpec("striker", null, only("nitro", 3)).perk);
  r.eq("striker stage 3 stacks with its perk (1.2 x 1.33)", st.charges, Math.round(30 * 1.2 * 1.33));
  r.eq(
    "another part leaves the fuel alone",
    itemMetaFor("boost", resolveCarSpec("lance", null, only("engine", 3)).perk).charges,
    30,
  );
  r.ok("a tuned spec keeps the other perk fields", resolveCarSpec("courier", null, ALL3).perk.hornetCount === 7);
  r.eq("a tune does not touch the plain perk", resolveCarSpec("striker").perk, { chargeScale: { boost: 1.2 } });
  r.ok("the tuned perk is frozen", Object.isFrozen(resolveCarSpec("striker", null, ALL3).perk));
}

function exclusive(r: UnitRecorder): void {
  r.eq("effectiveMods: nothing", effectiveMods(), {});
  r.eq(
    "effectiveMods: identity assist and stock tune",
    effectiveMods({ topSpeed: 1, engine: 1, grip: 1 }, STOCK_TUNE),
    {},
  );
  r.eq("effectiveMods: assist only", effectiveMods(EXPERT, STOCK_TUNE), { assist: EXPERT });
  r.eq("effectiveMods: tune wins over the assist", effectiveMods(EXPERT, ALL3), { tune: ALL3 });
  const both = resolveCarSpec("wasp", EXPERT, ALL3);
  r.same("assist and tune: the tuned spec", both, resolveCarSpec("wasp", undefined, ALL3));
  r.ok("assist and tune never stack: no assist field", both.assist === undefined);
  r.ok(
    "... and the speed is the tune's, not 1.05 x 1.05",
    Math.abs(both.maxSpeedKmh - resolveCarSpec("wasp").maxSpeedKmh * TUNING.tune.engine.topSpeed[3]!) < 1e-9,
  );
  r.ok("a stock tune keeps the assist", resolveCarSpec("wasp", EXPERT, STOCK_TUNE).assist !== undefined);
  r.same(
    "withoutPerk of a tuned spec is the stock spec",
    withoutPerk(resolveCarSpec("striker", null, ALL3)),
    withoutPerk(resolveCarSpec("striker")),
  );
  r.ok("... with no perk and no tune", withoutPerk(resolveCarSpec("lance", null, ALL3)).tune === undefined);
}

function untrusted(r: UnitRecorder): void {
  const junk = (x: unknown) => x as CarTune;
  const finite = (c: ReturnType<typeof resolveCarSpec>): boolean =>
    [
      c.maxSpeedKmh,
      c.engineForce,
      c.frontMu,
      c.rearGrip,
      c.boostForce,
      c.springStiffness,
      c.offRoad.gripFactor,
      c.air.landingGraceDv,
    ].every(Number.isFinite);
  const stock = resolveCarSpec("striker");
  r.same("{}: the stock spec", resolveCarSpec("striker", null, junk({})), stock);
  r.same("junk values: the stock spec", resolveCarSpec("striker", null, junk({ tyres: "x", engine: NaN })), stock);
  r.same("a non-object: the stock spec", resolveCarSpec("striker", null, junk(7)), stock);
  const big = resolveCarSpec("striker", null, junk({ tyres: 5 }));
  r.ok("a stage past 3 is clamped to 3, finite", finite(big) && big.tune?.tyres === 3 && big.tune?.engine === 0);
  r.same("... the same instance as a clean stage 3", big, resolveCarSpec("striker", null, only("tyres", 3)));
  const part = resolveCarSpec("lance", null, junk({ nitro: 2 }));
  r.ok("a partial tune fills the rest with stock", finite(part) && part.tune?.nitro === 2 && part.tune?.tyres === 0);
  r.ok("a negative stage is stock", resolveCarSpec("wasp", null, junk({ engine: -4 })) === resolveCarSpec("wasp"));
  r.eq("effectiveMods clamps too", effectiveMods(null, junk({ suspension: 9 })).tune, only("suspension", 3));
  r.ok("a junk tune keeps the assist", resolveCarSpec("wasp", EXPERT, junk({ tyres: "x" })).assist !== undefined);
  const seen = new Set<unknown>();
  for (const t of [{ tyres: 4 }, { tyres: 9 }, { tyres: 3 }, { tyres: 3.4 }])
    seen.add(resolveCarSpec("hauler", null, junk(t)));
  r.eq("junk stages do not grow the cache", seen.size, 1);
}

function bounded(r: UnitRecorder): void {
  // the same few tunes over and over resolve to the same few instances (spec-keyed caches stay small)
  const seen = new Set<unknown>();
  for (let i = 0; i < 50; i++)
    for (const t of [only("tyres", 1), only("engine", 2), ALL3, STOCK_TUNE])
      seen.add(resolveCarSpec("hauler", null, { ...t }));
  r.eq("four tunes, four specs, however often", seen.size, 4);
}

/** How far the bot tune's grip may sit from the grip its drift-table tier was tuned at (the assist's: expert 1.03, the rest stock). */
const DRIFT_GRIP_TOL = 0.03;

function botTunes(r: UnitRecorder): void {
  r.eq(
    "the table",
    BOT_DIFFICULTIES.map((d) => tuneKey(BOT_TUNES[d])),
    ["0000", "1111", "1111", "0000"],
  );
  r.same("easy is the stock instance", botTune("easy"), STOCK_TUNE);
  r.same("expert is the stock instance (it keeps its assist)", botTune("expert"), STOCK_TUNE);
  r.eq("medium and hard: stages on every part", [botTune("medium"), botTune("hard")].map(tuneKey), ["1111", "1111"]);
  for (const d of BOT_DIFFICULTIES) {
    const m = tuneMultipliers(botTune(d));
    const a = botAssist(d);
    r.ok(
      `${d}: grip within ${DRIFT_GRIP_TOL} of the drift table's tier (${a.grip})`,
      Math.abs(m.grip - a.grip) <= DRIFT_GRIP_TOL + 1e-9,
      `${m.grip} vs ${a.grip}`,
    );
  }
  // upgrades on never makes a bot's car weaker than upgrades off: for every difficulty and class, whichever of assist / tune is used
  r.ok(
    "the resolved spec with upgrades on is never weaker than off (every difficulty and class)",
    BOT_DIFFICULTIES.every((d) =>
      CAR_CLASSES.every((cls) => {
        const off = resolveCarSpec(cls, botAssist(d));
        const on = resolveCarSpec(cls, botAssist(d), botTune(d));
        return (
          on.maxSpeedKmh >= off.maxSpeedKmh - 1e-9 &&
          on.engineForce >= off.engineForce - 1e-9 &&
          on.frontMu >= off.frontMu - 1e-9 &&
          on.rearMu >= off.rearMu - 1e-9
        );
      }),
    ),
  );
  r.same(
    "the expert's resolved spec is the same instance with upgrades on",
    resolveCarSpec("lance", botAssist("expert"), botTune("expert")),
    resolveCarSpec("lance", botAssist("expert")),
  );

  const stockField = buildBotRacers(7, "hard", 99);
  const upField = buildBotRacers(7, "hard", 99, undefined, undefined, true);
  r.ok(
    "upgrades off: no bot has a tune",
    stockField.every((x) => x.tune === undefined),
  );
  r.ok(
    "upgrades on: every hard bot has its tune",
    upField.every((x) => x.tune !== undefined && tuneKey(x.tune) === tuneKey(botTune("hard"))),
  );
  r.eq(
    "the deal is the same with and without",
    upField.map((x) => [x.name, x.carClass, x.color]),
    stockField.map((x) => [x.name, x.carClass, x.color]),
  );
  r.ok(
    "easy and expert bots stay as they are with upgrades on",
    (["easy", "expert"] as const).every((d) =>
      buildBotRacers(5, d, 99, undefined, undefined, true).every((x) => x.tune === undefined),
    ),
  );

  const parse = (o: Record<string, unknown>) => parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, ...o }));
  r.eq(
    "setting: upgrades default on, off kept, junk -> on",
    [DEFAULT_SETTINGS.upgrades, parse({ upgrades: false }).upgrades, parse({ upgrades: "x" }).upgrades],
    [true, false, true],
  );

  const tunedBrain = new BotDriver(1, "hard", "striker", 5, undefined, botTune("hard"));
  r.eq(
    "the brain plans on the tuned spec",
    tunedBrain.spec.tune && tuneKey(tunedBrain.spec.tune),
    tuneKey(botTune("hard")),
  );
  r.same(
    "the brain without a tune keeps the assisted spec",
    new BotDriver(1, "expert", "striker", 5).spec,
    resolveCarSpec("striker", EXPERT),
  );
}

export function tuneSuites(): UnitSuite[] {
  return [
    {
      name: "unit: car tune",
      run: (r) => {
        wire(r);
        resolve(r);
        nitro(r);
        exclusive(r);
        untrusted(r);
        bounded(r);
      },
    },
    { name: "unit: bot tunes", run: botTunes },
  ];
}
