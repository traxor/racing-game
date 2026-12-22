// Pure decisions of the per-race audio view (RaceAudio): which cars get an engine voice, how loud the tyres and the wind
// are, which rolling surface plays, how an impact is classified. DOM-free and Babylon-free (unit-tested in Node).
import type { RoadSurfaceKind } from "../maps/types";
import { CUES } from "./sfx/cues";
import type { SfxCueId } from "./sfx/cues";

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------------ nearest engines

export interface EngineCandidate {
  id: number;
  /** Squared distance to the listener, m^2. */
  d2: number;
}

/** Engines for other cars: at most this many run at once. */
export const MAX_OTHER_ENGINES = 3;
/** Beyond this a car is not worth a voice (it would be 30 dB down). */
export const ENGINE_MAX_DISTANCE_M = 230;
/** A newcomer replaces the farthest running engine only when it is this much closer (factor) or this many metres closer. */
export const SWAP_FACTOR = 0.8;
export const SWAP_METRES = 15;

/**
 * Chooses the cars with an engine voice from the previous choice and the current distances, with hysteresis: a running
 * voice stays unless a candidate is clearly closer than the farthest running one (SWAP_FACTOR or SWAP_METRES), or the
 * car is out of range. Returns the new set of ids (`running` is not modified).
 */
export function chooseEngines(
  running: readonly number[],
  candidates: readonly EngineCandidate[],
  max = MAX_OTHER_ENGINES,
): number[] {
  const byId = new Map<number, number>();
  for (const c of candidates) byId.set(c.id, c.d2);
  const maxD2 = ENGINE_MAX_DISTANCE_M * ENGINE_MAX_DISTANCE_M;
  const set: number[] = running.filter((id) => (byId.get(id) ?? Infinity) <= maxD2);
  const sorted = candidates.filter((c) => c.d2 <= maxD2 && !set.includes(c.id)).sort((a, b) => a.d2 - b.d2);
  for (const c of sorted) {
    if (set.length < max) {
      set.push(c.id);
      continue;
    }
    let far = 0;
    for (let i = 1; i < set.length; i++)
      if ((byId.get(set[i]!) ?? Infinity) > (byId.get(set[far]!) ?? Infinity)) far = i;
    const farD = Math.sqrt(byId.get(set[far]!) ?? Infinity);
    const newD = Math.sqrt(c.d2);
    if (newD < farD * SWAP_FACTOR || newD < farD - SWAP_METRES) set[far] = c.id;
    else break; // sorted: later candidates are farther still
  }
  return set;
}

// ------------------------------------------------------------------ tyres, surface, wind

export interface TyreInput {
  /** Speed along the ground, m/s. */
  speed: number;
  /** Sideways speed of the car body, m/s (|lateral slip velocity|). */
  lateral: number;
  forward: number;
  throttle: number;
  braking: boolean;
  drifting: boolean;
  /** Share of grounded wheels (0..1) and of those on the terrain instead of the road (0..1). */
  groundedShare: number;
  offRoadShare: number;
}

/**
 * Squeal and scrub levels 0..1. Squeal: lateral slip speed (a cornering limit slide or a drift), hard braking at speed
 * and a launch spinning the wheels; much quieter off the road. Scrub: the lower, gentler tyre noise of cornering.
 */
export function tyreLevels(t: TyreInput): { squeal: number; scrub: number } {
  return tyreLevelsInto(t, { squeal: 0, scrub: 0 });
}

/** `tyreLevels` writing into `out` (no allocation per call). */
export function tyreLevelsInto<T extends { squeal: number; scrub: number }>(t: TyreInput, out: T): T {
  if (t.groundedShare <= 0) {
    out.squeal = 0;
    out.scrub = 0;
    return out;
  }
  const lat = smooth(2.2, 7.5, Math.abs(t.lateral));
  const drift = t.drifting ? 0.9 * smooth(6, 20, t.speed) : 0;
  const brake = t.braking && t.forward > 12 ? 0.4 * smooth(12, 40, t.forward) : 0;
  const launch = t.throttle > 0.85 && t.forward > 0.5 && t.forward < 9 ? 0.45 * (1 - t.forward / 9) : 0;
  const road = 1 - 0.8 * clamp01(t.offRoadShare);
  const squeal = clamp01(Math.max(lat, drift, brake, launch)) * road * clamp01(t.groundedShare * 1.4);
  const scrub =
    smooth(0.8, 4.5, Math.abs(t.lateral)) * (1 - 0.7 * squeal) * clamp01(t.groundedShare * 1.4) * (0.4 + 0.6 * road);
  out.squeal = squeal;
  out.scrub = scrub;
  return out;
}

export type RollCue = "rollAsphalt" | "rollGravel" | "rollGrass" | "rollConcrete" | "rollIce" | "rollSnow";
export const ROLL_CUES: readonly RollCue[] = [
  "rollAsphalt",
  "rollGravel",
  "rollGrass",
  "rollConcrete",
  "rollIce",
  "rollSnow",
];
export type TerrainSurface = "forest" | "canyon" | "grassland" | "city" | "alpine";

export const emptyRollLevels = (): Record<RollCue, number> => ({
  rollAsphalt: 0,
  rollGravel: 0,
  rollGrass: 0,
  rollConcrete: 0,
  rollIce: 0,
  rollSnow: 0,
});

/**
 * Levels of the rolling loops: the road is asphalt (or the ice lane where the track's surface there is "ice"), the
 * terrain next to it depends on the map's surface (alpine: snow).
 */
export function rollLevels(
  speed: number,
  groundedShare: number,
  offRoadShare: number,
  terrain: TerrainSurface,
  road: RoadSurfaceKind = "asphalt",
  out: Record<RollCue, number> = emptyRollLevels(),
): Record<RollCue, number> {
  out.rollAsphalt = out.rollGravel = out.rollGrass = out.rollConcrete = out.rollIce = out.rollSnow = 0;
  const v = Math.pow(clamp01(speed / 28), 0.7) * clamp01(groundedShare * 1.3);
  const off = clamp01(offRoadShare);
  out[road === "ice" ? "rollIce" : "rollAsphalt"] = v * (1 - off);
  const cue: RollCue =
    terrain === "canyon"
      ? "rollGravel"
      : terrain === "city"
        ? "rollConcrete"
        : terrain === "alpine"
          ? "rollSnow"
          : "rollGrass";
  out[cue] += v * off;
  return out;
}

/** 1 when a car's tyres are on the ice lane (the road there is ice and most wheels are on the road), else 0. */
export function iceLaneTarget(road: RoadSurfaceKind, offRoadShare: number): number {
  return road === "ice" && offRoadShare < 0.5 ? 1 : 0;
}

/** Which slide loop plays: the asphalt squeal, or the ice hiss on the ice lane. */
export function squealCue(road: RoadSurfaceKind, offRoadShare: number): "tyreSqueal" | "iceHiss" {
  return iceLaneTarget(road, offRoadShare) > 0 ? "iceHiss" : "tyreSqueal";
}

/**
 * Ice hiss level 0..1: a hiss-and-crackle that starts at much lower slip than the asphalt squeal (ice never grips, so a
 * little sideways speed already skates), a light skate hiss with speed, braking and wheelspin.
 */
export function iceHissLevel(t: TyreInput): number {
  if (t.groundedShare <= 0) return 0;
  const lat = 0.95 * smooth(0.8, 6, Math.abs(t.lateral));
  const drift = t.drifting ? 0.8 * smooth(6, 20, t.speed) : 0;
  const brake = t.braking && t.forward > 8 ? 0.5 * smooth(8, 35, t.forward) : 0;
  const spin = t.throttle > 0.7 && t.forward > 0.5 && t.forward < 12 ? 0.4 * (1 - t.forward / 12) : 0;
  const skate = 0.16 * smooth(8, 40, t.speed);
  return clamp01(Math.max(lat, drift, brake, spin) + skate) * clamp01(t.groundedShare * 1.4);
}

/**
 * The slide loops of one car given how much of it is on the ice lane (`iceMix` 0..1, smoothed by the caller): the
 * asphalt squeal and the gravelly scrub give way to the ice hiss.
 */
export function tyreLoopLevels(
  t: TyreInput,
  iceMix: number,
  out: { squeal: number; scrub: number; iceHiss: number } = { squeal: 0, scrub: 0, iceHiss: 0 },
): { squeal: number; scrub: number; iceHiss: number } {
  tyreLevelsInto(t, out);
  const ice = clamp01(iceMix);
  out.squeal *= 1 - ice;
  out.scrub *= 1 - 0.6 * ice;
  out.iceHiss = iceHissLevel(t) * ice;
  return out;
}

/** The rain bed's level 0..1 for a rain intensity 0..1 (a drizzle is already audible, a downpour fills the mix). */
export function rainBedLevel(intensity: number): number {
  return Math.pow(clamp01(intensity), 0.8);
}

/** The roof drumming's level 0..1: rain intensity, loudest parked and swept away by the wind at speed (mostly gone at 200 km/h). */
export function rainRoofLevel(intensity: number, speedKmh: number): number {
  return clamp01(intensity) * (1 - 0.8 * smooth(0, 200, speedKmh));
}

/** Wet-tyre hiss level 0..1 of a car: road wetness x a speed ramp (15 to 120 km/h), on the road, wheels down. */
export function wetHissLevel(wetness: number, speedMps: number, groundedShare: number, offRoadShare: number): number {
  return clamp01(wetness) * smooth(15, 120, speedMps * 3.6) * clamp01(groundedShare) * (1 - clamp01(offRoadShare));
}

/** Wind level 0..1.4 from speed (km/h), stronger in the air. */
export function windLevel(speedKmh: number, airborne: boolean): number {
  const v = Math.pow(clamp01(speedKmh / 230), 1.6);
  return v * (airborne ? 1.4 : 1);
}

// ------------------------------------------------------------------ impacts and landings

export type ImpactCue = "impactSmall" | "impactMedium" | "impactHeavy";
/** Crash size (m/s) to a cue: small below 6, medium below 11, heavy above. */
export function impactCue(dv: number): ImpactCue {
  return dv < 6 ? "impactSmall" : dv < 11 ? "impactMedium" : "impactHeavy";
}
export const GLASS_DV = 11;
/** Crash size above which a window may actually shatter (rarely: see RaceAudio.crash). */
export const SHATTER_DV = 20;
/** Gain of an impact cue by crash size (louder with dv inside a class). */
export function impactGain(dv: number): number {
  return 0.75 + 0.25 * clamp01((dv - 2.5) / 12);
}
/** Landing after air: downward speed at touchdown to a cue (null below the threshold). */
export function landingCue(vy: number): "landingLight" | "landingHeavy" | null {
  return vy >= 7 ? "landingHeavy" : vy >= 2.5 ? "landingLight" : null;
}

// ------------------------------------------------------------------ explosions

export type ExplosionSize = "small" | "medium" | "big";
/** fxScale: small < 0.6 <= medium < 1.3 <= big. */
export function explosionSize(scale: number): ExplosionSize {
  return scale < 0.6 ? "small" : scale < 1.3 ? "medium" : "big";
}
export const SPEED_OF_SOUND_MS = 343;

/** Has the sound front of a blast `elapsedS` ago reached a listener `distance` m away? (Asked every frame with the current distance.) */
export function soundArrived(elapsedS: number, distance: number): boolean {
  return elapsedS * SPEED_OF_SOUND_MS >= distance;
}

/** Closer than this a blast is the plain close recording, from the second one on only the distant (deep, long) one. */
export const EXPLOSION_NEAR_M = 50;
export const EXPLOSION_FAR_M = 260;
/** Level ~ distance ^ -this (1 = the panner's inverse law, 0 = no falloff). */
const BLAST_FALLOFF = 0.3;

export interface ExplosionLayer {
  cue: SfxCueId;
  gain: number;
  /** Lowpass, Hz. */
  cutoff: number;
  /** Playback rate. */
  pitch: number;
}

/**
 * A blast's level falls by only 1.8 dB per doubling of the distance, not 6 dB like every other sound (the panner's law): a real
 * one is so loud that it still carries for kilometres, which a game's level range cannot hold.
 * This is the gain that turns the panner's law into that, fading out over the last 30% of the cue's range (no hard edge).
 */
export function blastCarry(distance: number, ref: number, max: number): number {
  return Math.max(1, distance / ref) ** (1 - BLAST_FALLOFF) * (1 - smooth(0.7 * max, max, distance));
}

/**
 * What a blast sounds like from `distance` m: the close recording (crack, roar, debris) blends into the distant one (boom and
 * rumble, long tail) at constant power, the air takes the top end away, and both play slower, so deeper. One or two layers.
 */
export function explosionLayers(scale: number, distance: number): ExplosionLayer[] {
  const [near, far]: [SfxCueId, SfxCueId] =
    explosionSize(scale) === "small"
      ? ["explosionSmall", "explosionSmallFar"]
      : explosionSize(scale) === "medium"
        ? ["explosionMedium", "explosionMediumFar"]
        : ["explosionBig", "explosionBigFar"];
  const k = smooth(EXPLOSION_NEAR_M, EXPLOSION_FAR_M, distance);
  const cutoff = Math.max(450 - 230 * smooth(285, 1200, distance), 20000 * Math.exp(-distance / 75));
  const heavy = scale >= 2 ? 0.85 : 1; // the Skyhammer: deeper and longer than any other blast
  const pitch = heavy * (1 - 0.45 * smooth(EXPLOSION_NEAR_M, 700, distance));
  const layers: ExplosionLayer[] = [];
  const gNear = Math.cos((k * Math.PI) / 2);
  const gFar = Math.sin((k * Math.PI) / 2);
  const add = (cue: SfxCueId, gain: number): void => {
    if (gain > 0.05) layers.push({ cue, gain: gain * blastCarry(distance, CUES[cue].ref, CUES[cue].max), cutoff, pitch });
  };
  add(near, gNear);
  add(far, gFar);
  return layers;
}

// ------------------------------------------------------------------ race flow

/** Reveal sting of a freshly picked item: defensive or offensive (the roll's classification). */
export function revealCue(itemId: string, defensive: readonly string[]): "revealDefensive" | "revealOffensive" {
  return defensive.includes(itemId) ? "revealDefensive" : "revealOffensive";
}

/** Loop slot decision: a continuous sound exists while its level is audible and ends after `QUIET_S` below the floor. */
export const LOOP_FLOOR = 0.012;
export const LOOP_QUIET_S = 0.35;

// ------------------------------------------------------------------ tunnels

/** Listener's tunnel depth 0..1: `TrackLayout.inTunnel` at the nearest road point, 0 when the listener is away from the road. */
export function listenerTunnelDepth(inTunnel: number, centreDistance: number): number {
  return clamp01(inTunnel) * (1 - smooth(8, 18, centreDistance));
}

export const TUNNEL_WET_MAX = 0.6;
export interface TunnelMix {
  /** Gain of the reverb return (the engine and sfx buses feed the send at unity). */
  wet: number;
  /** Wind loop level factor. */
  wind: number;
  /** Ambience bus factor (the snowfall bed and details: the tube shuts the weather out). */
  ambience: number;
  /** Music level factor (a little down). */
  music: number;
}
/** Reverb and ducking by tunnel depth: dry outside, a concrete tube inside; wind and weather duck, music a little. */
export function tunnelMix(depth: number): TunnelMix {
  const d = smooth(0, 1, depth);
  return { wet: TUNNEL_WET_MAX * d, wind: 1 - 0.65 * d, ambience: 1 - 0.8 * d, music: 1 - 0.2 * d };
}

// ------------------------------------------------------------------ ice

/** Emitter for water beside the road: lapping on open water, creaking and booming ice on a frozen lake. */
export function lakeEmitterKind(frozen: boolean): "lake" | "ice" {
  return frozen ? "ice" : "lake";
}

export type IceEventKind = "crack" | "open" | "splash" | "refreeze" | "sunk" | "rim";
export interface IceStep {
  cue: SfxCueId;
  /** Plays flat (no position): only for the view car's own sinking. */
  flat: boolean;
  gain: number;
  delay: number;
}
/**
 * The cues of an ice event (RaceAudio.onIceEvent): crack = the hole starts to crack, open = it breaks open, splash =
 * something fell in, refreeze = the hole is freezing over, rim = a car landed hard on an ice rim, sunk = a car went under
 * (the view car hears the muffled underwater cue, everybody else a splash).
 */
export function iceEventPlan(kind: IceEventKind, isViewCar: boolean): IceStep[] {
  switch (kind) {
    case "crack":
      return [{ cue: "iceCrack", flat: false, gain: 1, delay: 0 }];
    case "open":
      return [{ cue: "iceOpen", flat: false, gain: 1, delay: 0 }];
    case "splash":
      return [{ cue: "iceSplash", flat: false, gain: 1, delay: 0 }];
    case "refreeze":
      return [{ cue: "iceRefreeze", flat: false, gain: 0.9, delay: 0 }];
    case "rim":
      return [{ cue: "rimBoom", flat: false, gain: 1, delay: 0 }];
    case "sunk":
      return isViewCar
        ? [
            { cue: "iceSplash", flat: true, gain: 0.7, delay: 0 },
            { cue: "sunk", flat: true, gain: 1, delay: 0.1 },
            { cue: "iceBubbles", flat: true, gain: 0.35, delay: 0.9 },
          ]
        : [
            { cue: "iceSplash", flat: false, gain: 1, delay: 0 },
            { cue: "iceBubbles", flat: false, gain: 0.6, delay: 0.6 },
          ];
  }
}

/** The gatling's sounds for one car. A car wrecked while firing keeps `gun.firing` until it respawns, so it counts as off. */
export function gunSound(
  wrecked: boolean,
  gun: { firing: boolean; held: boolean; spin: number },
): { firing: boolean; wound: boolean } {
  const firing = !wrecked && gun.firing;
  // wound: the barrels are driven, from the press on
  const wound = firing || (!wrecked && gun.spin > 0 && gun.held);
  return { firing, wound };
}

/** The alarms stop behind the offline pause menu. An online race goes on behind it, so there they keep sounding. */
export function alarmsHalted(paused: boolean, online: boolean): boolean {
  return paused && !online;
}

/** Level of the missile warning loop: none for a wreck, nor for a Skyhammer the car is covered from. */
export function missileWarningLevel(incoming: { safe?: boolean } | null, wrecked: boolean, halted: boolean): number {
  return incoming && !incoming.safe && !wrecked && !halted ? 1 : 0;
}

/** True while the zone alarm should pulse: the viewed car takes zone damage. */
export function zoneAlarmOn(
  z: { phase: string; outsideM: number } | undefined,
  out: boolean,
  racing: boolean,
  halted: boolean,
): boolean {
  return !!z && racing && !out && !halted && (z.phase === "closing" || z.phase === "closed") && z.outsideM > 0;
}
