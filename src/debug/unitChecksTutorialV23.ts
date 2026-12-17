// Unit suites: the v23 tutorial steps (docs/PLAN-v23-tether-shadow.md WP6): the new objectives' maths, the script's new
// chapter, the director's tether events and Rookie hold, the start chapter, the front button's words and glyphs, the
// returning-player card. Pure logic: no scene.
import { KEY_BINDINGS, PAD_BINDINGS, keyLabel, padLabel } from "../input/bindings";
import type { InputDevice, PadStyle } from "../input/InputDevice";
import { parseSettings } from "../app/Settings";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { NEW_ITEM_NAMES, newItemNames, newItemsDue, newItemsSince } from "../ui/menu/menuLogic";
import { actionPrompt } from "../ui/hud/itemPrompt";
import { ACTION_BIT, heldMask } from "../tutorial/gates";
import {
  TOW_SECONDS,
  newObjState,
  noteChainPair,
  noteRookieHit,
  noteTetherBroken,
  objectiveProgress,
  tickObjective,
} from "../tutorial/objectives";
import type { ObjSample } from "../tutorial/objectives";
import {
  CHAPTER_TITLES,
  TUTORIAL_STEPS,
  TUTORIAL_TUNING,
  TUTORIAL_VERSION,
  newItemSteps,
  tutorialStepsFor,
} from "../tutorial/script";
import type { ObjectiveRule, ObjectiveSpec, TutorialStep } from "../tutorial/script";
import { checkScript } from "../tutorial/scriptCheck";
import { TutorialDirector, firstStepOfChapter, newPlayerSample } from "../tutorial/TutorialDirector";
import type { TutorialHost } from "../tutorial/TutorialDirector";
import { cardFor, cardPromptList, objectiveText, stripPrompt } from "../tutorial/tutorialText";
import type { TextTouch } from "../tutorial/tutorialText";
import { NEUTRAL_INPUT } from "../types";
import type { InputState, ItemId } from "../types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = 1 / 60;
const inp = (o: Partial<InputState> = {}): InputState => ({ ...NEUTRAL_INPUT, ...o });
const JOY: TextTouch = { scheme: "joystick", pedalDrift: "brake" };
const SAMPLE: ObjSample = {
  speedKmh: 60,
  offRoad: false,
  drifting: false,
  boostBurnedS: 0,
  finished: false,
  rookieOily: false,
  heading: 0,
  towing: false,
  anchored: false,
  lockLost: false,
  way: 0,
  wayTotal: 0,
};
const rule = (spec: ObjectiveSpec, more: Partial<ObjectiveRule> = {}): ObjectiveRule => ({ spec, ...more });
const step = (id: string): TutorialStep => TUTORIAL_STEPS.find((s) => s.id === id)!;

function objectives(r: UnitRecorder): void {
  // chainPair: latched by the event
  let s = newObjState();
  const pair = rule({ type: "chainPair" }, { by: "pairOut" });
  r.eq("chainPair: pends", tickObjective(pair, s, SAMPLE, DT, false), "pending");
  noteChainPair(s);
  r.eq("chainPair: done after the pair event", tickObjective(pair, s, SAMPLE, DT, false), "done");
  s = newObjState();
  r.eq("chainPair: not tied by the zone fails", tickObjective(pair, s, SAMPLE, DT, true), "failed");

  // harpoonTow: TOW_SECONDS of towing
  s = newObjState();
  const tow = rule({ type: "harpoonTow" }, { by: "harpoonOut" });
  let res = "pending";
  for (let i = 0; i < Math.round((TOW_SECONDS * 0.5) / DT); i++)
    res = tickObjective(tow, s, { ...SAMPLE, towing: true }, DT, false);
  r.eq("harpoonTow: half the tow time pends", res, "pending");
  for (let i = 0; i < Math.round((TOW_SECONDS * 0.6) / DT); i++)
    res = tickObjective(tow, s, { ...SAMPLE, towing: true }, DT, false);
  r.eq("harpoonTow: the tow time is done", res, "done");
  s = newObjState();
  for (let i = 0; i < 30; i++) tickObjective(tow, s, { ...SAMPLE, towing: i % 2 === 0 }, DT, false); // flicker: half of 0.5 s
  r.ok("harpoonTow: only the ticks under tow count", objectiveProgress(tow.spec, s, 60).progress < 0.3);

  // tetherBroken: freed by slip or by outrunning the line; any other end only waits for the Rookie's next harpoon
  const brk = rule({ type: "tetherBroken", cause: "slip" }, { by: "breakOut" });
  for (const [cause, want] of [
    ["slip", "done"],
    ["tension", "done"],
    ["ttl", "pending"],
    ["manual", "pending"],
    ["wreck", "pending"],
  ] as const) {
    s = newObjState();
    noteTetherBroken(s, cause);
    r.eq(`tetherBroken: ${cause} is ${want}`, tickObjective(brk, s, SAMPLE, DT, false), want);
  }
  s = newObjState();
  r.eq("tetherBroken: still hooked at the zone fails", tickObjective(brk, s, SAMPLE, DT, true), "failed");

  // anchorSwing: heading turned while anchored, wrap-safe, not counted when free
  s = newObjState();
  const swing = rule({ type: "anchorSwing", degrees: 70 }, { by: "anchorOut" });
  let h = 3; // near +PI: crossing the wrap must not read as a 350 degree turn
  for (let i = 0; i < 20; i++) tickObjective(swing, s, { ...SAMPLE, heading: (h += 0.01) }, DT, false);
  r.ok("anchorSwing: heading change while free does not count", s.swingDeg === 0);
  res = "pending";
  for (let i = 0; i < 80; i++) {
    h += 0.02;
    const wrapped = h > Math.PI ? h - 2 * Math.PI : h;
    res = tickObjective(swing, s, { ...SAMPLE, anchored: true, heading: wrapped }, DT, false);
  }
  r.ok("anchorSwing: 1.6 rad is ~92 degrees, across the wrap", res === "done", `${s.swingDeg.toFixed(1)} deg`);
  s = newObjState();
  for (let i = 0; i < 100; i++)
    tickObjective(swing, s, { ...SAMPLE, anchored: i < 40 || i >= 60, heading: i * 0.005 }, DT, false);
  r.ok(
    "anchorSwing: a gap in the hook does not add the gap's turn",
    s.swingDeg > 0 && s.swingDeg < 29,
    s.swingDeg.toFixed(1),
  );
  s = newObjState();
  r.eq("anchorSwing: not turned by the zone fails", tickObjective(swing, s, SAMPLE, DT, true), "failed");

  // lockBroken: the lock lost latches, even when the missile is gone the next tick
  s = newObjState();
  const lock = rule({ type: "lockBroken" }, { timeoutS: 7 });
  r.eq("lockBroken: pends while locked", tickObjective(lock, s, SAMPLE, DT, false), "pending");
  r.eq("lockBroken: a lost lock is done", tickObjective(lock, s, { ...SAMPLE, lockLost: true }, DT, false), "done");
  s = newObjState();
  let t = "pending";
  for (let i = 0; i < Math.round(7.1 / DT); i++) t = tickObjective(lock, s, SAMPLE, DT, false);
  r.eq("lockBroken: no lock loss times out (passes anyway)", t, "timeout");

  // the strip's words show progress
  for (const id of ["chainPair", "harpoon", "breakFree", "anchor", "smoke"]) {
    const st = step(id);
    const text = objectiveText(st, { progress: 0, target: 1, done: false });
    r.ok(`objective strip ${id}: text`, text.length > 0 && text.length <= 60 && /\d/.test(text), text);
  }
}

function script(r: UnitRecorder): void {
  const ids = TUTORIAL_STEPS.map((s) => s.id);
  r.eq("v23 script: no problems", checkScript(TUTORIAL_STEPS), []);
  const chapterOf = (id: string): number => step(id).chapter;
  r.eq("v23 script: chain steps in chapter 3", [chapterOf("chainShot"), chapterOf("chainPair")], [3, 3]);
  r.eq(
    "v23 script: the front chapter is 4 (frontFire, harpoon, breakFree, anchor, ramPlate)",
    ids.filter((id) => chapterOf(id) === 4),
    ["frontFire", "harpoon", "breakFree", "anchor", "ramPlate"],
  );
  r.eq(
    "v23 script: smoke steps are in the rear chapter 5, after flares",
    [chapterOf("smoke"), chapterOf("smokeLookBack"), ids.indexOf("smoke") > ids.indexOf("flares")],
    [5, 5, true],
  );
  r.eq("v23 script: survival is chapter 6", chapterOf("damage"), 6);
  r.ok(
    "v23 script: chapters never go back",
    TUTORIAL_STEPS.every((s, i) => i === 0 || s.chapter >= TUTORIAL_STEPS[i - 1]!.chapter),
  );
  r.ok(
    "v23 script: every chapter has a title",
    [1, 2, 3, 4, 5, 6].every((c) => (CHAPTER_TITLES as Record<number, string>)[c]),
  );
  r.eq(
    "v23 script: the harpoon and anchor cards are Continue cards (v24 aim steps: the Front button is not a gate)",
    [step("harpoon").gate, step("anchor").gate, step("harpoon").aim, step("anchor").aim],
    [{ kind: "confirm" }, { kind: "confirm" }, true, true],
  );
  r.eq(
    "v23 script: frontFire is a confirm card spotlighting the front slot",
    [step("frontFire").gate?.kind, step("frontFire").spot],
    ["confirm", "front"],
  );
  r.ok(
    "v23 script: breakFree has the Rookie harpoon and hold",
    step("breakFree").rookieFire === "grapple" && step("breakFree").rookieHoldFront === true,
  );
  r.ok(
    "v23 script: smoke waits for the missile warning and the Rookie's missile",
    step("smoke").freezeOn === "missileWarning" && step("smoke").rookieFire === "missile",
  );
  r.ok("v23 script: the Ram plate card needs no button (confirm)", step("ramPlate").gate?.kind === "confirm");
  const bad: TutorialStep[] = [{ id: "x", chapter: 1, kind: "hint", at: null, rookieHoldFront: true }];
  r.ok(
    "v23 script: a hold without a Rookie fire is reported",
    checkScript(bad).some((p) => p.includes("rookieHoldFront")),
  );
  const run = tutorialStepsFor("newItems", 1).map((s) => s.id);
  r.eq("v23 script: the New items run", run, [
    "chainShot",
    "chainPair",
    "skyhammer",
    "skyDefence",
    "frontFire",
    "harpoon",
    "breakFree",
    "anchor",
    "ramPlate",
    "rookie",
    "smoke",
    "smokeLookBack",
    "crossing",
    "puddle",
    "jump",
    "rockfall",
    "playground",
    "finish",
  ]);
  r.eq(
    "v23 script: the New items run keeps the script's order",
    run,
    ids.filter((id) => run.includes(id)),
  );
  r.eq("v23 script: no run means the whole script", tutorialStepsFor(undefined).length, TUTORIAL_STEPS.length);
  r.eq(
    "v23 script: firstStepOfChapter(4) is the front chapter",
    firstStepOfChapter(TUTORIAL_STEPS, 4),
    ids.indexOf("frontFire"),
  );
  r.eq(
    "v23 script: firstStepOfChapter(1) is 0, past the end is the length",
    [firstStepOfChapter(TUTORIAL_STEPS, 1), firstStepOfChapter(TUTORIAL_STEPS, 99)],
    [0, TUTORIAL_STEPS.length],
  );
  r.ok("v23 script: the Front press is a gate action", (heldMask(inp({ useFront: true })) & ACTION_BIT.front) !== 0);
}

// ------------------------------------------------------------------ the director

function world(steps: readonly TutorialStep[], startChapter = 1) {
  const p = newPlayerSample();
  const log: string[] = [];
  const mounted = new Set<ItemId>();
  const host: TutorialHost = {
    trackLength: 3000,
    racerCount: 2,
    sample: (o) => Object.assign(o, p, { rookie: p.rookie }),
    giveItem: (id) => {
      mounted.add(id);
      log.push(`give:${id}`);
    },
    itemCharges: (id) => (mounted.has(id) ? 3 : 0),
    resetTargets: () => undefined,
    restorePlayer: () => undefined,
    capPlayerSpeed: () => undefined,
    strikeShield: () => log.push("strike"),
    clearRookieShots: () => undefined,
    teleportPlayer: (d) => {
      p.s = d;
    },
    setPlayerCondition: () => undefined,
    pointAt: (d, out) => {
      out.x = 0;
      out.z = d;
    },
    rookieTeleport: (d) => {
      p.rookie.x = p.x;
      p.rookie.z = p.z - TUTORIAL_TUNING.rookieGapM; // the Rookie stands the follow gap behind the player
      log.push(`rookieTp:${Math.round(d)}`);
    },
    rookieRestore: () => undefined,
    rookiePark: () => log.push("rookiePark"),
    fixStrayDummies: (dt) => log.push(`stray:${dt > 0}`),
    rookieFire: (id) => log.push(`rookieFire:${id}`),
  };
  const zones = new Map<never, number>();
  const ids = [...new Set(steps.map((s) => s.at).filter((a): a is NonNullable<typeof a> => a !== null))];
  ids.forEach((id, i) => zones.set(id as never, 100 + i * 100));
  const dir = new TutorialDirector(host, zones as never, steps, startChapter);
  return { p, log, dir };
}

function run(w: ReturnType<typeof world>, seconds: number, input: InputState = inp()): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    if (w.dir.currentPhase === "frozen") w.dir.frozenInput(input, DT);
    else w.dir.step(DT, input);
    const ph = w.dir.currentPhase;
    if (ph === "easingOut") w.dir.arrive();
    else if (ph === "easingIn") w.dir.settle();
  }
}

function director(r: UnitRecorder): void {
  // the break-free step: the Rookie fires and keeps the Front button down until the objective ends
  const brk: TutorialStep[] = [
    {
      id: "free",
      chapter: 4,
      kind: "freeze",
      at: "breakIn",
      gate: { kind: "confirm" },
      setup: { rookie: "follow" },
      rookieFire: "grapple",
      rookieHoldFront: true,
      objective: { spec: { type: "tetherBroken", cause: "slip" }, by: "breakOut", timeoutS: 20 },
    },
    { id: "after", chapter: 4, kind: "hint", at: "breakOut" },
  ];
  const w = world(brk);
  w.p.s = 150; // past breakIn (100), before breakOut (200)
  w.p.speedKmh = 80;
  run(w, DT * 3);
  r.eq("v23 director: the card freezes at the zone", w.dir.currentPhase, "frozen");
  run(w, 0.6);
  w.dir.confirm();
  run(w, DT * 4);
  r.ok("v23 director: the Rookie fires its grapple at the resume", w.log.includes("rookieFire:grapple"), w.log.join());
  run(w, DT * 5);
  r.ok("v23 director: the Rookie holds Front while the objective runs", w.dir.rookieInput.useFront === true);
  r.eq("v23 director: a harpoon of the Rookie on the player: the objective runs", w.dir.view.objective?.target, 1);
  w.dir.onTether({ type: "break", kind: "harpoon", owner: 1, cause: "slip", carA: 1, carB: 0 });
  run(w, DT * 3);
  r.ok("v23 director: a slip break completes the step", w.dir.view.completed.includes("free"));
  r.ok("v23 director: the Front button is released after it", w.dir.rookieInput.useFront === false);
  // events of other tethers do not count
  const w2 = world(brk);
  w2.p.s = 150;
  run(w2, DT * 3);
  run(w2, 0.6);
  w2.dir.confirm();
  run(w2, DT * 6);
  w2.dir.onTether({ type: "break", kind: "harpoon", owner: 0, cause: "slip", carA: 0, carB: 3 }); // the player's own harpoon
  w2.dir.onTether({ type: "break", kind: "chain", owner: 0, cause: "slip", carA: 2, carB: 3 });
  run(w2, DT * 3);
  r.ok(
    "v23 director: the player's own tethers do not break the Rookie's hook",
    !w2.dir.view.completed.includes("free"),
  );

  // the chain pair: the player's chain tether
  const pair: TutorialStep[] = [
    {
      id: "pair",
      chapter: 3,
      kind: "freeze",
      at: "pairAim",
      gate: { kind: "press", any: ["primary"] },
      give: "chainshot",
      objective: { spec: { type: "chainPair" }, by: "pairOut" },
    },
    { id: "end", chapter: 3, kind: "hint", at: "pairOut" },
  ];
  const q = world(pair);
  q.p.s = 120;
  run(q, DT * 3);
  run(q, 0.6, inp());
  run(q, DT * 3, inp({ useItem: true }));
  q.dir.onTether({ type: "attach", kind: "chain", owner: 1, cause: null, carA: 2, carB: 3 }); // a bot's chain: not the player's
  run(q, DT * 2);
  r.ok("v23 director: another car's chain pair does not count", !q.dir.view.completed.includes("pair"));
  q.dir.onTether({ type: "attach", kind: "chain", owner: 0, cause: null, carA: 2, carB: 3 });
  run(q, DT * 2);
  r.ok("v23 director: the player's chain pair completes the step", q.dir.view.completed.includes("pair"));
  r.ok("v23 director: the chain shot is handed out", q.log.includes("give:chainshot"));

  // start chapter: begins at the first step of the chapter, steps before never run
  const all: TutorialStep[] = [
    { id: "a", chapter: 1, kind: "hint", at: "bendsIn" },
    { id: "b", chapter: 4, kind: "hint", at: "frontIntro" },
    { id: "c", chapter: 5, kind: "hint", at: "rookieIntro" },
  ];
  const sc = world(all, 4);
  r.eq("v23 director: startChapter 4 begins at the first step of chapter 4", sc.dir.view.step?.id, "b");
  sc.p.s = 250;
  run(sc, DT * 3);
  r.eq("v23 director: ...which starts at its own zone", sc.dir.view.completed, ["b"]);
  const sd = world(all, 1);
  r.eq("v23 director: the default starts at the first step", sd.dir.view.step?.id, "a");
  const se = world(all, 9);
  r.ok("v23 director: a start chapter past the end finishes at once", se.dir.view.finished);
}

// ------------------------------------------------------------------ text, glyphs, settings, menu card

function words(r: UnitRecorder): void {
  const cases: [string, InputDevice, PadStyle, string][] = [
    ["kbm", "kbm", "xbox", keyLabel(KEY_BINDINGS.front[0]!)],
    ["pad xbox", "pad", "xbox", padLabel(PAD_BINDINGS.front[0]!, "xbox")],
    ["pad playstation", "pad", "playstation", padLabel(PAD_BINDINGS.front[0]!, "playstation")],
  ];
  r.eq("front words: the keyboard key is F", keyLabel(KEY_BINDINGS.front[0]!), "F");
  r.eq("front words: LB on Xbox, L1 on PlayStation", [cases[1]![3], cases[2]![3]], ["LB", "L1"]);
  for (const [name, device, style, label] of cases) {
    const frontFire = cardFor(step("frontFire"), device, style, JOY);
    r.ok(`frontFire / ${name}: the card names ${label}`, frontFire.body.includes(label), frontFire.body);
    r.eq(`frontFire / ${name}: spotlights the HUD front slot`, frontFire.spot, "front");
    const harpoon = cardFor(step("harpoon"), device, style, JOY);
    // v24: aim steps' cards are Continue only; the Front button glyph is in the objective strip
    r.ok(`harpoon / ${name}: the card is Continue only`, harpoon.confirm);
    const strip = (id: string): { label: string; hold: boolean }[] =>
      (stripPrompt(step(id), device, style, JOY, false) ?? []).flatMap((p) =>
        "prompt" in p ? [{ label: p.prompt.label, hold: p.prompt.hold }] : [],
      );
    r.eq(`harpoon / ${name}: the strip glyph is ${label}`, strip("harpoon"), [{ label, hold: false }]);
    r.eq(`anchor / ${name}: a HOLD glyph in the strip`, strip("anchor"), [{ label, hold: true }]);
    r.ok(
      `smoke / ${name}: the Secondary glyph`,
      cardPromptList(cardFor(step("smoke"), device, style, JOY)).length === 1,
    );
    const p = actionPrompt("front", device, style, false, false);
    r.ok(
      `front prompt / ${name}: ${label}`,
      p.label === label && (device === "kbm" ? p.kind === "key" : p.kind === "pad"),
    );
  }
  const touch = cardFor(step("harpoon"), "touch", "xbox", JOY);
  r.eq("harpoon / touch: spotlights the FRONT button", touch.touchControls, ["front"]);
  const frontTouch = cardFor(step("frontFire"), "touch", "xbox", JOY);
  r.ok(
    "frontFire / touch: the FRONT button, tap to continue",
    frontTouch.touchControls[0] === "front" && frontTouch.confirm && frontTouch.body.includes("FRONT"),
  );
  r.eq("anchor / touch: spotlights FRONT", cardFor(step("anchor"), "touch", "xbox", JOY).touchControls, ["front"]);
  r.eq("smoke / touch: spotlights REAR", cardFor(step("smoke"), "touch", "xbox", JOY).touchControls, ["rear"]);
  r.ok(
    "ramPlate: the card says it needs no button",
    /no button/i.test(cardFor(step("ramPlate"), "kbm", "xbox", JOY).body),
  );
}

function returning(r: UnitRecorder): void {
  r.ok("version: the current tutorial version is 4 (v31: world hazards)", TUTORIAL_VERSION === 4);
  r.ok("new items card: a player who did the tutorial at v1 sees it", newItemsDue(true, 1));
  r.ok("new items card: ...not once the version is seen", !newItemsDue(true, TUTORIAL_VERSION));
  r.ok("new items card: a new player never sees it (they get the whole tutorial)", !newItemsDue(false, 0));
  r.ok("new items card: ...even with a stale seen version", !newItemsDue(false, 1));
  r.ok("new items card: a later version shows it again", newItemsDue(true, 2, 3));
  const parse = (o: object): ReturnType<typeof parseSettings> =>
    parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, ...o }));
  r.eq("settings: the default seen version is 0", DEFAULT_SETTINGS.tutorialSeenVersion, 0);
  r.eq("settings: a saved version is kept", parse({ tutorialSeenVersion: 2 }).tutorialSeenVersion, 2);
  const old = { ...DEFAULT_SETTINGS, tutorialDone: true } as Record<string, unknown>;
  delete old.tutorialSeenVersion;
  r.eq(
    "settings: a pre-version save with the tutorial done reads as version 1",
    parseSettings(JSON.stringify(old)).tutorialSeenVersion,
    1,
  );
  const fresh = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  delete fresh.tutorialSeenVersion;
  r.eq(
    "settings: a pre-version save without the tutorial reads as 0",
    parseSettings(JSON.stringify(fresh)).tutorialSeenVersion,
    0,
  );
  for (const bad of [-1, 1.5, "2", null, 1e9, NaN])
    r.eq(
      `settings: garbage ${String(bad)} falls back`,
      parse({ tutorialSeenVersion: bad, tutorialDone: true }).tutorialSeenVersion,
      1,
    );
  r.ok("tutorial tuning: the Rookie gap is unchanged", TUTORIAL_TUNING.rookieGapM === 30);
}

// ------------------------------------------------------------------ v26: the Skyhammer steps (docs/PLAN-v26-skyhammer.md WP5)

function skyhammer(r: UnitRecorder): void {
  const ids = TUTORIAL_STEPS.map((s) => s.id);
  const sky = step("skyhammer");
  const def = step("skyDefence");
  r.eq(
    "v26 script: the Skyhammer follows the chain pair, the defender card follows it",
    [ids[ids.indexOf("chainPair") + 1], ids[ids.indexOf("chainPair") + 2]],
    ["skyhammer", "skyDefence"],
  );
  r.ok(
    "v26 script: both are roof-chapter steps of the New items run",
    sky.chapter === 3 && def.chapter === 3 && sky.since === 3 && def.since === 3,
  );
  r.ok(
    "v26 script: the Skyhammer is fired with Primary (a press gate), not an aim step",
    sky.gate?.kind === "press" && !sky.aim,
  );
  r.ok(
    "v26 script: it is handed the item and hits the Rookie",
    sky.give === "skyhammer" && sky.objective?.spec.type === "rookieHit",
  );
  r.ok(
    "v26 script: the Rookie is left where it stands (far away: it is hit whatever the distance)",
    sky.setup === undefined,
  );
  r.ok(
    "v26 script: the defender card is info only (confirm, no objective, no item)",
    def.gate?.kind === "confirm" && !def.objective && !def.give,
  );
  r.eq("v26 script: every item is taught (the WP1 exemption is gone)", checkScript(TUTORIAL_STEPS), []);
  const without = TUTORIAL_STEPS.filter((s) => s.give !== "skyhammer");
  r.ok(
    "v26 script: a script without the Skyhammer is reported",
    checkScript(without).some((p) => p.includes("skyhammer")),
  );

  // the objective: the Rookie's hit latches it
  const spec = sky.objective!.spec;
  const s = newObjState();
  r.eq("v26 objective: pends", tickObjective(sky.objective!, s, SAMPLE, DT, false), "pending");
  r.eq("v26 objective: progress 0", objectiveProgress(spec, s, 0).progress, 0);
  noteRookieHit(s, "skyhammer");
  r.eq(
    "v26 objective: a Skyhammer hit on the Rookie completes it",
    tickObjective(sky.objective!, s, SAMPLE, DT, false),
    "done",
  );
  const o = newObjState();
  noteRookieHit(o, "oil");
  r.eq("v26 objective: an oil hit does not", tickObjective(sky.objective!, o, SAMPLE, DT, false), "pending");

  // the director: only the player's Skyhammer damage on the Rookie (car 1) counts
  const w = world([sky, { id: "end", chapter: 3, kind: "hint", at: "pairOut" }]);
  w.p.s = 150;
  run(w, DT * 3);
  run(w, 0.6);
  run(w, DT * 3, inp({ useItem: true }));
  w.dir.onDamage(1, 1, "skyhammer", 30, 0); // the Rookie's own
  w.dir.onDamage(1, 0, "missile", 30, 0); // another item
  w.dir.onDamage(1, 0, "skyhammer", 0, 0); // no damage
  w.dir.onDamage(3, 0, "skyhammer", 30, 0); // a dummy
  run(w, DT * 3);
  r.ok("v26 director: other damage does not complete the step", !w.dir.view.completed.includes("skyhammer"));
  w.dir.onDamage(1, 0, "skyhammer", 30, 0);
  run(w, DT * 3);
  r.ok("v26 director: the player's Skyhammer on the Rookie completes it", w.dir.view.completed.includes("skyhammer"));

  // words: every device, within the card limit
  const devices: [InputDevice, PadStyle][] = [
    ["kbm", "xbox"],
    ["pad", "xbox"],
    ["pad", "playstation"],
    ["touch", "xbox"],
  ];
  for (const [d, ps] of devices) {
    const c = cardFor(sky, d, ps, JOY);
    r.ok(
      `v26 words: Skyhammer card / ${d} ${ps}`,
      c.body.length > 0 && c.body.length <= 140 && c.title === "SKYHAMMER",
      String(c.body.length),
    );
    const k = cardFor(def, d, ps, JOY);
    r.ok(
      `v26 words: defender card / ${d} ${ps}`,
      k.body.length > 0 && k.body.length <= 140 && k.confirm && /INCOMING/.test(k.body),
      String(k.body.length),
    );
  }
  r.eq("v26 words: the Skyhammer spotlights ROOF on touch", cardFor(sky, "touch", "xbox", JOY).touchControls, ["roof"]);
  r.ok(
    "v26 words: the objective strip names it",
    /Skyhammer/.test(objectiveText(sky, { progress: 0, target: 1, done: false })),
  );
  r.ok(
    "v26 words: the tutorial version is 4 and the run keeps the Skyhammer",
    TUTORIAL_VERSION === 4 && tutorialStepsFor("newItems", 1).some((x) => x.id === "skyhammer"),
  );
}

function newItemsSubsets(r: UnitRecorder): void {
  const ids = (seen: number): string[] => newItemSteps(seen).map((x) => x.id);
  const all = TUTORIAL_STEPS.map((x) => x.id);
  const v23 = TUTORIAL_STEPS.filter((x) => x.since === 2).map((x) => x.id);
  const framing = TUTORIAL_STEPS.filter((x) => x.runFrame).map((x) => x.id);
  r.ok(
    "new items: the version is raised only with steps carrying it",
    TUTORIAL_STEPS.some((x) => x.since === TUTORIAL_VERSION),
  );
  r.ok(
    "new items: every `since` is a version from 2 to the current one",
    TUTORIAL_STEPS.every(
      (x) => x.since === undefined || (Number.isInteger(x.since) && x.since >= 2 && x.since <= TUTORIAL_VERSION),
    ),
  );
  r.ok(
    "new items: a step is either new (`since`) or framing, never both",
    TUTORIAL_STEPS.every((x) => !(x.since !== undefined && x.runFrame)),
  );
  const hazards = TUTORIAL_STEPS.filter((x) => x.since === 4).map((x) => x.id);
  r.eq("new items: seen 3 = the four world-hazard steps and the framing", ids(3), [...hazards, ...framing]);
  r.eq("new items: the world-hazard steps are a crossing, a puddle, a jump and a rockfall", hazards, [
    "crossing",
    "puddle",
    "jump",
    "rockfall",
  ]);
  r.eq("new items: seen 4 = nothing", ids(4), []);
  r.eq("new items: seen above the current = nothing", ids(9), []);
  r.eq("new items: seen 2 = the two Skyhammer steps, the world hazards and the framing", ids(2), [
    "skyhammer",
    "skyDefence",
    ...hazards,
    ...framing,
  ]);
  const s1 = ids(1);
  r.ok(
    "new items: seen 1 = the v23 steps, the Skyhammer steps and the framing, in script order",
    v23.every((id) => s1.includes(id)) &&
      s1.includes("skyhammer") &&
      framing.every((id) => s1.includes(id)) &&
      s1.join() === all.filter((id) => s1.includes(id)).join(),
    s1.join(","),
  );
  r.eq("new items: seen 0 behaves like seen 1", ids(0), ids(1));
  r.eq(
    "new items: tutorialStepsFor passes the seen version on",
    tutorialStepsFor("newItems", 2).map((x) => x.id),
    ids(2),
  );
  r.eq("new items: the whole tutorial ignores it", tutorialStepsFor(undefined, 2).length, TUTORIAL_STEPS.length);
  for (const seen of [0, 1, 2, 3]) {
    r.eq(`new items: seen ${seen}: scriptCheck passes on the subset`, checkScript(newItemSteps(seen), false), []);
  }
  r.ok(
    "new items: the Skyhammer run needs no earlier step's state (no setup, a zone, a checkpoint)",
    newItemSteps(2).every((x) => x.setup === undefined || x.id === framing[0]) && newItemSteps(2)[0]!.at !== null,
  );
  r.ok(
    "new items: the card text names every version's items",
    Object.keys(NEW_ITEM_NAMES).map(Number).sort().join() ===
      Array.from({ length: TUTORIAL_VERSION - 1 }, (_, i) => i + 2).join(),
  );
  r.eq("new items: card names at seen 3", newItemNames(3), "World hazards");
  r.eq("new items: card names at seen 2", newItemNames(2), "Skyhammer and World hazards");
  r.eq("new items: card names at seen 1", newItemNames(1), "Grapple, Chain shot, Smoke, Skyhammer and World hazards");
  r.eq("new items: card names at seen 0 = seen 1", newItemNames(0), newItemNames(1));
  r.eq("new items: card names when up to date", newItemNames(4), "");
  r.eq("new items: Settings replays from the seen version", newItemsSince(2), 2);
  r.eq("new items: Settings replays everything when up to date", newItemsSince(4), 1);
  r.ok("new items: no card at the current version", !newItemsDue(true, TUTORIAL_VERSION));
}

export function tutorialV23Suites(): UnitSuite[] {
  return [
    { name: "unit: tutorial v23 objectives", run: objectives },
    { name: "unit: tutorial v23 script", run: script },
    { name: "unit: tutorial v23 director", run: director },
    { name: "unit: tutorial v23 words and glyphs", run: words },
    { name: "unit: tutorial v23 returning players", run: returning },
    { name: "unit: tutorial v26 skyhammer", run: skyhammer },
    { name: "unit: tutorial new items subsets", run: newItemsSubsets },
  ];
}
