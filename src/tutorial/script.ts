// The tutorial curriculum as data (docs/PLAN-v16-tutorial.md). Pure and DOM-free: the TutorialDirector (sim side) runs
// it, tutorialText.ts gives each step its words per input device, the Training Grounds map supplies the zones.
// Steps run strictly in order. A step becomes current when the previous one is done; it then waits for its zone.
import type { Action } from "../input/bindings";
import type { ItemId } from "../types";

/**
 * The tutorial's content version: raised when steps are added. `UserSettings.tutorialSeenVersion` below it (for a player who
 * has done the tutorial) shows the one-time main-menu "New items" card. v2: Chain shot, the front chapter (Grapple), Smoke.
 * v3 (plan v26): the Skyhammer and its defender card. v4 (plan v31): chapter 7, World hazards (a level crossing, a puddle, a
 * mandatory jump, a rockfall).
 */
export const TUTORIAL_VERSION = 4;
/** The short "New items" run (RaceSetup.tutorialRun, the main-menu card): only the steps newer than `RaceSetup.tutorialSince`. */
export type TutorialRun = "newItems";

/** Zone ids the script uses; the tutorial map's `tutorialZones` must define each of them, in this order (ascending). */
export const TUTORIAL_ZONE_IDS = [
  // chapter 1: driving
  "bendsIn",
  "bendsOut",
  "brakeBoard",
  "hairpinIn",
  "hairpinOut",
  "grassHint",
  // chapter 2: handling
  "sweeperIn",
  "sweeperMid",
  "sweeperOut",
  "boostPad",
  "rampIn",
  // chapter 3: roof weapons
  "itemsCard",
  "seekerAim",
  "seekerOut",
  "dartsAim",
  "dartsOut",
  "hornetAim",
  "hornetOut",
  "gatlingAim",
  "gatlingOut",
  "lookBackAim",
  "lookBackOut",
  "tailAim",
  "tailOut",
  "chainAim",
  "chainOut",
  "pairAim",
  "pairOut",
  // chapter 4: front items (Grapple, Ram plate)
  "frontIntro",
  "harpoonAim",
  "harpoonOut",
  "breakIn",
  "breakOut",
  "anchorIn",
  "anchorOut",
  "ramZone",
  "ramOut",
  // chapter 5: rear and passive items
  "rookieIntro",
  "oilDrop",
  "spikesDrop",
  "mineDrop",
  "barrierDrop",
  "flaresZone",
  "smokeZone",
  "smokeBack",
  "guardZone",
  "boostZone",
  "boostOut",
  // chapter 6: survival
  "damageZone",
  "repairIn",
  "repairOut",
  "resetZone",
  "scoreZone",
  // chapter 7: world hazards (v31): a level crossing, a puddle, a mandatory jump, a rockfall
  "crossIn",
  "crossOut",
  "puddleWarn",
  "puddleIn",
  "jumpIn",
  "jumpOut",
  "rockIn",
  "rockOut",
  // the playground (v24 round 3): a paved area with item boxes and parked cars before the finish line
  "playground",
] as const;

export type TutorialZoneId = (typeof TUTORIAL_ZONE_IDS)[number];

export type TutorialChapter = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const CHAPTER_TITLES: Record<TutorialChapter, string> = {
  1: "Driving",
  2: "Handling",
  3: "Roof weapons",
  4: "Front items",
  5: "Rear and passive items",
  6: "Survival",
  7: "World hazards",
};

/**
 * What ends a freeze.
 * - press: every action in `all` held and at least one action of `any` held (when given), with at least one of them
 *   pressed DURING the freeze (a key held from before does not count) and only once the card has been up for
 *   `TUTORIAL_TUNING.minCardS`. `hold`: the action is meant to be held after resuming (Gatling, Boost: the prompt says HOLD).
 * - confirm: nothing to press in the game; Enter / a tap on the card (the overlay calls `confirm()`) or a new press of
 *   the Drift action (Space / pad A) continues.
 */
export type GateSpec =
  | {
      kind: "press";
      all?: readonly Action[];
      any?: readonly Action[];
      hold?: boolean;
      /** v24: the card has NO Continue (confirm() and the Drift press are ignored): only the gate's own buttons leave it. For
       *  the cards that come up with a missile already on the player (Flares, Smoke): continuing without the item is a hit. */
      only?: true;
    }
  | { kind: "confirm" };

export type ObjectiveSpec =
  /** Reach this speed (km/h). */
  | { type: "speedAtLeast"; kmh: number }
  /** Fail once the car has been off the road for more than this many seconds in total during the step. */
  | { type: "stayOnRoad"; maxOffRoadS: number }
  /** Evaluated when the car reaches the rule's `by` zone: the speed must be below this (km/h). */
  | { type: "speedBelowAt"; kmh: number }
  /** Slow down by this share (0..1) of the speed the car had when the objective started (`slowDownTarget`). */
  | { type: "slowDown"; share: number }
  /** One continuous powerslide of at least this many seconds. */
  | { type: "driftSeconds"; seconds: number }
  /** The player's `item` damaged parked dummies `count` times (distinct: `count` different dummies). */
  | { type: "hitDummy"; item: ItemId; count: number; distinct?: boolean }
  /** The player's dropped `item` hit the Rookie (oil: oily tyres, spikes: puncture, mine / barrier: damage). */
  | { type: "rookieHit"; item: ItemId }
  /** A missile homing on the player was decoyed by the player's flares. */
  | { type: "missileDecoyed" }
  /** The player's shield (Rear guard / Ram plate) absorbed a hit. */
  | { type: "shieldHit" }
  /** One chain shot of the player tethered two cars together (the pair parked side by side). */
  | { type: "chainPair" }
  /** The player's harpoon is on a parked dummy and the line has towed the car for `TOW_SECONDS` (objectives.ts). */
  | { type: "harpoonTow" }
  /** A harpoon the Rookie put on the player broke with this cause (`slip`: the player drifted free). */
  | { type: "tetherBroken"; cause: "slip" }
  /** The player's grapple hooked an anchor and the car's heading turned this many degrees while attached. */
  | { type: "anchorSwing"; degrees: number }
  /** A homing missile of the Rookie that was locked on the player lost its lock (smoke). */
  | { type: "lockBroken" }
  /** The Boost item burned for this many seconds in total. */
  | { type: "boostSeconds"; seconds: number }
  /** The player drove through a repair kit (health back to full). */
  | { type: "repaired" }
  /** v31 (world hazards): get through the hazard alive: done when the car reaches the rule's `by` zone. A wreck (a train, a boulder,
   *  a fall into the gap) is a failed attempt like any wreck during a step: the step restarts at its checkpoint. */
  | { type: "reach" }
  /** The player crossed the finish line (the tutorial ends). */
  | { type: "finish" };

/** The fire button of an item's mount (v24 item lock): roof items Primary, Front items Front, the rest Secondary. Passive
 *  items (Rear guard, Ram plate) have no button: null. */
export function buttonOfItem(id: ItemId): "primary" | "secondary" | "front" | null {
  switch (id) {
    case "missile":
    case "darts":
    case "tailgunner":
    case "hornet":
    case "gatling":
    case "chainshot":
    case "skyhammer":
      return "primary";
    case "grapple":
      return "front";
    case "rearguard":
    case "ramplate":
      return null;
    default:
      return "secondary";
  }
}

/** Attempts of a step without a `retry` stretch (the Rookie steps) before it passes anyway. */
export const DEFAULT_ROOKIE_ATTEMPTS = 3;

export interface ObjectiveRule {
  spec: ObjectiveSpec;
  /** Deadline zone: not done when the car reaches it = failed (speedBelowAt is evaluated there instead). */
  by?: TutorialZoneId;
  /** Seconds after the step's item was USED (steps with a `give` that has a button; no use = no timeout, v24), else after
   *  the objective started: no result by then = a failed attempt (restart; passed anyway after the last one). */
  timeoutS?: number;
  /** Attempts of a step without `retry` (restarts in place, no teleport) before it passes anyway. */
  maxAttempts?: number;
  /**
   * On failure: teleport the car to `back` metres before `zone` at `speedKmh` along the road and run the step again
   * (its freeze included). After `max` failures the step passes anyway. Without retry, a failure restarts the step in
   * place (item steps, up to `maxAttempts`) or just passes.
   */
  retry?: { zone: TutorialZoneId; back: number; speedKmh: number; max: number };
}

/** HUD parts a card can spotlight (Hud.screenRect). */
export type HudSpot = "slots" | "front" | "damage" | "minimap" | "scoreboard";

export interface TutorialStep {
  /** Stable id: tutorialText keys its words on it. */
  id: string;
  chapter: TutorialChapter;
  /** The tutorial version (`TUTORIAL_VERSION`) that added this step: the "New items" run plays the steps with `since` above the
   *  version the player has seen. Absent = part of the original tutorial (v1). */
  since?: number;
  /** Framing of the "New items" run (the playground and the finish line): played whenever the run has any new step. */
  runFrame?: true;
  /** freeze: stop the world, show the card until the gate; objective: a strip at the top; hint: a toast. */
  kind: "freeze" | "objective" | "hint";
  /** The zone that starts the step (the car's lap distance passes it); null = right away. */
  at: TutorialZoneId | null;
  /** Freeze only: after reaching `at`, wait for this event before freezing (instead of freezing at `at`). */
  freezeOn?: "missileWarning";
  /** Freeze only (required there). */
  gate?: GateSpec;
  /** From the moment this step becomes current, item boxes give the player this item; at the step's start the player
   *  is handed it if it is not already mounted (a missed box never blocks the tutorial). */
  give?: ItemId;
  /** An item the player has to aim (v24): the item button is NOT a gate of the card and never fires from it. The card is
   *  left with Continue (Enter / Space = Drift / pad A / tap); the objective strip then carries the fire prompt. */
  aim?: true;
  /** Extra shots of `rookieFire` (v24): while the objective runs and no shot of the Rookie is live (PlayerSample.rookieShotLive),
   *  the Rookie fires again, up to this many times. */
  rookieRefire?: number;
  /** v24, shieldHit objectives: when every Rookie shot missed, the director calls `host.strikeShield()` (a scripted rear hit). */
  strike?: true;
  /** HUD part to spotlight on the card. */
  spot?: HudSpot;
  /** World changes at the step's start: player health (fraction of max) and front damage (0..1), Rookie mode. */
  setup?: { health?: number; frontDamage?: number; rookie?: "follow" | "park" };
  /** The Rookie is handed this item and fires it: at `at` when the step has `freezeOn`, else when the freeze ends
   *  (or at the start for a non-freeze step). */
  rookieFire?: ItemId;
  /** The Rookie keeps its Front button down while the objective runs (a harpoon it fired stays on until the player breaks it). */
  rookieHoldFront?: boolean;
  objective?: ObjectiveRule;
}

/** The step whose end starts playground mode (the director's `view.playground`). */
export const PLAYGROUND_STEP_ID = "playground";

const press = (...any: Action[]): GateSpec => ({ kind: "press", any });
const CONFIRM: GateSpec = { kind: "confirm" };

export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  // ------------------------------------------------------------------ chapter 1: driving
  {
    id: "throttle",
    chapter: 1,
    kind: "freeze",
    at: null,
    gate: press("throttle"),
    objective: { spec: { type: "speedAtLeast", kmh: 60 }, by: "bendsIn" },
  },
  {
    id: "steer",
    chapter: 1,
    kind: "freeze",
    at: "bendsIn",
    gate: press("steerLeft", "steerRight"),
    objective: {
      spec: { type: "stayOnRoad", maxOffRoadS: 2 },
      by: "bendsOut",
      retry: { zone: "bendsIn", back: 60, speedKmh: 60, max: 2 },
    },
  },
  {
    id: "brake",
    chapter: 1,
    kind: "freeze",
    at: "brakeBoard",
    gate: press("brake"),
    objective: {
      spec: { type: "slowDown", share: 0.5 },
      by: "hairpinIn",
      retry: { zone: "brakeBoard", back: 60, speedKmh: 130, max: 2 },
    },
  },
  { id: "reverse", chapter: 1, kind: "hint", at: "hairpinOut" },
  { id: "grass", chapter: 1, kind: "hint", at: "grassHint" },

  // ------------------------------------------------------------------ chapter 2: handling
  {
    id: "drift",
    chapter: 2,
    kind: "freeze",
    at: "sweeperIn",
    gate: { kind: "press", all: ["drift"], any: ["steerLeft", "steerRight"] },
    objective: {
      spec: { type: "driftSeconds", seconds: 1.5 },
      by: "sweeperOut",
      retry: { zone: "sweeperIn", back: 70, speedKmh: 85, max: 2 },
    },
  },
  { id: "counterSteer", chapter: 2, kind: "hint", at: "sweeperMid" },
  { id: "boostPad", chapter: 2, kind: "hint", at: "boostPad" },
  { id: "ramp", chapter: 2, kind: "hint", at: "rampIn" },

  // ------------------------------------------------------------------ chapter 3: roof weapons
  { id: "itemBoxes", chapter: 3, kind: "freeze", at: "itemsCard", gate: CONFIRM, give: "missile", spot: "slots" },
  {
    id: "seeker",
    chapter: 3,
    kind: "freeze",
    at: "seekerAim",
    gate: press("primary"),
    give: "missile",
    objective: {
      spec: { type: "hitDummy", item: "missile", count: 1 },
      by: "seekerOut",
      retry: { zone: "seekerAim", back: 60, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "darts",
    chapter: 3,
    kind: "freeze",
    at: "dartsAim",
    gate: CONFIRM,
    give: "darts",
    aim: true,
    objective: {
      spec: { type: "hitDummy", item: "darts", count: 1 },
      by: "dartsOut",
      retry: { zone: "dartsAim", back: 60, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "hornet",
    chapter: 3,
    kind: "freeze",
    at: "hornetAim",
    gate: press("primary"),
    give: "hornet",
    objective: {
      spec: { type: "hitDummy", item: "hornet", count: 2, distinct: true },
      by: "hornetOut",
      retry: { zone: "hornetAim", back: 60, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "gatling",
    chapter: 3,
    kind: "freeze",
    at: "gatlingAim",
    gate: { kind: "press", any: ["primary"], hold: true },
    give: "gatling",
    objective: {
      spec: { type: "hitDummy", item: "gatling", count: 6 },
      by: "gatlingOut",
      retry: { zone: "gatlingAim", back: 60, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "lookBack",
    chapter: 3,
    kind: "freeze",
    at: "lookBackAim",
    gate: CONFIRM,
    give: "missile",
    aim: true,
    objective: {
      spec: { type: "hitDummy", item: "missile", count: 1 },
      by: "lookBackOut",
      retry: { zone: "lookBackAim", back: 120, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "tailgunner",
    chapter: 3,
    kind: "freeze",
    at: "tailAim",
    gate: press("primary"),
    give: "tailgunner",
    objective: {
      spec: { type: "hitDummy", item: "tailgunner", count: 1 },
      by: "tailOut",
      retry: { zone: "tailAim", back: 120, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "chainShot",
    chapter: 3,
    since: 2,
    kind: "freeze",
    at: "chainAim",
    gate: CONFIRM,
    give: "chainshot",
    aim: true,
    objective: {
      spec: { type: "hitDummy", item: "chainshot", count: 1 },
      by: "chainOut",
      retry: { zone: "chainAim", back: 60, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "chainPair",
    chapter: 3,
    since: 2,
    kind: "freeze",
    at: "pairAim",
    gate: CONFIRM,
    give: "chainshot",
    aim: true,
    objective: {
      spec: { type: "chainPair" },
      by: "pairOut",
      retry: { zone: "pairAim", back: 60, speedKmh: 60, max: 3 },
    },
  },

  {
    // v26: no aim needed: the missile climbs straight up and picks the best-placed other racer, the Rookie (the only one),
    // wherever it is: it is left where it stands (holding on the grid, far away), which is the lesson. A press may fire from the card
    id: "skyhammer",
    chapter: 3,
    since: 3,
    kind: "freeze",
    at: "pairOut",
    gate: press("primary"),
    give: "skyhammer",
    objective: { spec: { type: "rookieHit", item: "skyhammer" }, timeoutS: 12, maxAttempts: DEFAULT_ROOKIE_ATTEMPTS },
  },
  // the defender's side, info only
  {
    id: "skyDefence",
    chapter: 3,
    since: 3,
    kind: "freeze",
    at: "pairOut",
    gate: CONFIRM,
  },

  // ------------------------------------------------------------------ chapter 4: front items
  {
    id: "frontFire",
    chapter: 4,
    since: 2,
    kind: "freeze",
    at: "frontIntro",
    gate: CONFIRM,
    give: "grapple",
    spot: "front",
  },
  {
    id: "harpoon",
    chapter: 4,
    since: 2,
    kind: "freeze",
    at: "harpoonAim",
    gate: CONFIRM,
    give: "grapple",
    aim: true,
    objective: {
      spec: { type: "harpoonTow" },
      by: "harpoonOut",
      retry: { zone: "harpoonAim", back: 60, speedKmh: 60, max: 3 },
    },
  },
  {
    id: "breakFree",
    chapter: 4,
    since: 2,
    kind: "freeze",
    at: "breakIn",
    gate: CONFIRM,
    setup: { rookie: "follow" },
    rookieFire: "grapple",
    rookieHoldFront: true,
    // the Rookie's line reels it in to a ram within ~1.5 s: it harpoons again and again along the stretch
    rookieRefire: 12,
    objective: {
      spec: { type: "tetherBroken", cause: "slip" },
      by: "breakOut",
      retry: { zone: "breakIn", back: 60, speedKmh: 70, max: 3 },
    },
  },
  {
    id: "anchor",
    chapter: 4,
    since: 2,
    kind: "freeze",
    at: "anchorIn",
    gate: CONFIRM,
    give: "grapple",
    aim: true,
    objective: {
      spec: { type: "anchorSwing", degrees: 70 },
      by: "anchorOut",
      retry: { zone: "anchorIn", back: 70, speedKmh: 55, max: 3 },
    },
  },
  {
    id: "ramPlate",
    chapter: 4,
    since: 2,
    kind: "freeze",
    at: "ramZone",
    gate: CONFIRM,
    give: "ramplate",
    spot: "slots",
    objective: {
      spec: { type: "hitDummy", item: "ramplate", count: 1 },
      by: "ramOut",
      retry: { zone: "ramZone", back: 60, speedKmh: 60, max: 3 },
    },
  },

  // ------------------------------------------------------------------ chapter 5: rear and passive items
  {
    id: "rookie",
    chapter: 5,
    since: 2,
    kind: "freeze",
    at: "rookieIntro",
    gate: CONFIRM,
    setup: { rookie: "follow" },
  },
  {
    id: "oil",
    chapter: 5,
    kind: "freeze",
    at: "oilDrop",
    gate: press("secondary"),
    give: "oil",
    objective: { spec: { type: "rookieHit", item: "oil" }, timeoutS: 7, maxAttempts: DEFAULT_ROOKIE_ATTEMPTS },
  },
  {
    id: "spikes",
    chapter: 5,
    kind: "freeze",
    at: "spikesDrop",
    gate: press("secondary"),
    give: "spikes",
    objective: { spec: { type: "rookieHit", item: "spikes" }, timeoutS: 7, maxAttempts: DEFAULT_ROOKIE_ATTEMPTS },
  },
  {
    id: "mine",
    chapter: 5,
    kind: "freeze",
    at: "mineDrop",
    gate: press("secondary"),
    give: "mine",
    objective: { spec: { type: "rookieHit", item: "mine" }, timeoutS: 7, maxAttempts: DEFAULT_ROOKIE_ATTEMPTS },
  },
  {
    id: "barrier",
    chapter: 5,
    kind: "freeze",
    at: "barrierDrop",
    gate: press("secondary"),
    give: "barrier",
    objective: { spec: { type: "rookieHit", item: "barrier" }, timeoutS: 7, maxAttempts: DEFAULT_ROOKIE_ATTEMPTS },
  },
  {
    id: "flares",
    chapter: 5,
    kind: "freeze",
    at: "flaresZone",
    freezeOn: "missileWarning",
    gate: { kind: "press", any: ["secondary"], only: true },
    give: "flares",
    rookieFire: "missile",
    rookieRefire: 2,
    objective: { spec: { type: "missileDecoyed" }, timeoutS: 6, maxAttempts: DEFAULT_ROOKIE_ATTEMPTS },
  },
  {
    id: "smoke",
    chapter: 5,
    since: 2,
    kind: "freeze",
    at: "smokeZone",
    freezeOn: "missileWarning",
    gate: { kind: "press", any: ["secondary"], only: true },
    give: "smoke",
    rookieFire: "missile",
    rookieRefire: 2,
    objective: { spec: { type: "lockBroken" }, timeoutS: 7, maxAttempts: DEFAULT_ROOKIE_ATTEMPTS },
  },
  { id: "smokeLookBack", chapter: 5, since: 2, kind: "hint", at: "smokeBack" },
  {
    id: "rearGuard",
    chapter: 5,
    kind: "freeze",
    at: "guardZone",
    gate: CONFIRM,
    give: "rearguard",
    spot: "slots",
    rookieFire: "missile",
    rookieRefire: 1,
    strike: true,
    objective: { spec: { type: "shieldHit" } },
  },
  {
    id: "boost",
    chapter: 5,
    kind: "freeze",
    at: "boostZone",
    gate: { kind: "press", any: ["secondary"], hold: true },
    give: "boost",
    setup: { rookie: "park" },
    objective: {
      spec: { type: "boostSeconds", seconds: 1 },
      by: "boostOut",
      retry: { zone: "boostZone", back: 60, speedKmh: 60, max: 3 },
    },
  },

  // ------------------------------------------------------------------ chapter 6: survival
  {
    id: "damage",
    chapter: 6,
    kind: "freeze",
    at: "damageZone",
    gate: CONFIRM,
    spot: "damage",
    setup: { health: 0.35, frontDamage: 0.6 },
  },
  {
    id: "repair",
    chapter: 6,
    kind: "objective",
    at: "repairIn",
    objective: {
      spec: { type: "repaired" },
      by: "repairOut",
      retry: { zone: "repairIn", back: 50, speedKmh: 50, max: 2 },
    },
  },
  { id: "reset", chapter: 6, kind: "freeze", at: "resetZone", gate: press("reset") },
  { id: "scoreboard", chapter: 6, kind: "hint", at: "scoreZone", spot: "scoreboard" },
  // ------------------------------------------------------------------ chapter 7: world hazards (v31, tutorial version 4)
  {
    // a train on a timetable: the lights flash 6 s ahead of it. Wait behind the line, cross when the road is clear
    id: "crossing",
    chapter: 7,
    since: 4,
    kind: "freeze",
    at: "crossIn",
    gate: CONFIRM,
    objective: {
      spec: { type: "reach" },
      by: "crossOut",
      retry: { zone: "crossIn", back: 40, speedKmh: 60, max: 3 },
    },
  },
  {
    // standing water: above about 100 km/h the tyres float. Slow down before the puddle (checked where it starts)
    id: "puddle",
    chapter: 7,
    since: 4,
    kind: "freeze",
    at: "puddleWarn",
    gate: CONFIRM,
    objective: {
      spec: { type: "speedBelowAt", kmh: 95 },
      by: "puddleIn",
      retry: { zone: "puddleWarn", back: 60, speedKmh: 125, max: 3 },
    },
  },
  {
    // a gap with no road: the run-up pushes the car to the speed that clears it; keep to the middle and do not brake
    id: "jump",
    chapter: 7,
    since: 4,
    kind: "freeze",
    at: "jumpIn",
    gate: CONFIRM,
    objective: {
      spec: { type: "reach" },
      by: "jumpOut",
      retry: { zone: "jumpIn", back: 40, speedKmh: 70, max: 3 },
    },
  },
  {
    // boulders fall from the bluff on a timetable: the reticles on the road show where they land
    id: "rockfall",
    chapter: 7,
    since: 4,
    kind: "freeze",
    at: "rockIn",
    gate: CONFIRM,
    objective: {
      spec: { type: "reach" },
      by: "rockOut",
      retry: { zone: "rockIn", back: 60, speedKmh: 60, max: 3 },
    },
  },
  // v24 round 3: the playground. Passing this step starts "playground mode" (TutorialDirector): boxes give every item in turn,
  // no objectives / cards / retries, the Rookie drives as a target; the `finish` step ends the tutorial at the line
  {
    id: PLAYGROUND_STEP_ID,
    chapter: 7,
    runFrame: true,
    kind: "freeze",
    at: "playground",
    gate: CONFIRM,
    setup: { rookie: "follow" },
  },
  { id: "finish", chapter: 7, runFrame: true, kind: "objective", at: null, objective: { spec: { type: "finish" } } },
];

/** Tutorial timing and tolerances (kept here, not in TUNING: nothing else reads them). */
export const TUTORIAL_TUNING = {
  /** Seconds the world takes to slow to a stop before a freeze, and to speed up again after it. */
  easeS: 0.25,
  /** A gate press counts only once the card has been fully up this long (seconds). */
  minCardS: 0.5,
  /** Seconds a hint toast stays up. */
  hintS: 4.5,
  /** Seconds the "Let's try that again" fade takes (the teleport happens at its midpoint). */
  retryFadeS: 0.8,
  /** The Rookie follows the player's own path this far behind (metres), at the player's speed minus this (km/h). */
  rookieGapM: 30,
  rookieSlowerKmh: 5,
} as const;

/** v24: a step without a `retry` stretch has its checkpoint this far before its zone (metres), and the car is put there at this speed. */
export const CHECKPOINT_BACK_M = 60;
export const CHECKPOINT_KMH = 60;

/** A place on the lap the player is put back to (Reset, a wreck, a restart): lap distance and speed. */
export interface StepCheckpoint {
  s: number;
  kmh: number;
}

/**
 * The checkpoint of a step (pure): the objective's `retry` point; else, for a step with an `at` zone, `CHECKPOINT_BACK_M`
 * before that zone at `CHECKPOINT_KMH`; a step with `at: null` uses the place the previous step was finished (`lastFinishS`;
 * null = nothing finished yet, so no checkpoint).
 */
export function stepCheckpoint(
  step: TutorialStep,
  zoneOf: (id: TutorialZoneId) => number,
  lastFinishS: number | null,
): StepCheckpoint | null {
  const r = step.objective?.retry;
  if (r) return { s: zoneOf(r.zone) - r.back, kmh: r.speedKmh };
  if (step.at !== null) return { s: zoneOf(step.at) - CHECKPOINT_BACK_M, kmh: CHECKPOINT_KMH };
  return lastFinishS === null ? null : { s: lastFinishS, kmh: CHECKPOINT_KMH };
}

/** The steps a tutorial run plays: the whole script, or the short "New items" run. */
export function tutorialStepsFor(run?: TutorialRun, seenVersion = 0): readonly TutorialStep[] {
  return run === "newItems" ? newItemSteps(seenVersion) : TUTORIAL_STEPS;
}

/**
 * The "New items" run for a player who has seen tutorial version `seenVersion` (missing / 0 / 1 = the original tutorial; a step without `since` is never new):
 * the steps added since (`since` > seen) in script order, plus the run's framing (`runFrame`: playground, finish). Nothing
 * new = an empty list (no framing alone).
 */
export function newItemSteps(seenVersion: number): readonly TutorialStep[] {
  const fresh = TUTORIAL_STEPS.filter((st) => (st.since ?? 0) > seenVersion);
  return fresh.length === 0 ? [] : TUTORIAL_STEPS.filter((st) => st.runFrame || (st.since ?? 0) > seenVersion);
}
