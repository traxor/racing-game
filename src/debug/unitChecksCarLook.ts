// unit: car looks (v37 WP5, src/vehicle/carLook.ts): sanitising, the wire form, the settings migration, bot looks and the shader table.
import { parseSettings } from "../app/Settings";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { mulberry32 } from "../core/rng";
import { buildBotRacers } from "../race/botField";
import { parseClientMessage } from "../server/validate";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { LOOK_SHADER_SOURCE } from "../vehicle/CarPaintPlugin";
import {
  CAR_FINISHES,
  CAR_LIVERIES,
  FINISH_NAMES,
  FINISH_PARAMS,
  LIVERY_NAMES,
  LIVERY_SHADER_ID,
  LOOK_COLOR_MAX,
  LOOK_COLOR_MIN,
  botLookRng,
  classDefaultLook,
  defaultCarLook,
  lookForClass,
  lookFromWire,
  lookToWire,
  migrateCarColor,
  parseLookWire,
  randomCarLook,
  sameLook,
  sanitizeCarLook,
} from "../vehicle/carLook";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function inRange(c: readonly number[]): boolean {
  return c.length === 3 && c.every((x) => Number.isFinite(x) && x >= LOOK_COLOR_MIN && x <= LOOK_COLOR_MAX);
}

function sanitize(r: UnitRecorder): void {
  const d = defaultCarLook();
  r.ok("default look is valid and stays unchanged", sameLook(sanitizeCarLook(d), d));
  r.ok(
    "default look: today's metallic paint, no livery",
    d.finish === "metallic" && d.livery === "none" && d.rim === null,
  );
  for (const junk of [null, undefined, 5, "x", [], {}, { paint: "red" }])
    r.ok(`junk ${JSON.stringify(junk) ?? "undefined"} gives a valid look`, sameLook(sanitizeCarLook(junk), d));
  const wild = sanitizeCarLook({
    paint: [5, -1, 0.5],
    finish: "chrome",
    secondary: [NaN, 0, 0],
    livery: "flames",
    number: 1234.7,
    rim: [2, 2, 2],
    tint: 9,
  });
  r.ok("colours are clamped to the limits", inRange(wild.paint) && inRange(wild.rim!));
  r.eq("an unknown finish / livery fall back", [wild.finish, wild.livery], [d.finish, d.livery]);
  r.ok(
    "a bad secondary colour falls back",
    sameLook({ ...d, paint: wild.paint }, { ...wild, rim: null, number: d.number, tint: d.tint }),
  );
  r.eq("number 0..99, tint 0..1", [wild.number, wild.tint], [99, 1]);
  r.eq("a negative number clamps to 0", sanitizeCarLook({ number: -4 }).number, 0);
  r.eq("a fractional number rounds", sanitizeCarLook({ number: 12.4 }).number, 12);
  const missing = sanitizeCarLook({ finish: "pearl" }, [0.5, 0.1, 0.2]);
  r.eq(
    "fields fall back one by one, paint on the given colour",
    [missing.finish, missing.paint],
    ["pearl", [0.5, 0.1, 0.2]],
  );
}

function wire(r: UnitRecorder): void {
  const rnd = mulberry32(5);
  for (let i = 0; i < 40; i++) {
    const look = randomCarLook(rnd, CAR_CLASSES[i % CAR_CLASSES.length]!);
    const w = lookToWire(look);
    const back = lookFromWire(look.paint, parseLookWire(JSON.parse(JSON.stringify(w))));
    const again = lookToWire(back);
    if (JSON.stringify(again) !== JSON.stringify(w)) {
      r.ok(`wire round trip #${i}`, false, JSON.stringify(again), JSON.stringify(w));
      return;
    }
    if (back.finish !== look.finish || back.livery !== look.livery || back.number !== look.number) {
      r.ok(`wire keeps finish, livery, number #${i}`, false);
      return;
    }
  }
  r.ok("40 random looks survive the wire (twice: stable)", true);
  r.eq("a missing wire look is the plain default", lookFromWire([0.1, 0.2, 0.3], undefined).livery, "none");
  r.eq("a garbage wire look is rejected", parseLookWire("x"), null);
  const clamped = parseLookWire({ f: 99, s: [9, 9, 9], l: -3, n: 500, r: [0, 0, 0], t: 4 })!;
  r.eq("wire fields clamp", [clamped.f, clamped.l, clamped.n, clamped.t], [1, 0, 99, 1]);
  r.ok("wire colours clamp", inRange(clamped.s) && inRange(clamped.r!));
  // the server side: a hello / car message with a look is parsed, a hostile one is clamped, an old one still works
  const hello = parseClientMessage(
    JSON.stringify({
      type: "hello",
      version: 1,
      name: "a",
      carClass: "striker",
      color: [0.1, 0.2, 0.3],
      look: { f: 3, s: [7, 0, 0], l: 8, n: 42, t: 0.2 },
    }),
  );
  r.ok(
    "hello carries a clamped look",
    hello?.type === "hello" && hello.look?.l === 8 && hello.look.n === 42 && inRange(hello.look.s),
  );
  const old = parseClientMessage(JSON.stringify({ type: "car", carClass: "striker", color: [0.1, 0.2, 0.3] }));
  r.ok("an old car message (no look) is still accepted", old?.type === "car" && old.look === undefined);
  const bad = parseClientMessage(
    JSON.stringify({ type: "car", carClass: "striker", color: [0.1, 0.2, 0.3], look: 17 }),
  );
  r.ok("a malformed look is dropped, not fatal", bad?.type === "car" && bad.look === undefined);
}

function migration(r: UnitRecorder): void {
  const old = parseSettings(
    JSON.stringify({ ...DEFAULT_SETTINGS, carLooks: undefined, carLook: undefined, carColor: [0.5, 0.1, 0.2] }),
  );
  r.eq(
    "an old plain colour becomes a metallic look",
    [old.carLook.paint, old.carLook.finish, old.carLook.livery],
    [[0.5, 0.1, 0.2], "metallic", "none"],
  );
  r.eq("carColor mirrors the look's paint", old.carColor, old.carLook.paint);
  r.ok("migrateCarColor keeps the paint", sameLook(migrateCarColor([0.5, 0.1, 0.2]), old.carLook));
  const kept = parseSettings(
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      carLooks: undefined, // settings from before per-class looks
      carColor: [0.3, 0.3, 0.3],
      carLook: { ...defaultCarLook([0.3, 0.3, 0.3]), livery: "hex", finish: "matte" },
    }),
  );
  r.eq(
    "a stored look is kept",
    [kept.carLook.livery, kept.carLook.finish, kept.carColor],
    ["hex", "matte", [0.3, 0.3, 0.3]],
  );
  const odd = parseSettings(
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      carLooks: undefined,
      carLook: { livery: "flames", paint: "x" },
      carColor: [0.2, 0.4, 0.6],
    }),
  );
  r.eq(
    "a bad stored look falls back on the stored colour",
    [odd.carLook.livery, odd.carLook.paint],
    ["none", [0.2, 0.4, 0.6]],
  );
}

function bots(r: UnitRecorder): void {
  const a = buildBotRacers(7, "medium", 1234);
  const b = buildBotRacers(7, "medium", 1234);
  r.eq(
    "bot looks are deterministic",
    a.map((x) => x.look),
    b.map((x) => x.look),
  );
  r.ok(
    "every bot has a valid look with its own paint",
    a.every((x) => x.look && inRange(x.look.paint) && x.look.paint.join() === x.color!.join()),
  );
  const few = buildBotRacers(3, "medium", 1234);
  r.eq(
    "looks are prefix-stable",
    few.map((x) => x.look),
    a.slice(0, 3).map((x) => x.look),
  );
  const seq = (seed: number, i: number): number[] => {
    const f = botLookRng(seed, i);
    return [f(), f(), f(), f()];
  };
  r.eq("the same (seed, bot) gives the same sequence from fresh rngs", seq(9, 2), seq(9, 2));
  r.ok("another bot has its own sequence", seq(9, 2).join() !== seq(9, 3).join());
  r.ok("another seed has its own sequence", seq(9, 2).join() !== seq(10, 2).join());
  const seen = { finish: new Set<string>(), livery: new Set<string>() };
  const rnd = mulberry32(77);
  for (let i = 0; i < 400; i++) {
    const l = randomCarLook(rnd, CAR_CLASSES[i % CAR_CLASSES.length]!);
    seen.finish.add(l.finish);
    seen.livery.add(l.livery);
    if (![l.paint, l.secondary].every(inRange) || (l.rim && !inRange(l.rim)) || l.number < 1 || l.number > 99) {
      r.ok("random look in range", false, JSON.stringify(l));
      return;
    }
  }
  r.ok(
    "random looks cover every finish and livery",
    seen.finish.size === CAR_FINISHES.length && seen.livery.size === CAR_LIVERIES.length,
  );
}

function shader(r: UnitRecorder): void {
  const ids = CAR_LIVERIES.map((l) => LIVERY_SHADER_ID[l]);
  r.ok("livery shader ids are unique, 0 = none", new Set(ids).size === ids.length && LIVERY_SHADER_ID.none === 0);
  for (const l of CAR_LIVERIES) {
    r.ok(`livery ${l} has a name`, !!LIVERY_NAMES[l]);
    if (l === "none") continue;
    const id = LIVERY_SHADER_ID[l];
    for (const [lang, src] of Object.entries(LOOK_SHADER_SOURCE))
      r.ok(
        `${lang} shader handles livery ${l} (${id})`,
        src.includes(`// LIVERY ${id} ${l}`) && src.includes(`clL == ${id}`),
      );
  }
  for (const f of CAR_FINISHES) {
    const p = FINISH_PARAMS[f];
    r.ok(
      `finish ${f} has name and sane numbers`,
      !!FINISH_NAMES[f] && p.metallic >= 0 && p.rough > 0 && p.flake >= 0 && p.pearl >= 0 && p.pearl <= 1,
    );
  }
  r.eq("metallic is today's paint", FINISH_PARAMS.metallic, {
    metallic: 1,
    rough: 1,
    roughMin: 0,
    coat: 1,
    flake: 1,
    pearl: 0,
  });
}

function perClass(r: UnitRecorder): void {
  const looks = CAR_CLASSES.map((c) => classDefaultLook(c));
  r.ok(
    "every class has a default look that passes sanitizeCarLook unchanged",
    looks.every((l) => sameLook(sanitizeCarLook(l), l)),
  );
  r.eq(
    "no two classes share a default look",
    looks.filter((l, i) => looks.findIndex((o) => sameLook(o, l)) !== i).length,
    0,
  );
  r.ok(
    "the Striker's default is the plain default look (players who never customised)",
    sameLook(classDefaultLook("striker"), defaultCarLook()),
  );
  r.ok(
    "a class default paints with a swatch colour",
    looks.every((l) => inRange(l.paint) && inRange(l.secondary)),
  );
  const saved = { courier: { ...defaultCarLook([0.3, 0.3, 0.3]), livery: "hex" as const } };
  r.eq("lookForClass: the saved entry", lookForClass(saved, "courier").livery, "hex");
  r.ok(
    "lookForClass: a class without an entry has its own default",
    sameLook(lookForClass(saved, "lance"), classDefaultLook("lance")),
  );

  // migration: one old look becomes the stored class's look only
  const one = parseSettings(
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      carClass: "courier",
      carColor: [0.3, 0.3, 0.3],
      carLook: { ...defaultCarLook([0.3, 0.3, 0.3]), livery: "hex", finish: "matte" },
      carLooks: undefined,
    }),
  );
  r.eq(
    "migration: the old look is the stored class's",
    [one.carLooks.courier?.livery, one.carLooks.courier?.finish],
    ["hex", "matte"],
  );
  r.eq("migration: other classes get no saved entry", Object.keys(one.carLooks), ["courier"]);
  r.ok("migration: the mirror is the default class's look", sameLook(one.carLook, one.carLooks.courier!));
  const plain = parseSettings(
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      carClass: "lance",
      carLook: undefined,
      carColor: [0.5, 0.1, 0.2],
      carLooks: undefined,
    }),
  );
  r.eq("migration: an old plain colour is the stored class's paint", plain.carLooks.lance?.paint, [0.5, 0.1, 0.2]);
  const fresh = parseSettings(
    JSON.stringify({ ...DEFAULT_SETTINGS, carLook: undefined, carColor: undefined, carLooks: undefined }),
  );
  r.eq(
    "migration: untouched settings keep every class default",
    [Object.keys(fresh.carLooks).length, sameLook(fresh.carLook, defaultCarLook())],
    [0, true],
  );

  // a stored map: valid entries kept, garbage dropped, damaged ones sanitised
  const stored = parseSettings(
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      carClass: "wasp",
      carLooks: {
        wasp: { ...defaultCarLook([0.2, 0.2, 0.2]), livery: "camo" },
        lance: "red",
        tank: { ...defaultCarLook() },
        hauler: null,
        torque: { livery: "flames", paint: "x", finish: "matte" },
        courier: 12,
      },
    }),
  );
  r.eq("stored map: only valid class entries survive", Object.keys(stored.carLooks).sort(), ["torque", "wasp"]);
  r.eq("stored map: a kept entry", stored.carLooks.wasp?.livery, "camo");
  r.eq(
    "stored map: a damaged entry is sanitised field by field",
    [stored.carLooks.torque?.livery, stored.carLooks.torque?.finish],
    ["none", "matte"],
  );
  r.ok("stored map: the mirror follows the default class", sameLook(stored.carLook, stored.carLooks.wasp!));
  r.eq(
    "stored map: a class with no entry reads its default",
    lookForClass(stored.carLooks, "hauler").finish,
    classDefaultLook("hauler").finish,
  );
}

export function carLookSuites(): UnitSuite[] {
  return [
    { name: "unit: car look sanitising", run: sanitize },
    { name: "unit: car look wire form and server parsing", run: wire },
    { name: "unit: car look settings migration", run: migration },
    { name: "unit: per-class car looks", run: perClass },
    { name: "unit: bot looks", run: bots },
    { name: "unit: car look shader table and finishes", run: shader },
  ];
}
