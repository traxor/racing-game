// Unit suites (part of `npm run sim`, see unitChecks.ts): server-side message validation, the scenario file format
// and snapshot interpolation. Pure logic: no Babylon scene, no sockets, no DOM.
import { MAX_EXTRAPOLATE_TICKS } from "../net/replica";
import { CAR_FLAG_WRECKED, MAX_LAPS, TICK_RATE } from "../net/protocol";
import type { NetCar, NetSnapshot } from "../net/protocol";
import {
  TELEPORT_DISTANCE,
  blendCar,
  blendClock,
  blendProjectiles,
  bracketSnapshots,
  hermite3,
} from "../net/Interpolator";
import { checkName, evalCheck, isScenarioName, resolvePath, validateScenario } from "../sandbox/scenario";
import type { CheckOp, ScenarioCheck } from "../sandbox/scenario";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { PAINT_SWATCHES } from "../vehicle/paintSwatches";
import {
  CAR_COLOR_MAX,
  CAR_COLOR_MIN,
  parseCarColor,
  parseClientMessage,
  parseDebugCommand,
  sanitizeName,
} from "../server/validate";
import { DEV_MAPS, MAPS, TUTORIAL_MAP_ID } from "../maps";
import { lobbyMapAllowed } from "../server/GameServer";
import { AddressCounter, clientKey, isLoopback, normaliseAddress, trustedHeaderFromEnv } from "../server/clientAddress";
import { MESSAGE_BURST, MESSAGES_PER_SECOND, MessageBucket } from "../server/messageBucket";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

// ------------------------------------------------------------------ server validation

const enc = (o: unknown): string => JSON.stringify(o);
const pm = (o: unknown): unknown => parseClientMessage(enc(o));
const NASTY_NUMBERS = ["1e999", "-1e999"]; // JSON.parse turns these into +-Infinity

function sanitizeNameSuite(r: UnitRecorder): void {
  r.eq("plain name kept", sanitizeName("Speedy"), "Speedy");
  r.eq("empty -> Player", sanitizeName(""), "Player");
  r.eq("whitespace only -> Player", sanitizeName("   \t  "), "Player");
  r.eq("control chars only -> Player", sanitizeName("\u0000\u0007\u001b"), "Player");
  r.eq("control chars removed inside", sanitizeName("a\u0000b\nc\td"), "abcd");
  r.eq("trimmed", sanitizeName("  bob  "), "bob");
  r.eq("inner spaces kept", sanitizeName("big  bob"), "big  bob");
  r.eq("40 chars cut to 16", sanitizeName("a".repeat(40)), "a".repeat(16));
  r.eq("exactly 16 kept, 17 cut", [sanitizeName("b".repeat(16)).length, sanitizeName("b".repeat(17)).length], [16, 16]);
  r.eq("trailing space after the cut is trimmed", sanitizeName("abcdefghijklmno pqr"), "abcdefghijklmno");
  r.eq(
    "emoji count as one character each (no split surrogates)",
    Array.from(sanitizeName("\u{1F600}".repeat(20))).length,
    16,
  );
  r.ok(
    "cut never leaves a lone surrogate",
    !/[\ud800-\udbff](?![\udc00-\udfff])/.test(sanitizeName("x".repeat(15) + "\u{1F600}\u{1F600}")),
  );
  r.eq("zero-width / bidi format chars removed", sanitizeName("a​b‮c﻿"), "abc");
  r.eq("line / paragraph separators removed", sanitizeName("a b c"), "abc");
  r.eq("only format chars -> Player", sanitizeName("​‍⁠"), "Player");
  r.eq("non-latin letters kept", sanitizeName("Zoë 日本"), "Zoë 日本");
  r.eq("html is not special-cased (escaped at render time)", sanitizeName("<b>x</b>"), "<b>x</b>");
}

function clientMessageSuite(r: UnitRecorder): void {
  // valid
  r.eq("hello", pm({ type: "hello", version: 2, name: "Ann" }), { type: "hello", version: 2, name: "Ann" });
  r.eq("hello without name -> Player", pm({ type: "hello", version: 2 }), {
    type: "hello",
    version: 2,
    name: "Player",
  });
  r.eq("hello name is sanitized", pm({ type: "hello", version: 2, name: "  \u0000Bo\nb  " }), {
    type: "hello",
    version: 2,
    name: "Bob",
  });
  r.eq(
    "hello long name is cut",
    (pm({ type: "hello", version: 2, name: "n".repeat(500) }) as { name: string }).name.length,
    16,
  );
  r.eq("lobby", pm({ type: "lobby", mapId: "test-oval", laps: 3 }), { type: "lobby", mapId: "test-oval", laps: 3 });
  r.eq(
    "start/ready/leave",
    ["start", "ready", "leave"].map((type) => pm({ type })),
    [{ type: "start" }, { type: "ready" }, { type: "leave" }],
  );
  r.eq("ping", pm({ type: "ping", t: 12.5 }), { type: "ping", t: 12.5 });
  r.eq("extra fields on simple messages are dropped", pm({ type: "start", evil: { a: 1 } }), { type: "start" });

  // envelope
  r.eq(
    "malformed JSON",
    [parseClientMessage("{nope"), parseClientMessage(""), parseClientMessage("{")],
    [null, null, null],
  );
  r.eq(
    "non-object JSON",
    ["null", "42", '"hello"', "[]", "true", '[{"type":"start"}]'].map(parseClientMessage),
    Array(6).fill(null),
  );
  r.eq(
    "missing / non-string type",
    [pm({}), pm({ type: 1 }), pm({ type: null }), pm({ type: ["start"] })],
    [null, null, null, null],
  );
  r.eq(
    "unknown types",
    ["welcome", "snapshot", "pong", "START", "", "constructor", "__proto__"].map((type) => pm({ type })),
    Array(7).fill(null),
  );
  r.eq(
    "server-only message types are rejected from clients",
    pm({ type: "raceStart", mapId: "test-oval", laps: 1, racers: [], startTick: 0, gridSeed: 1 }),
    null,
  );

  // hello
  r.eq(
    "hello: version must be a finite integer",
    [
      pm({ type: "hello", version: 1.5 }),
      pm({ type: "hello", version: "2" }),
      pm({ type: "hello" }),
      pm({ type: "hello", version: null }),
    ],
    [null, null, null, null],
  );
  r.eq("hello: Infinity version rejected", parseClientMessage('{"type":"hello","version":1e999}'), null);
  r.eq(
    "hello: non-string name rejected",
    [
      pm({ type: "hello", version: 2, name: 5 }),
      pm({ type: "hello", version: 2, name: null }),
      pm({ type: "hello", version: 2, name: ["a"] }),
    ],
    [null, null, null],
  );
  r.ok(
    "hello: any integer version parses (the version check is the server's job)",
    pm({ type: "hello", version: 99 }) !== null,
  );

  // lobby
  r.eq(
    "lobby: unknown map",
    [
      pm({ type: "lobby", mapId: "nowhere", laps: 1 }),
      pm({ type: "lobby", mapId: "", laps: 1 }),
      pm({ type: "lobby", laps: 1 }),
      pm({ type: "lobby", mapId: 5, laps: 1 }),
    ],
    [null, null, null, null],
  );
  r.eq(
    "lobby: prototype-chain map ids rejected",
    [pm({ type: "lobby", mapId: "__proto__", laps: 1 }), pm({ type: "lobby", mapId: "constructor", laps: 1 })],
    [null, null],
  );
  r.eq(
    "lobby: laps bounds 1..MAX_LAPS",
    [1, MAX_LAPS].map((laps) => (pm({ type: "lobby", mapId: "test-oval", laps }) as { laps: number }).laps),
    [1, MAX_LAPS],
  );
  r.eq(
    "lobby: picking any map with its default laps is accepted",
    [...MAPS, ...DEV_MAPS].filter((m) => !pm({ type: "lobby", mapId: m.id, laps: m.defaultLaps })).map((m) => m.id),
    [],
  );
  r.eq(
    "lobby: laps 0, above the limit, -1, 2.5, string, null, missing",
    [0, MAX_LAPS + 1, -1, 2.5, "3", null, undefined].map((laps) => pm({ type: "lobby", mapId: "test-oval", laps })),
    Array(7).fill(null),
  );
  // setBots
  r.eq(
    "setBots: integer count (not clamped by the parser) and a known difficulty",
    [
      pm({ type: "setBots", count: 3, difficulty: "hard" }),
      pm({ type: "setBots", count: 0, difficulty: "easy" }),
      pm({ type: "setBots", count: 99, difficulty: "expert" }),
      pm({ type: "setBots", count: -4, difficulty: "medium", evil: 1 }),
    ],
    [
      { type: "setBots", count: 3, difficulty: "hard" },
      { type: "setBots", count: 0, difficulty: "easy" },
      { type: "setBots", count: 99, difficulty: "expert" },
      { type: "setBots", count: -4, difficulty: "medium" },
    ],
  );
  r.eq(
    "setBots: fractional / non-numeric / missing count, bad difficulty rejected",
    [
      pm({ type: "setBots", count: 2.5, difficulty: "hard" }),
      pm({ type: "setBots", count: "2", difficulty: "hard" }),
      pm({ type: "setBots", count: null, difficulty: "hard" }),
      pm({ type: "setBots", difficulty: "hard" }),
      pm({ type: "setBots", count: 2 }),
      pm({ type: "setBots", count: 2, difficulty: "godlike" }),
      pm({ type: "setBots", count: 2, difficulty: 3 }),
      pm({ type: "setBots", count: 2, difficulty: "__proto__" }),
      pm({ type: "setBots", count: 2, difficulty: ["hard"] }),
    ],
    Array(9).fill(null),
  );
  r.eq(
    "setBots: Infinity / NaN count rejected",
    [
      parseClientMessage('{"type":"setBots","count":1e999,"difficulty":"hard"}'),
      parseClientMessage('{"type":"setBots","count":NaN,"difficulty":"hard"}'),
    ],
    [null, null],
  );
  // giveHost
  r.eq(
    "giveHost: a positive integer player id (extra fields dropped)",
    [pm({ type: "giveHost", playerId: 2 }), pm({ type: "giveHost", playerId: 9007199254740991, evil: 1 })],
    [
      { type: "giveHost", playerId: 2 },
      { type: "giveHost", playerId: 9007199254740991 },
    ],
  );
  r.eq(
    "giveHost: zero / negative / fractional / non-numeric / missing / Infinity / NaN id rejected",
    [
      pm({ type: "giveHost", playerId: 0 }),
      pm({ type: "giveHost", playerId: -3 }),
      pm({ type: "giveHost", playerId: 2.5 }),
      pm({ type: "giveHost", playerId: "2" }),
      pm({ type: "giveHost", playerId: null }),
      pm({ type: "giveHost", playerId: [2] }),
      pm({ type: "giveHost" }),
      parseClientMessage('{"type":"giveHost","playerId":1e999}'),
      parseClientMessage('{"type":"giveHost","playerId":NaN}'),
    ],
    Array(9).fill(null),
  );
  // spectate (a late joiner watches the running race)
  r.eq(
    "spectate: on true / false (extra fields dropped)",
    [pm({ type: "spectate", on: true }), pm({ type: "spectate", on: false, racer: 0 })],
    [
      { type: "spectate", on: true },
      { type: "spectate", on: false },
    ],
  );
  r.eq(
    "spectate: missing / non-boolean on rejected",
    [
      pm({ type: "spectate" }),
      pm({ type: "spectate", on: 1 }),
      pm({ type: "spectate", on: "true" }),
      pm({ type: "spectate", on: null }),
      pm({ type: "spectate", on: [true] }),
    ],
    Array(5).fill(null),
  );
  r.eq("lobby: Infinity laps", parseClientMessage('{"type":"lobby","mapId":"test-oval","laps":1e999}'), null);

  // ping
  r.eq(
    "ping: non-number / missing t",
    [pm({ type: "ping", t: "1" }), pm({ type: "ping" }), pm({ type: "ping", t: null })],
    [null, null, null],
  );
  r.eq(
    "ping: Infinity t",
    [parseClientMessage('{"type":"ping","t":1e999}'), parseClientMessage('{"type":"ping","t":-1e999}')],
    [null, null],
  );

  // input
  const entry = { tick: 10, steer: 0.5, throttle: 1, brake: 0 };
  r.eq("input: one entry, flags default to 0", pm({ type: "input", inputs: [entry] }), {
    type: "input",
    inputs: [
      {
        tick: 10,
        steer: 0.5,
        throttle: 1,
        brake: 0,
        drift: 0,
        useItem: 0,
        useSecondary: 0,
        useFront: 0,
        lookBack: 0,
        reset: 0,
      },
    ],
  });
  r.eq("input: empty list is valid", pm({ type: "input", inputs: [] }), { type: "input", inputs: [] });
  r.eq(
    "input: values are clamped (steer -1..1, throttle/brake 0..1)",
    (pm({ type: "input", inputs: [{ tick: 1, steer: -9, throttle: 5, brake: -2 }] }) as { inputs: unknown[] }).inputs,
    [
      {
        tick: 1,
        steer: -1,
        throttle: 1,
        brake: 0,
        drift: 0,
        useItem: 0,
        useSecondary: 0,
        useFront: 0,
        lookBack: 0,
        reset: 0,
      },
    ],
  );
  r.eq(
    "input: flags accept booleans and numbers",
    (
      pm({ type: "input", inputs: [{ ...entry, drift: true, useItem: 1, reset: 7 }] }) as {
        inputs: Array<Record<string, number>>;
      }
    ).inputs.map((i) => [i.drift, i.useItem, i.reset]),
    [[1, 1, 1]],
  );
  r.eq(
    "input: useSecondary and lookBack flags are carried",
    (
      pm({ type: "input", inputs: [{ ...entry, useSecondary: true, lookBack: 1 }] }) as {
        inputs: Array<Record<string, number>>;
      }
    ).inputs.map((i) => [i.useItem, i.useSecondary, i.lookBack]),
    [[0, 1, 1]],
  );
  r.eq(
    "input: the useFront flag is carried (and defaults to 0 when absent)",
    (
      pm({ type: "input", inputs: [{ ...entry, useFront: true }, entry] }) as {
        inputs: Array<Record<string, number>>;
      }
    ).inputs.map((i) => i.useFront),
    [1, 0],
  );
  r.eq(
    "input: false / 0 flags",
    (
      pm({ type: "input", inputs: [{ ...entry, drift: false, useItem: 0 }] }) as {
        inputs: Array<Record<string, number>>;
      }
    ).inputs.map((i) => [i.drift, i.useItem]),
    [[0, 0]],
  );
  r.eq(
    "input: entries are sorted by tick",
    (
      pm({
        type: "input",
        inputs: [
          { ...entry, tick: 9 },
          { ...entry, tick: 7 },
          { ...entry, tick: 8 },
        ],
      }) as { inputs: Array<{ tick: number }> }
    ).inputs.map((i) => i.tick),
    [7, 8, 9],
  );
  r.eq(
    "input: bad entries dropped, good ones kept",
    (
      pm({
        type: "input",
        inputs: [
          { ...entry, tick: 1 },
          { ...entry, tick: -1 },
          "x",
          null,
          { ...entry, tick: 1.5 },
          { ...entry, tick: 2 },
        ],
      }) as { inputs: Array<{ tick: number }> }
    ).inputs.map((i) => i.tick),
    [1, 2],
  );
  r.eq(
    "input: all entries bad -> rejected",
    pm({ type: "input", inputs: [{ tick: -1, steer: 0, throttle: 0, brake: 0 }, "x"] }),
    null,
  );
  r.eq(
    "input: more than 8 entries rejected",
    pm({ type: "input", inputs: Array.from({ length: 9 }, (_, i) => ({ ...entry, tick: i })) }),
    null,
  );
  r.eq(
    "input: exactly 8 entries accepted",
    (
      pm({ type: "input", inputs: Array.from({ length: 8 }, (_, i) => ({ ...entry, tick: i })) }) as {
        inputs: unknown[];
      }
    ).inputs.length,
    8,
  );
  r.eq(
    "input: inputs not an array",
    [
      pm({ type: "input" }),
      pm({ type: "input", inputs: {} }),
      pm({ type: "input", inputs: "x" }),
      pm({ type: "input", inputs: null }),
    ],
    [null, null, null, null],
  );
  const badEntries: Array<[string, Record<string, unknown>]> = [
    ["tick missing", { steer: 0, throttle: 0, brake: 0 }],
    ["tick string", { ...entry, tick: "1" }],
    ["tick negative", { ...entry, tick: -1 }],
    ["tick fractional", { ...entry, tick: 0.5 }],
    ["tick above MAX_SAFE_INTEGER", { ...entry, tick: 2 ** 60 }],
    ["steer string", { ...entry, steer: "0" }],
    ["throttle missing", { tick: 1, steer: 0, brake: 0 }],
    ["brake null", { ...entry, brake: null }],
    ["drift string", { ...entry, drift: "1" }],
    ["useItem null", { ...entry, useItem: null }],
    ["useSecondary string", { ...entry, useSecondary: "1" }],
    ["useFront string", { ...entry, useFront: "1" }],
    ["lookBack object", { ...entry, lookBack: {} }],
    ["reset object", { ...entry, reset: {} }],
  ];
  for (const [what, e] of badEntries) r.eq(`input entry rejected: ${what}`, pm({ type: "input", inputs: [e] }), null);
  for (const bad of NASTY_NUMBERS) {
    for (const field of ["steer", "throttle", "brake", "tick"]) {
      const raw = enc({ type: "input", inputs: [{ ...entry, [field]: 0 }] }).replace(
        new RegExp(`"${field}":0`),
        `"${field}":${bad}`,
      );
      r.eq(`input entry with ${field}=${bad} is rejected`, parseClientMessage(raw), null);
    }
  }

  // debug envelope
  const cmd = { do: "health", car: 0, hp: 50 };
  r.eq("debug: valid", pm({ type: "debug", id: 3, cmd }), { type: "debug", id: 3, cmd });
  r.eq("debug: with at", pm({ type: "debug", id: 3, cmd, at: 12.5 }), { type: "debug", id: 3, cmd, at: 12.5 });
  r.eq(
    "debug: bad id",
    [-1, 1.5, "1", null, undefined].map((id) => pm({ type: "debug", id, cmd })),
    Array(5).fill(null),
  );
  r.eq(
    "debug: at out of range",
    [-11, 3601, "0", null].map((at) => pm({ type: "debug", id: 1, cmd, at })),
    Array(4).fill(null),
  );
  r.eq(
    "debug: at bounds -10 and 3600 accepted",
    [-10, 3600].map((at) => (pm({ type: "debug", id: 1, cmd, at }) as { at: number }).at),
    [-10, 3600],
  );
  r.eq(
    "debug: invalid cmd",
    [
      pm({ type: "debug", id: 1 }),
      pm({ type: "debug", id: 1, cmd: { do: "nope" } }),
      pm({ type: "debug", id: 1, cmd: "health" }),
    ],
    [null, null, null],
  );
}

function debugCommandSuite(r: UnitRecorder): void {
  const p = parseDebugCommand;
  // non-objects
  r.eq("not an object", [null, undefined, 5, "teleport", [], true].map(p), Array(6).fill(null));
  r.eq(
    "missing / non-string do, unknown do",
    [p({}), p({ do: 3 }), p({ do: "format-disk" }), p({ do: "constructor" }), p({ do: "" })],
    [null, null, null, null, null],
  );

  // teleport
  r.eq("teleport to a point", p({ do: "teleport", car: 1, to: { x: 1, z: -2, heading: 0.5 } }), {
    do: "teleport",
    car: 1,
    to: { x: 1, z: -2, heading: 0.5 },
  });
  r.eq("teleport with speed", p({ do: "teleport", car: 0, to: { x: 0, z: 0, heading: 0 }, speedKmh: 120 }), {
    do: "teleport",
    car: 0,
    to: { x: 0, z: 0, heading: 0 },
    speedKmh: 120,
  });
  r.eq("teleport to a checkpoint (no offset)", p({ do: "teleport", car: 0, to: { checkpoint: 3 } }), {
    do: "teleport",
    car: 0,
    to: { checkpoint: 3 },
  });
  r.eq("teleport to a checkpoint with offset", p({ do: "teleport", car: 0, to: { checkpoint: 3, offset: -5 } }), {
    do: "teleport",
    car: 0,
    to: { checkpoint: 3, offset: -5 },
  });
  r.eq(
    "teleport: extra fields dropped",
    p({ do: "teleport", car: 0, to: { x: 0, z: 0, heading: 0, evil: 1 }, evil: 2 }),
    { do: "teleport", car: 0, to: { x: 0, z: 0, heading: 0 } },
  );
  const tp = (o: Record<string, unknown>): unknown =>
    p({ do: "teleport", car: 0, to: { x: 0, z: 0, heading: 0 }, ...o });
  r.eq(
    "teleport: car index 0..63 only",
    [tp({ car: -1 }), tp({ car: 64 }), tp({ car: 1.5 }), tp({ car: "0" }), tp({ car: undefined })],
    Array(5).fill(null),
  );
  r.eq("teleport: car 63 accepted", (tp({ car: 63 }) as { car: number }).car, 63);
  r.eq(
    "teleport: speed out of range",
    [tp({ speedKmh: -1 }), tp({ speedKmh: 501 }), tp({ speedKmh: "9" }), tp({ speedKmh: null })],
    Array(4).fill(null),
  );
  r.eq(
    "teleport: coordinates out of range / wrong type",
    [
      { x: 1e6, z: 0, heading: 0 },
      { x: 0, z: -1e6, heading: 0 },
      { x: 0, z: 0, heading: 5000 },
      { x: "0", z: 0, heading: 0 },
      { x: 0, z: 0 },
      {},
      null,
      5,
    ].map((to) => tp({ to })),
    Array(8).fill(null),
  );
  r.eq(
    "teleport: checkpoint out of range / fractional / negative",
    [
      { checkpoint: 1000 },
      { checkpoint: -1 },
      { checkpoint: 1.5 },
      { checkpoint: 0, offset: 1e5 },
      { checkpoint: 0, offset: "1" },
    ].map((to) => tp({ to })),
    Array(5).fill(null),
  );
  for (const bad of NASTY_NUMBERS) {
    const raw = enc({ do: "teleport", car: 0, to: { x: 0, z: 0, heading: 0 } }).replace('"x":0', `"x":${bad}`);
    r.eq(`teleport: x=${bad} (Infinity)`, p(JSON.parse(raw)), null);
  }
  r.eq(
    "teleport: NaN coordinates (not representable in JSON, but possible in-process)",
    [
      p({ do: "teleport", car: 0, to: { x: NaN, z: 0, heading: 0 } }),
      p({ do: "health", car: 0, hp: NaN }),
      p({ do: "teleport", car: NaN, to: { x: 0, z: 0, heading: 0 } }),
    ],
    [null, null, null],
  );

  // health / damage / impact
  r.eq("health", p({ do: "health", car: 2, hp: 75 }), { do: "health", car: 2, hp: 75 });
  r.eq(
    "health: hp 0 and 1000 accepted, -1 / 1001 / string rejected",
    [
      p({ do: "health", car: 0, hp: 0 }) !== null,
      p({ do: "health", car: 0, hp: 1000 }) !== null,
      p({ do: "health", car: 0, hp: -1 }),
      p({ do: "health", car: 0, hp: 1001 }),
      p({ do: "health", car: 0, hp: "5" }),
    ],
    [true, true, null, null, null],
  );
  r.eq("damage on a part", p({ do: "damage", car: 0, part: "engine", value: 40 }), {
    do: "damage",
    car: 0,
    part: "engine",
    value: 40,
  });
  r.eq("damage on all", p({ do: "damage", car: 0, part: "all", value: 0 }), {
    do: "damage",
    car: 0,
    part: "all",
    value: 0,
  });
  r.eq(
    "damage: unknown part / value out of range",
    [
      p({ do: "damage", car: 0, part: "wing", value: 1 }),
      p({ do: "damage", car: 0, part: "fl", value: 101 }),
      p({ do: "damage", car: 0, part: "fl", value: -1 }),
      p({ do: "damage", car: 0, part: 3, value: 1 }),
      p({ do: "damage", car: 0, part: "toString", value: 1 }),
    ],
    Array(5).fill(null),
  );
  r.eq("impact", p({ do: "impact", car: 0, angle: 90, hp: 10 }), { do: "impact", car: 0, angle: 90, hp: 10 });
  r.eq(
    "impact: hp must be > 0, angle within +-360",
    [
      p({ do: "impact", car: 0, angle: 0, hp: 0 }),
      p({ do: "impact", car: 0, angle: 361, hp: 1 }),
      p({ do: "impact", car: 0, angle: 0, hp: 1001 }),
    ],
    [null, null, null],
  );

  // items
  r.eq(
    "item missile / null",
    [p({ do: "item", car: 0, item: "missile" }), p({ do: "item", car: 0, item: null })],
    [
      { do: "item", car: 0, item: "missile" },
      { do: "item", car: 0, item: null },
    ],
  );
  r.eq(
    "item: unknown item / undefined",
    [p({ do: "item", car: 0, item: "nuke" }), p({ do: "item", car: 0 })],
    [null, null],
  );
  r.eq(
    "useItem / release",
    [p({ do: "useItem", car: 1 }), p({ do: "release", car: 1 }), p({ do: "useItem" }), p({ do: "release", car: 99 })],
    [{ do: "useItem", car: 1 }, { do: "release", car: 1 }, null, null],
  );

  // input
  r.eq("input step", p({ do: "input", car: 0, input: { throttle: 1, steer: -0.5, drift: true }, seconds: 2 }), {
    do: "input",
    car: 0,
    input: { throttle: 1, steer: -0.5, drift: true },
    seconds: 2,
  });
  r.eq("input step: empty input is fine", p({ do: "input", car: 0, input: {}, seconds: 1 }), {
    do: "input",
    car: 0,
    input: {},
    seconds: 1,
  });
  const inp = (input: unknown, seconds: unknown = 1): unknown => p({ do: "input", car: 0, input, seconds });
  r.eq(
    "input step: out-of-range axes",
    [inp({ throttle: 2 }), inp({ brake: -0.1 }), inp({ steer: 1.1 }), inp({ steer: "0" })],
    Array(4).fill(null),
  );
  r.eq(
    "input step: flags must be booleans",
    [inp({ drift: 1 }), inp({ useItem: "yes" }), inp({ reset: null })],
    [null, null, null],
  );
  r.eq(
    "input step: seconds 0.01..3600",
    [inp({}, 0), inp({}, 0.009), inp({}, 3601), inp({}, "1"), inp({}, null)],
    Array(5).fill(null),
  );
  r.eq("input step: seconds bounds accepted", [inp({}, 0.01) !== null, inp({}, 3600) !== null], [true, true]);
  r.eq("input step: input not an object", [inp(null), inp("x"), inp(5)], [null, null, null]);
  r.eq(
    "input step: unknown input keys are dropped",
    p({ do: "input", car: 0, input: { throttle: 1, nitro: 9 }, seconds: 1 }),
    { do: "input", car: 0, input: { throttle: 1 }, seconds: 1 },
  );

  // autopilot
  r.eq(
    "autopilot",
    [p({ do: "autopilot", car: 0, on: true }), p({ do: "autopilot", car: 0, on: false, speedKmh: 200 })],
    [
      { do: "autopilot", car: 0, on: true },
      { do: "autopilot", car: 0, on: false, speedKmh: 200 },
    ],
  );
  r.eq(
    "autopilot: on must be boolean, speed 1..400",
    [
      p({ do: "autopilot", car: 0, on: 1 }),
      p({ do: "autopilot", car: 0, on: true, speedKmh: 0 }),
      p({ do: "autopilot", car: 0, on: true, speedKmh: 401 }),
      p({ do: "autopilot", car: 0 }),
    ],
    Array(4).fill(null),
  );

  // link / silence / stall / disconnect
  const link = { lagMs: 50, jitterMs: 10 };
  r.eq("link", p({ do: "link", racer: 1, link }), { do: "link", racer: 1, link });
  r.eq("link with stall fields", p({ do: "link", racer: 1, link: { ...link, stallProb: 0.1, stallMs: 500 } }), {
    do: "link",
    racer: 1,
    link: { ...link, stallProb: 0.1, stallMs: 500 },
  });
  r.eq(
    "link: negative / huge / missing / wrong types",
    [
      { lagMs: -1, jitterMs: 0 },
      { lagMs: 5001, jitterMs: 0 },
      { lagMs: 0 },
      { lagMs: "5", jitterMs: 0 },
      { ...link, stallProb: 1.5 },
      { ...link, stallMs: 10001 },
      { ...link, stallProb: "x" },
      null,
      5,
    ].map((l) => p({ do: "link", racer: 0, link: l })),
    Array(9).fill(null),
  );
  r.eq("link: unknown link keys dropped", p({ do: "link", racer: 0, link: { ...link, evil: 1 } }), {
    do: "link",
    racer: 0,
    link,
  });
  r.eq(
    "silence / stall",
    [p({ do: "silence", racer: 0, seconds: 2 }), p({ do: "stall", racer: 3, seconds: 0.5 })],
    [
      { do: "silence", racer: 0, seconds: 2 },
      { do: "stall", racer: 3, seconds: 0.5 },
    ],
  );
  r.eq(
    "silence / stall: seconds out of range, bad racer",
    [
      p({ do: "silence", racer: 0, seconds: 0 }),
      p({ do: "stall", racer: 0, seconds: 4000 }),
      p({ do: "silence", racer: -1, seconds: 1 }),
      p({ do: "silence", seconds: 1 }),
    ],
    Array(4).fill(null),
  );
  r.eq(
    "disconnect",
    [p({ do: "disconnect", racer: 2 }), p({ do: "disconnect", racer: 64 }), p({ do: "disconnect" })],
    [{ do: "disconnect", racer: 2 }, null, null],
  );

  // mark / bots / probe
  r.eq(
    "mark",
    [p({ do: "mark", label: "x" }), p({ do: "mark", label: "" })],
    [
      { do: "mark", label: "x" },
      { do: "mark", label: "" },
    ],
  );
  r.eq(
    "mark: label 64 chars ok, 65 rejected, non-string rejected",
    [
      p({ do: "mark", label: "m".repeat(64) }) !== null,
      p({ do: "mark", label: "m".repeat(65) }),
      p({ do: "mark", label: 3 }),
      p({ do: "mark" }),
    ],
    [true, null, null, null],
  );
  r.eq("addClientBot", p({ do: "addClientBot", name: "Rex", driver: "autopilot", speedKmh: 150 }), {
    do: "addClientBot",
    name: "Rex",
    driver: "autopilot",
    speedKmh: 150,
  });
  r.eq(
    "addClientBot: idle / script, with link",
    [
      p({ do: "addClientBot", name: "A", driver: "idle" }),
      p({ do: "addClientBot", name: "B", driver: "script", link }),
    ],
    [
      { do: "addClientBot", name: "A", driver: "idle" },
      { do: "addClientBot", name: "B", driver: "script", link },
    ],
  );
  r.eq(
    "addClientBot: viewer driver, unknown driver, bad name, bad speed, bad link",
    [
      p({ do: "addClientBot", name: "A", driver: "viewer" }),
      p({ do: "addClientBot", name: "A", driver: "god" }),
      p({ do: "addClientBot", name: "", driver: "idle" }),
      p({ do: "addClientBot", name: "x".repeat(17), driver: "idle" }),
      p({ do: "addClientBot", name: 5, driver: "idle" }),
      p({ do: "addClientBot", name: "A", driver: "idle", speedKmh: 0 }),
      p({ do: "addClientBot", name: "A", driver: "idle", speedKmh: 401 }),
      p({ do: "addClientBot", name: "A", driver: "idle", link: { lagMs: -1, jitterMs: 0 } }),
    ],
    Array(8).fill(null),
  );
  r.eq(
    "addClientBot: carClass accepted and passed through, absent stays absent",
    [
      p({ do: "addClientBot", name: "A", driver: "idle", carClass: "wasp" }),
      p({ do: "addClientBot", name: "A", driver: "idle", carClass: "striker" }),
      "carClass" in (p({ do: "addClientBot", name: "A", driver: "idle" }) as object),
    ],
    [
      { do: "addClientBot", name: "A", driver: "idle", carClass: "wasp" },
      { do: "addClientBot", name: "A", driver: "idle", carClass: "striker" },
      false,
    ],
  );
  r.eq(
    "addClientBot: unknown / non-string carClass rejected",
    [
      p({ do: "addClientBot", name: "A", driver: "idle", carClass: "tank" }),
      p({ do: "addClientBot", name: "A", driver: "idle", carClass: 1 }),
      p({ do: "addClientBot", name: "A", driver: "idle", carClass: null }),
    ],
    [null, null, null],
  );
  r.eq(
    "addClientBot: name is sanitized (control chars)",
    (p({ do: "addClientBot", name: "a\u0000b", driver: "idle" }) as { name: string }).name,
    "ab",
  );
  r.eq(
    "removeClientBot",
    [
      p({ do: "removeClientBot", name: "Rex" }),
      p({ do: "removeClientBot", name: "" }),
      p({ do: "removeClientBot", name: "y".repeat(17) }),
      p({ do: "removeClientBot" }),
    ],
    [{ do: "removeClientBot", name: "Rex" }, null, null, null],
  );
  r.eq("probe", p({ do: "probe", junk: 1 }), { do: "probe" });
}

/** Car class + colour in hello and the lobby `car` message. */
function carChoiceSuite(r: UnitRecorder): void {
  const hello = (extra: Record<string, unknown>): unknown => pm({ type: "hello", version: 3, name: "Ann", ...extra });
  r.eq("hello without class/colour: neither field present", hello({}), { type: "hello", version: 3, name: "Ann" });
  for (const id of CAR_CLASSES)
    r.eq(`hello with class ${id}`, hello({ carClass: id }), { type: "hello", version: 3, name: "Ann", carClass: id });
  r.eq("hello with class and colour", hello({ carClass: "wasp", color: [0.1, 0.2, 0.3] }), {
    type: "hello",
    version: 3,
    name: "Ann",
    carClass: "wasp",
    color: [0.1, 0.2, 0.3],
  });
  r.eq("hello with colour only", hello({ color: [0.3, 0.3, 0.3] }), {
    type: "hello",
    version: 3,
    name: "Ann",
    color: [0.3, 0.3, 0.3],
  });
  r.eq(
    "hello: unknown / non-string / differently cased class rejected",
    [
      hello({ carClass: "tank" }),
      hello({ carClass: "" }),
      hello({ carClass: "Striker" }),
      hello({ carClass: 1 }),
      hello({ carClass: null }),
      hello({ carClass: ["wasp"] }),
      hello({ carClass: { id: "wasp" } }),
      hello({ carClass: true }),
      hello({ carClass: "__proto__" }),
      hello({ carClass: "constructor" }),
    ],
    Array(10).fill(null),
  );
  r.eq(
    "hello: bad colour rejected (length, strings, null, non-array, NaN/Infinity)",
    [
      hello({ color: [0.1, 0.2] }),
      hello({ color: [0.1, 0.2, 0.3, 0.4] }),
      hello({ color: [] }),
      hello({ color: ["0.1", "0.2", "0.3"] }),
      hello({ color: [0.1, null, 0.3] }),
      hello({ color: null }),
      hello({ color: "red" }),
      hello({ color: { 0: 0.1, 1: 0.2, 2: 0.3 } }),
      hello({ color: 0.5 }),
      parseClientMessage('{"type":"hello","version":3,"color":[0.1,1e999,0.3]}'),
      parseClientMessage('{"type":"hello","version":3,"color":[-1e999,0.2,0.3]}'),
    ],
    Array(11).fill(null),
  );
  r.eq(
    "hello: a good class with a bad colour is still rejected",
    hello({ carClass: "lance", color: [0.1, 0.2] }),
    null,
  );

  r.eq("clamp: limits are [0.01, 0.9]", [CAR_COLOR_MIN, CAR_COLOR_MAX], [0.01, 0.9]);
  for (const sw of PAINT_SWATCHES)
    r.eq(`clamp: swatch ${sw.id} passes unchanged`, parseCarColor([...sw.color]), [...sw.color]);
  r.eq("clamp: out of range channels", parseCarColor([-3, 0, 1]), [0.01, 0.01, 0.9]);
  r.eq("clamp: huge values", parseCarColor([1e300, -1e300, 0.5]), [0.9, 0.01, 0.5]);
  r.eq(
    "clamp: white and black",
    [parseCarColor([1, 1, 1]), parseCarColor([0, 0, 0])],
    [
      [0.9, 0.9, 0.9],
      [0.01, 0.01, 0.01],
    ],
  );
  r.eq("clamp: in-range values untouched", parseCarColor([0.02, 0.5, 0.9]), [0.02, 0.5, 0.9]);
  r.eq(
    "clamp applies in hello and car messages",
    [hello({ color: [2, -2, 0.4] }), pm({ type: "car", carClass: "bulwark", color: [2, -2, 0.4] })],
    [
      { type: "hello", version: 3, name: "Ann", color: [0.9, 0.01, 0.4] },
      { type: "car", carClass: "bulwark", color: [0.9, 0.01, 0.4] },
    ],
  );

  r.eq("car message", pm({ type: "car", carClass: "lance", color: [0.8, 0.38, 0.05] }), {
    type: "car",
    carClass: "lance",
    color: [0.8, 0.38, 0.05],
  });
  r.eq("car message: extra fields dropped", pm({ type: "car", carClass: "wasp", color: [0.3, 0.3, 0.3], hp: 9999 }), {
    type: "car",
    carClass: "wasp",
    color: [0.3, 0.3, 0.3],
  });
  r.eq(
    "car message: missing or bad class / colour rejected",
    [
      pm({ type: "car" }),
      pm({ type: "car", carClass: "wasp" }),
      pm({ type: "car", color: [0.3, 0.3, 0.3] }),
      pm({ type: "car", carClass: "tank", color: [0.3, 0.3, 0.3] }),
      pm({ type: "car", carClass: 2, color: [0.3, 0.3, 0.3] }),
      pm({ type: "car", carClass: "wasp", color: [0.3, 0.3] }),
      pm({ type: "car", carClass: "wasp", color: ["a", "b", "c"] }),
      pm({ type: "car", carClass: "wasp", color: [0.3, 0.3, NaN] }),
      parseClientMessage('{"type":"car","carClass":"wasp","color":[0.3,1e999,0.3]}'),
    ],
    Array(9).fill(null),
  );
}

function lobbyMapSuite(r: UnitRecorder): void {
  r.eq(
    "every menu map is allowed, with or without dev maps",
    MAPS.map((m) => [lobbyMapAllowed(m.id, false), lobbyMapAllowed(m.id, true)]),
    MAPS.map(() => [true, true]),
  );
  r.eq(
    "dev maps only when the server allows them (an arena never: unit: arena online stays closed)",
    DEV_MAPS.filter((m) => !m.arena).map((m) => [lobbyMapAllowed(m.id, false), lobbyMapAllowed(m.id, true)]),
    DEV_MAPS.filter((m) => !m.arena).map(() => [false, true]),
  );
  r.eq(
    "the tutorial map never, though it passes the shape check",
    [
      lobbyMapAllowed(TUTORIAL_MAP_ID, false),
      lobbyMapAllowed(TUTORIAL_MAP_ID, true),
      pm({ type: "lobby", mapId: TUTORIAL_MAP_ID, laps: 1 }) !== null,
    ],
    [false, false, true],
  );
}

function messageBucketSuite(r: UnitRecorder): void {
  let now = 1000;
  const b = new MessageBucket(() => now, 10, 5);
  const burst = Array.from({ length: 11 }, () => b.tryTake());
  r.eq("a burst of 10 passes, the 11th is refused", burst, [...(Array(10).fill(true) as boolean[]), false]);
  now += 200;
  r.eq("200 ms at 5/s: one token", [b.tryTake(), b.tryTake()], [true, false]);
  now += 10_000;
  r.eq(
    "a long pause refills only to the burst",
    Array.from({ length: 12 }, () => b.tryTake()).filter(Boolean).length,
    10,
  );
  now -= 5000;
  r.eq("time going backwards adds nothing", b.tryTake(), false);
  now += 5000 + 1000;
  r.eq("... and the clock resumes from its latest time", [b.tryTake(), b.tryTake()], [true, true]);
  // the real numbers: a stalled client's backlog (20 s of ~66 messages a second) passes at once, a flood does not
  const real = new MessageBucket(() => now);
  const honest = Array.from({ length: 1300 }, () => real.tryTake()).every(Boolean);
  r.ok("1300 queued messages of an honest client pass at once", honest);
  const rest = Array.from({ length: 5000 }, () => real.tryTake()).filter(Boolean).length;
  r.ok("a flood is cut off after the burst", rest <= MESSAGE_BURST - 1300 + 1, `${rest} passed`);
  now += 1000;
  const sustained = Array.from({ length: 400 }, () => real.tryTake()).filter(Boolean).length;
  r.ok(
    "sustained, about MESSAGES_PER_SECOND pass per second",
    Math.abs(sustained - MESSAGES_PER_SECOND) <= 1,
    `${sustained}`,
  );
  r.ok("the sustained rate is well above a real client's ~66 per second", MESSAGES_PER_SECOND >= 2 * 66);
  r.ok("the burst holds a 20 s backlog twice over", MESSAGE_BURST >= 2 * 20 * 66);
}

function clientAddressSuite(r: UnitRecorder): void {
  r.eq(
    "loopback: 127/8, ::1 and mapped",
    [
      isLoopback("127.0.0.1"),
      isLoopback("::1"),
      isLoopback("::ffff:127.0.0.1"),
      isLoopback("10.0.0.1"),
      isLoopback(undefined),
    ],
    [true, true, true, false, false],
  );
  r.eq(
    "normalise: IPv4 and mapped IPv4 are the same key",
    [normaliseAddress("203.0.113.7"), normaliseAddress("::ffff:203.0.113.7"), normaliseAddress(" 203.0.113.7 ")],
    ["203.0.113.7", "203.0.113.7", "203.0.113.7"],
  );
  r.eq(
    "normalise: an IPv6 address is its /64, however it is written",
    [
      normaliseAddress("2001:db8:1:2::1"),
      normaliseAddress("2001:DB8:1:2:ffff:ffff:ffff:ffff"),
      normaliseAddress("2001:0db8:0001:0002:0000:0000:0000:0003"),
      normaliseAddress("2001:db8:1:3::1"),
      normaliseAddress("fe80::1%eth0"),
      normaliseAddress("::1"),
    ],
    [
      "2001:db8:1:2::/64",
      "2001:db8:1:2::/64",
      "2001:db8:1:2::/64",
      "2001:db8:1:3::/64",
      "fe80:0:0:0::/64",
      "0:0:0:0::/64",
    ],
  );
  r.eq(
    "normalise: not an address",
    [normaliseAddress("evil"), normaliseAddress(""), normaliseAddress("1.2.3")],
    [null, null, null],
  );
  // the key a connection counts under
  r.eq(
    "direct server: the socket address counts, the header is ignored",
    clientKey("198.51.100.4", { "fly-client-ip": "203.0.113.9" }, null),
    "198.51.100.4",
  );
  r.eq(
    "direct server: a spoofed header cannot hide loopback either",
    clientKey("127.0.0.1", { "fly-client-ip": "203.0.113.9" }, null),
    null,
  );
  r.eq(
    "behind Fly: the header counts",
    clientKey("172.16.0.5", { "fly-client-ip": "203.0.113.9" }, "fly-client-ip"),
    "203.0.113.9",
  );
  r.eq(
    "behind Fly: a mapped / IPv6 header is normalised",
    [
      clientKey("172.16.0.5", { "fly-client-ip": "::ffff:203.0.113.9" }, "fly-client-ip"),
      clientKey("172.16.0.5", { "fly-client-ip": "2001:db8::1" }, "fly-client-ip"),
    ],
    ["203.0.113.9", "2001:db8:0:0::/64"],
  );
  r.eq(
    "behind Fly: a missing or bad header falls back to the socket",
    [
      clientKey("172.16.0.5", {}, "fly-client-ip"),
      clientKey("172.16.0.5", { "fly-client-ip": "junk" }, "fly-client-ip"),
      clientKey("172.16.0.5", { "fly-client-ip": ["1.1.1.1", "2.2.2.2"] }, "fly-client-ip"),
    ],
    ["172.16.0.5", "172.16.0.5", "172.16.0.5"],
  );
  r.eq(
    "loopback without a header is exempt, also when the header setting is on",
    [clientKey("127.0.0.1", {}, "fly-client-ip"), clientKey("::1", {}, null), clientKey(undefined, {}, null)],
    [null, null, null],
  );
  const cap = new AddressCounter(2);
  r.eq(
    "cap 2: two pass, the third is refused",
    [cap.tryAdd("a"), cap.tryAdd("a"), cap.tryAdd("a")],
    [true, true, false],
  );
  r.eq("... another key is separate", cap.tryAdd("b"), true);
  cap.remove("a");
  r.eq("... a freed slot passes again", [cap.tryAdd("a"), cap.count("a")], [true, 2]);
  r.eq(
    "... null (exempt) always passes and is not counted",
    [cap.tryAdd(null), cap.tryAdd(null), cap.tryAdd(null)],
    [true, true, true],
  );
  for (const k of ["a", "a", "b"]) cap.remove(k);
  r.eq("... all removed leaves nothing counted", [cap.count("a"), cap.count("b")], [0, 0]);
  const off = new AddressCounter(0);
  r.eq("cap 0 is off", Array.from({ length: 50 }, () => off.tryAdd("a")).every(Boolean), true);
  // behind a Cloudflare Tunnel
  const cf = (v: string): Record<string, string> => ({ "cf-connecting-ip": v });
  r.eq(
    "behind Cloudflare: the header counts, normalised",
    [
      clientKey("172.18.0.3", cf("203.0.113.9"), "cf-connecting-ip"),
      clientKey("172.18.0.3", cf("2001:db8::1"), "cf-connecting-ip"),
    ],
    ["203.0.113.9", "2001:db8:0:0::/64"],
  );
  r.eq(
    "behind Cloudflare: a missing, bad or doubled header falls back to the socket",
    [
      clientKey("172.18.0.3", {}, "cf-connecting-ip"),
      clientKey("172.18.0.3", cf("junk"), "cf-connecting-ip"),
      clientKey("172.18.0.3", cf("1.1.1.1, 2.2.2.2"), "cf-connecting-ip"),
    ],
    ["172.18.0.3", "172.18.0.3", "172.18.0.3"],
  );
  r.eq(
    "only the trusted proxy's header counts",
    [
      clientKey("172.18.0.3", cf("203.0.113.9"), null),
      clientKey("172.18.0.3", cf("203.0.113.9"), "fly-client-ip"),
      clientKey("172.18.0.3", { "fly-client-ip": "203.0.113.9" }, "cf-connecting-ip"),
      clientKey("172.18.0.3", { "fly-client-ip": "198.51.100.1", ...cf("203.0.113.9") }, "cf-connecting-ip"),
    ],
    ["172.18.0.3", "172.18.0.3", "172.18.0.3", "203.0.113.9"],
  );
  r.eq(
    "settings: no header is trusted without an explicit yes",
    [
      trustedHeaderFromEnv({}),
      trustedHeaderFromEnv({ TRUST_CF_CONNECTING_IP: "" }),
      trustedHeaderFromEnv({ TRUST_CF_CONNECTING_IP: "0", TRUST_FLY_CLIENT_IP: "false" }),
      trustedHeaderFromEnv({ TRUST_CF_CONNECTING_IP: "1" }),
      trustedHeaderFromEnv({ TRUST_FLY_CLIENT_IP: "1" }),
    ],
    [null, null, null, "cf-connecting-ip", "fly-client-ip"],
  );
  let refused = false;
  try {
    trustedHeaderFromEnv({ TRUST_CF_CONNECTING_IP: "1", TRUST_FLY_CLIENT_IP: "1" });
  } catch {
    refused = true;
  }
  r.ok("settings: trusting both headers is refused", refused);
}

export function validateSuites(): UnitSuite[] {
  return [
    { name: "unit: server message bucket", run: messageBucketSuite },
    { name: "unit: server client address cap", run: clientAddressSuite },
    { name: "unit: validate sanitizeName", run: sanitizeNameSuite },
    { name: "unit: validate client messages", run: clientMessageSuite },
    { name: "unit: validate debug commands", run: debugCommandSuite },
    { name: "unit: validate car class and colour", run: carChoiceSuite },
    { name: "unit: validate lobby map rule", run: lobbyMapSuite },
  ];
}

// ------------------------------------------------------------------ scenario file format

function baseScenario(): Record<string, unknown> {
  return {
    name: "demo",
    mode: "online",
    map: "test-oval",
    laps: 2,
    duration: 30,
    racers: [
      { name: "me", driver: "viewer" },
      { name: "bot", driver: "autopilot", speedKmh: 120, link: { lagMs: 20, jitterMs: 5 } },
    ],
    steps: [
      { at: 5, do: "mark", label: "later" },
      { at: 1, do: "teleport", car: 0, to: { checkpoint: 1, offset: 3 } },
      { at: 2, do: "link", racer: 1, link: { lagMs: 100, jitterMs: 0, stallProb: 0.1, stallMs: 300 } },
    ],
    checks: [{ at: "end", path: "racers.0.health", op: ">", value: 0 }],
  };
}

export function scenarioFormatSuite(r: UnitRecorder): void {
  const sc = (mut: (d: Record<string, unknown>) => void): unknown => {
    const d = baseScenario();
    mut(d);
    return d;
  };
  const rejects = (name: string, mut: (d: Record<string, unknown>) => void, contains?: string): void =>
    r.throws(name, () => validateScenario(sc(mut)), contains);
  const accepts = (name: string, mut: (d: Record<string, unknown>) => void): void => {
    let err = "";
    try {
      validateScenario(sc(mut));
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    r.ok(name, err === "", err || "ok", "valid");
  };
  const step =
    (s: Record<string, unknown>) =>
    (d: Record<string, unknown>): void =>
      void (d.steps = [s]);
  const check =
    (c: Record<string, unknown>) =>
    (d: Record<string, unknown>): void =>
      void (d.checks = [c]);

  accepts("the base scenario is valid", () => undefined);
  const parsed = validateScenario(baseScenario());
  r.eq(
    "steps are sorted by time",
    parsed.steps.map((s) => s.at),
    [1, 2, 5],
  );
  r.ok(
    "validation does not mutate the input's step order",
    (() => {
      const d = baseScenario();
      validateScenario(d);
      return (d.steps as Array<{ at: number }>)[0]!.at === 5;
    })(),
  );
  r.throws("not an object: null", () => validateScenario(null), "not an object");
  r.throws(
    "not an object: array / string / number",
    () => {
      for (const v of [[], "x", 5]) {
        try {
          validateScenario(v);
        } catch {
          continue;
        }
        throw new Error("accepted " + JSON.stringify(v));
      }
      throw new Error("all rejected");
    },
    "all rejected",
  );

  rejects("bad mode", (d) => void (d.mode = "lan"), "mode");
  rejects("missing mode", (d) => void delete d.mode, "mode");
  rejects("bad name (uppercase)", (d) => void (d.name = "Demo"), "name");
  rejects("bad name (path traversal)", (d) => void (d.name = "../x"), "name");
  rejects("missing name", (d) => void delete d.name, "name");
  rejects("missing map", (d) => void delete d.map, "map");
  rejects("map not a string", (d) => void (d.map = 5), "map");
  rejects("laps 0", (d) => void (d.laps = 0), "laps");
  rejects("laps 21", (d) => void (d.laps = 21), "laps");
  rejects("laps fractional", (d) => void (d.laps = 1.5), "laps");
  accepts("laps omitted", (d) => void delete d.laps);
  accepts("racer carClass omitted (Striker)", () => undefined);
  accepts("racer carClass: every class", (d) => {
    (d.racers as Array<Record<string, unknown>>)[0]!.carClass = "bulwark";
    (d.racers as Array<Record<string, unknown>>)[1]!.carClass = "lance";
  });
  rejects(
    "racer carClass unknown",
    (d) => void ((d.racers as Array<Record<string, unknown>>)[1]!.carClass = "tank"),
    "racers.1.carClass",
  );
  rejects(
    "racer carClass not a string",
    (d) => void ((d.racers as Array<Record<string, unknown>>)[0]!.carClass = 3),
    "racers.0.carClass",
  );
  r.ok(
    "check on a string probe value: == / != carClass",
    evalCheck(
      { at: "end", path: "racers.1.carClass", op: "==", value: "wasp" },
      resolvePath({ racers: [{}, { carClass: "wasp" }] }, "racers.1.carClass"),
    ) && !evalCheck({ at: "end", path: "x", op: "!=", value: "wasp" }, "wasp"),
  );
  rejects("duration 0 / negative / too long / string", (d) => void (d.duration = 0), "duration");
  rejects("duration 1801", (d) => void (d.duration = 1801), "duration");
  rejects("duration string", (d) => void (d.duration = "30"), "duration");
  rejects("duration missing", (d) => void delete d.duration, "duration");
  accepts("duration 1800", (d) => void (d.duration = 1800));
  rejects("racers missing", (d) => void delete d.racers, "racers");
  rejects("racers empty", (d) => void (d.racers = []), "racers");
  rejects(
    "racers 9",
    (d) => void (d.racers = Array.from({ length: 9 }, (_, i) => ({ name: `r${i}`, driver: "idle" }))),
    "racers",
  );
  accepts(
    "racers 8",
    (d) => void (d.racers = Array.from({ length: 8 }, (_, i) => ({ name: `r${i}`, driver: "idle" }))),
  );
  rejects(
    "two viewers",
    (d) =>
      void (d.racers = [
        { name: "a", driver: "viewer" },
        { name: "b", driver: "viewer" },
      ]),
    "viewer",
  );
  rejects("racer unknown driver", (d) => void (d.racers = [{ name: "a", driver: "god" }]), "racers.0");
  rejects("racer without name", (d) => void (d.racers = [{ driver: "idle" }]), "racers.0");
  rejects("racer not an object", (d) => void (d.racers = ["x"]), "racers.0");
  rejects(
    "racer speed 0 / 401",
    (d) => void (d.racers = [{ name: "a", driver: "autopilot", speedKmh: 0 }]),
    "speedKmh",
  );
  rejects("racer speed 401", (d) => void (d.racers = [{ name: "a", driver: "autopilot", speedKmh: 401 }]), "speedKmh");
  rejects(
    "racer link negative lag",
    (d) => void (d.racers = [{ name: "a", driver: "idle", link: { lagMs: -1, jitterMs: 0 } }]),
    "link",
  );
  rejects(
    "racer link stallProb > 1",
    (d) => void (d.racers = [{ name: "a", driver: "idle", link: { lagMs: 0, jitterMs: 0, stallProb: 2 } }]),
    "link",
  );
  rejects(
    "racer link missing jitter",
    (d) => void (d.racers = [{ name: "a", driver: "idle", link: { lagMs: 0 } }]),
    "link",
  );

  rejects("steps missing", (d) => void delete d.steps, "steps");
  rejects("steps not an array", (d) => void (d.steps = {}), "steps");
  rejects("step without at", step({ do: "mark", label: "x" }), "steps.0");
  rejects("step at NaN-ish string", step({ at: "1", do: "mark", label: "x" }), "steps.0");
  rejects("step without do", step({ at: 1 }), "steps.0");
  rejects("step unknown action", step({ at: 1, do: "explode" }), "unknown action");
  rejects("step not an object", (d) => void (d.steps = [5]), "steps.0");
  rejects(
    "online-only action in an offline scenario",
    (d) => {
      d.mode = "offline";
      d.steps = [{ at: 1, do: "disconnect", racer: 0 }];
    },
    "online only",
  );
  for (const act of ["link", "silence", "stall", "disconnect"])
    rejects(
      `offline scenario rejects ${act}`,
      (d) => {
        d.mode = "offline";
        d.steps = [{ at: 1, do: act, racer: 0, seconds: 1, link: { lagMs: 0, jitterMs: 0 } }];
      },
      "online only",
    );
  rejects("teleport without target", step({ at: 1, do: "teleport", car: 0 }), "teleport");
  rejects("teleport with a partial point", step({ at: 1, do: "teleport", car: 0, to: { x: 1, z: 2 } }), "teleport");
  rejects(
    "teleport negative car",
    step({ at: 1, do: "teleport", car: -1, to: { x: 1, z: 2, heading: 0 } }),
    "teleport",
  );
  accepts("teleport to a point", step({ at: 1, do: "teleport", car: 0, to: { x: 1, z: 2, heading: 0 } }));
  rejects("health negative", step({ at: 1, do: "health", car: 0, hp: -1 }), "health");
  rejects("health without hp", step({ at: 1, do: "health", car: 0 }), "health");
  rejects("damage unknown part", step({ at: 1, do: "damage", car: 0, part: "wing", value: 1 }), "damage");
  rejects("damage value 101", step({ at: 1, do: "damage", car: 0, part: "fl", value: 101 }), "damage");
  accepts("damage all", step({ at: 1, do: "damage", car: 0, part: "all", value: 100 }));
  rejects("impact hp 0", step({ at: 1, do: "impact", car: 0, angle: 0, hp: 0 }), "impact");
  rejects("impact angle 361", step({ at: 1, do: "impact", car: 0, angle: 361, hp: 5 }), "impact");
  rejects("item unknown", step({ at: 1, do: "item", car: 0, item: "banana" }), "item");
  accepts("item null", step({ at: 1, do: "item", car: 0, item: null }));
  rejects("useItem without car", step({ at: 1, do: "useItem" }), "useItem");
  rejects("input seconds 0", step({ at: 1, do: "input", car: 0, input: {}, seconds: 0 }), "input");
  rejects("input not an object", step({ at: 1, do: "input", car: 0, input: 3, seconds: 1 }), "input");
  rejects("autopilot on not boolean", step({ at: 1, do: "autopilot", car: 0, on: 1 }), "autopilot");
  rejects("link racer out of range", step({ at: 1, do: "link", racer: 2, link: { lagMs: 0, jitterMs: 0 } }), "link");
  rejects("link bad spec", step({ at: 1, do: "link", racer: 0, link: { lagMs: "x", jitterMs: 0 } }), "link");
  rejects("silence seconds 0", step({ at: 1, do: "silence", racer: 0, seconds: 0 }), "silence");
  rejects("stall racer negative", step({ at: 1, do: "stall", racer: -1, seconds: 1 }), "stall");
  rejects("disconnect racer fractional", step({ at: 1, do: "disconnect", racer: 0.5 }), "disconnect");
  rejects("mark label not a string", step({ at: 1, do: "mark", label: 5 }), "mark");

  rejects("checks missing", (d) => void delete d.checks, "checks");
  rejects("check bad op", check({ at: "end", path: "phase", op: "~=", value: 1 }), "checks.0");
  rejects("check missing op", check({ at: "end", path: "phase", value: 1 }), "checks.0");
  rejects("check path not a string", check({ at: "end", path: 5, op: "==", value: 1 }), "checks.0");
  rejects("check missing path", check({ at: "end", op: "==", value: 1 }), "checks.0");
  rejects("check bad at", check({ at: "later", path: "phase", op: "==", value: 1 }), "checks.0.at");
  rejects("check at missing", check({ path: "phase", op: "==", value: 1 }), "checks.0.at");
  accepts(
    "check at number / always",
    (d) =>
      void (d.checks = [
        { at: 3, path: "phase", op: "==", value: "racing" },
        { at: "always", path: "x", op: "<", value: 1 },
      ]),
  );
  rejects("between with a number", check({ at: "end", path: "x", op: "between", value: 5 }), "checks.0.value");
  rejects("between with 3 numbers", check({ at: "end", path: "x", op: "between", value: [1, 2, 3] }), "checks.0.value");
  rejects("between with strings", check({ at: "end", path: "x", op: "between", value: ["a", "b"] }), "checks.0.value");
  accepts("between with a pair", check({ at: "end", path: "x", op: "between", value: [1, 2] }));
  rejects("< with a string", check({ at: "end", path: "x", op: "<", value: "5" }), "checks.0.value");
  rejects(">= with a boolean", check({ at: "end", path: "x", op: ">=", value: true }), "checks.0.value");
  rejects("== with an object", check({ at: "end", path: "x", op: "==", value: {} }), "checks.0.value");
  rejects("== with null", check({ at: "end", path: "x", op: "==", value: null }), "checks.0.value");
  accepts(
    "== with bool / string / number",
    (d) =>
      void (d.checks = [
        { at: "end", path: "a", op: "==", value: true },
        { at: "end", path: "b", op: "!=", value: "x" },
        { at: "end", path: "c", op: "==", value: 0 },
      ]),
  );
  r.throws(
    "every problem is listed (errors are joined)",
    () => validateScenario({ name: "Bad", mode: "x", map: 1, racers: [], steps: [], checks: [], duration: 0 }),
    "mode",
  );
  r.ok(
    "error message names the scenario",
    (() => {
      try {
        validateScenario({ ...baseScenario(), duration: 0 });
      } catch (e) {
        return e instanceof Error && e.message.includes('"demo"');
      }
      return false;
    })(),
  );

  // isScenarioName
  const good = ["a", "demo", "a-b", "a1", "0abc", "x".repeat(64), "ok-name-1"];
  const bad = [
    "",
    "../x",
    "a/b",
    "a\\b",
    "A",
    "aB",
    "-a",
    "a_b",
    "a b",
    "a.json",
    ".hidden",
    "x".repeat(65),
    "a\n",
    "\na",
    "a\u0000",
    "é",
    "a..b",
    "/etc/passwd",
    "a/../b",
  ];
  r.eq(
    "isScenarioName accepts",
    good.map(isScenarioName),
    good.map(() => true),
  );
  r.eq(
    `isScenarioName rejects ${bad.length} bad names`,
    bad.map(isScenarioName),
    bad.map(() => false),
  );

  // evalCheck
  const c = (op: CheckOp, value: ScenarioCheck["value"]): ScenarioCheck => ({ at: "end", path: "x", op, value });
  r.eq("<", [evalCheck(c("<", 5), 4), evalCheck(c("<", 5), 5), evalCheck(c("<", 5), 6)], [true, false, false]);
  r.eq("<=", [evalCheck(c("<=", 5), 5), evalCheck(c("<=", 5), 5.1)], [true, false]);
  r.eq(">", [evalCheck(c(">", 5), 6), evalCheck(c(">", 5), 5)], [true, false]);
  r.eq(">=", [evalCheck(c(">=", 5), 5), evalCheck(c(">=", 5), 4.9)], [true, false]);
  r.eq(
    "==",
    [
      evalCheck(c("==", 5), 5),
      evalCheck(c("==", 5), 6),
      evalCheck(c("==", "racing"), "racing"),
      evalCheck(c("==", true), true),
      evalCheck(c("==", true), 1),
    ],
    [true, false, true, true, false],
  );
  r.eq(
    "!=",
    [
      evalCheck(c("!=", 5), 6),
      evalCheck(c("!=", 5), 5),
      evalCheck(c("!=", "a"), "b"),
      evalCheck(c("!=", 5), undefined),
    ],
    [true, false, true, true],
  );
  r.eq("== with undefined (missing path) is false", evalCheck(c("==", 0), undefined), false);
  r.eq(
    "between is inclusive",
    [
      evalCheck(c("between", [1, 3]), 1),
      evalCheck(c("between", [1, 3]), 3),
      evalCheck(c("between", [1, 3]), 2),
      evalCheck(c("between", [1, 3]), 0.99),
      evalCheck(c("between", [1, 3]), 3.01),
    ],
    [true, true, true, false, false],
  );
  r.eq(
    "between with a non-pair value or non-number reading is false",
    [
      evalCheck(c("between", 5), 5),
      evalCheck(c("between", [1, 3]), "2"),
      evalCheck(c("between", [1, 3]), undefined),
      evalCheck(c("between", [1, 3]), null),
    ],
    [false, false, false, false],
  );
  r.eq(
    "NaN / Infinity readings fail every ordering op and between",
    [NaN, Infinity, -Infinity].flatMap((v) =>
      (["<", "<=", ">", ">="] as CheckOp[])
        .map((op) => evalCheck(c(op, 1e9), v))
        .concat(evalCheck(c("between", [-1e9, 1e9]), v)),
    ),
    Array(15).fill(false),
  );
  r.eq(
    "ordering ops on strings / undefined / null are false",
    [
      evalCheck(c("<", 5), "4"),
      evalCheck(c(">", 5), undefined),
      evalCheck(c(">=", 5), null),
      evalCheck(c("<", "9" as unknown as number), 1),
    ],
    [false, false, false, false],
  );
  r.eq(
    "checkName: explicit, default",
    [checkName({ ...c("<", 5), name: "mine" }), checkName(c("<", 5)), checkName(c("between", [1, 2]))],
    ["mine", "x < 5 @ end", "x between [1,2] @ end"],
  );

  // resolvePath
  const probe = {
    phase: "racing",
    racers: [{ health: 80, items: [null, "missile"] }, { health: 0 }],
    net: [],
    server: null,
    nested: { a: { b: 7 } },
    zero: 0,
    flag: false,
  };
  r.eq("resolvePath: top level", resolvePath(probe, "phase"), "racing");
  r.eq("resolvePath: array index", resolvePath(probe, "racers.1.health"), 0);
  r.eq("resolvePath: nested arrays", resolvePath(probe, "racers.0.items.1"), "missile");
  r.eq("resolvePath: deep object", resolvePath(probe, "nested.a.b"), 7);
  r.eq(
    "resolvePath: falsy values are returned, not undefined",
    [resolvePath(probe, "zero"), resolvePath(probe, "flag")],
    [0, false],
  );
  r.eq("resolvePath: null leaf", resolvePath(probe, "racers.0.items.0"), null);
  r.eq(
    "resolvePath: missing segments",
    [resolvePath(probe, "nope"), resolvePath(probe, "racers.5.health"), resolvePath(probe, "nested.x.y")],
    [undefined, undefined, undefined],
  );
  r.eq(
    "resolvePath: through null (server) and primitives",
    [resolvePath(probe, "server.tickGaps"), resolvePath(probe, "phase.length"), resolvePath(probe, "zero.x")],
    [undefined, undefined, undefined],
  );
  r.eq(
    "resolvePath: empty path / empty segments",
    [resolvePath(probe, ""), resolvePath(probe, "racers..health"), resolvePath(probe, ".phase")],
    [undefined, undefined, undefined],
  );
  r.eq(
    "resolvePath: null / undefined probe",
    [resolvePath(null, "a"), resolvePath(undefined, "a")],
    [undefined, undefined],
  );
  r.eq("resolvePath: array length is readable", resolvePath(probe, "racers.length"), 2);
}

// ------------------------------------------------------------------ interpolator

function car(x: number, vx = 0, extra: Partial<NetCar> = {}): NetCar {
  return {
    p: [x, 0, 0],
    q: [0, 0, 0, 1],
    v: [vx, 0, 0],
    w: [0, 0, 0],
    st: 0,
    f: 0,
    hp: 100,
    dm: [0, 0, 0, 0, 0, 0, 0],
    ld: [null, 0, null, 0, null, 0],
    ...extra,
  };
}
function snap(tick: number, cars: NetCar[], clock: Partial<NetSnapshot["clock"]> = {}): NetSnapshot {
  return {
    type: "snapshot",
    tick,
    ack: { lastInputTick: tick, late: 0 },
    clock: { phase: "racing", countdown: 0, raceTime: tick / TICK_RATE, ...clock },
    cars,
    racers: [],
    pickups: [],
    repairs: [],
    projectiles: [],
    hazards: [],
    holes: [],
    events: [],
  };
}
const out = (): NetCar => car(0);

export function interpolatorSuite(r: UnitRecorder): void {
  const s0 = snap(10, [car(0)]);
  const s1 = snap(12, [car(2)]);
  const s2 = snap(14, [car(4)]);
  const list = [s0, s1, s2];

  // bracketSnapshots
  r.eq("bracket: empty list", bracketSnapshots([], 5), null);
  const mid = bracketSnapshots(list, 11)!;
  r.ok(
    "bracket: between two snapshots",
    mid.a === s0 && mid.b === s1 && mid.extrap === 0,
    `a=${mid.a.tick} b=${mid.b?.tick}`,
    "a=10 b=12",
  );
  r.near("bracket: t is the fraction", mid.t, 0.5);
  const exact = bracketSnapshots(list, 12)!;
  r.ok("bracket: exactly on a snapshot picks it as a with t 0", exact.a === s1 && exact.b === s2 && exact.t === 0);
  const before = bracketSnapshots(list, 3)!;
  r.ok(
    "bracket: before the oldest snapshot holds the oldest",
    before.a === s0 && before.b === null && before.t === 0 && before.extrap === 0,
  );
  const past = bracketSnapshots(list, 15)!;
  r.ok("bracket: past the newest extrapolates one tick", past.a === s2 && past.b === null && past.extrap === 1);
  r.eq(
    "bracket: extrapolation is capped at MAX_EXTRAPOLATE_TICKS",
    bracketSnapshots(list, 14 + 1000)!.extrap,
    MAX_EXTRAPOLATE_TICKS,
  );
  r.eq(
    "bracket: single snapshot at its tick",
    [bracketSnapshots([s1], 12)!.extrap, bracketSnapshots([s1], 12)!.b],
    [0, null],
  );
  const dup = bracketSnapshots([snap(5, [car(0)]), snap(5, [car(1)])], 5)!;
  r.ok("bracket: duplicate ticks do not divide by zero", Number.isFinite(dup.t), String(dup.t), "finite");

  // blendCar between two snapshots, no velocity info (spanTicks 0 -> plain lerp)
  const a = car(0, 0, { hp: 90, f: 1, ld: ["missile", 1, null, 0, null, 0] });
  const b = car(10, 0, { hp: 40, f: 2, ld: [null, 0, null, 0, null, 0], st: 0.4 });
  const m = blendCar(a, b, 0.25, 0, out());
  r.near("blend: position lerps", m.p[0], 2.5);
  r.eq("blend: discrete fields come from a", [m.hp, m.f, m.ld], [90, 1, ["missile", 1, null, 0, null, 0]]);
  r.near("blend: steering lerps", m.st, 0.1);
  r.near("blend: t=0 is a, t=1 is b", blendCar(a, b, 0, 0, out()).p[0] + blendCar(a, b, 1, 0, out()).p[0], 10);
  // Hermite with consistent velocities: constant 60 m/s over 2 ticks = 2 m
  const ha = car(0, 60);
  const hb = car(2, 60);
  r.near("blend: hermite with consistent velocity equals the lerp", blendCar(ha, hb, 0.5, 0, out(), 2).p[0], 1, 1e-9);
  const hp: number[] = [0, 0, 0];
  hermite3([0, 0, 0], [0, 0, 0], [1, 0, 0], [0, 0, 0], 1, 0.5, hp);
  r.near("hermite3: rest-to-rest midpoint", hp[0]!, 0.5);
  r.near(
    "hermite3: t=0 and t=1 hit the samples",
    (hermite3([1, 2, 3], [9, 9, 9], [4, 5, 6], [9, 9, 9], 1, 0, hp), hp[0]! + hp[1]! + hp[2]!) +
      (hermite3([1, 2, 3], [9, 9, 9], [4, 5, 6], [9, 9, 9], 1, 1, hp), hp[0]! + hp[1]! + hp[2]!),
    6 + 15,
  );
  // velocities that disagree with the motion would bulge: falls back to the straight lerp
  hermite3([0, 0, 0], [500, 0, 0], [1, 0, 0], [500, 0, 0], 1, 0.5, hp);
  r.near("hermite3: a bulging curve falls back to the lerp", hp[0]!, 0.5);
  const bulge = blendCar(car(0, 6000), car(1, 6000), 0.5, 0, out(), 2);
  r.near("blend: velocity that contradicts the motion is ignored", bulge.p[0], 0.5);
  // a respawn (wrecked in a, not in b) is a teleport even under TELEPORT_DISTANCE: one side, never a slide between them
  const wreck = car(0, 0, { f: CAR_FLAG_WRECKED });
  const back = car(9, 0, { f: 0 });
  r.eq(
    "blend: a respawn 9 m away shows the wreck, then the respawn spot",
    [blendCar(wreck, back, 0.4, 0, out(), 2).p[0], blendCar(wreck, back, 0.6, 0, out(), 2).p[0]],
    [0, 9],
  );
  r.near(
    "blend: a wreck that moves (still wrecked) still blends",
    blendCar(wreck, car(4, 0, { f: CAR_FLAG_WRECKED }), 0.5, 0, out()).p[0],
    2,
  );

  // slerp
  const yaw = (deg: number): [number, number, number, number] => [
    0,
    Math.sin((deg * Math.PI) / 360),
    0,
    Math.cos((deg * Math.PI) / 360),
  ];
  const qa = car(0, 0, { q: yaw(0) });
  const qb = car(0, 0, { q: yaw(90) });
  const qm = blendCar(qa, qb, 0.5, 0, out()).q;
  r.near("slerp: halfway is 45 degrees", Math.abs(qm[1]) / Math.hypot(...qm), Math.sin(Math.PI / 8), 1e-6);
  r.near("slerp: result is normalized", Math.hypot(...qm), 1, 1e-9);
  const qn = blendCar(
    qa,
    car(0, 0, { q: yaw(90).map((x) => -x) as [number, number, number, number] }),
    0.5,
    0,
    out(),
  ).q;
  r.near("slerp: takes the short way round for a negated quaternion", Math.abs(qn[1]), Math.sin(Math.PI / 8), 1e-6);
  const qi = blendCar(qa, car(0, 0, { q: yaw(0.01) }), 0.5, 0, out()).q;
  r.near("slerp: nearly identical quaternions (lerp branch) stay normalized", Math.hypot(...qi), 1, 1e-9);

  // teleport / respawn discontinuity: no blending across the jump
  const far = TELEPORT_DISTANCE + 8;
  const t0 = car(0, 0, { hp: 100, f: 0 });
  const t1 = car(far, 0, { hp: 0, f: 8, q: yaw(90) });
  const early = blendCar(t0, t1, 0.4, 0, out());
  const late = blendCar(t0, t1, 0.6, 0, out());
  r.eq("teleport: before the midpoint the car stays at a", [early.p[0], early.hp, early.f], [0, 100, 0]);
  r.eq("teleport: after the midpoint the car is at b (never in between)", [late.p[0], late.hp, late.f], [far, 0, 8]);
  r.ok("teleport: orientation also snaps", late.q[1] === t1.q[1] && early.q[1] === t0.q[1]);
  r.ok(
    "teleport: no sample is ever between the two poses",
    [0, 0.1, 0.25, 0.49, 0.5, 0.51, 0.75, 0.9, 1].every((t) => {
      const x = blendCar(t0, t1, t, 0, out(), 4).p[0];
      return x === 0 || x === far;
    }),
  );
  const justUnder = blendCar(car(0), car(TELEPORT_DISTANCE - 0.5), 0.5, 0, out());
  r.near("teleport: just under the threshold still blends", justUnder.p[0], (TELEPORT_DISTANCE - 0.5) / 2);
  r.ok(
    "teleport: distance is 3-D (a vertical jump counts)",
    (() => {
      const up = car(0);
      const hi = car(0);
      hi.p = [0, TELEPORT_DISTANCE + 1, 0];
      return blendCar(up, hi, 0.9, 0, out()).p[1] === hi.p[1];
    })(),
  );
  r.ok(
    "teleport: result does not alias the source arrays",
    (() => {
      const o = blendCar(t0, t1, 0.9, 0, out());
      o.p[0] = 999;
      return t1.p[0] === far;
    })(),
  );

  // extrapolation / hold when the snapshots run out
  const ex = car(5, 60);
  r.near(
    "extrapolate: moves along v for the extrapolated ticks",
    blendCar(ex, null, 0, 3, out()).p[0],
    5 + 60 * (3 / TICK_RATE),
  );
  r.near("extrapolate: 0 ticks holds the pose", blendCar(ex, null, 0, 0, out()).p[0], 5);
  const held = bracketSnapshots([snap(100, [ex])], 100 + 1000)!;
  r.near(
    "hold: far past the newest snapshot the car stops at the cap, not 1000 ticks of travel",
    blendCar(held.a.cars[0]!, null, held.t, held.extrap, out()).p[0],
    5 + 60 * (MAX_EXTRAPOLATE_TICKS / TICK_RATE),
  );
  r.eq(
    "extrapolate: orientation and flags held",
    [
      blendCar(car(0, 1, { f: 3, q: yaw(30) }), null, 0, 2, out()).f,
      blendCar(car(0, 1, { q: yaw(30) }), null, 0, 2, out()).q[1],
    ],
    [3, yaw(30)[1]],
  );
  const reused = out();
  blendCar(ex, null, 0, 1, reused);
  blendCar(car(100), null, 0, 0, reused);
  r.near("blendCar writes into `out` (no state left over between calls)", reused.p[0], 100);

  // clock
  const c0 = snap(0, [], { phase: "racing", raceTime: 10, countdown: 0 });
  const c1 = snap(60, [], { phase: "racing", raceTime: 11, countdown: 0 });
  r.near("clock: raceTime lerps within a phase", blendClock({ a: c0, b: c1, t: 0.5, extrap: 0 }).raceTime, 10.5);
  const cd0 = snap(0, [], { phase: "countdown", countdown: 3, raceTime: 0 });
  const cd1 = snap(60, [], { phase: "countdown", countdown: 2, raceTime: 0 });
  r.near("clock: countdown lerps", blendClock({ a: cd0, b: cd1, t: 0.25, extrap: 0 }).countdown, 2.75);
  const go = snap(60, [], { phase: "racing", countdown: 0, raceTime: 0 });
  r.eq(
    "clock: across a phase change the earlier snapshot's clock is used",
    blendClock({ a: cd1, b: go, t: 0.9, extrap: 0 }).phase,
    "countdown",
  );
  r.near(
    "clock: racing extrapolates raceTime",
    blendClock({ a: c1, b: null, t: 0, extrap: 6 }).raceTime,
    11 + 6 / TICK_RATE,
  );
  r.near(
    "clock: countdown extrapolation never goes negative",
    blendClock({ a: snap(0, [], { phase: "countdown", countdown: 0.01 }), b: null, t: 0, extrap: 6 }).countdown,
    0,
  );
  r.near(
    "clock: finished phase is held",
    blendClock({ a: snap(0, [], { phase: "finished", raceTime: 42 }), b: null, t: 0, extrap: 6 }).raceTime,
    42,
  );

  // projectiles
  const mq: [number, number, number, number] = [0, 0, 0, 1];
  const ms0: NetSnapshot = {
    ...snap(0, []),
    projectiles: [
      { id: 1, k: "missile", p: [0, 0, 0], q: mq },
      { id: 2, k: "missile", p: [5, 0, 0], q: mq },
    ],
  };
  const ms1: NetSnapshot = {
    ...snap(2, []),
    projectiles: [
      { id: 1, k: "missile", p: [10, 0, 0], q: mq },
      { id: 3, k: "missile", p: [9, 9, 9], q: mq },
    ],
  };
  const mm = blendProjectiles({ a: ms0, b: ms1, t: 0.5, extrap: 0 });
  r.eq(
    "projectiles: matched by id and lerped; a missile gone in b stays; a new one in b is not shown yet",
    mm.map((x) => [x.id, x.p[0]]),
    [
      [1, 5],
      [2, 5],
    ],
  );
  r.same(
    "projectiles: without b the list is a's",
    blendProjectiles({ a: ms0, b: null, t: 0, extrap: 0 }),
    ms0.projectiles,
  );
}
