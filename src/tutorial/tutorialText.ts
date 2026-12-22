// The tutorial's words (docs/PLAN-v16-tutorial.md): the card for each step per input device, the objective strip, hint
// toasts and notices. Pure and DOM-free. Keys and glyphs always come from input/bindings.ts through itemPrompt.ts, never
// from literals here; the bodies name controls only generically ("the stick", "ROOF") or use labels computed from the
// binding tables. Text lives in this one file so it can be localised later.
import { PAD_BINDINGS, UI_PAD_BINDINGS, keyLabel, padLabel } from "../input/bindings";
import { activeKeyMap, promptKey } from "../input/keymap";
import type { Action } from "../input/bindings";
import type { InputDevice, PadStyle } from "../input/InputDevice";
import { actionPrompt, keyPrompt } from "../ui/hud/itemPrompt";
import type { Prompt } from "../ui/hud/itemPrompt";
import { TOW_SECONDS } from "./objectives";
import type { GateSpec, HudSpot, ObjectiveSpec, TutorialStep } from "./script";
import type { TutorialNotice, TutorialObjectiveView } from "./types";

/** The touch settings the words depend on (a structural subset of TouchSettings). */
export interface TextTouch {
  scheme: "joystick" | "pedals";
  pedalDrift: "brake" | "button";
}

/** One element of a card's prompt row: a glyph (with the actions it stands for) or a joiner word ("+", "/", "or"). */
export type PromptItem = { prompt: Prompt; actions: readonly Action[] } | { joiner: string };

/** The small "to continue" line under a card's gate prompt (v24): Enter / Space / pad A / tap continue every freeze card. */
export interface CardFooter {
  /** Words before the glyphs ("Tap to continue" on touch carries all its words here). */
  lead: string;
  items: PromptItem[];
  /** Words after the glyphs ("to continue"). */
  tail: string;
}

/** One piece of the objective strip's button prompt: a glyph / joiner, or plain words. */
export type StripPart = PromptItem | { text: string };

export interface TutorialCard {
  title: string;
  /** At most ~140 characters: it must fit a phone card in two short lines. */
  body: string;
  /** Words before / after the prompt row: "Hold [RT] to accelerate". Touch cards of a confirm gate: lead "Tap to continue". */
  lead: string;
  tail: string;
  prompts: PromptItem[];
  /** The gate is a held action (Gatling, Boost): the prompts carry the HOLD tag. */
  hold: boolean;
  /** The gate is "confirm" (Enter / A / Cross / a tap on the card). */
  confirm: boolean;
  /** TouchControls element names to spotlight (touch only; empty on other devices). */
  touchControls: string[];
  /** v24: the continue line under the gate prompt; null on pure confirm cards (their prompt row IS the continue prompt)
   *  and on the drift card on a pad (Drift is its gate). */
  footer: CardFooter | null;
  /** HUD part to spotlight (Hud.screenRect). On touch the slots are spotlit through `touchControls` instead. */
  spot: HudSpot | null;
}

interface TextCtx {
  device: InputDevice;
  touch: boolean;
  joystick: boolean;
  pedals: boolean;
  /** Pedals scheme where drifting is brake-while-steering. */
  pedalBrakeDrift: boolean;
  /** The Front fire button's name on this device (keyboard key, pad button, "FRONT" on touch). */
  frontLabel: string;
}

function textCtx(device: InputDevice, touch: TextTouch, padStyle: PadStyle = "xbox"): TextCtx {
  const isTouch = device === "touch";
  const pedals = isTouch && touch.scheme === "pedals";
  return {
    device,
    touch: isTouch,
    joystick: isTouch && !pedals,
    pedals,
    pedalBrakeDrift: pedals && touch.pedalDrift === "brake",
    frontLabel: isTouch
      ? "FRONT"
      : device === "pad"
        ? padLabel(PAD_BINDINGS.front[0]!, padStyle)
        : keyLabel(promptKey("front")),
  };
}

// ------------------------------------------------------------------ touch control mapping

/** The TouchControls element a gate action is done with, per scheme ("stick" is the steering stick, "pedal" the BRAKE pedal). */
export function touchControlFor(action: Action, touch: TextTouch): string {
  switch (action) {
    case "throttle":
    case "steerLeft":
    case "steerRight":
      return "stick";
    case "brake":
      return touch.scheme === "pedals" ? "pedal" : "stick";
    case "drift":
      return touch.scheme === "pedals" && touch.pedalDrift === "brake" ? "pedal" : "drift";
    case "primary":
      return "roof";
    case "secondary":
      return "rear";
    case "front":
      return "front";
    case "lookBack":
      return "lookBack";
    case "reset":
      return "resetBtn";
  }
}

// ------------------------------------------------------------------ prompts

/** The second keyboard key of an action when it is a natural alternative (W / UP, A / LEFT); null otherwise. */
function naturalAltCode(action: Action): string | null {
  const [first, second] = activeKeyMap()[action];
  return second !== undefined && first !== undefined && second.startsWith("Arrow") && !first.startsWith("Arrow")
    ? second
    : null;
}

/** Arrow keys drawn as compact arrow keycaps in the cards ([←] instead of [LEFT]), so an alternative set stays short. */
const ARROW_GLYPHS: Readonly<Record<string, string>> = {
  ArrowUp: "\u2191",
  ArrowDown: "\u2193",
  ArrowLeft: "\u2190",
  ArrowRight: "\u2192",
};

/** The keycap of a natural alternative key (an arrow key as an arrow glyph). */
function altKeyPrompt(code: string, hold: boolean): Prompt {
  const p = keyPrompt(code, hold);
  return ARROW_GLYPHS[code] ? { ...p, label: ARROW_GLYPHS[code] } : p;
}

/**
 * The glyphs for one set of alternative actions (any of them): [W] or [↑]; [A][D] or [←][→] (a pair drawn tight, joiner
 * ""); one stick glyph on a pad. `alts`: add the arrow-key set (off inside combos, which would get too wide).
 */
function groupItems(
  actions: readonly Action[],
  device: InputDevice,
  padStyle: PadStyle,
  hold: boolean,
  alts = true,
): PromptItem[] {
  if (device === "touch" || actions.length === 0) return [];
  const out: PromptItem[] = [];
  if (device === "kbm") {
    const sets: Prompt[][] = [actions.map((a) => actionPrompt(a, "kbm", padStyle, hold, false))];
    if (alts && actions.every((a) => naturalAltCode(a) !== null)) {
      sets.push(actions.map((a) => altKeyPrompt(naturalAltCode(a)!, hold)));
    }
    sets.forEach((set, si) => {
      if (si > 0) out.push({ joiner: "or" });
      set.forEach((p, i) => {
        if (i > 0) out.push({ joiner: "" }); // a pair: two keycaps side by side
        out.push({ prompt: p, actions: [actions[i]!] });
      });
    });
    return out;
  }
  // pad: one glyph per distinct label (both steer directions are the one stick)
  const seen = new Map<string, Action[]>();
  const order: Prompt[] = [];
  for (const a of actions) {
    const p = actionPrompt(a, "pad", padStyle, hold, false);
    const list = seen.get(p.label);
    if (list) list.push(a);
    else {
      seen.set(p.label, [a]);
      order.push(p);
    }
  }
  order.forEach((p, i) => {
    if (i > 0) out.push({ joiner: "/" });
    out.push({ prompt: p, actions: seen.get(p.label)! });
  });
  return out;
}

function confirmItems(device: InputDevice, padStyle: PadStyle): PromptItem[] {
  if (device === "touch") return [];
  if (device === "kbm") {
    return [
      { prompt: keyPrompt("Enter"), actions: [] },
      { joiner: "or" },
      { prompt: actionPrompt("drift", "kbm", padStyle, false, false), actions: ["drift"] },
    ];
  }
  return [{ prompt: actionPrompt("drift", "pad", padStyle, false, false), actions: ["drift"] }];
}

function gateItems(gate: GateSpec, device: InputDevice, padStyle: PadStyle): PromptItem[] {
  if (gate.kind === "confirm") return confirmItems(device, padStyle);
  const hold = gate.hold === true;
  const all = gate.all ?? [];
  const any = gate.any ?? [];
  const out: PromptItem[] = [];
  const push = (items: PromptItem[]): void => {
    if (items.length === 0) return;
    if (out.length > 0) out.push({ joiner: "+" });
    out.push(...items);
  };
  // a combo: the first action (drift, look back) stays down while the next one is pressed
  all.forEach((a, i) => push(groupItems([a], device, padStyle, hold || i === 0)));
  push(groupItems(any, device, padStyle, hold, all.length === 0)); // a combo keeps one short set: HOLD [SPACE] + [A][D]
  return out;
}

/** Just the prompts of a card (no joiners). */
export function cardPromptList(card: Pick<TutorialCard, "prompts">): Prompt[] {
  const out: Prompt[] = [];
  for (const it of card.prompts) if ("prompt" in it) out.push(it.prompt);
  return out;
}

// ------------------------------------------------------------------ words

interface Words {
  title: string;
  body: string;
  /** What the prompt row says after the glyphs ("to accelerate"). */
  tail?: string;
}

const secondsText = (s: number): string => (Number.isInteger(s) ? String(s) : s.toFixed(1));

function objectiveNumber(step: TutorialStep): number {
  const spec = step.objective?.spec;
  if (!spec) return 0;
  if ("kmh" in spec) return spec.kmh;
  if ("seconds" in spec) return spec.seconds;
  return 0;
}

type WordsFn = (t: TextCtx, step: TutorialStep) => Words;

const WORDS: Record<string, WordsFn> = {
  throttle: (t, s) => ({
    title: "ACCELERATE",
    tail: "to accelerate",
    body: t.joystick
      ? `Push the stick up to accelerate. Push further to go faster. Reach ${objectiveNumber(s)} km/h.`
      : t.pedals
        ? "The car accelerates by itself. Tap this card to get going."
        : t.device === "pad"
          ? "Squeeze to accelerate. The harder you press, the faster you go."
          : `Hold to accelerate. Reach ${objectiveNumber(s)} km/h.`,
  }),
  steer: (t) => ({
    title: "STEER",
    tail: "to steer",
    body: t.touch
      ? "Move the stick left or right to steer through the bends. Stay on the road."
      : t.device === "pad"
        ? "Steer with the stick through the bends. Stay on the road."
        : "Steer through the bends. Stay on the road.",
  }),
  brake: (t) => ({
    title: "BRAKE",
    tail: "to brake",
    body: t.joystick
      ? "Pull the stick down to brake. Lose half your speed before the hairpin."
      : t.pedals
        ? "Hold the BRAKE pedal. Lose half your speed before the hairpin."
        : t.device === "pad"
          ? "Squeeze to brake. Lose half your speed before the hairpin."
          : "Brake before the hairpin: lose half your speed.",
  }),
  reverse: () => ({ title: "REVERSE", body: "Stopped? Hold brake to reverse." }),
  grass: () => ({ title: "RUN-OFF", body: "Grass is drivable but slow. Trees and rocks are solid." }),
  drift: (t, s) => {
    const secs = secondsText(objectiveNumber(s));
    return {
      title: "DRIFT",
      tail: "to drift",
      body: t.pedalBrakeDrift
        ? `Steer hard into the bend and press BRAKE at speed to slide. Keep it ${secs} s.`
        : t.touch
          ? `Steer into the bend and hold DRIFT. Keep the slide for ${secs} s.`
          : `Steer into the bend and hold drift: the car slides. Keep it ${secs} s.`,
    };
  },
  counterSteer: () => ({ title: "COUNTER-STEER", body: "Steer the other way to straighten up." }),
  boostPad: () => ({ title: "BOOST PAD", body: "Boost pads give a burst of speed. Drive over one." }),
  ramp: () => ({ title: "RAMP", body: "In the air the car levels itself. Land straight." }),
  itemBoxes: (t) => ({
    title: "ITEM BOXES",
    body: t.touch
      ? "Boxes fill your three mounts: roof (ROOF button), front (passive), rear (REAR button)."
      : "Boxes fill your three mounts: roof (Primary fire), front (passive), rear (Secondary fire).",
  }),
  seeker: (t) => ({
    title: "SEEKER",
    tail: "to fire",
    body: t.touch
      ? "Tap ROOF. The homing missile steers itself to a car ahead."
      : "Homing missile. Point at a car and fire: it steers to the target.",
  }),
  darts: () => ({
    title: "DARTS",
    tail: "to fire",
    body: "Three unguided rockets. They fly straight: aim with the car.",
  }),
  hornet: (t) => ({
    title: "HORNET",
    tail: "to fire",
    body: t.touch
      ? "Tap ROOF. Six weak homing micro-missiles spread over several targets."
      : "Six weak homing micro-missiles. They spread over several targets.",
  }),
  gatling: (t) => ({
    title: "GATLING",
    tail: "to fire",
    body: t.touch
      ? "Hold ROOF to fire the auto-aim gun. Hold too long and it overheats."
      : "Hold to fire an auto-aim gun. Hold too long and it overheats: fire in bursts.",
  }),
  lookBack: (t) => ({
    title: "LOOK BACK",
    tail: "to aim and fire backward",
    body: t.touch
      ? "While you hold LOOK BACK, roof weapons aim backward. Use it on a car behind you."
      : "While you hold look back, roof weapons aim backward. Use it on a car behind you.",
  }),
  tailgunner: (t) => ({
    title: "TAIL-GUNNER",
    tail: "to fire",
    body: t.touch
      ? "Tap ROOF. It always fires backward and homes in on cars behind you."
      : "It always fires backward and homes in. Fire at the cars behind you.",
  }),
  chainShot: () => ({
    title: "CHAIN SHOT",
    tail: "to fire",
    body: "Two weights on a chain. It wraps a car's wheels: the steering locks and the grip drops.",
  }),
  chainPair: () => ({
    title: "CHAIN PAIR",
    tail: "to fire",
    body: "Catch two cars side by side in one shot: a short rope ties them together.",
  }),
  skyhammer: (t) => ({
    title: "SKYHAMMER",
    tail: "to fire",
    body: t.touch
      ? "Tap ROOF. It climbs straight up, then drops on the leading rival, however far: here the Rookie. It needs open sky."
      : "It climbs straight up, then drops on the leading rival, however far: here the Rookie. It needs open sky.",
  }),
  skyDefence: () => ({
    title: "INCOMING",
    body: "When the warning says INCOMING: drive under a roof (a tunnel or a bridge), or fire Flares or Smoke.",
  }),
  frontFire: (t) => ({
    title: "FRONT FIRE",
    body: t.touch
      ? "A FRONT button appears with a front item. The slot's glyph shows what a press will hook: a car, a post or nothing."
      : `The front item has its own button: ${t.frontLabel}. The slot's glyph shows what a press will hook: a car, a post or nothing.`,
  }),
  harpoon: (t) => ({
    title: "HARPOON",
    tail: "to fire",
    body: t.touch
      ? "A harpoon hooks the car ahead. Keep FRONT held to reel in and be towed to it. Let go to release."
      : "A harpoon hooks the car ahead. Keep the button held to reel in and be towed to it. Release to let go.",
  }),
  breakFree: (t) => ({
    title: "BREAK FREE",
    body: t.pedalBrakeDrift
      ? "The Rookie will harpoon you. Cut the line: steer hard and press BRAKE at speed to slide free."
      : t.touch
        ? "The Rookie will harpoon you. Cut the line: steer into a slide with DRIFT."
        : "The Rookie will harpoon you. Cut the line: steer hard and drift to slide free.",
  }),
  anchor: () => ({
    title: "ANCHOR SWING",
    tail: "to hook the post",
    body: "At the orange post it hooks and swings you round the hairpin. Let go to fly off straight.",
  }),
  rookie: () => ({
    title: "THE ROOKIE",
    body: "Meet the Rookie, a sparring car that follows you. Your rear items target it.",
  }),
  oil: (t) => ({
    title: "OIL",
    tail: "to drop oil",
    body: t.touch
      ? "Tap REAR to drop an oil slick behind you. Cars that hit it lose grip."
      : "Drops an oil slick behind you. Cars that drive through it lose grip.",
  }),
  spikes: (t) => ({
    title: "SPIKES",
    tail: "to drop spikes",
    body: t.touch
      ? "Tap REAR to drop spikes behind you. A car that hits them gets a puncture."
      : "Drops spikes behind you. A car that drives over them gets a puncture.",
  }),
  mine: (t) => ({
    title: "MINE",
    tail: "to drop a mine",
    body: t.touch
      ? "Tap REAR to drop a mine behind you. It goes off when a car gets close."
      : "Drops a mine behind you. It goes off when a car gets close.",
  }),
  barrier: (t) => ({
    title: "BARRIER",
    tail: "to drop a barrier",
    body: t.touch
      ? "Tap REAR to drop a 1200 kg barrier behind you. Cars crash into it."
      : "Drops a 1200 kg barrier behind you. Cars crash into it.",
  }),
  flares: (t) => ({
    title: "FLARES",
    tail: "to drop flares",
    body: t.touch
      ? "MISSILE warning: a homing missile is on you. Tap REAR to drop flares and decoy it."
      : "MISSILE warning: a homing missile is on you. Drop flares to decoy it.",
  }),
  rearGuard: () => ({
    title: "REAR GUARD",
    body: "A passive shield behind you: it absorbs 60 damage from the rear for 25 s. The Rookie fires a missile at you: watch the shield take it.",
  }),
  ramPlate: () => ({
    title: "RAM PLATE",
    body: "A front shield that absorbs 60 damage for 25 s. It needs no button. It also rams: hit a car head-on.",
  }),
  smoke: (t) => ({
    title: "SMOKE",
    tail: "to drop smoke",
    body: t.touch
      ? "A missile is locked on you. Tap REAR to drop smoke: it loses sight of you. Hold REAR for a trail."
      : "A missile is locked on you. Drop smoke: it loses sight of you. Tap for a burst, hold for a trail.",
  }),
  smokeLookBack: () => ({
    title: "SMOKE",
    body: "Smoke hides you from missiles, but your own cloud veils your Look back view too.",
  }),
  boost: (t) => ({
    title: "BOOST",
    tail: "to boost",
    body: t.touch
      ? "Hold REAR to burn up to 3 s of boost fuel. Let go to save the rest."
      : "Hold to burn up to 3 s of boost fuel. Release to save the rest.",
  }),
  damage: () => ({
    title: "DAMAGE",
    body: "Damage changes how the car handles. At 0 health it is wrecked. The small car shows each part.",
  }),
  repair: () => ({
    title: "REPAIR KIT",
    body: "A repair kit fully repairs your car. Drive through the one beside the road.",
  }),
  reset: (t) => ({
    title: "RESET",
    tail: "twice to reset",
    body: t.touch
      ? "Stuck or off track? Tap RESET under the pause button, then tap CONFIRM within 3 seconds to return to the last checkpoint."
      : "Stuck or off track? Press reset twice within 3 seconds to return to the last checkpoint.",
  }),
  scoreboard: () => ({
    title: "SCOREBOARD",
    body: "Hold the scoreboard button to see the standings. The pause button pauses.",
  }),
  crossing: () => ({
    title: "LEVEL CROSSING",
    body: "Trains run on a timetable. When the lights flash, a train is coming: stop behind the line and cross once it has passed.",
  }),
  puddle: () => ({
    title: "PUDDLE",
    body: "Standing water ahead. Above about 100 km/h the tyres float and the car slides: ease off before the puddle.",
  }),
  jump: () => ({
    title: "THE GAP",
    body: "The road has a gap. Keep to the middle and do not brake: the run-up pushes you to the speed that clears it.",
  }),
  rockfall: () => ({
    title: "ROCKFALL",
    body: "Rocks fall from the bluff on a timetable. A rumble warns you and the reticles show where they land: wait, or pick a clear line.",
  }),
  playground: () => ({
    title: "PLAYGROUND",
    body: "That's everything. The boxes here give every item: try them on the cars. Cross the finish line when you are done.",
  }),
  finish: () => ({ title: "FINISH", body: "Cross the finish line to complete the tutorial." }),
};

/** Mount spotlights for the confirm cards that explain the item slots (on touch the slots are the ROOF / REAR buttons). */
const TOUCH_SLOTS = ["roof", "rear"];

/** The card of a step for the input device in use. Total over TUTORIAL_STEPS (hint and objective steps get a card too). */
export function cardFor(step: TutorialStep, device: InputDevice, padStyle: PadStyle, touch: TextTouch): TutorialCard {
  const t = textCtx(device, touch, padStyle);
  const fn = WORDS[step.id];
  const w: Words = fn ? fn(t, step) : { title: step.id.toUpperCase(), body: "" };
  const gate = step.gate;
  // Pedals: the car accelerates by itself, so the throttle gate may never see a fresh press: the card is tapped instead
  // (TutorialControl.confirm() also satisfies press gates).
  const autoGas = t.pedals && step.id === "throttle";
  // v24: an aim step's card never fires the item: it is left with Continue only (whatever its gate says)
  const aim = step.aim === true;
  const confirm = gate?.kind === "confirm" || autoGas || aim;
  const hold = !aim && gate?.kind === "press" && gate.hold === true;
  const prompts = aim ? confirmItems(device, padStyle) : gate ? gateItems(gate, device, padStyle) : [];

  let lead = "";
  let tail = "";
  if (confirm) {
    if (t.touch) lead = autoGas ? "Tap to go" : "Tap to continue";
    else {
      lead = "Press";
      tail = "to continue";
    }
  } else if (gate && !t.touch && !aim) {
    // a combo's first glyph carries its own HOLD tag ("HOLD [C] + [E]"): no lead word then
    const combo = gate.kind === "press" && (gate.all?.length ?? 0) > 0;
    const pedal = step.id === "throttle" || step.id === "brake";
    // a hold prompt draws its own HOLD tag ("HOLD [F]"): a "Hold" lead word would double it
    lead = combo || hold ? "" : pedal ? "Hold" : step.id === "steer" ? "Use" : "Press";
    tail = w.tail ?? "";
  }

  let touchControls: string[] = [];
  if (t.touch) {
    if (aim) touchControls = [...(AIM_TOUCH_CONTROLS[step.id] ?? [])];
    else if (gate?.kind === "press" && !autoGas) {
      for (const a of [...(gate.all ?? []), ...(gate.any ?? [])]) {
        const c = touchControlFor(a, touch);
        if (!touchControls.includes(c)) touchControls.push(c);
      }
    } else if (step.spot === "slots") touchControls = [...TOUCH_SLOTS];
    else if (step.spot === "front") touchControls = ["front"];
    else if (step.spot === "scoreboard") touchControls = ["scoreboard"];
  }
  // pedals scheme: the pedal brakes and the stick steers, so a "stick" gate on throttle still points at the stick
  const footer = confirm || step.kind !== "freeze" ? null : footerFor(step, device, padStyle);
  return {
    title: w.title,
    body: w.body,
    lead,
    tail,
    prompts,
    hold,
    confirm,
    touchControls,
    footer,
    spot: step.spot ?? null,
  };
}

/** Aim steps spotlight the item's button on touch (the card itself has no fire prompt). */
const AIM_TOUCH_CONTROLS: Readonly<Record<string, readonly string[]>> = {
  darts: ["roof"],
  chainShot: ["roof"],
  chainPair: ["roof"],
  harpoon: ["front"],
  anchor: ["front"],
  lookBack: ["lookBack", "roof"],
};

/**
 * The continue line of a press card (v24): keyboard "[SPACE] or [ENTER] to continue", pad "[A] to continue" (Cross on a
 * PlayStation pad), touch "Tap to continue". The drift card keeps Drift as its gate: keyboard "[ENTER] to continue", no pad line.
 */
function footerFor(step: TutorialStep, device: InputDevice, padStyle: PadStyle): CardFooter | null {
  if (step.gate?.kind === "press" && step.gate.only) return null; // no Continue on this card (a missile is on the player)
  if (device === "touch") return { lead: "Tap to continue", items: [], tail: "" };
  const drift = step.id === "drift";
  if (device === "kbm") {
    const items: PromptItem[] = drift
      ? [{ prompt: keyPrompt("Enter"), actions: [] }]
      : [
          { prompt: actionPrompt("drift", "kbm", padStyle, false, false), actions: ["drift"] },
          { joiner: "or" },
          { prompt: keyPrompt("Enter"), actions: [] },
        ];
    return { lead: "", items, tail: "to continue" };
  }
  if (drift) return null;
  return {
    lead: "",
    items: [{ prompt: actionPrompt("drift", "pad", padStyle, false, false), actions: ["drift"] }],
    tail: "to continue",
  };
}

// ------------------------------------------------------------------ objective strip

const TOUCH_NAMES: Record<string, string> = {
  roof: "ROOF",
  rear: "REAR",
  front: "FRONT",
  lookBack: "LOOK BACK",
  drift: "DRIFT",
  pedal: "BRAKE",
  stick: "STICK",
  resetBtn: "RESET",
};

/** One button as a strip part: a glyph on keyboard / pad, "tap ROOF" / "hold LOOK BACK" words on touch. */
function stripButton(action: Action, t: TextCtx, padStyle: PadStyle, touch: TextTouch, hold: boolean): StripPart[] {
  if (t.touch) {
    const name = TOUCH_NAMES[touchControlFor(action, touch)] ?? action.toUpperCase();
    return [{ text: `${hold ? "hold" : "tap"} ${name}` }];
  }
  return [{ prompt: actionPrompt(action, t.device, padStyle, hold, false), actions: [action] }];
}

/** The aim steps' prompt in the objective strip (v24): "Aim at the car, then [E] fire". */
function aimStrip(step: TutorialStep, t: TextCtx, padStyle: PadStyle, touch: TextTouch): StripPart[] | null {
  const b = (a: Action, hold = false): StripPart[] => stripButton(a, t, padStyle, touch, hold);
  const tx = (s: string): StripPart[] => [{ text: s }];
  switch (step.id) {
    case "darts":
      return [...tx("Aim at the car, then"), ...b("primary"), ...(t.touch ? [] : tx("fire"))];
    case "chainShot":
      return [...tx("Aim at the car, then"), ...b("primary")];
    case "chainPair":
      return [...tx("Aim between the two cars, then"), ...b("primary")];
    case "harpoon":
      return [...tx("Point at the car, then"), ...b("front")];
    case "anchor":
      return [
        ...tx("Near the post:"),
        ...(t.touch ? b("front", true) : [...tx("hold"), ...b("front", true)]),
        ...tx("and steer round it"),
      ];
    case "lookBack":
      return [
        ...(t.touch ? b("lookBack", true) : [...tx("Hold"), ...b("lookBack", true)]),
        ...tx("to look back, then"),
        ...b("primary"),
      ];
    default:
      return null;
  }
}

/**
 * The button prompt the objective strip carries next to the progress text (v24). Aim steps always show theirs;
 * other item steps show "Press [E] to fire" only while `reminder` is on (the player has not used the item yet).
 */
export function stripPrompt(
  step: TutorialStep,
  device: InputDevice,
  padStyle: PadStyle,
  touch: TextTouch,
  reminder: boolean,
): StripPart[] | null {
  const t = textCtx(device, touch, padStyle);
  if (step.aim) return aimStrip(step, t, padStyle, touch);
  const gate = step.gate;
  if (!reminder || !gate || gate.kind !== "press") return null;
  const fn = WORDS[step.id];
  const tail = (fn ? fn(t, step).tail : undefined) ?? "";
  const hold = gate.hold === true;
  if (t.touch) {
    const names: string[] = [];
    for (const a of [...(gate.all ?? []), ...(gate.any ?? [])]) {
      const n = TOUCH_NAMES[touchControlFor(a, touch)];
      if (n && !names.includes(n)) names.push(n);
    }
    if (names.length === 0) return null;
    return [{ text: `${hold ? "Hold" : "Tap"} ${names.join(" + ")} ${tail}`.trim() }];
  }
  const items = gateItems(gate, device, padStyle);
  if (items.length === 0) return null;
  const combo = (gate.all?.length ?? 0) > 0;
  return [...(combo || hold ? [] : [{ text: "Press" }]), ...items, ...(tail ? [{ text: tail }] : [])];
}

const fixed1 = (v: number): string => (Math.round(v * 10) / 10).toFixed(1);
const whole = (v: number): string => String(Math.round(v));

/** What the strip's words read from the view (the bar fraction is the overlay's). */
export type ObjectiveTextView = Pick<TutorialObjectiveView, "progress" | "target" | "done"> &
  Partial<Pick<TutorialObjectiveView, "tone" | "aux">>;

/** The target a finished strip shows (the spec's own number; `fallback` for the types without one). */
function specTarget(spec: ObjectiveSpec, fallback: number): number {
  switch (spec.type) {
    case "speedAtLeast":
    case "speedBelowAt":
      return spec.kmh;
    case "driftSeconds":
    case "boostSeconds":
      return spec.seconds;
    case "hitDummy":
      return spec.count;
    case "anchorSwing":
      return spec.degrees;
    case "harpoonTow":
      return TOW_SECONDS;
    case "stayOnRoad":
    case "slowDown":
    case "reach":
    case "repaired":
    case "finish":
      return fallback;
    default:
      return 1;
  }
}

/** The strip of a finished objective (always the final value with its tick). */
export function doneObjectiveText(step: TutorialStep, playground = false): string {
  return objectiveText(step, { progress: 0, target: 1, done: true }, playground);
}

/**
 * The objective strip's text: "Reach 60 km/h  42 km/h", "Stay on the road through the bends  180 m to go", "Drift 0.8 / 1.5 s",
 * "Hit a target  0/1". `done`: the finished form, never a live number or an unfinished count ("Hit a target  1/1",
 * "Drift 1.5 / 1.5 s", "Lose half your speed").
 */
export function objectiveText(step: TutorialStep, view: ObjectiveTextView, playground = false): string {
  const spec = step.objective?.spec;
  if (!spec) return "";
  if (playground && spec.type === "finish") return "Playground: cross the finish line when you are done";
  const done = view.done;
  const target = done ? specTarget(spec, view.target) : view.target;
  const p = done ? target : view.progress;
  const count = (): string => `${Math.min(Math.floor(p), target)}/${target}`;
  const toGo = (): string => (view.target > 0 ? `  ${Math.max(0, Math.ceil(view.target - p))} m to go` : "");
  switch (spec.type) {
    case "speedAtLeast":
      return done ? `Reach ${spec.kmh} km/h  ${spec.kmh}/${spec.kmh}` : `Reach ${spec.kmh} km/h  ${Math.round(p)} km/h`;
    case "stayOnRoad":
      if (done) return "Stay on the road through the bends";
      if (view.tone === "warn") return `Get back on the road!  ${fixed1(Math.max(0, view.aux ?? 0))} s left`;
      return `Stay on the road through the bends${toGo()}`;
    case "speedBelowAt": {
      if (done) return `Slow below ${spec.kmh} km/h before the puddle`;
      if (view.tone === "good") return `Good speed, hold it to the puddle  ${whole(p)} km/h`;
      return `Slow below ${spec.kmh} km/h before the puddle  ${whole(p)} km/h`;
    }
    case "slowDown": {
      const words = spec.share === 0.5 ? "Lose half your speed" : `Lose ${whole(spec.share * 100)}% of your speed`;
      return done ? words : `${words}  ${Math.min(Math.floor(p), target)} / ${target} km/h`;
    }
    case "reach": {
      const words =
        step.id === "crossing"
          ? "Cross when the road is clear"
          : step.id === "jump"
            ? "Clear the gap"
            : step.id === "rockfall"
              ? "Get past the falling rocks"
              : "Get through";
      return done ? words : `${words}${toGo()}`;
    }
    case "driftSeconds":
      return `Drift ${fixed1(Math.min(p, spec.seconds))} / ${secondsText(spec.seconds)} s`;
    case "hitDummy": {
      if (step.id === "lookBack") return `Hit a car behind you  ${count()}`;
      if (spec.item === "gatling") return `Hit a target with the Gatling  ${count()}`;
      if (spec.item === "ramplate") return `Ram a target  ${count()}`;
      if (spec.distinct) return `Hit ${spec.count} different targets  ${count()}`;
      return `Hit a target  ${count()}`;
    }
    case "rookieHit":
      return `${ROOKIE_OBJECTIVE[spec.item] ?? "Hit the Rookie"}  ${count()}`;
    case "missileDecoyed":
      return `Decoy the missile with flares  ${count()}`;
    case "shieldHit":
      return `Let the shield take a hit  ${count()}`;
    case "chainPair":
      return `Catch two cars in one shot  ${count()}`;
    case "harpoonTow":
      return `Harpoon the car ahead and get towed  ${fixed1(Math.min(p, target))} / ${secondsText(target)} s`;
    case "tetherBroken":
      return `Drift to cut the harpoon line  ${count()}`;
    case "anchorSwing":
      return `Swing round the post  ${Math.min(Math.round(p), spec.degrees)}/${spec.degrees}\u00b0`;
    case "lockBroken":
      return `Break the missile's lock with smoke  ${count()}`;
    case "boostSeconds":
      return `Boost ${fixed1(Math.min(p, spec.seconds))} / ${secondsText(spec.seconds)} s`;
    case "repaired":
      return "Drive through the repair kit";
    case "finish":
      return "Cross the finish line";
  }
}

const ROOKIE_OBJECTIVE: Record<string, string> = {
  oil: "Make the Rookie slide",
  spikes: "Puncture the Rookie",
  mine: "Catch the Rookie in the mine",
  barrier: "Crash the Rookie into the barrier",
  skyhammer: "Hit the Rookie with the Skyhammer",
};

// ------------------------------------------------------------------ hints and notices

const PAUSE_KEY = "Escape";
/** Gamepad Start (standard mapping button 9; App reads it directly, it is not in the binding table). */
const PAUSE_PAD: Record<PadStyle, string> = { xbox: "MENU", playstation: "OPTIONS", generic: "START" };

/** The toast text of a hint step for the device in use; null for steps that are not hints. */
export function hintText(step: TutorialStep, device: InputDevice, padStyle: PadStyle, touch: TextTouch): string | null {
  if (step.kind !== "hint") return null;
  const t = textCtx(device, touch, padStyle);
  switch (step.id) {
    case "reverse":
      if (t.joystick) return "Stopped? Pull the stick down to reverse.";
      if (t.pedals) return "Stopped? Hold the BRAKE pedal to reverse.";
      return `Stopped? Hold ${brakeLabel(device, padStyle)} to reverse.`;
    case "scoreboard":
      if (t.touch) return "Tap the list button for the scoreboard. The pause button pauses.";
      if (device === "pad") {
        const view = padLabel(UI_PAD_BINDINGS.scoreboard[0]!, padStyle);
        return `Hold ${view} for the scoreboard. ${PAUSE_PAD[padStyle]} pauses.`;
      }
      return `Hold ${keyLabel(promptKey("scoreboard"))} for the scoreboard. ${keyLabel(PAUSE_KEY)} pauses.`;
    default: {
      const fn = WORDS[step.id];
      return fn ? fn(t, step).body : null;
    }
  }
}

function brakeLabel(device: InputDevice, padStyle: PadStyle): string {
  return device === "pad" ? padLabel(PAD_BINDINGS.brake[0]!, padStyle) : keyLabel(promptKey("brake"));
}

/** The notice's text: the retry banner, the pass-anyway note, or a tick for a finished objective. */
export function noticeText(notice: Pick<TutorialNotice, "kind">): string {
  switch (notice.kind) {
    case "retry":
      return "Let's try that again";
    case "passAnyway":
      return "You'll get it in a race";
    case "done":
      return "✓";
  }
}
