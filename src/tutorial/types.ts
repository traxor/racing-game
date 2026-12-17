// The tutorial's runtime contract between the sim side (TutorialDirector, owned by RaceSession) and its viewers (the
// DOM TutorialOverlay, the App's pause menu). Pure types.
import type { Action } from "../input/bindings";
import type { TutorialStep } from "./script";

export type TutorialPhase =
  /** The current step waits for its zone (or, freeze steps with `freezeOn`, for the event). */
  | "waiting"
  /** The world is slowing down toward a freeze (`freeze` rises 0 -> 1). */
  | "easingOut"
  /** Frozen: the card is up; the sim does not tick. */
  | "frozen"
  /** The gate was pressed: the world speeds up again (`freeze` falls 1 -> 0). */
  | "easingIn"
  /** The step's objective is running (or a hint is showing). */
  | "active"
  /** "Let's try that again": the fade and teleport of a retry. */
  | "retrying"
  /** Every step done (the finish line was crossed) or the tutorial was skipped. */
  | "finished";

export interface TutorialObjectiveView {
  /** Current value toward the target (km/h, seconds, hits, metres through the way for stayOnRoad / reach). */
  progress: number;
  target: number;
  /** 0..1 for the strip's bar; -1 = no bar. */
  fraction: number;
  /** normal, good (a measure that is already enough, e.g. slow enough), warn (e.g. off the road). */
  tone: "normal" | "good" | "warn";
  /** stayOnRoad: seconds of the off-road allowance left (0 for the others). */
  aux: number;
  done: boolean;
  /** Seconds since the step started (for timeouts). */
  elapsed: number;
}

export interface TutorialNotice {
  /** retry: "Let's try that again"; passAnyway: the step passed after its last failure; done: objective complete. */
  kind: "retry" | "passAnyway" | "done";
  stepId: string;
  /** Seconds since the notice started. */
  age: number;
  /** The step the notice is about (the overlay words a finished objective's strip from it); null when unknown. */
  step: TutorialStep | null;
}

export interface TutorialView {
  /** The current step (null once finished). */
  step: TutorialStep | null;
  stepIndex: number;
  stepCount: number;
  phase: TutorialPhase;
  /** 0..1: how frozen the world is (time scale = 1 - freeze). The overlay dims by it. */
  freeze: number;
  /** Frozen and the card has been up for `minCardS`: a gate press counts now. */
  accepting: boolean;
  /** Gate actions currently held in the frozen input sample (pressed feedback on the card). */
  gateHeld: readonly Action[];
  objective: TutorialObjectiveView | null;
  /** The latest hint toast (null when none is showing). */
  hint: { stepId: string; age: number } | null;
  notice: TutorialNotice | null;
  /** v24: the objective is waiting for the player to use the item and has waited a while: the strip pulses the button glyph. */
  reminder: boolean;
  /** v24: 1 on the first attempt of the current step, +1 per restart (failure, reset, respawn). */
  attempt: number;
  /** Failures of the current step so far. */
  failures: number;
  /** Ids of the steps completed (not skipped, not passed-anyway). */
  completed: readonly string[];
  finished: boolean;
  /** v24 round 3: playground mode (the playground step was passed, the tutorial is not over): boxes give every item in turn, no
   *  objectives, cards or retries; Reset goes to the playground zone; the pause menu reads "Finish tutorial". */
  playground: boolean;
}

/** What RaceSession exposes as `session.tutorial` in a tutorial race (null otherwise). */
export interface TutorialControl {
  /** Live view; read it every frame (the object may be reused, do not keep references to its parts). */
  readonly view: TutorialView;
  /** Continue: Enter key or a tap on the card (the overlay calls this). v24: works on EVERY freeze card once it is accepting
   *  (press cards too: the world resumes and nothing fires). */
  confirm(): void;
  /** Pause menu "Skip this step": the current step counts as passed; a frozen card unfreezes. */
  skipStep(): void;
  /** Pause menu "Skip tutorial": marks the tutorial finished (the App then quits to the menu). */
  skipAll(): void;
}
