// The kill cam state machine (v38). Pure reducer: idle -> armed (own wreck seen) -> playing -> ending (the respawn, a hard
// cut) -> idle. The respawn is never delayed: `respawned` goes to ending from every state, and nothing here holds the car.
import { TUNING } from "../config/tuning";

export type ReplayPhase = "idle" | "armed" | "playing" | "ending";

export type ReplayEvt =
  | { type: "wreck"; enabled: boolean; spectating: boolean; raceActive: boolean; sinceLastS: number }
  | { type: "clipReady" }
  /** The clip played to its end. */
  | { type: "clipEnded" }
  | { type: "respawned" }
  | { type: "raceEnded" }
  | { type: "spectateStarted" }
  | { type: "tick"; dt: number }
  | { type: "disabled" };

export interface ReplayState {
  phase: ReplayPhase;
  /** Seconds in the current phase. */
  t: number;
  /** Seconds since the last kill cam began (large when none). */
  sinceLastS: number;
}

export const REPLAY_IDLE: ReplayState = { phase: "idle", t: 0, sinceLastS: 1e9 };

export function replayReduce(s: ReplayState, e: ReplayEvt): ReplayState {
  const R = TUNING.replay;
  switch (e.type) {
    case "wreck":
      if (s.phase !== "idle") return s;
      if (!e.enabled || e.spectating || !e.raceActive || e.sinceLastS < R.minGapS) return s;
      return { phase: "armed", t: 0, sinceLastS: s.sinceLastS };
    case "clipReady":
      return s.phase === "armed" ? { phase: "playing", t: 0, sinceLastS: 0 } : s;
    case "clipEnded":
      return s.phase === "playing" ? { ...s, phase: "ending", t: 0 } : s;
    case "respawned":
    case "raceEnded":
    case "spectateStarted":
    case "disabled":
      return s.phase === "idle" ? s : { ...s, phase: "ending", t: 0 };
    case "tick": {
      const next = { ...s, t: s.t + e.dt, sinceLastS: s.sinceLastS + e.dt };
      if (s.phase === "ending" && next.t >= R.endCutS) return { phase: "idle", t: 0, sinceLastS: next.sinceLastS };
      return next;
    }
  }
}
