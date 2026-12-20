// AI bot contracts: difficulty ids, the resolved per-bot skill and the debug view. Pure data, DOM-free.
import type { WorldAwareness } from "./worldHazards";
import type { LaneClosure } from "../track/TrackLayout";
import type { CarAssist } from "../vehicle/CarClass";

export const BOT_DIFFICULTIES = ["easy", "medium", "hard", "expert"] as const;
export type BotDifficulty = (typeof BOT_DIFFICULTIES)[number];

export function isBotDifficulty(x: unknown): x is BotDifficulty {
  return typeof x === "string" && (BOT_DIFFICULTIES as readonly string[]).includes(x);
}

/** One bot's resolved skill: the TUNING.ai.difficulty row with seeded per-bot jitter applied. */
export interface BotSkill {
  /** Performance bonus of the bot's car (expert only; identity otherwise). Not jittered. */
  assist: CarAssist;
  /** Fraction of the class's skidpad lateral acceleration the bot cornering plan uses (<= 1). */
  gripUsage: number;
  /** Perception delay, ms. */
  reactionMs: number;
  /** Steering noise amplitude (fraction of full lock). */
  steerNoise: number;
  /** Chance per corner of a mistake (late brake / wide line). */
  mistakeRate: number;
  /** Braking point error, +- metres. */
  brakeJitterM: number;
  /** 0..1: willingness to overtake, defend and take risks. */
  aggression: number;
  /** Seconds a bot holds an item waiting for a better moment. */
  itemPatienceS: number;
  /** Max steer change per second (full lock = 1). */
  steerRateLimit: number;
  /** Max throttle/brake change per second (full range = 1). */
  pedalRateLimit: number;
  /** Neuromuscular lag time constant of the steering / of the pedals, ms. */
  steerLagMs: number;
  pedalLagMs: number;
  /** Correlation time of the steering noise (Ornstein-Uhlenbeck), s. */
  noiseTauS: number;
  /** Corner-entry line error, +- metres (seeded per corner). */
  lineErrorM: number;
  /** Throttle noise amplitude (fraction of the pedal range). */
  throttleNoise: number;
  /** Mean braking point shift, metres (negative = brakes earlier than the ideal point). */
  brakeBiasM: number;
  /** Share of the cornering budget not used at top speed (0 = none; a person commits less in fast corners). */
  highSpeedFear: number;
  /** Powerslide tier: 0 = never presses drift; 1 (hard) / 2 (expert) = slides in the zones the baked table (ai/driftTable) lists for that tier. Not jittered. */
  driftUse: number;
  /** Racecraft 0..1 (v25 WP3): interpolates TUNING.ai.tactics.push (overtake threshold, lane-change rate, follow gap, late braking, ...). Easy and medium 0. Not jittered. */
  push: number;
}

/** What the sandbox shows about a bot's brain (placeholder until the controller lands). */
export interface BotDebug {
  /** Name of the current driving state. */
  state: string;
  /** What the bot does about items: none, hold (has an item), aim (a lock, waiting for the shot), fire, dodge. */
  combat: string;
  /** Target lateral offset from the centreline, metres (+ = right). */
  targetOffset: number;
  /** Speed the controller is aiming for, m/s. */
  targetSpeed: number;
  /** The bot's adaptive grip scale (1 = the nominal cornering budget). */
  gripScale: number;
}

/** One speed limit the traffic tactics hold a bot to (m/s) and where it comes from. */
export interface BotHold {
  /** standing-start | emergency | behind | shut | squeeze | crawl | item */
  by: string;
  capMs: number;
}

/** Why a bot does what it does this tick: built on demand for the sim's race trace (debug/raceTrace), never during a race. */
export interface BotWhy {
  /** The tactics' or the recovery's state, as BotDebug.state. */
  state: string;
  /** Every finite speed limit, the lowest (the one in force) first. */
  holds: BotHold[];
  /** What the "behind" limit follows: a car index, "hazard" (a barrier, ...) or null; and the bumper gap to it (m). */
  lead: number | "hazard" | null;
  leadGapM: number;
  /** Offset from the racing line the bot steers now, and the one it is moving to (m, + = right). */
  offsetM: number;
  targetM: number;
  /** The corridor drives the lateral target / found no way through. */
  corridor: boolean;
  shut: boolean;
  /** Out of the racing state: the leg ("rev" / "fwd"), whether the escape is planned, and what started the last unstuck. */
  leg: string | null;
  planned: boolean;
  stuckBy: string;
  /** Speed the profile wants (m/s) and the pedals / steer sent. */
  wantMs: number;
  throttle: number;
  brake: number;
  steer: number;
}

/** What a bot may know about its own race state: the same things the HUD shows a human driver. Scratch, owned by the caller. */
export interface BotRaceView {
  /** The race is on (after GO, before this car's finish). */
  racing: boolean;
  /** The 3-2-1 countdown is running (before GO): the car is held, the bot waits with full throttle ready. */
  countdown: boolean;
  /** Index of the gate this car must pass next. */
  nextCheckpoint: number;
  /** A later gate was crossed while `nextCheckpoint` is still missing. */
  missed: boolean;
  /** The race's wrong-way warning. */
  wrongWay: boolean;
  /** v31: the world events' schedule and this bot's lap distance (race/worldEventMath.ts); absent on maps without events. */
  world?: WorldAwareness | null;
  /** Route pieces a course phase has closed (v31 WP4b): bots never choose them. */
  closedPieces?: ReadonlySet<number>;
  /** Will route piece `piece` be blocked by a crane's container `aheadS` seconds from now (v31 Container Port)? The route choice at a fork asks it for the moment the bot reaches the lane (ai/routes.ts); from / to: the fork's lap range. */
  routeClosedAt?: (piece: number, aheadS: number, from: number, to: number) => boolean;
  /** v32+: is conditional mandatory jump `jumpIndex` (track.jumps order) enabled `aheadS` seconds from now (0 = now)? The bots drive the pinned or the free speed profile by it (ai/jumpState.ts). */
  jumpOn?: (jumpIndex: number, aheadS: number) => boolean;
  /** Lane spans a course phase has closed, and their key (v31 WP4a): the bot drives the racing-line variant that avoids them. */
  closures?: readonly LaneClosure[];
  closureKey?: string;
  /** v0.61.0 arena: the Last car standing safe zone (arena/zone.ts) as the bot should treat it; absent in a race and a KO race, and before it has started. `rLead` = the radius it will have `circleLeadS` from now. */
  arenaZone?: { cx: number; cz: number; r: number; rLead: number } | null;
  /** v32: text of the surface changes a course phase has made ("" = none): the bots look for a puddle the cached line does not know only then. */
  surfaceKey?: string;
}
