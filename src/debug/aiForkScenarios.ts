// Scenarios of the v33 bot fixes that need a race: hazard awareness across a respawn, shared-road objects and cars of the other
// road on a map with route branches (Container Port), and Tower Bridge's conditional jump (Thames Reach). Each run is a lone bot (or
// one bot and parked cars) on a session of its own, headless and deterministic (fixed ticks, seeded bots, no clock). Used by the
// `ai:` suite (aiScenarios.ts) and by scripts/probes/aiForks.ts.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { racingLine } from "../ai/RacingLine";
import type { BotDifficulty } from "../ai/types";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { MapDefinition } from "../maps/types";
import { RaceSession } from "../race/RaceSession";
import { routeView } from "../track/routeViews";
import type { RacerSpec } from "../types";
import type { CarClassId } from "../vehicle/CarClass";

const DT = TUNING.sim.fixedDt;
const CP = "container-port";
/** A respawn puts the bot this far before the slick (m). */
const BACK_M = 60;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

const wrap = (d: number, L: number): number => ((d % L) + L) % L;

/** Container Port without its cranes and carriers: the cranes shut a lane by the clock and override the bot's choice at a fork. */
function quietMap(id: string): MapDefinition {
  const m = getMap(id)!;
  return id === CP ? { ...m, events: [], phases: [] } : m;
}

async function lone(
  ctx: Ctx,
  map: string,
  difficulty: BotDifficulty,
  extra: RacerSpec[] = [],
  cls: CarClassId = "striker",
): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: quietMap(map),
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "bot", control: "ai", carClass: cls, ai: { difficulty } }, ...extra],
    gridSeed: 1,
    dummies: false,
    laps: 3,
  });
}

/** The bot's route chooser, to make its choice at a fork (the choice is the bot's own: a seeded preference plus the predicted lap times). */
function chooser(s: RaceSession): { pref: number[]; piece: number } {
  return (s.botOf(0) as unknown as { routes: { pref: number[]; piece: number } }).routes;
}

/** Puts racer `i` at lap distance `arc` on the racing line (main road) at `speed` m/s, heading along the road. */
function put(s: RaceSession, i: number, arc: number, speed: number, lateral?: number): void {
  const track = s.track;
  const line = racingLine(track);
  const L = track.length;
  const lat = lateral ?? line.offset[Math.round(wrap(arc, L) / (L / line.n)) % line.n]!;
  const sp = track.spotAt(wrap(arc, L), lat, 0);
  s.debug.teleportCar(i, sp.position.x, sp.position.z, sp.heading, speed);
}

// ------------------------------------------------------------------------------------------------ hazard seen, then respawned

export interface HazardRun {
  /** A wheel of the bot touched the hazard after the respawn. */
  touched: boolean;
  /** Closest approach of the car's centre to the hazard's centre after the respawn (m). */
  clearanceM: number;
  /** The route piece the bot drove when it passed the hazard (0 = main). */
  piece: number;
}

/**
 * Hazard blindness after a respawn: a lone bot drives the oval for a long time (its tactics clock runs on), a slick is dropped on its line
 * ahead, the bot has seen it, and is put 170 m back (a respawn: it forgets its driving state, the tactics clock starts again at 0). It must
 * know the slick again and steer round it.
 */
export async function runRespawnHazard(ctx: Ctx, difficulty: BotDifficulty): Promise<HazardRun> {
  const s = await lone(ctx, "test-oval", difficulty);
  try {
    const d = s.debug;
    const track = s.track;
    const L = track.length;
    const line = racingLine(track);
    d.reset({ laps: 9 });
    const car = s.racers[0]!;
    let started = -1;
    let hz: { x: number; z: number; arc: number } | null = null;
    let respawned = false;
    let touched = false;
    let best = Infinity;
    for (let t = 0; t < 60 * 90; t++) {
      d.advance(DT);
      const near = track.nearest(car.position);
      if (started < 0) {
        // a long run first (more than 30 s of racing: the awareness stamps of the first pass lie far in the clock's future after the respawn)
        if (t > 60 * 35 && car.speedKmh >= 70 && near.progress * L < 100) {
          started = t;
          const a = near.progress * L + 110;
          const sp = track.spotAt(a % L, line.offset[Math.round(((a % L) / L) * line.n) % line.n]!, 0);
          s.hazards.spawn({
            kind: "oil",
            owner: -1,
            x: sp.position.x,
            y: sp.position.y,
            z: sp.position.z,
            yaw: sp.heading,
          });
          hz = { x: sp.position.x, z: sp.position.z, arc: a % L };
        }
        continue;
      }
      if (!respawned) {
        // the slick is 70 m ahead and the bot has reacted to it: a respawn 170 m back, standing, like the game's (it forgets its driving state)
        if (wrap(hz!.arc - near.progress * L, L) < 70) {
          respawned = true;
          put(s, 0, hz!.arc - BACK_M, 0);
        }
        continue;
      }
      if (car.oil.some((o) => o < 1)) touched = true;
      best = Math.min(best, Math.hypot(car.position.x - hz!.x, car.position.z - hz!.z));
      if (wrap(near.progress * L - hz!.arc, L) < 60 && wrap(near.progress * L - hz!.arc, L) > 20) break;
    }
    return { touched, clearanceM: best, piece: 0 };
  } finally {
    s.dispose();
  }
}

// ------------------------------------------------------------------------------------------------ shared road before a fork

/** Container Port's second fork (C1) has a long trunk before it (289 .. 855 m). */
const FORK = 1;

/** A bot that has chosen the branch of fork `FORK` meets a slick on the shared road 125 m before it (the bot starts inside the commit window, 60 m before the slick). */
export async function runForkOil(ctx: Ctx, difficulty: BotDifficulty): Promise<HazardRun & { chose: boolean }> {
  const s = await lone(ctx, CP, difficulty);
  try {
    const d = s.debug;
    const track = s.track;
    const L = track.length;
    const b = track.branches![FORK]!;
    d.reset({ laps: 3 });
    (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
    chooser(s).pref[FORK] = -1000; // the branch is the shorter route by far
    const arc = b.from - 125;
    // on the bot's own line: the racing line of the branch's view (it swings towards the branch mouth before the fork)
    const bl = racingLine(routeView(track, b.piece));
    const lat = bl.offset[Math.round((arc / L) * bl.n) % bl.n]!;
    const sp = track.spotAt(arc, lat, 0);
    s.hazards.spawn({ kind: "oil", owner: -1, x: sp.position.x, y: sp.position.y, z: sp.position.z, yaw: sp.heading });
    put(s, 0, arc - 60, 8, bl.offset[Math.round(((arc - 60) / L) * bl.n) % bl.n]!);
    const car = s.racers[0]!;
    let touched = false;
    let best = Infinity;
    let piece = -1;
    for (let t = 0; t < 60 * 15; t++) {
      d.advance(DT);
      const arcNow = track.nearest(car.position).progress * L;
      if (arcNow > arc - 40 && piece < 0) piece = s.botOf(0)!.routePiece;
      if (car.oil.some((o) => o < 1)) touched = true;
      best = Math.min(best, Math.hypot(car.position.x - sp.position.x, car.position.z - sp.position.z));
      if (arcNow > b.from + 5 && arcNow < b.from + 100) break;
    }
    return { touched, clearanceM: best, piece, chose: piece === b.piece };
  } finally {
    s.dispose();
  }
}

export interface BoxRun {
  /** The bot drove the route piece asked for at the box row. */
  piece: number;
  /** The bot's loadout got an item on the way. */
  took: boolean;
  /** Closest the car's centre came to a box of the row (m). */
  nearM: number;
}

/**
 * A bot with an empty loadout, 100 m before a row of boxes on the shared road ahead of fork `FORK` (Container Port: 699 m, the line
 * 3 m off the nearest box): does it take one? `branch`: it has chosen the branch (the old code ignored the row then).
 */
export async function runForkBox(ctx: Ctx, difficulty: BotDifficulty, branch: boolean): Promise<BoxRun> {
  const s = await lone(ctx, CP, difficulty);
  try {
    const d = s.debug;
    const track = s.track;
    const L = track.length;
    const b = track.branches![FORK]!;
    d.reset({ laps: 3 });
    chooser(s).pref[FORK] = branch ? -1000 : 1000;
    put(s, 0, 600, 25);
    let piece = -1;
    let took = false;
    let near = Infinity;
    // the row's three boxes (Container Port, 699 m on the trunk, 3 m apart: the racing line runs 3 m from the nearest)
    const boxes = [-3, 0, 3].map((lat) => track.spotAt(699, lat, 0).position);
    for (let t = 0; t < 60 * 8; t++) {
      const sn = d.advance(DT);
      const arcNow = track.nearest(s.racers[0]!.position).progress * L;
      if (arcNow > 690 && piece < 0) piece = s.botOf(0)!.routePiece;
      const ld = sn.racers[0]!.loadout;
      if (ld.roof !== null || ld.front !== null || ld.rear !== null) took = true;
      for (const bx of boxes)
        if (arcNow > 660 && arcNow < 710)
          near = Math.min(near, Math.hypot(s.racers[0]!.position.x - bx.x, s.racers[0]!.position.z - bx.z));
      if (arcNow > b.from - 30) break;
    }
    return { piece, took, nearM: near };
  } finally {
    s.dispose();
  }
}

export interface OtherRoadRun {
  /** Seconds the bot needs from 15 m after the fork to the merge (it drives the main road). */
  seconds: number;
  /** Lowest speed (km/h) on that stretch. */
  minKmh: number;
}

/** A car stands still on the branch lane (`parked`; `onMain`: on the main road instead, the control) beside the main road of Container Port's first fork, the bot drives the main road. */
export async function runOtherRoad(
  ctx: Ctx,
  difficulty: BotDifficulty,
  parked: boolean,
  onMain = false,
): Promise<OtherRoadRun> {
  const s = await lone(
    ctx,
    CP,
    difficulty,
    parked ? [{ name: "parked", control: "external", carClass: "striker" }] : [],
  );
  try {
    const d = s.debug;
    const track = s.track;
    const L = track.length;
    const b = track.branches![0]!;
    d.reset({ laps: 3 });
    (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
    chooser(s).pref[0] = 1000; // the main road
    if (parked) {
      d.setRacerInput(1, null);
      // at the lateral of the bot's own racing line: by frame distance and lateral it stands right in the bot's way
      const arc = (b.from + b.to) / 2 + 20;
      const line = racingLine(track);
      const sp = track.spotAt(arc, line.offset[Math.round((arc / L) * line.n) % line.n]!, 0, onMain ? 0 : b.piece);
      d.teleportCar(1, sp.position.x, sp.position.z, sp.heading, 0);
    }
    put(s, 0, b.from - 40, 25);
    const car = s.racers[0]!;
    let tIn = NaN;
    let minKmh = Infinity;
    for (let t = 0; t < 60 * 30; t++) {
      d.advance(DT);
      const arcNow = track.nearest(car.position).progress * L;
      if (Number.isNaN(tIn) && arcNow > b.from + 15 && arcNow < b.to) tIn = t * DT;
      if (!Number.isNaN(tIn) && arcNow < b.to) minKmh = Math.min(minKmh, car.speedKmh);
      if (!Number.isNaN(tIn) && arcNow >= b.to) return { seconds: t * DT - tIn, minKmh };
    }
    return { seconds: Infinity, minKmh };
  } finally {
    s.dispose();
  }
}

// ------------------------------------------------------------------------------------------------ Tower Bridge

/** Thames Reach's Tower Bridge: the leaves are down (`"down"`, the jump is off: a flat deck) or half raised (`"half"`, the mandatory jump). */
export type BridgeState = "down" | "half";

export interface BridgeRun {
  state: BridgeState;
  /** The state the bridge was in when the bot crossed the lip (the run is invalid when it differs from `state`). */
  atLip: string;
  /** The car's speed (m/s) at the lip. */
  lipSpeed: number;
  /** The speed the jump needs to be cleared (m/s). */
  floorSpeed: number;
  /** Cars wrecked in the fall zone during the run. */
  falls: number;
  /** The car came down beyond the gap (half raised) / drove over (down). */
  crossed: boolean;
  seconds: number;
}

const bridgeState = (s: RaceSession): string =>
  s.debug
    .worldEvents()
    .find((e) => e.id === "tower-bridge")
    ?.detail.split(" ")[1] ?? "";

/** Run-up before the lip (m): long enough to reach the speed the profile asks for; the bot starts at 20 m/s. */
const RUN_UP_M = 330;

/**
 * One bot crosses Tower Bridge. The run starts when the bridge has just entered `state`, set so the bot reaches the lip in the middle of that
 * state's window (the schedule is a pure function of the seed and the tick; the sim waits for the matching moment).
 */
export async function runBridge(
  ctx: Ctx,
  cls: CarClassId,
  difficulty: BotDifficulty,
  state: BridgeState,
): Promise<BridgeRun> {
  const s = await lone(ctx, "thames-reach", difficulty, [], cls);
  try {
    const d = s.debug;
    const track = s.track;
    const L = track.length;
    d.reset({ laps: 2 });
    (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
    const plan = track.jumps![0]!;
    const lip = plan.lip;
    // wait for the state to begin (the first tick it shows), then give the bot a start that reaches the lip at the window's middle
    let guard = 0;
    let prev = bridgeState(s);
    while (guard++ < 60 * 160 && !(bridgeState(s) === state && prev !== state)) {
      prev = bridgeState(s);
      d.advance(DT);
    }
    // down lasts 50 - half seconds; the bot needs ~9 s from the start: the run begins 1 s into the window
    for (let t = 0; t < 60; t++) d.advance(DT);
    put(s, 0, lip - RUN_UP_M, 20);
    const car = s.racers[0]!;
    const t0 = d.snapshot().tick;
    let lipSpeed = 0;
    let atLip = "";
    let crossed = false;
    let passed = false;
    let seconds = 0;
    for (let t = 0; t < 60 * 30; t++) {
      d.advance(DT);
      const arc = track.nearest(car.position).progress * L;
      if (!passed && arc >= lip) {
        passed = true;
        lipSpeed = car.forwardSpeed;
        atLip = bridgeState(s);
      }
      if (arc > plan.landingTo + 15 && arc < lip + 400) {
        crossed = true;
        seconds = (d.snapshot().tick - t0) * DT;
        break;
      }
    }
    const jump = d.jumps()[0]!;
    return { state, atLip, lipSpeed, floorSpeed: jump.vReqKmh / 3.6, falls: jump.falls, crossed, seconds };
  } finally {
    s.dispose();
  }
}
