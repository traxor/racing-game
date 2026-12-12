// Unit suites: tutorial card text and prompts per device (WP3). Pure logic.
import { KEY_BINDINGS, PAD_BINDINGS, keyLabel, padLabel } from "../input/bindings";
import type { Action } from "../input/bindings";
import type { InputDevice, PadStyle } from "../input/InputDevice";
import { TUTORIAL_STEPS } from "../tutorial/script";
import type { ObjectiveSpec } from "../tutorial/script";
import {
  cardFor,
  cardPromptList,
  hintText,
  noticeText,
  objectiveText,
  stripPrompt,
  touchControlFor,
} from "../tutorial/tutorialText";
import type { StripPart } from "../tutorial/tutorialText";
import { slotView } from "../ui/hud/slotView";
import type { SlotViewCtx } from "../ui/hud/slotView";
import type { TextTouch } from "../tutorial/tutorialText";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

interface Ctx {
  name: string;
  device: InputDevice;
  style: PadStyle;
  touch: TextTouch;
}

const JOY: TextTouch = { scheme: "joystick", pedalDrift: "brake" };
const CONTEXTS: Ctx[] = [
  { name: "kbm", device: "kbm", style: "xbox", touch: JOY },
  { name: "pad xbox", device: "pad", style: "xbox", touch: JOY },
  { name: "pad playstation", device: "pad", style: "playstation", touch: JOY },
  { name: "pad generic", device: "pad", style: "generic", touch: JOY },
  { name: "touch joystick", device: "touch", style: "xbox", touch: JOY },
  { name: "touch pedals brake", device: "touch", style: "xbox", touch: { scheme: "pedals", pedalDrift: "brake" } },
  { name: "touch pedals button", device: "touch", style: "xbox", touch: { scheme: "pedals", pedalDrift: "button" } },
];

function expectedLabel(a: Action, c: Ctx): string {
  return c.device === "kbm" ? keyLabel(KEY_BINDINGS[a][0]!) : padLabel(PAD_BINDINGS[a][0]!, c.style);
}

function cards(r: UnitRecorder): void {
  for (const c of CONTEXTS) {
    for (const step of TUTORIAL_STEPS) {
      const tag = `${step.id} / ${c.name}`;
      const card = cardFor(step, c.device, c.style, c.touch);
      r.ok(
        `${tag}: title`,
        card.title.length > 0 && card.title === card.title.toUpperCase() && card.title.split(/\s+/).length <= 3,
      );
      r.ok(`${tag}: body`, card.body.length > 0 && card.body.length <= 140, String(card.body.length), "1..140");
      for (const p of cardPromptList(card)) r.ok(`${tag}: prompt label ${p.label}`, p.label.length > 0);
      if (step.kind !== "freeze" || !step.gate) continue;
      const gate = step.gate;
      if (gate.kind === "confirm") {
        const labels = cardPromptList(card).map((p) => p.label);
        if (c.device === "touch")
          r.ok(`${tag}: tap to continue`, card.lead.toLowerCase().includes("tap") && card.confirm);
        else {
          const want = c.device === "kbm" ? "ENTER" : expectedLabel("drift", c);
          r.ok(`${tag}: confirm shows ${want}`, labels.includes(want) && card.confirm, labels.join(","), want);
        }
        continue;
      }
      const actions = [...(gate.all ?? []), ...(gate.any ?? [])];
      if (c.device === "touch") {
        // Pedals auto-gas: the throttle card is tapped instead (no control to spotlight)
        const autoGas = c.touch.scheme === "pedals" && step.id === "throttle";
        const want = autoGas ? [] : [...new Set(actions.map((a) => touchControlFor(a, c.touch)))];
        r.eq(`${tag}: spotlights`, card.touchControls, want);
        if (autoGas) r.ok(`${tag}: tap to go`, card.confirm && card.lead === "Tap to go");
        r.ok(`${tag}: touch has no glyphs`, card.prompts.length === 0);
      } else {
        const labels = cardPromptList(card).map((p) => p.label);
        r.ok(`${tag}: has prompts`, labels.length > 0);
        for (const a of actions) {
          const want = expectedLabel(a, c);
          r.ok(`${tag}: ${a} -> ${want} from bindings`, labels.includes(want), labels.join(","), want);
        }
        r.ok(
          `${tag}: hold flag`,
          card.hold === (gate.hold === true) &&
            cardPromptList(card).some((p) => p.hold) === (card.hold || (gate.all?.length ?? 0) > 0),
        );
      }
    }
  }
}

function alternatives(r: UnitRecorder): void {
  const find = (id: string): (typeof TUTORIAL_STEPS)[number] => TUTORIAL_STEPS.find((s) => s.id === id)!;
  const kbm = (id: string): string[] => cardPromptList(cardFor(find(id), "kbm", "xbox", JOY)).map((p) => p.label);
  r.eq("throttle keys (arrow keys as arrow glyphs)", kbm("throttle"), ["W", "\u2191"]);
  r.eq("brake keys", kbm("brake"), ["S", "\u2193"]);
  r.eq("steer keys: a pair and its arrow pair", kbm("steer"), ["A", "D", "\u2190", "\u2192"]);
  r.eq("drift combo keeps one short set", kbm("drift"), ["SPACE", "A", "D"]);
  r.eq("primary key has no arrow alternative", kbm("seeker"), ["E"]);
  const pad = cardPromptList(cardFor(find("steer"), "pad", "xbox", JOY));
  r.eq(
    "steer on a pad is the one stick glyph",
    pad.map((p) => p.label),
    ["LEFT STICK"],
  );
  const ps = cardPromptList(cardFor(find("throttle"), "pad", "playstation", JOY));
  r.eq(
    "throttle on playstation is R2",
    ps.map((p) => p.label),
    ["R2"],
  );
  const drift = cardFor(find("drift"), "kbm", "xbox", JOY);
  r.ok(
    "drift combo has a plus joiner",
    drift.prompts.some((i) => "joiner" in i && i.joiner === "+"),
  );
  const gat = cardFor(find("gatling"), "kbm", "xbox", JOY);
  r.ok("gatling is a HOLD card", gat.hold && cardPromptList(gat).every((p) => p.hold));
  const touchSlots = cardFor(find("itemBoxes"), "touch", "xbox", JOY);
  r.eq("item boxes on touch spotlight the item buttons", touchSlots.touchControls, ["roof", "rear"]);
  r.eq("item boxes spot", cardFor(find("itemBoxes"), "kbm", "xbox", JOY).spot, "slots");
  // scheme-dependent touch text
  const pedalsThrottle = cardFor(find("throttle"), "touch", "xbox", { scheme: "pedals", pedalDrift: "brake" }).body;
  r.ok("pedals text: accelerates by itself", pedalsThrottle.includes("by itself"));
  const joyThrottle = cardFor(find("throttle"), "touch", "xbox", JOY).body;
  r.ok("joystick text: push the stick up", joyThrottle.includes("stick up"));
  r.ok(
    "pedals brake-drift text mentions BRAKE",
    cardFor(find("drift"), "touch", "xbox", { scheme: "pedals", pedalDrift: "brake" }).body.includes("BRAKE"),
  );
  r.ok(
    "pedals button-drift text mentions DRIFT",
    cardFor(find("drift"), "touch", "xbox", { scheme: "pedals", pedalDrift: "button" }).body.includes("DRIFT"),
  );
  r.eq(
    "pedals brake-drift spotlights the pedal",
    cardFor(find("drift"), "touch", "xbox", { scheme: "pedals", pedalDrift: "brake" }).touchControls,
    ["pedal", "stick"],
  );
}

function hints(r: UnitRecorder): void {
  for (const c of CONTEXTS) {
    for (const step of TUTORIAL_STEPS) {
      const text = hintText(step, c.device, c.style, c.touch);
      if (step.kind === "hint")
        r.ok(`hint ${step.id} / ${c.name}: text`, !!text && text.length > 0 && text.length <= 140);
      else r.ok(`non-hint ${step.id} / ${c.name}: no hint text`, text === null);
    }
  }
  const sb = TUTORIAL_STEPS.find((s) => s.id === "scoreboard")!;
  r.ok(
    "scoreboard hint names TAB and ESC on kbm",
    hintText(sb, "kbm", "xbox", JOY) === "Hold TAB for the scoreboard. ESC pauses.",
  );
  r.ok("scoreboard hint names VIEW on xbox", hintText(sb, "pad", "xbox", JOY)!.startsWith("Hold VIEW "));
  r.ok(
    "scoreboard hint names SHARE on playstation",
    hintText(sb, "pad", "playstation", JOY)!.startsWith("Hold SHARE "),
  );
  const rv = TUTORIAL_STEPS.find((s) => s.id === "reverse")!;
  r.eq("reverse hint on kbm uses the brake key", hintText(rv, "kbm", "xbox", JOY), "Stopped? Hold S to reverse.");
  r.eq("reverse hint on xbox uses LT", hintText(rv, "pad", "xbox", JOY), "Stopped? Hold LT to reverse.");
  r.eq("notice retry", noticeText({ kind: "retry" }), "Let's try that again");
  r.eq("notice pass anyway", noticeText({ kind: "passAnyway" }), "You'll get it in a race");
  r.ok("notice done is a tick", noticeText({ kind: "done" }).length > 0);
}

function objectives(r: UnitRecorder): void {
  let withObjective = 0;
  const seen = new Set<ObjectiveSpec["type"]>();
  for (const step of TUTORIAL_STEPS) {
    const spec = step.objective?.spec;
    if (!spec) continue;
    withObjective++;
    seen.add(spec.type);
    const target =
      "kmh" in spec
        ? spec.kmh
        : "seconds" in spec
          ? spec.seconds
          : "maxOffRoadS" in spec
            ? spec.maxOffRoadS
            : "count" in spec
              ? spec.count
              : 1;
    const mid = objectiveText(step, { progress: target / 2, target, done: false });
    const done = objectiveText(step, { progress: target, target, done: true });
    r.ok(`objective ${step.id}: text`, mid.length > 0 && done.length > 0 && mid.length <= 60, mid);
    const numeric = spec.type !== "repaired" && spec.type !== "finish";
    if (numeric) r.ok(`objective ${step.id}: shows progress`, /\d/.test(mid), mid);
  }
  r.ok("every step with an objective was checked", withObjective > 10, String(withObjective), "> 10");
  const find = (id: string) => TUTORIAL_STEPS.find((s) => s.id === id)!;
  r.eq(
    "speed progress",
    objectiveText(find("throttle"), { progress: 42.4, target: 60, done: false }),
    "Reach 60 km/h  42/60",
  );
  r.eq("hit progress", objectiveText(find("seeker"), { progress: 0, target: 1, done: false }), "Hit a target  0/1");
  r.eq(
    "drift progress",
    objectiveText(find("drift"), { progress: 0.8, target: 1.5, done: false }),
    "Drift 0.8 / 1.5 s",
  );
  r.eq(
    "progress is clamped to the target",
    objectiveText(find("throttle"), { progress: 99, target: 60, done: true }),
    "Reach 60 km/h  60/60",
  );
  // every objective type the script uses has a text (the switch is exhaustive; this guards the strip against empty text)
  r.ok("objective types seen", seen.size >= 8, String(seen.size), ">= 8");
}

const AIM_IDS = ["darts", "chainShot", "chainPair", "harpoon", "anchor", "lookBack"];

const stripLabels = (parts: StripPart[] | null): string[] =>
  (parts ?? []).flatMap((p) => ("prompt" in p ? [p.prompt.label] : []));
const stripText = (parts: StripPart[] | null): string =>
  (parts ?? []).map((p) => ("text" in p ? p.text : "prompt" in p ? `[${p.prompt.label}]` : p.joiner)).join(" ");

/** v24: Continue line on every freeze card, the drift exception, aim steps without a fire prompt. */
function continueFooters(r: UnitRecorder): void {
  for (const c of CONTEXTS) {
    for (const step of TUTORIAL_STEPS) {
      if (step.kind !== "freeze" || !step.gate) continue;
      const tag = `${step.id} / ${c.name}`;
      const card = cardFor(step, c.device, c.style, c.touch);
      if (card.confirm) {
        r.ok(`${tag}: confirm card has no second continue line`, card.footer === null);
        continue;
      }
      const drift = step.id === "drift";
      const f = card.footer;
      if (step.gate.kind === "press" && step.gate.only) {
        r.ok(`${tag}: a card without Continue has no footer`, f === null);
        continue;
      }
      if (c.device === "touch") {
        r.ok(`${tag}: footer taps`, !!f && f.lead === "Tap to continue");
      } else if (c.device === "kbm") {
        const labels = f ? f.items.flatMap((i) => ("prompt" in i ? [i.prompt.label] : [])) : [];
        r.eq(`${tag}: footer keys`, labels, drift ? ["ENTER"] : ["SPACE", "ENTER"]);
        r.ok(`${tag}: footer words`, f?.tail === "to continue");
      } else if (drift) r.ok(`${tag}: no pad continue line (Drift is the gate)`, f === null);
      else {
        const labels = f ? f.items.flatMap((i) => ("prompt" in i ? [i.prompt.label] : [])) : [];
        r.eq(`${tag}: footer is the Drift button`, labels, [expectedLabel("drift", c)]);
      }
    }
  }
  const ps = CONTEXTS.find((c) => c.name === "pad playstation")!;
  r.eq("playstation continue is Cross", expectedLabel("drift", ps), padLabel(PAD_BINDINGS.drift[0]!, "playstation"));
}

function aimSteps(r: UnitRecorder): void {
  for (const id of AIM_IDS) {
    const step = TUTORIAL_STEPS.find((s) => s.id === id)!;
    r.ok(`${id}: aim flag`, step.aim === true);
    r.ok(`${id}: strip prompt exists without a reminder`, stripPrompt(step, "kbm", "xbox", JOY, false) !== null);
    for (const c of CONTEXTS) {
      const tag = `${id} / ${c.name}`;
      const card = cardFor(step, c.device, c.style, c.touch);
      r.ok(`${tag}: card is Continue only`, card.confirm && card.footer === null);
      const fireLabels = [expectedLabel("primary", c), expectedLabel("front", c), expectedLabel("lookBack", c)];
      if (c.device !== "touch") {
        const labels = cardPromptList(card).map((p) => p.label);
        r.ok(
          `${tag}: card prompt has no fire button`,
          labels.every((l) => !fireLabels.includes(l)),
          labels.join(","),
        );
      }
      r.ok(`${tag}: card body names no fire tap`, !/tap (ROOF|FRONT)/i.test(card.body), card.body);
      const parts = stripPrompt(step, c.device, c.style, c.touch, false);
      const want = id === "harpoon" || id === "anchor" ? "front" : "primary";
      if (c.device === "touch")
        r.ok(`${tag}: strip names the button`, /ROOF|FRONT/.test(stripText(parts)), stripText(parts));
      else r.ok(`${tag}: strip has ${expectedLabel(want, c)}`, stripLabels(parts).includes(expectedLabel(want, c)));
    }
  }
  const kbm = (id: string): string =>
    stripText(
      stripPrompt(
        TUTORIAL_STEPS.find((s) => s.id === id)!,
        "kbm",
        "xbox",
        JOY,
        false,
      ),
    );
  r.eq("darts strip", kbm("darts"), "Aim at the car, then [E] fire");
  r.eq("harpoon strip", kbm("harpoon"), "Point at the car, then [F]");
  r.eq("chain pair strip", kbm("chainPair"), "Aim between the two cars, then [E]");
  r.ok(
    "look back strip has C then E",
    stripLabels(
      stripPrompt(
        TUTORIAL_STEPS.find((s) => s.id === "lookBack")!,
        "kbm",
        "xbox",
        JOY,
        false,
      ),
    ).join() === "C,E",
  );
  r.eq(
    "touch darts strip",
    stripText(
      stripPrompt(
        TUTORIAL_STEPS.find((s) => s.id === "darts")!,
        "touch",
        "xbox",
        JOY,
        false,
      ),
    ),
    "Aim at the car, then tap ROOF",
  );
}

function reminders(r: UnitRecorder): void {
  const seeker = TUTORIAL_STEPS.find((s) => s.id === "seeker")!;
  r.ok("no strip prompt without a reminder", stripPrompt(seeker, "kbm", "xbox", JOY, false) === null);
  r.eq("seeker reminder", stripText(stripPrompt(seeker, "kbm", "xbox", JOY, true)), "Press [E] to fire");
  r.eq("seeker reminder on touch", stripText(stripPrompt(seeker, "touch", "xbox", JOY, true)), "Tap ROOF to fire");
  const gat = TUTORIAL_STEPS.find((s) => s.id === "gatling")!;
  r.ok(
    "gatling reminder holds",
    stripPrompt(gat, "kbm", "xbox", JOY, true)!.some((p) => "prompt" in p && p.prompt.hold),
  );
  const oil = TUTORIAL_STEPS.find((s) => s.id === "oil")!;
  r.eq("oil reminder on touch", stripText(stripPrompt(oil, "touch", "xbox", JOY, true)), "Tap REAR to drop oil");
  for (const c of CONTEXTS)
    for (const step of TUTORIAL_STEPS)
      if (step.objective && step.gate?.kind === "press" && !step.aim)
        r.ok(
          `${step.id} / ${c.name}: reminder text`,
          stripPrompt(step, c.device, c.style, c.touch, true) !== null || step.id === "throttle",
        );
}

function words(r: UnitRecorder): void {
  const rg = TUTORIAL_STEPS.find((s) => s.id === "rearGuard")!;
  for (const c of CONTEXTS) {
    const body = cardFor(rg, c.device, c.style, c.touch).body;
    r.ok(
      `rearGuard / ${c.name}: Rookie missile wording`,
      body.includes("The Rookie fires a missile at you: watch the shield take it."),
    );
    r.ok(`rearGuard / ${c.name}: fits`, body.length <= 140, String(body.length), "<= 140");
  }
  r.eq("retry notice", noticeText({ kind: "retry" }), "Let's try that again");
  const ctx: SlotViewCtx = { device: "kbm", padStyle: "xbox", inactive: false, gunLocked: false, flashOn: false };
  const open = slotView("roof", null, ctx);
  r.ok("slot not locked by default", !open.padlock && open.prompt !== null);
  const locked = slotView("roof", { id: "missile", charges: 1 } as never, { ...ctx, mountLocked: true });
  r.ok("locked slot: padlock, dimmed, no prompt", locked.padlock && locked.dim && locked.prompt === null);
  r.ok("locked slot keeps its item", locked.itemId === "missile");
}

export function tutorialTextSuites(): UnitSuite[] {
  return [
    { name: "unit: tutorial text cards per device", run: cards },
    { name: "unit: tutorial text alternatives and touch schemes", run: alternatives },
    { name: "unit: tutorial text hints and notices", run: hints },
    { name: "unit: tutorial text objectives", run: objectives },
    { name: "unit: tutorial text continue footers", run: continueFooters },
    { name: "unit: tutorial text aim steps", run: aimSteps },
    { name: "unit: tutorial text reminders", run: reminders },
    { name: "unit: tutorial text words and padlock", run: words },
  ];
}
