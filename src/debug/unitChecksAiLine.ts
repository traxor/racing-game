// Unit suites: the AI racing line and the per-class speed profile (src/ai/RacingLine.ts, SpeedProfile.ts), on the real
// tracks of every map.
import { inArcRange } from "../track/arcRanges";
import { Scene } from "@babylonjs/core/scene";
import { computeRacingLine, findCorners, racingLine } from "../ai/RacingLine";
import type { Corner, RacingLine } from "../ai/RacingLine";
import {
  brakeAvailable,
  computeSpeedProfile,
  lineSteps,
  longitudinalModel,
  predictedLapTime,
  speedProfile,
  GRIP_BAND,
  FEAR_BAND,
  ProfileSlot,
  profileKey,
} from "../ai/SpeedProfile";
import { TUNING } from "../config/tuning";
import { hazardGrid } from "../ai/Hazards";
import { computeDriftPlan, driftPlan } from "../ai/DriftPlan";
import { DRIFT_TABLE, DRIFT_TABLE_ASSIST } from "../ai/driftTable";
import { botAssist } from "../ai/skill";
import { DEFAULT_PARAMS, PARAM_FIELDS, assistKey, decodeParams } from "../ai/driftParams";
import { rampPlan, wpIndex } from "../ai/Ramps";
import { rampZones } from "../ai/SpeedProfile";
import type { RampPose } from "../track/TrackLayout";
import { initPhysics } from "../core/Physics";
import { getMap, MAPS } from "../maps";
import { TEST_OVAL } from "../maps/testOval";
import { Track } from "../track/Track";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { LIMIT_CAP, LIMIT_FACTOR } from "./carScenarios";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Clean lap (s) of the limit autopilot per map and class (the comment table in config/tuning.ts, `balance:` runs). */
const REFERENCE_LAP: Record<string, Record<CarClassId, number>> = {
  "test-oval": {
    striker: 27.75,
    bulwark: 28.9,
    wasp: 27.65,
    lance: 28.95,
    hauler: 28.49,
    torque: 28.1,
    interceptor: 28.39,
    courier: 28.84,
  },
  "pinewood-ridge": {
    striker: 69.75,
    bulwark: 72.75,
    wasp: 71.45,
    lance: 70.7,
    hauler: 71.67,
    torque: 70.54,
    interceptor: 69.9,
    courier: 71.67,
  },
  "sunset-canyon": {
    striker: 71.1,
    bulwark: 74.15,
    wasp: 73.8,
    lance: 71.05,
    hauler: 73.23,
    torque: 71.84,
    interceptor: 70.41,
    courier: 72.89,
  },
  "canal-quarter": {
    striker: 63.05,
    bulwark: 65.25,
    wasp: 62.6,
    lance: 65.3,
    hauler: 64.8,
    torque: 64.1,
    interceptor: 64.65,
    courier: 65.65,
  },
  "skyline-loop": {
    striker: 80.25,
    bulwark: 83.1,
    wasp: 79.6,
    lance: 82.55,
    hauler: 82.5,
    torque: 81.2,
    interceptor: 82,
    courier: 83.4,
  },
  "frostline-pass": {
    striker: 81.8,
    bulwark: 84.85,
    wasp: 81.7,
    lance: 84.65,
    hauler: 83.6,
    torque: 84,
    interceptor: 83.15,
    courier: 85.1,
  },
  stockholm: {
    striker: 79.1,
    bulwark: 81.45,
    wasp: 78.15,
    lance: 81.95,
    hauler: 80.85,
    torque: 80.45,
    interceptor: 81,
    courier: 81.95,
  },
  "container-port": {
    striker: 43.8,
    bulwark: 44.4,
    wasp: 43.4,
    lance: 45.3,
    hauler: 44.48,
    torque: 43.56,
    interceptor: 44.4,
    courier: 45.28,
  }, // measured expert laps (v31 layout with two lane canyons)
  "iron-gorge": {
    striker: 116.85,
    bulwark: 120.75,
    wasp: 118.4,
    lance: 118.95,
    hauler: 119.65,
    torque: 119.15,
    interceptor: 117.65,
    courier: 120.4,
  },
  "thames-reach": {
    striker: 179.15,
    bulwark: 185,
    wasp: 177.3,
    lance: 186,
    hauler: 183.1,
    torque: 183.1,
    interceptor: 182.1,
    courier: 185.66,
  },
  "meridian-international": {
    striker: 129.1,
    bulwark: 133.6,
    wasp: 131.2,
    lance: 129.1,
    hauler: 132.45,
    torque: 130.35,
    interceptor: 129,
    courier: 132.5,
  },
  "five-boroughs": {
    striker: 393.2,
    bulwark: 408.65,
    wasp: 399.65,
    lance: 389.5,
    hauler: 403.67,
    torque: 393.3,
    interceptor: 398.38,
    courier: 401.91,
  },
};

async function withTracks(ctx: UnitContext, fn: (mapId: string, track: Track) => void): Promise<void> {
  for (const map of [TEST_OVAL, ...MAPS]) {
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      fn(map.id, new Track(scene, map, { lite: true }));
    } finally {
      scene.dispose();
    }
  }
}

/** Mean squared and max |curvature| (1/m) of the centreline, measured like the line's (+-curvatureSpan waypoints). */
function centreCurvature(track: Track): { meanSq: number; max: number } {
  const w = track.waypoints;
  const n = w.length;
  const k = TUNING.ai.line.curvatureSpan;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = w[(i - k + n) % n]!;
    const b = w[i]!;
    const c = w[(i + k) % n]!;
    const cross = Math.abs((b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x));
    const den = Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) * Math.hypot(c.x - a.x, c.z - a.z);
    const kappa = den > 1e-9 ? (2 * cross) / den : 0;
    sum += kappa * kappa;
    max = Math.max(max, kappa);
  }
  return { meanSq: sum / n, max };
}

/** Distance from (x, z) to a solid obstacle's footprint (bounding circle for rocks, the segment for logs). */
function obstacleDistance(o: Track["obstacles"][number], x: number, z: number): number {
  if (o.length !== undefined && o.heading !== undefined) {
    const hx = Math.sin(o.heading) * o.length * 0.5;
    const hz = Math.cos(o.heading) * o.length * 0.5;
    const dx = hx * 2;
    const dz = hz * 2;
    const t = Math.max(0, Math.min(1, ((x - (o.x - hx)) * dx + (z - (o.z - hz)) * dz) / (dx * dx + dz * dz || 1)));
    return Math.hypot(x - (o.x - hx + dx * t), z - (o.z - hz + dz * t)) - o.radius;
  }
  if (o.kind === "building" && o.heading !== undefined) {
    // city buildings are oriented boxes (radius across x halfAlong along `heading`), like ai/Hazards measures them:
    // their bounding circle would reach far over the sidewalk of a long facade
    const ax = Math.sin(o.heading);
    const az = Math.cos(o.heading);
    const along = Math.abs((x - o.x) * ax + (z - o.z) * az) - (o.halfAlong ?? o.radius);
    const across = Math.abs((x - o.x) * az - (z - o.z) * ax) - o.radius;
    return Math.hypot(Math.max(along, 0), Math.max(across, 0)) + Math.min(Math.max(along, across), 0);
  }
  return Math.hypot(x - o.x, z - o.z) - Math.hypot(o.radius, o.halfAlong ?? 0);
}

/**
 * The racing line as if the map had no parked dummy cars. The dummies force a lane change that can break the free line's
 * geometry (a corner entry cannot start on the outside, so the turn is tighter), so the pure geometry checks (apex,
 * outside entry, curvature against the centre) run on this line, and the dummy clearance on the real one.
 */
function lineWithoutDummies(track: Track): RacingLine {
  return computeRacingLine(Object.create(track, { dummySpots: { value: [] }, ramps: { value: [] } }) as Track);
}

/**
 * Jump ramps (ai/Ramps): the line keeps `clearanceM` from the side edge of every ramp it passes (over the ramp and
 * alongMarginM either side), the recovery's hazard grid has the ramp as a solid, the speed profile has no braking zone
 * ending at a lip, and a full-width ramp (the city maps' kind, put on this track for the test) is driven over on its
 * centre line at one speed of at least lineMinSpeed x the design speed.
 */
function rampChecks(r: UnitRecorder, mapId: string, track: Track): void {
  const R = TUNING.ai.ramps;
  const plan = rampPlan(track);
  r.eq(`${mapId}: one plan entry per ramp`, plan.ramps.length, track.ramps.length);
  if (plan.ramps.length === 0) return;
  // a mandatory jump's kicker spans the road by design (the jump: and gorge: scenarios check it, the road has no room beside it): only the other ramps are measured here
  const jumpRamps = new Set((track.jumps ?? []).map((j) => j.rampIndex));
  const free = plan.ramps.filter((rp) => !jumpRamps.has(rp.index));
  if (free.length === 0) return;
  const line = racingLine(track);
  const n = line.n;
  const h = track.length / n;
  const grid = hazardGrid(track);
  for (const rp of plan.ramps) {
    // a mandatory jump's kicker is driven over (the bots take it at the jump's floor speed): its own `ai:` / `jump:` checks cover it
    if (rp.jumpFloor > 0) continue;
    const name = `${mapId}: ${rp.spec.kind} at ${rp.lip.toFixed(0)} m (lateral ${rp.spec.lateral}, ${rp.spec.width} m wide)`;
    // a mandatory jump's kicker is a full-width ramp the line goes over (src/ai/Ramps.ts, the jump's own `jump:` checks cover it)
    if (track.jumps.some((j) => j.rampIndex === rp.index)) continue;
    r.ok(`${name}: the line passes beside it (road room)`, rp.side !== 0, String(rp.side), "+-1");
    let clear = Infinity;
    for (let d = rp.from - R.alongMarginM; d <= rp.to + R.alongMarginM; d += h) {
      const o = line.offset[wpIndex(track, d)]!;
      clear = Math.min(clear, rp.side > 0 ? o - rp.right : rp.left - o);
    }
    r.range(`${name}: line clearance from its side edge over the ramp (m)`, clear, R.clearanceM - 0.05, Infinity);
    const mid = track.spotAt((rp.from + rp.to) / 2, rp.spec.lateral).position;
    r.range(
      `${name}: solid in the recovery's hazard grid (clearance at its middle)`,
      grid.clearance(mid.x, mid.z),
      -Infinity,
      0,
    );
    const li = wpIndex(track, rp.lip);
    const lp = { x: line.x[li]!, z: line.z[li]! };
    r.range(`${name}: the line at the lip is clear in the hazard grid (m)`, grid.clearance(lp.x, lp.z), 1.5, Infinity);
    if (rp.airBox >= 0) {
      const box = track.pickupSpots[rp.airBox]!;
      const nb = track.nearest(box);
      r.range(
        `${name}: its air box sits over the ramp's centre line (m)`,
        Math.abs(nb.lateral - rp.spec.lateral),
        0,
        0.3,
      );
    }
    // no braking zone ending at the lip, for any class: the profile has no local minimum within 10 m of it
    for (const cls of CAR_CLASSES) {
      const prof = speedProfile(line, resolveCarSpec(cls), TUNING.ai.classGrip[cls]);
      let dip = 0;
      for (let k = -2; k <= 2; k++) {
        const i = (li + k + n) % n;
        const a = prof[(i - 1 + n) % n]!;
        const b = prof[(i + 1) % n]!;
        dip = Math.max(dip, Math.min(a, b) - prof[i]!);
      }
      r.range(`${name} ${cls}: no braking zone ending at the lip (dip of the profile, m/s)`, dip, 0, 1e-6);
    }
  }
  // a full-width kicker on the first ramp's spot: the line goes over it (side 0) on its centre line, straight over the
  // landing zone, and the profile is flat over the ramp zone at >= lineMinSpeed x design
  const base = free[0]!;
  const full: RampPose = {
    spec: {
      distance: base.spec.distance,
      lateral: 0,
      width: 2 * track.halfWidthAt(wpIndex(track, base.lip)),
      length: 7,
      height: 1.2,
      kind: "kicker",
    },
    lip: track.ramps[base.index]!.lip,
  };
  const fake = Object.create(track, { ramps: { value: [full] }, dummySpots: { value: [] } }) as Track;
  const fp = rampPlan(fake);
  r.eq(`${mapId}: a full-width ramp is on the line (side 0)`, fp.ramps[0]!.side, 0);
  const fl = computeRacingLine(fake);
  let worst = 0;
  for (let d = fp.ramps[0]!.from - R.alongMarginM; d <= fp.ramps[0]!.landTo; d += h)
    worst = Math.max(worst, Math.abs(fl.offset[wpIndex(track, d)]!));
  r.range(
    `${mapId}: full-width ramp: the line on its centre line from the run-up to the landing end (m)`,
    worst,
    0,
    0.05,
  );
  r.eq(`${mapId}: full-width ramp: one speed zone`, rampZones(fl).length, 1);
  const z = rampZones(fl)[0]!;
  for (const cls of CAR_CLASSES) {
    const prof = computeSpeedProfile(fl, resolveCarSpec(cls), TUNING.ai.classGrip[cls]);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = z.from; i !== (z.to + 1) % n; i = (i + 1) % n) {
      lo = Math.min(lo, prof[i]!);
      hi = Math.max(hi, prof[i]!);
    }
    r.range(`${mapId} ${cls}: full-width ramp: speed spread over the ramp zone (m/s)`, hi - lo, 0, 1e-9);
    r.range(
      `${mapId} ${cls}: full-width ramp: zone speed vs design speed`,
      lo / TUNING.ramps.designSpeed,
      R.lineMinSpeed - 1e-9,
      R.lineMaxSpeed + 1e-9,
    );
  }
}

/** A corner whose entry follows an opposite bend this close (m) is set up by that bend, not from the outside margin. */
const OPPOSITE_ENTRY_M = 100;

function apexChecks(r: UnitRecorder, mapId: string, track: Track, line: RacingLine): void {
  const cfg = TUNING.ai.line;
  const n = line.n;
  const h = track.length / n;
  // Gentle corners (radius over pinRadius) are exempt: the smooth line is faster through them than an apex line
  // (Sunset Canyon's two ~65 degree corners, radius ~150 m, are the only such corners of the maps).
  const all = findCorners(track, cfg.apexMinTurning);
  const sharp = all.filter((c) => c.peakKappa >= 1 / cfg.pinRadius);
  r.ok(`${mapId}: ${all.length - sharp.length} of ${all.length} corners over 60 degrees are gentle (exempt)`, true);
  // S-bends merged into one run (Stockholm's Munkbron - Riddarhuskajen - Vasabron jog, its bends closer than the run gap)
  // are exempt too: their entry is set up by the bend before, not from the outside margin.
  const corners = sharp.filter((c) => Math.abs(c.netTurning) >= 0.75 * c.turning);
  r.ok(`${mapId}: ${sharp.length - corners.length} S-bend runs (direction reverses inside the run) are exempt`, true);
  for (const c of corners) {
    // the line's own limit: the margin, plus a bridge's lineMargin where it stands on one
    const lim = (i: number): number => {
      let extra = 0;
      for (const b of track.bridges)
        if (b.lineMargin && inArcRange((i * track.length) / track.waypoints.length, b, track.length))
          extra = Math.max(extra, b.lineMargin);
      return track.halfWidthAt(i) - cfg.margin - extra;
    };
    const name = `${mapId}: corner at waypoint ${c.start}-${c.end} (${((c.turning * 180) / Math.PI).toFixed(0)} deg, ${c.side > 0 ? "right" : "left"})`;
    // inside margin at the peak: the offset towards the inside, relative to the margin
    const inner = c.side * line.offset[c.peak]!;
    r.range(
      `${name}: apex within 0.6 m of the inside margin (${inner.toFixed(2)} of ${lim(c.peak).toFixed(2)})`,
      lim(c.peak) - inner,
      0,
      0.6,
    );
    // outside margin somewhere in the 40 m before the entry, unless the corner is entered straight out of an opposite
    // bend (Stockholm's Klarabergsgatan - Drottninggatan): like an S, its entry is set up by the bend before
    const gap = (prev: Corner): number => ((((c.start - prev.end) % n) + n) % n) * h;
    let best = Infinity;
    for (let m = 0; m <= Math.ceil(40 / h); m++) {
      const j = (((c.start - m) % n) + n) % n;
      best = Math.min(best, lim(j) + c.side * line.offset[j]!);
    }
    if (best > 1.0 && all.some((o) => o !== c && o.side !== c.side && gap(o) <= OPPOSITE_ENTRY_M)) {
      r.ok(
        `${name}: entered out of an opposite bend within ${OPPOSITE_ENTRY_M} m (outside margin ${best.toFixed(2)} m away, exempt)`,
        true,
      );
      continue;
    }
    r.range(
      `${name}: within 1.0 m of the outside margin in the 40 m before it (${best.toFixed(2)} m away)`,
      best,
      0,
      1.0,
    );
  }
}

function lineChecks(r: UnitRecorder, mapId: string, track: Track): void {
  const cfg = TUNING.ai.line;
  const line = racingLine(track);
  const n = line.n;
  r.eq(`${mapId}: one point per waypoint`, n, track.waypoints.length);
  // crossover indices: another part of the lap (further than 60 m along it) passes within 20 m
  const spacing = track.length / n;
  const near = Math.ceil(60 / spacing);
  const crossing = new Uint8Array(n);
  for (let i = 0; i < n; i++)
    for (let j = i + near; j < i + n - near; j++) {
      const q = track.waypoints[j % n]!;
      if (Math.hypot(q.x - track.waypoints[i]!.x, q.z - track.waypoints[i]!.z) < 20) crossing[i] = 1;
    }
  // parked dummy cars are solid: the line clears each of them by more than the two half widths (1.0 + 1.0)
  for (const [q, d] of track.dummySpots.entries()) {
    let best = Infinity;
    for (let i = 0; i < n; i++) best = Math.min(best, Math.hypot(line.x[i]! - d.position.x, line.z[i]! - d.position.z));
    r.range(`${mapId}: line clears dummy ${q + 1} by at least 2.4 m (${best.toFixed(2)})`, best, 2.4, Infinity);
  }
  let minOwn = Infinity;
  let minRoad = Infinity;
  let minObs = Infinity;
  let maxStep = 0;
  let onTrack = 0;
  for (let i = 0; i < n; i++) {
    minOwn = Math.min(minOwn, track.halfWidthAt(i) - Math.abs(line.offset[i]!));
    if (!crossing[i]) minRoad = Math.min(minRoad, -track.distanceToRoad(line.x[i]!, line.z[i]!));
    maxStep = Math.max(maxStep, Math.abs(line.offset[i]! - line.offset[(i + 1) % n]!));
    onTrack += line.y[i] === track.waypoints[i]!.y ? 1 : 0;
  }
  for (const o of track.obstacles) {
    for (let i = 0; i < n; i++) {
      if (Math.abs(line.x[i]! - o.x) > 40 || Math.abs(line.z[i]! - o.z) > 40) continue;
      minObs = Math.min(minObs, obstacleDistance(o, line.x[i]!, line.z[i]!));
    }
  }
  r.range(`${mapId}: edge clearance by the index's own half width (m)`, minOwn, cfg.margin - 1e-6, Infinity);
  r.range(`${mapId}: edge clearance by distanceToRoad off the crossovers (m)`, minRoad, cfg.margin - 0.1, Infinity);
  r.ok(
    `${mapId}: clearance to the nearest solid obstacle >= 1.5 m beyond its radius (${track.obstacles.length} obstacles)`,
    minObs >= 1.5,
    String(minObs),
    ">= 1.5",
  );
  // side changes between corners are the steepest part: up to 2.8 m per 5 m waypoint (~29 degrees across the road) in the
  // turn-in to the Pinewood hairpin, which is 22 m wide since the v3 road widths (it was 2 m at 14 m wide)
  // City maps (squared 90 degree corners at radius 18 on 16-20 m wide streets, the fountain loop's 20 m entry bend
  // reversing into its 35 m loop): the centreline's curvature itself jumps by 1/18 in one waypoint there, so the line
  // may swing up to 3.2 m per waypoint and change curvature by up to 0.02 (the ai: clean-lap suites prove bots drive it)
  const city = track.city !== null;
  r.range(`${mapId}: offset change between neighbouring waypoints (m)`, maxStep, 0, city ? 3.2 : 2.8);
  let maxJump = 0;
  for (let i = 0; i < n; i++) maxJump = Math.max(maxJump, Math.abs(line.kappa[i]! - line.kappa[(i + 1) % n]!));
  r.range(`${mapId}: curvature change between neighbouring waypoints (1/m)`, maxJump, 0, city ? 0.02 : 0.01);
  r.eq(`${mapId}: the line's y is the road's`, onTrack, n);
  const c = centreCurvature(track);
  const free = lineWithoutDummies(track);
  let sq = 0;
  let max = 0;
  for (let i = 0; i < n; i++) {
    sq += free.kappa[i]! * free.kappa[i]!;
    max = Math.max(max, Math.abs(free.kappa[i]!));
  }
  r.range(`${mapId}: mean curvature^2 of the free line vs the centre (ratio)`, sq / n / c.meanSq, 0, 1);
  r.range(
    `${mapId}: max curvature of the free line vs the centre (ratio ${max.toFixed(4)} / ${c.max.toFixed(4)})`,
    max / c.max,
    0,
    0.9999,
  );
  r.range(`${mapId}: lap length of the line vs the centre (ratio)`, line.length / track.length, 0.9, 1.1);
  r.same(`${mapId}: cached per layout`, racingLine(track), line);
  const fresh = computeRacingLine(track);
  let same = fresh.n === n;
  for (let i = 0; same && i < n; i++)
    same =
      Object.is(fresh.offset[i], line.offset[i]) &&
      Object.is(fresh.kappa[i], line.kappa[i]) &&
      Object.is(fresh.s[i], line.s[i]);
  r.ok(`${mapId}: a fresh computation is bit-identical`, same);
}

function profileChecks(r: UnitRecorder, mapId: string, track: Track): void {
  const line = racingLine(track);
  const n = line.n;
  const { ds, slope } = lineSteps(line);
  const best = Math.max(...CAR_CLASSES.map((c) => TUNING.ai.classGrip[c]));
  const factor = Math.min(LIMIT_FACTOR, LIMIT_CAP / best);
  const zones = rampZones(line);
  for (const cls of CAR_CLASSES) {
    const spec = resolveCarSpec(cls);
    const model = longitudinalModel(spec);
    // on a grid point the cached profile is the exact computation, so the physical constraints below hold exactly
    const aLat = Math.round((TUNING.ai.classGrip[cls] * factor) / GRIP_BAND) * GRIP_BAND;
    const prof = speedProfile(line, spec, aLat);
    r.eq(
      `${mapId} ${cls}: on a grid point the profile is the exact computation`,
      Array.from(computeSpeedProfile(line, spec, aLat)),
      Array.from(prof),
    );
    r.same(`${mapId} ${cls}: the grid profile is cached`, speedProfile(line, spec, aLat), prof);
    // between grid points: the bilinear blend of the cached profiles, within 1% of a fresh exact computation (and not above
    // it: the corner speed is concave in the budget, so the chord lies below), the same through a slot and reused by it
    const aBlend = Math.round((aLat + 0.37) * 100) / 100;
    const blend = speedProfile(line, spec, aBlend);
    const slot = new ProfileSlot();
    const viaSlot = speedProfile(line, spec, aBlend, 0, slot);
    r.eq(`${mapId} ${cls}: a slot gives the same blend`, Array.from(viaSlot), Array.from(blend));
    r.same(
      `${mapId} ${cls}: a slot reuses its array while the request is unchanged`,
      speedProfile(line, spec, aBlend, 0, slot),
      viaSlot,
    );
    const exact = computeSpeedProfile(line, spec, aBlend);
    let worstDiff = 0;
    let above = 0;
    for (let i = 0; i < blend.length; i++) {
      worstDiff = Math.max(worstDiff, Math.abs(blend[i]! - exact[i]!) / exact[i]!);
      above = Math.max(above, blend[i]! - exact[i]!);
    }
    r.range(`${mapId} ${cls}: blended vs exact profile, worst relative difference`, worstDiff, 0, 0.01);
    // a few cm/s of interpolation slack where braking and acceleration passes meet (Stockholm: 0.034)
    r.range(`${mapId} ${cls}: blended profile above the exact one (m/s)`, above, -Infinity, 0.05);
    let finite = true;
    let top = 0;
    let worstAcc = -Infinity;
    let worstBrake = -Infinity;
    let cornerOk = true;
    for (let i = 0; i < n; i++) {
      const v = prof[i]!;
      const q = prof[(i + 1) % n]!;
      if (!(v > 0) || !Number.isFinite(v)) finite = false;
      top = Math.max(top, v);
      worstAcc = Math.max(worstAcc, q * q - (v * v + 2 * model.accel(v, slope[i]!) * ds[i]!));
      const j = (i + 1) % n;
      const inRamp = zones.some((z) => (z.from <= z.to ? j >= z.from && j <= z.to : j >= z.from || j <= z.to));
      const b = brakeAvailable(model.brake(q, slope[i]!), q, inRamp ? 0 : line.kappa[j]!, aLat); // a ramp zone counts as straight
      worstBrake = Math.max(worstBrake, v * v - (q * q + 2 * b * ds[i]!));
      const k = Math.abs(line.kappa[i]!);
      if (k > 1e-6 && v > Math.sqrt(aLat / k) + 1e-9) cornerOk = false;
    }
    r.ok(`${mapId} ${cls}: positive and finite`, finite);
    r.range(`${mapId} ${cls}: acceleration constraint violation (m^2/s^2)`, worstAcc, -Infinity, 1e-6);
    r.range(`${mapId} ${cls}: braking constraint violation (m^2/s^2)`, worstBrake, -Infinity, 1e-6);
    r.ok(`${mapId} ${cls}: never above the corner limit sqrt(aLat / |kappa|)`, cornerOk);
    r.range(`${mapId} ${cls}: top of the profile vs the model's top speed (m/s)`, top, 0, model.topSpeed + 1e-9);
    const t = predictedLapTime(line, prof);
    // a grand map has no autopilot reference lap: its pace is checked per sector by `ai: grand lap per sector`
    const ref = REFERENCE_LAP[mapId]?.[cls];
    if (ref === undefined) continue;
    r.range(
      `${mapId} ${cls}: predicted lap ${t.toFixed(2)} s vs limit autopilot ${ref.toFixed(2)} s (ratio)`,
      t / ref,
      0.85,
      1.1,
    );
  }
}

export function aiLineSuites(): UnitSuite[] {
  return [
    {
      name: "unit: ai racing line",
      run: async (r: UnitRecorder, ctx: UnitContext) => {
        await withTracks(ctx, (id, track) => {
          lineChecks(r, id, track);
          apexChecks(r, id, track, lineWithoutDummies(track));
          // a mandatory jump (gap in the deck) is taken head on, not passed beside: it has its own checks (jumps:)
          if (!getMap(id)?.jumps?.length) rampChecks(r, id, track);
        });
      },
    },
    {
      name: "unit: ai drift plan",
      run: async (r: UnitRecorder, ctx: UnitContext) => {
        const counts: Record<string, number> = {};
        await withTracks(ctx, (id, track) => {
          const a = computeDriftPlan(track);
          const b = computeDriftPlan(track);
          counts[id] = a.zones.length;
          r.eq(`${id}: drift plan is deterministic`, JSON.stringify(a.zones), JSON.stringify(b.zones));
          r.ok(`${id}: the cached plan is one object`, driftPlan(track) === driftPlan(track));
          const line = racingLine(track);
          const h = track.length / line.n;
          let bad = 0;
          let wrongTurn = 0;
          for (const z of a.zones) {
            for (let i = 0; i < line.n; i++) {
              if (a.at[i] !== a.zones.indexOf(z)) continue;
              const d = i * h;
              if (line.ice[i] === 1) bad++;
              for (const br of track.bridges) if (inArcRange(d, br, track.length)) bad++;
              for (const t of track.tunnels) if (inArcRange(d, t, track.length)) bad++;
              for (const rp of line.ramps) if (i >= rp.zoneFrom && i <= rp.zoneTo) bad++;
            }
            const deg = (z.turning * 180) / Math.PI;
            if (deg < TUNING.ai.drift.minTurnDeg - 0.01) wrongTurn++;
          }
          r.eq(`${id}: no zone waypoint on a bridge, in a tunnel, on ice or on a ramp`, bad, 0);
          r.eq(`${id}: every zone turns at least minTurnDeg`, wrongTurn, 0);
          // the baked table: every entry names a current candidate zone (a stale table shows here: rerun scripts/tune-drift.mjs)
          r.eq(
            "the baked table was tuned with the current expert assist (rerun scripts/tune-drift.mjs --force after changing it)",
            DRIFT_TABLE_ASSIST,
            assistKey(botAssist("expert")),
          );
          const entries = DRIFT_TABLE[id] ?? {};
          const spec0 = resolveCarSpec("striker");
          const aLat = TUNING.ai.classGrip.striker * 0.99;
          for (const cls of Object.keys(entries)) {
            r.ok(`${id}: table class ${cls} is a class`, (CAR_CLASSES as readonly string[]).includes(cls));
            const seen = new Set<number>();
            for (const e of entries[cls]!) {
              const zi = a.zones.findIndex((q) => q.start === e.s);
              r.ok(`${id} ${cls}: table zone at waypoint ${e.s} is a candidate zone`, zi >= 0);
              if (zi >= 0) {
                const deg = (a.zones[zi]!.turning * 180) / Math.PI;
                r.ok(
                  `${id} ${cls} ${e.s}: the zone still turns ${e.t} deg (now ${deg.toFixed(1)})`,
                  Math.abs(deg - e.t) <= 1,
                );
              }
              r.ok(`${id} ${cls} ${e.s}: listed once`, !seen.has(e.s));
              seen.add(e.s);
              for (const arr of [e.e, e.h]) {
                if (!arr) continue;
                const p = decodeParams(arr);
                r.ok(
                  `${id} ${cls} ${e.s}: parameters are sane`,
                  arr.length === PARAM_FIELDS.length &&
                    p.gain >= 1 &&
                    p.gain <= 3 &&
                    p.steer > 0 &&
                    p.steer <= 1 &&
                    p.releaseK > 0 &&
                    p.leadM >= 0 &&
                    p.leadM + p.leadS * 60 <= TUNING.ai.drift.leadM - 3,
                );
              }
            }
          }
          // a class (or skill tier) without entries on this map drives exactly as a bot without drift
          for (const cls of CAR_CLASSES) {
            for (const tier of [1, 2]) {
              const zs = a.zoneSetFor(cls, tier);
              const has = (entries[cls] ?? []).some((e) => (tier >= 2 ? e.e : e.h));
              r.eq(`${id} ${cls} tier ${tier}: zones with parameters match the table`, zs.used > 0, has);
              if (!has) {
                r.ok(`${id} ${cls} tier ${tier}: no table entry, no speed budget`, zs.budget === undefined);
                if (cls === "striker") {
                  const p0 = speedProfile(line, spec0, aLat, 0.3);
                  const p1 = speedProfile(line, spec0, aLat, 0.3, undefined, zs.budget);
                  r.ok(
                    `${id}: a bot without entries gets the drift-off speed profile, bit for bit`,
                    p0.every((x, i) => x === p1[i]),
                  );
                }
              }
            }
          }
          // a zone set with one explicit zone: the budget is 1 outside it and the gain inside
          if (a.zones.length > 0) {
            const params = a.zones.map((_, i) => (i === 0 ? { ...DEFAULT_PARAMS, gain: 1.3 } : null));
            const zs = a.makeZoneSet(params);
            let outside = 0;
            let inside = 0;
            for (let i = 0; i < line.n; i++) {
              if (a.at[i] !== 0 && zs.budget!.gains[i] !== 1) outside++;
              if (a.at[i] === 0 && Math.abs(zs.budget!.gains[i]! - 1.3) > 1e-9) inside++;
            }
            r.eq(`${id}: the budget is 1 outside the zone`, outside, 0);
            r.eq(`${id}: the budget inside the zone is its gain`, inside, 0);
            r.ok(
              `${id}: equal parameters share one cache level`,
              a.makeZoneSet(params).budget!.level === zs.budget!.level,
            );
            r.ok(
              `${id}: gain 1 is no budget at all`,
              a.makeZoneSet(a.zones.map(() => ({ ...DEFAULT_PARAMS, gain: 1 }))).budget === undefined,
            );
          }
        });
        r.ok("skyline-loop has its square corners as zones", (counts["skyline-loop"] ?? 0) >= 4);
      },
    },
    {
      name: "unit: ai profile keys",
      run: (r: UnitRecorder) => {
        r.eq("profileKey: equal inside the 0.01 rounding", profileKey(18.101, 0.8004), profileKey(18.1, 0.8));
        r.ok("profileKey: 0.01 of grip apart is another key", profileKey(18.1, 0.8) !== profileKey(18.11, 0.8));
        r.ok("profileKey: 0.01 of fear apart is another key", profileKey(18.1, 0.8) !== profileKey(18.1, 0.81));
        r.eq("profileKey: fear clamps to 0..1", profileKey(18.1, 1.7), profileKey(18.1, 1));
        const keys = new Set<number>();
        for (let a = 800; a <= 2400; a += 5) for (let f = 0; f <= 100; f += 5) keys.add(profileKey(a / 100, f / 100));
        r.eq("profileKey: every (grip, fear) pair has its own key", keys.size, 321 * 21);
        r.ok("the grids are coarser than the request rounding", GRIP_BAND > 0.01 && FEAR_BAND > 0.01);
      },
    },
    {
      name: "unit: ai speed profile",
      run: async (r: UnitRecorder, ctx: UnitContext) => {
        await withTracks(ctx, (id, track) => profileChecks(r, id, track));
      },
    },
  ];
}
