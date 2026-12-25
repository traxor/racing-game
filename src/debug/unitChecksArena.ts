// Unit suites: battle arena (src/arena/, docs/PLAN-v40-battle-arena.md WP1): rules, standings, spawn pick, the spectate "has a
// life" rule, the setup sanitizer, the match views and the dev map's spec. Pure logic.
import { ArenaMatch } from "../arena/arenaMatch";
import { ArenaRules } from "../arena/arenaRules";
import { resolveGameMode, sanitizeArenaOptions, sanitizeGameMode } from "../arena/arenaSetup";
import { pickSpawn } from "../arena/spawnPick";
import type { ArenaRacer } from "../arena/arenaRules";
import { arenaOrder, arenaPlace, arenaRanks } from "../arena/standings";
import { TUNING } from "../config/tuning";
import { ARENA_TEST, ARENA_TEST_SPEC } from "../maps/arenaTest";
import { Spectator, shouldSpectate, spectateCandidates, stillRacing } from "../race/spectate";
import type { SpectateRacer } from "../race/spectate";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = TUNING.sim.fixedDt;
const TPS = Math.round(1 / DT);
const OPTS = { lives: 3, durationS: 180 };

function lcsChecks(r: UnitRecorder): void {
  const a = new ArenaRules("lastStanding", OPTS, 3);
  r.eq(
    "lcs: everybody starts with the lives",
    a.racers.map((x) => x.lives),
    [3, 3, 3],
  );
  const o1 = a.onWreck(1, 0, 100);
  r.eq(
    "lcs: a wreck costs a life, the killer scores",
    [a.racers[1]!.lives, a.racers[1]!.deaths, a.racers[0]!.kos],
    [2, 1, 1],
  );
  r.eq("lcs: outcome credits the killer", [o1.credited, o1.eliminated], [0, false]);
  const o2 = a.onWreck(2, -1, 120);
  r.eq("lcs: a wreck nobody is credited with scores no KO", [o2.credited, a.racers[0]!.kos], [-1, 1]);
  a.onWreck(2, 2, 130);
  r.eq("lcs: an own goal costs the life and scores no KO", [a.racers[2]!.lives, a.racers[2]!.kos], [1, 0]);
  r.ok("lcs: nobody out yet, the match runs", !a.done(200) && a.aliveCount() === 3);
  const o3 = a.onWreck(2, 0, 300);
  r.eq(
    "lcs: the last life: out",
    [o3.eliminated, a.isOut(2), a.racers[2]!.outTick, a.holdsWreck(2)],
    [true, true, 300, true],
  );
  r.eq("lcs: the killer of the last life scores too", a.racers[0]!.kos, 2);
  r.ok("lcs: an out racer has no life", !a.hasLife(2) && a.hasLife(0));
  const again = a.onWreck(2, 0, 310);
  r.eq(
    "lcs: a wreck of a racer already out changes nothing",
    [again.credited, a.racers[0]!.kos, a.racers[2]!.deaths],
    [-1, 2, 3],
  );
  r.ok("lcs: two with lives: not done", !a.done(400));
  a.racers[1]!.lives = 1;
  a.onWreck(1, 0, 500);
  r.ok("lcs: one left: done", a.done(500) && a.endTick === 500);
  r.ok("lcs: done stays true and a later wreck changes nothing", a.done(9999) && a.onWreck(0, 1, 600).credited === -1);
  r.ok("lcs: not by the cap", !a.decidedByCap());
  const solo = new ArenaRules("lastStanding", OPTS, 1);
  r.ok("lcs: a lone racer is not 'last standing' by itself (only the cap ends it)", !solo.done(10));
  const cap = new ArenaRules("lastStanding", OPTS, 3);
  r.near("lcs: the cap is TUNING.arena.capS", cap.limitS, TUNING.arena.capS);
  r.ok("lcs: before the cap", !cap.done(TPS * TUNING.arena.capS - 1));
  r.ok("lcs: at the cap", cap.done(TPS * TUNING.arena.capS) && cap.decidedByCap());
}

/** End race, the same-tick draw and the lone racer: how a match ends. */
function endingChecks(r: UnitRecorder): void {
  const early = new ArenaRules("lastStanding", OPTS, 3);
  early.onWreck(2, 0, 50);
  early.end(100);
  r.eq(
    "early: over, not by the cap",
    [early.endTick, early.done(101), early.decidedByCap(), early.ending()],
    [100, true, false, "early"],
  );
  const late = early.onWreck(1, 0, 120);
  early.retire(1, 130);
  r.eq(
    "early: later wrecks and retirements change nothing",
    [late.credited, early.racers[1]!.lives, early.racers[0]!.kos, early.aliveCount()],
    [-1, OPTS.lives, 1, 3],
  );
  const over = new ArenaRules("lastStanding", { ...OPTS, lives: 1 }, 2);
  over.onWreck(1, 0, 10);
  over.done(10);
  over.end(20);
  r.eq("early: ending a finished match changes nothing", [over.endTick, over.ending()], [10, "last"]);

  const draw = new ArenaRules("lastStanding", { ...OPTS, lives: 1 }, 3);
  draw.onWreck(2, 0, 10);
  draw.onWreck(0, 1, 40);
  draw.onWreck(1, 0, 40);
  r.eq("draw: the last two on one tick", [draw.done(40), draw.ending()], [true, "draw"]);
  r.eq("draw: they share place 1, the next is 3rd", arenaRanks("lastStanding", draw.racers), [1, 1, 3]);
  const three = new ArenaRules("lastStanding", { ...OPTS, lives: 1 }, 3);
  for (const v of [0, 1, 2]) three.onWreck(v, -1, 40);
  r.eq("draw: three at once", arenaRanks("lastStanding", three.racers), [1, 1, 1]);
  const apart = new ArenaRules("lastStanding", { ...OPTS, lives: 1 }, 3);
  apart.onWreck(0, -1, 40);
  apart.onWreck(1, -1, 40);
  apart.done(40);
  r.eq("draw: none with a car left", [apart.ending(), arenaRanks("lastStanding", apart.racers)], ["last", [2, 3, 1]]);

  const solo = new ArenaRules("lastStanding", { ...OPTS, lives: 1 }, 1);
  r.ok("solo: alive runs on", !solo.done(10));
  solo.onWreck(0, -1, 20);
  r.eq("solo: out of lives ends it", [solo.done(20), solo.ending()], [true, "wiped"]);
}

function koChecks(r: UnitRecorder): void {
  const a = new ArenaRules("koRace", OPTS, 3);
  r.eq(
    "ko: no lives",
    a.racers.map((x) => x.lives),
    [0, 0, 0],
  );
  a.onWreck(1, 0, 50);
  r.eq(
    "ko: a wreck is a death, the killer scores",
    [a.racers[1]!.deaths, a.racers[0]!.kos, a.racers[1]!.out],
    [1, 1, false],
  );
  r.ok("ko: never held (everybody respawns)", !a.holdsWreck(1) && a.hasLife(1));
  a.onWreck(0, 0, 60);
  r.eq("ko: a self wreck scores no KO", a.racers[0]!.kos, 1);
  r.ok("ko: not done before the clock", !a.done(TPS * 180 - 1));
  r.near("ko: left seconds", a.leftS(TPS * 60), 120, 1e-6);
  r.eq("ko: never negative", new ArenaRules("koRace", OPTS, 2).leftS(TPS * 999), 0);
  r.ok("ko: done at the clock", a.done(TPS * 180) && a.endTick === TPS * 180);
  r.ok("ko: the clock is the KO race length", new ArenaRules("koRace", { lives: 3, durationS: 90 }, 2).limitS === 90);
  r.ok("ko: a lone racer still ends by the clock", new ArenaRules("koRace", OPTS, 1).done(TPS * 180));
}

function standingsChecks(r: UnitRecorder): void {
  const mk = (rows: Partial<ReturnType<typeof base>>[]) => rows.map((x) => ({ ...base(), ...x }));
  const base = () => ({ lives: 0, kos: 0, deaths: 0, lastKoTick: -1, out: false, outTick: -1 });
  r.eq("ko order: most KOs", arenaOrder("koRace", mk([{ kos: 1 }, { kos: 3 }, { kos: 2 }])), [1, 2, 0]);
  r.eq(
    "ko order: fewer deaths on equal KOs",
    arenaOrder(
      "koRace",
      mk([
        { kos: 2, deaths: 4 },
        { kos: 2, deaths: 1 },
        { kos: 2, deaths: 2 },
      ]),
    ),
    [1, 2, 0],
  );
  r.eq(
    "ko order: then the earlier last KO",
    arenaOrder(
      "koRace",
      mk([
        { kos: 2, lastKoTick: 900 },
        { kos: 2, lastKoTick: 300 },
        { kos: 2, lastKoTick: 600 },
      ]),
    ),
    [1, 2, 0],
  );
  r.eq("ko order: all equal: by index", arenaOrder("koRace", mk([{}, {}, {}])), [0, 1, 2]);
  r.eq(
    "ko order: KOs decide before the last-KO time",
    arenaOrder("koRace", mk([{ kos: 0 }, { kos: 1, lastKoTick: 5000 }])),
    [1, 0],
  );
  const lcs = mk([
    { lives: 2, kos: 1 },
    { lives: 0, out: true, outTick: 500 },
    { lives: 3, kos: 0 },
    { lives: 0, out: true, outTick: 900 },
    { lives: 2, kos: 2 },
  ]);
  r.eq("lcs order: lives, KOs, then the out by who lasted longer", arenaOrder("lastStanding", lcs), [2, 4, 0, 3, 1]);
  const tie = mk([
    { lives: 2, kos: 0 },
    { lives: 2, kos: 5 },
  ]);
  r.eq(
    "lcs order: equal lives: health first, KOs after",
    arenaOrder("lastStanding", tie, (i) => [0.3, 0.8][i]!),
    [1, 0],
  );
  r.eq(
    "lcs order: equal lives and health: KOs",
    arenaOrder("lastStanding", tie, () => 0.5),
    [1, 0],
  );
  r.eq("ranks are the inverse of the order", arenaRanks("lastStanding", lcs), [3, 5, 1, 4, 2]);
  // the place the weapons aim by: level racers share it, whatever their index
  const places = (
    mode: "koRace" | "lastStanding",
    rs: readonly ArenaRacer[],
    health: (i: number) => number = () => 1,
  ) => rs.map((_, i) => arenaPlace(mode, rs, health, i));
  r.eq("place: a fresh KO race has no leader", places("koRace", mk([{}, {}, {}, {}])), [1, 1, 1, 1]);
  r.eq("place: the KO leads, a death trails", places("koRace", mk([{ deaths: 1 }, {}, {}, { kos: 1, lastKoTick: 9 }])), [4, 2, 2, 1]); // prettier-ignore
  r.eq("place: the earlier KO is ahead", places("koRace", mk([{ kos: 1, lastKoTick: 9 }, { kos: 1, lastKoTick: 5 }])), [2, 1]); // prettier-ignore
  r.eq(
    "place: level on lives and health",
    places("lastStanding", mk([{ lives: 2 }, { lives: 3 }, { lives: 3 }])),
    [3, 1, 1],
  );
  r.eq(
    "place: then the healthier",
    places("lastStanding", mk([{ lives: 3 }, { lives: 3 }]), (i) => [0.3, 0.8][i]!),
    [2, 1],
  );
}

function spawnChecks(r: UnitRecorder): void {
  const spawns = [
    { x: 0, z: 0, heading: 0 },
    { x: 100, z: 0, heading: 0 },
    { x: 0, z: 100, heading: 0 },
  ];
  r.eq("spawn: the one farthest from the enemy", pickSpawn(spawns, [{ x: 5, z: 5 }], [{ x: 5, z: 5 }], 0, 0), 1);
  r.eq(
    "spawn: farthest from the NEAREST enemy",
    pickSpawn(
      spawns,
      [
        { x: 0, z: 0 },
        { x: 100, z: 0 },
      ],
      [],
      0,
      0,
    ),
    2,
  );
  r.eq("spawn: a spawn under a car is not free", pickSpawn(spawns, [{ x: 100, z: 0 }], [{ x: 0, z: 2 }], 0, 0), 2);
  r.eq(
    "spawn: with no free spawn the one with the most room",
    pickSpawn(
      spawns,
      [],
      [
        { x: 3, z: 0 },
        { x: 99, z: 0 },
        { x: 0, z: 100 },
      ],
      0,
      0,
    ),
    0,
  );
  r.eq("spawn: no spawns", pickSpawn([], [], [], 0, 0), -1);
  const a = pickSpawn(spawns, [], [], 7, 2);
  r.eq("spawn: deterministic for the same tick and racer", pickSpawn(spawns, [], [], 7, 2), a);
  r.ok(
    "spawn: ties differ by racer (not everyone on the same spot)",
    new Set([0, 1, 2].map((i) => pickSpawn(spawns, [], [], 0, i))).size > 1,
  );
  // the dev map: a respawn never lands within 8 m of an enemy that is not itself farther
  const m = ARENA_TEST_SPEC.spawns;
  const enemy = [{ x: m[0]!.x, z: m[0]!.z }];
  const i = pickSpawn(m, enemy, enemy, 3, 1);
  r.ok(
    "spawn: arena-test avoids the spawn with the enemy on it",
    i !== 0 && Math.hypot(m[i]!.x - enemy[0]!.x, m[i]!.z - enemy[0]!.z) > 40,
  );
}

function spectateChecks(r: UnitRecorder): void {
  const R = (position: number, eliminated = false): SpectateRacer => ({
    position,
    finished: false,
    retired: false,
    eliminated,
  });
  r.ok("spectate: a racer with a life is racing", stillRacing(R(1)));
  r.ok("spectate: an eliminated racer is not", !stillRacing(R(1, true)));
  r.ok(
    "spectate: absent flag = racing (every race rule unchanged)",
    stillRacing({ position: 1, finished: false, retired: false }),
  );
  const racers = [R(3, true), R(1), R(2, true), R(4)];
  r.eq("spectate: candidates are the cars with a life", spectateCandidates(racers, 0), [1, 3]);
  r.ok("spectate: out with others alive: spectate", shouldSpectate(racers, 0));
  r.ok("spectate: out and nobody alive: no", !shouldSpectate([R(1, true), R(2, true)], 0));
  const sp = new Spectator({ holdS: 1.5, cooldownS: 0.25 });
  sp.start(racers, 0);
  const t = sp.target;
  const next = racers.map((x, i) => (i === t ? R(x.position, true) : x));
  sp.step(1.6, next, 0);
  r.ok("spectate: the view moves on from a car that is out", sp.target !== t);
}

function setupChecks(r: UnitRecorder): void {
  const A = TUNING.arena;
  r.eq(
    "mode: arena modes pass",
    [sanitizeGameMode("lastStanding"), sanitizeGameMode("koRace")],
    ["lastStanding", "koRace"],
  );
  r.eq(
    "mode: anything else is a race",
    [sanitizeGameMode(undefined), sanitizeGameMode("x"), sanitizeGameMode(3), sanitizeGameMode("race")],
    ["race", "race", "race", "race"],
  );
  r.eq("options: defaults", sanitizeArenaOptions(undefined), { lives: A.defaultLives, durationS: A.defaultDurationS });
  r.eq("options: the map's defaults first", sanitizeArenaOptions({}, { lives: 5, durationS: 120 }), {
    lives: 5,
    durationS: 120,
  });
  r.eq("options: clamped", sanitizeArenaOptions({ lives: 99, durationS: 5 }), {
    lives: A.livesMax,
    durationS: A.durationMinS,
  });
  r.eq("options: rounded", sanitizeArenaOptions({ lives: 2.6, durationS: 200.4 }), { lives: 3, durationS: 200 });
  r.eq("options: garbage falls back field by field", sanitizeArenaOptions({ lives: "x", durationS: NaN }), {
    lives: A.defaultLives,
    durationS: A.defaultDurationS,
  });
  r.eq("options: a non-object", sanitizeArenaOptions(7), { lives: A.defaultLives, durationS: A.defaultDurationS });
  r.eq("resolve: no arena on the map: a race", resolveGameMode("lastStanding", false), "race");
  r.eq("resolve: an arena map with no mode: a KO race", resolveGameMode(undefined, true), "koRace");
  r.eq("resolve: an arena map with a mode", resolveGameMode("lastStanding", true), "lastStanding");
  r.eq("resolve: 'race' on an arena map: a KO race", resolveGameMode("race", true), "koRace");
}

function matchChecks(r: UnitRecorder): void {
  const m = new ArenaMatch("lastStanding", OPTS, ARENA_TEST_SPEC, 3);
  m.rules.onWreck(1, 0, 10);
  m.rules.onWreck(2, 0, 20);
  m.rules.onWreck(2, 0, 30);
  m.rules.onWreck(2, 0, 40);
  const h = m.hud(0, TPS * 60, () => 1);
  r.eq("hud: lives, kos, alive, out", [h.lives, h.maxLives, h.kos, h.aliveCount, h.out], [3, 3, 4, 2, false]);
  r.eq("hud: rank", h.rank, 1);
  r.near("hud: the clock counts to the cap", h.clockS, TUNING.arena.capS - 60, 1e-6);
  r.eq("hud: an out racer", m.hud(2, 0, () => 1).out, true);
  const order = m.order(() => 1);
  r.eq("order", order, [0, 1, 2]);
  const res = m.result(
    order,
    (i) => [100.4, 20, 0][i]!,
    (i) => `R${i}`,
    DT,
  );
  r.eq(
    "result rows",
    res.rows.map((x) => [
      x.racer,
      x.kos,
      x.deaths,
      x.lives,
      x.outAtS === null ? null : Math.round(x.outAtS * 100) / 100,
      x.dmg,
    ]),
    [
      [0, 4, 0, 3, null, 100],
      [1, 0, 1, 2, null, 20],
      [2, 0, 3, 0, 40 * DT, 0],
    ].map((row) => row.map((v, i) => (i === 4 && typeof v === "number" ? Math.round(v * 100) / 100 : v))),
  );
  const ko = new ArenaMatch("koRace", OPTS, ARENA_TEST_SPEC, 2);
  r.eq("hud: a KO race has no max lives", ko.hud(0, 0, () => 1).maxLives, 0);
  // spawnFor picks a spawn away from the enemies that have a life and counts every car as occupying
  const spots = ARENA_TEST_SPEC.spawns;
  const where = [{ x: spots[0]!.x, z: spots[0]!.z }, { x: spots[6]!.x, z: spots[6]!.z }, null];
  const s = ko.spawnFor(1, 5, where.slice(0, 2));
  r.ok("spawnFor: not where the enemy stands", Math.hypot(s.x - spots[0]!.x, s.z - spots[0]!.z) > 40);
}

function mapChecks(r: UnitRecorder): void {
  const spec = ARENA_TEST.arena!;
  r.ok("arena-test: a map with an arena spec", spec === ARENA_TEST_SPEC && spec.spawns.length >= 12);
  const b = spec.bounds;
  r.ok(
    "arena-test: every spawn inside the bounds",
    spec.spawns.every((p) => p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ),
  );
  r.ok(
    "arena-test: every spawn faces the middle",
    spec.spawns.every((p) => {
      const toMid = Math.atan2(-p.x, -p.z);
      let d = Math.abs(p.heading - toMid) % (2 * Math.PI);
      if (d > Math.PI) d = 2 * Math.PI - d;
      return d < 0.01;
    }),
  );
  const boxes = ARENA_TEST.setPieces ?? [];
  const clear = spec.spawns.every((p) =>
    boxes.every((bx) => bx.kind !== "box" || Math.hypot(bx.x - p.x, bx.z - p.z) > Math.max(bx.w, bx.d) / 2 + 10),
  );
  r.ok("arena-test: the cover leaves every spawn clear", clear);
  r.eq("arena-test: no dummies", ARENA_TEST.dummies.length, 0);
}

function resetRetireChecks(r: UnitRecorder): void {
  const spec = ARENA_TEST_SPEC;
  const m = new ArenaMatch("lastStanding", OPTS, spec, 3);
  const cd = TUNING.arena.resetCooldownS;
  const t = (s: number): number => Math.round(s / DT);
  r.ok("reset: the first R is taken", m.takeReset(0, t(1), DT));
  r.ok("reset: a second R inside the cooldown is refused", !m.takeReset(0, t(1 + cd / 2), DT));
  r.ok("reset: another racer has its own cooldown", m.takeReset(1, t(1 + cd / 2), DT));
  r.ok("reset: after the cooldown it is taken again", m.takeReset(0, t(1 + cd + 0.1), DT));
  m.rules.onWreck(2, 0, 10);
  m.rules.onWreck(2, 0, 20);
  m.rules.onWreck(2, 0, 30);
  r.ok("reset: a racer that is out cannot reset", m.rules.isOut(2) && !m.takeReset(2, t(100), DT));
  const a = new ArenaRules("lastStanding", OPTS, 3);
  a.retire(1, 50);
  r.eq(
    "retire: a retired racer is out, no death",
    [a.racers[1]!.out, a.racers[1]!.deaths, a.aliveCount()],
    [true, 0, 2],
  );
  a.retire(2, 60);
  r.ok("retire: the last one standing ends the match", a.done(70) && a.aliveCount() === 1);
  const k = new ArenaRules("koRace", OPTS, 3);
  k.retire(1, 50);
  r.ok("retire: a KO race has no elimination", k.hasLife(1) && !k.done(60));
}

export function arenaSuites(): UnitSuite[] {
  return [
    { name: "unit: arena rules (Last car standing: lives, KO credit, own goal, cap)", run: lcsChecks },
    { name: "unit: arena rules (KO race: deaths, KOs, the clock)", run: koChecks },
    { name: "unit: arena standings (tie rules)", run: standingsChecks },
    { name: "unit: arena spawn pick", run: spawnChecks },
    { name: "unit: arena spectate (has a life)", run: spectateChecks },
    { name: "unit: arena setup sanitizer", run: setupChecks },
    { name: "unit: arena match views (hud, result, spawn)", run: matchChecks },
    { name: "unit: arena endings", run: endingChecks },
    { name: "unit: arena-test map spec", run: mapChecks },
    { name: "unit: arena reset cooldown and retire", run: resetRetireChecks },
  ];
}
