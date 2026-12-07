// Unit suite: the pure decisions of the race audio view (audio/mixLogic.ts): engine voice selection with hysteresis,
// tyre / surface / wind levels, impact and explosion classification.
import { chooseEngines, explosionCue, impactCue, landingCue, rollLevels, tyreLevels, windLevel } from "../audio/mixLogic";
import type { TyreInput } from "../audio/mixLogic";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const cand = (id: number, d: number): { id: number; d2: number } => ({ id, d2: d * d });
const tyre = (o: Partial<TyreInput>): TyreInput => ({ speed: 30, lateral: 0, forward: 30, throttle: 0.5, braking: false, drifting: false, groundedShare: 1, offRoadShare: 0, ...o });

function raceAudio(r: UnitRecorder): void {
  // engines: the 3 nearest, and a swap only when clearly closer
  let set = chooseEngines([], [cand(1, 10), cand(2, 30), cand(3, 50), cand(4, 80)]);
  r.eq("engines: the 3 nearest", [...set].sort(), [1, 2, 3]);
  set = chooseEngines(set, [cand(1, 10), cand(2, 30), cand(3, 50), cand(4, 45)]);
  r.eq("engines: a slightly closer car does not swap in", [...set].sort(), [1, 2, 3]);
  set = chooseEngines(set, [cand(1, 10), cand(2, 30), cand(3, 60), cand(4, 40)]);
  r.eq("engines: a clearly closer car (> 15 m) swaps in", [...set].sort(), [1, 2, 4]);
  set = chooseEngines([1], [cand(1, 300)]);
  r.eq("engines: out of range drops", set, []);
  // tyres
  r.near("tyres: straight driving is silent", tyreLevels(tyre({})).squeal, 0, 1e-9);
  r.ok("tyres: a hard slide squeals", tyreLevels(tyre({ lateral: 8 })).squeal > 0.9);
  r.ok("tyres: off the road squeals less", tyreLevels(tyre({ lateral: 8, offRoadShare: 1 })).squeal < 0.3);
  r.ok("tyres: airborne is silent", tyreLevels(tyre({ lateral: 8, groundedShare: 0 })).squeal === 0);
  r.ok("tyres: a launch squeals", tyreLevels(tyre({ throttle: 1, forward: 2, speed: 2 })).squeal > 0.2);
  // surface
  r.ok("surface: road is asphalt", rollLevels(30, 1, 0, "forest").rollAsphalt > 0.5);
  r.ok("surface: forest off-road is grass", rollLevels(30, 1, 1, "forest").rollGrass > 0.5);
  r.ok("surface: canyon off-road is gravel", rollLevels(30, 1, 1, "canyon").rollGravel > 0.5);
  r.ok("surface: city off-road is concrete", rollLevels(30, 1, 1, "city").rollConcrete > 0.5);
  r.ok("wind: grows with speed and in the air", windLevel(200, false) > windLevel(80, false) && windLevel(150, true) > windLevel(150, false));
  // impacts, explosions
  r.eq("impact classes", [impactCue(4), impactCue(8), impactCue(14)], ["impactSmall", "impactMedium", "impactHeavy"]);
  r.eq("landing classes", [landingCue(1), landingCue(4), landingCue(9)], [null, "landingLight", "landingHeavy"]);
  r.eq("explosion cues by size and distance", [explosionCue(0.4, 20), explosionCue(1, 20), explosionCue(1.5, 20), explosionCue(1.5, 300)], ["explosionSmall", "explosionMedium", "explosionBig", "explosionBigFar"]);
}

export function raceAudioSuites(): UnitSuite[] {
  return [{ name: "unit: race audio logic", run: raceAudio }];
}
