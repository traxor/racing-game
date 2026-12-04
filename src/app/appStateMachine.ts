// The app state machine as a pure reducer: transition(state, event) -> state. No side effects;
// App performs them (create/dispose sessions, pause the sim, persist settings) around dispatching.
// An event that is not valid in the current state returns the same state object.
import type { AppState, MenuScreen, RaceResult, RaceSetup } from "./AppState";

export type AppEvent =
  | { type: "showMenu"; screen?: MenuScreen }
  | { type: "startRace"; setup: RaceSetup }
  | { type: "raceReady" }
  | { type: "loadFailed" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "openPauseSettings" }
  | { type: "closePauseSettings" }
  | { type: "finish"; result: RaceResult }
  | { type: "restart" }
  | { type: "quit" };

/** The setup of the race the state belongs to, if any. */
export function setupOf(state: AppState): RaceSetup | null {
  return "setup" in state ? state.setup : null;
}

export function transition(state: AppState, event: AppEvent): AppState {
  switch (event.type) {
    case "showMenu":
      return { kind: "menu", screen: event.screen ?? "main" };
    case "startRace":
      return { kind: "loading", setup: event.setup };
    case "raceReady":
      return state.kind === "loading" ? { kind: "race", setup: state.setup } : state;
    case "loadFailed":
      return state.kind === "loading" ? { kind: "menu", screen: "main" } : state;
    case "pause":
      return state.kind === "race" ? { kind: "paused", setup: state.setup, screen: "pause" } : state;
    case "resume":
      return state.kind === "paused" ? { kind: "race", setup: state.setup } : state;
    case "openPauseSettings":
      return state.kind === "paused" && state.screen === "pause" ? { ...state, screen: "settings" } : state;
    case "closePauseSettings":
      return state.kind === "paused" && state.screen === "settings" ? { ...state, screen: "pause" } : state;
    case "finish":
      return state.kind === "race" ? { kind: "results", setup: state.setup, result: event.result } : state;
    case "restart": {
      const setup = setupOf(state);
      return setup ? { kind: "loading", setup } : state;
    }
    case "quit":
      return setupOf(state) ? { kind: "menu", screen: "main" } : state;
  }
}
