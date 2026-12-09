// The tutorial curriculum as data (docs/PLAN-v16-tutorial.md). Pure and DOM-free: the TutorialDirector (sim side) runs
// it, tutorialText.ts gives each step its words per input device, the Training Grounds map supplies the zones.
// Steps run strictly in order. A step becomes current when the previous one is done; it then waits for its zone.
import type { Action } from "../input/bindings";
import type { ItemId } from "../types";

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
  // chapter 4: rear and passive items
  "rookieIntro",
  "oilDrop",
  "spikesDrop",
  "mineDrop",
  "barrierDrop",
  "flaresZone",
  "guardZone",
  "ramZone",
  "ramOut",
  "boostZone",
  "boostOut",
  // chapter 5: survival
  "damageZone",
  "repairIn",
  "repairOut",
  "resetZone",
  "scoreZone",
] as const;

export type TutorialZoneId = (typeof TUTORIAL_ZONE_IDS)[number];

export type TutorialChapter = 1 | 2 | 3 | 4 | 5;

export const CHAPTER_TITLES: Record<TutorialChapter, string> = {
  1: "Driving",
  2: "Handling",
  3: "Roof weapons",
  4: "Rear and passive items",
  5: "Survival",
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
  { kind: "press"; all?: readonly Action[]; any?: readonly Action[]; hold?: boolean } | { kind: "confirm" };

export type ObjectiveSpec =
  /** Reach this speed (km/h). */
  | { type: "speedAtLeast"; kmh: number }
  /** Fail once the car has been off the road for more than this many seconds in total during the step. */
  | { type: "stayOnRoad"; maxOffRoadS: number }
  /** Evaluated when the car reaches the rule's `by` zone: the speed must be below this (km/h). */
  | { type: "speedBelowAt"; kmh: number }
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
  /** The Boost item burned for this many seconds in total. */
  | { type: "boostSeconds"; seconds: number }
  /** The player drove through a repair kit (health back to full). */
  | { type: "repaired" }
  /** The player crossed the finish line (the tutorial ends). */
  | { type: "finish" };

export interface ObjectiveRule {
  spec: ObjectiveSpec;
  /** Deadline zone: not done when the car reaches it = failed (speedBelowAt is evaluated there instead). */
  by?: TutorialZoneId;
  /** Seconds after the step started (resume / zone): not done by then = passed anyway (scripted events that may miss). */
  timeoutS?: number;
  /**
   * On failure: teleport the car to `back` metres before `zone` at `speedKmh` along the road and run the step again
   * (its freeze included). After `max` failures the step passes anyway. Without retry, a failure just passes.
   */
  retry?: { zone: TutorialZoneId; back: number; speedKmh: number; max: number };
}

/** HUD parts a card can spotlight (Hud.screenRect). */
export type HudSpot = "slots" | "damage" | "minimap" | "scoreboard";

export interface TutorialStep {
  /** Stable id: tutorialText keys its words on it. */
  id: string;
  chapter: TutorialChapter;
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
  /** HUD part to spotlight on the card. */
  spot?: HudSpot;
  /** World changes at the step's start: player health (fraction of max) and front damage (0..1), Rookie mode. */
  setup?: { health?: number; frontDamage?: number; rookie?: "follow" | "park" };
  /** The Rookie is handed this item and fires it: at `at` when the step has `freezeOn`, else when the freeze ends
   *  (or at the start for a non-freeze step). */
  rookieFire?: ItemId;
  objective?: ObjectiveRule;
}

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
      spec: { type: "speedBelowAt", kmh: 55 },
      by: "hairpinIn",
      retry: { zone: "brakeBoard", back: 80, speedKmh: 95, max: 2 },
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
      retry: { zone: "seekerAim", back: 60, speedKmh: 60, max: 2 },
    },
  },
  {
    id: "darts",
    chapter: 3,
    kind: "freeze",
    at: "dartsAim",
    gate: press("primary"),
    give: "darts",
    objective: {
      spec: { type: "hitDummy", item: "darts", count: 1 },
      by: "dartsOut",
      retry: { zone: "dartsAim", back: 60, speedKmh: 60, max: 2 },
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
      retry: { zone: "hornetAim", back: 60, speedKmh: 60, max: 1 },
    },
  },
  {
    id: "gatling",
    chapter: 3,
    kind: "freeze",
    at: "gatlingAim",
    gate: { kind: "press", any: ["primary"], hold: true },
    give: "gatling",
    objective: { spec: { type: "hitDummy", item: "gatling", count: 10 }, by: "gatlingOut" },
  },
  {
    id: "lookBack",
    chapter: 3,
    kind: "freeze",
    at: "lookBackAim",
    gate: { kind: "press", all: ["lookBack", "primary"] },
    give: "missile",
    objective: {
      spec: { type: "hitDummy", item: "missile", count: 1 },
      by: "lookBackOut",
      retry: { zone: "lookBackAim", back: 120, speedKmh: 60, max: 1 },
    },
  },
  {
    id: "tailgunner",
    chapter: 3,
    kind: "freeze",
    at: "tailAim",
    gate: press("primary"),
    give: "tailgunner",
    objective: { spec: { type: "hitDummy", item: "tailgunner", count: 1 }, by: "tailOut" },
  },

  // ------------------------------------------------------------------ chapter 4: rear and passive items
  { id: "rookie", chapter: 4, kind: "freeze", at: "rookieIntro", gate: CONFIRM, setup: { rookie: "follow" } },
  {
    id: "oil",
    chapter: 4,
    kind: "freeze",
    at: "oilDrop",
    gate: press("secondary"),
    give: "oil",
    objective: { spec: { type: "rookieHit", item: "oil" }, timeoutS: 7 },
  },
  {
    id: "spikes",
    chapter: 4,
    kind: "freeze",
    at: "spikesDrop",
    gate: press("secondary"),
    give: "spikes",
    objective: { spec: { type: "rookieHit", item: "spikes" }, timeoutS: 7 },
  },
  {
    id: "mine",
    chapter: 4,
    kind: "freeze",
    at: "mineDrop",
    gate: press("secondary"),
    give: "mine",
    objective: { spec: { type: "rookieHit", item: "mine" }, timeoutS: 7 },
  },
  {
    id: "barrier",
    chapter: 4,
    kind: "freeze",
    at: "barrierDrop",
    gate: press("secondary"),
    give: "barrier",
    objective: { spec: { type: "rookieHit", item: "barrier" }, timeoutS: 7 },
  },
  {
    id: "flares",
    chapter: 4,
    kind: "freeze",
    at: "flaresZone",
    freezeOn: "missileWarning",
    gate: press("secondary"),
    give: "flares",
    rookieFire: "missile",
    objective: { spec: { type: "missileDecoyed" }, timeoutS: 6 },
  },
  {
    id: "rearGuard",
    chapter: 4,
    kind: "freeze",
    at: "guardZone",
    gate: CONFIRM,
    give: "rearguard",
    spot: "slots",
    rookieFire: "darts",
    objective: { spec: { type: "shieldHit" }, timeoutS: 6 },
  },
  {
    id: "ramPlate",
    chapter: 4,
    kind: "freeze",
    at: "ramZone",
    gate: CONFIRM,
    give: "ramplate",
    spot: "slots",
    objective: { spec: { type: "hitDummy", item: "ramplate", count: 1 }, by: "ramOut" },
  },
  {
    id: "boost",
    chapter: 4,
    kind: "freeze",
    at: "boostZone",
    gate: { kind: "press", any: ["secondary"], hold: true },
    give: "boost",
    setup: { rookie: "park" },
    objective: { spec: { type: "boostSeconds", seconds: 1 }, by: "boostOut" },
  },

  // ------------------------------------------------------------------ chapter 5: survival
  {
    id: "damage",
    chapter: 5,
    kind: "freeze",
    at: "damageZone",
    gate: CONFIRM,
    spot: "damage",
    setup: { health: 0.35, frontDamage: 0.6 },
  },
  {
    id: "repair",
    chapter: 5,
    kind: "objective",
    at: "repairIn",
    objective: {
      spec: { type: "repaired" },
      by: "repairOut",
      retry: { zone: "repairIn", back: 50, speedKmh: 50, max: 2 },
    },
  },
  { id: "reset", chapter: 5, kind: "freeze", at: "resetZone", gate: press("reset") },
  { id: "scoreboard", chapter: 5, kind: "hint", at: "scoreZone", spot: "scoreboard" },
  { id: "finish", chapter: 5, kind: "objective", at: null, objective: { spec: { type: "finish" } } },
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
