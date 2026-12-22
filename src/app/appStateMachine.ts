// The app state machine as a pure reducer: transition(state, event) -> state. No side effects;
// App performs them (create/dispose sessions, pause the sim, persist settings) around dispatching.
// An event that is not valid in the current state returns the same state object.
import type { LobbyInfo, PlayerId } from "../net/protocol";
import type { AppState, MenuScreen, RaceResult, RaceSetup } from "./AppState";

export type AppEvent =
  | { type: "showMenu"; screen?: MenuScreen }
  | { type: "startRace"; setup: RaceSetup }
  | { type: "raceReady" }
  /** `message`: shown on the main menu (absent: a silent return). */
  | { type: "loadFailed"; message?: string }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "openPauseSettings" }
  | { type: "closePauseSettings" }
  /** `completed`: a tutorial race's finished step ids (RaceSession.tutorial.view.completed); ignored by other modes. */
  | { type: "finish"; result: RaceResult; completed?: readonly string[] }
  | { type: "restart" }
  | { type: "quit" }
  /** Online: the server sent lobby state (first one after connecting, or any change). */
  | { type: "lobbyUpdate"; lobby: LobbyInfo; playerId: PlayerId }
  /** Online: leave the results screen for the lobby (a spectator: also leave the race it watches). */
  | { type: "backToLobby"; lobby: LobbyInfo; playerId: PlayerId }
  /** Online: a non-fatal server error (not host, race running...). */
  | { type: "lobbyError"; message: string }
  /** Online: the connection ended; back to the main menu with the reason. */
  | { type: "disconnected"; message: string }
  /** Online: the player left the server on purpose. */
  | { type: "leaveOnline" };

/** The race runs on a server (online multiplayer, or an online sandbox scenario). */
export function isOnlineSetup(setup: RaceSetup): boolean {
  return setup.mode === "multiplayer" || (setup.mode === "sandbox" && setup.sandbox?.def.mode === "online");
}

function isOnline(state: AppState): boolean {
  return "setup" in state && isOnlineSetup(state.setup);
}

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
      return state.kind === "loading"
        ? { kind: "menu", screen: "main", ...(event.message ? { notice: event.message } : {}) }
        : state;
    case "pause":
      return state.kind === "race" ? { kind: "paused", setup: state.setup, screen: "pause" } : state;
    case "resume":
      return state.kind === "paused" ? { kind: "race", setup: state.setup } : state;
    case "openPauseSettings":
      return state.kind === "paused" && state.screen === "pause" ? { ...state, screen: "settings" } : state;
    case "closePauseSettings":
      return state.kind === "paused" && state.screen === "settings" ? { ...state, screen: "pause" } : state;
    case "finish":
      if ("setup" in state && state.setup.mode === "sandbox") return state; // the sandbox panel shows the runner's results
      if (state.kind === "race" && state.setup.mode === "tutorial")
        return { kind: "tutorialDone", setup: state.setup, completed: event.completed ?? [] };
      if (state.kind === "race" || (state.kind === "paused" && state.setup.mode === "multiplayer"))
        return { kind: "results", setup: state.setup, result: event.result };
      return state;
    case "restart": {
      const setup = setupOf(state);
      return setup ? { kind: "loading", setup } : state;
    }
    case "quit":
      return setupOf(state) || state.kind === "lobby" ? { kind: "menu", screen: "main" } : state;
    case "lobbyUpdate":
      if (state.kind === "menu" || state.kind === "lobby")
        return { kind: "lobby", lobby: event.lobby, playerId: event.playerId };
      // The server is back in the lobby phase while we are still in a race (it was aborted): follow it. Results stay up.
      if (isOnline(state) && state.kind !== "results" && event.lobby.phase === "lobby")
        return { kind: "lobby", lobby: event.lobby, playerId: event.playerId };
      return state;
    case "backToLobby":
      // from the results; a spectator also from watching (loading, race, the pause menu)
      return (state.kind === "results" && isOnline(state)) ||
        ((state.kind === "loading" || state.kind === "race" || state.kind === "paused") && !!state.setup.spectator)
        ? { kind: "lobby", lobby: event.lobby, playerId: event.playerId }
        : state;
    case "lobbyError":
      return state.kind === "lobby" ? { ...state, error: event.message } : state;
    case "disconnected":
      return state.kind === "boot" ? state : { kind: "menu", screen: "main", notice: event.message };
    case "leaveOnline":
      return state.kind === "lobby" || isOnline(state) ? { kind: "menu", screen: "multiplayer" } : state;
  }
}
