// Automatic gearbox: a pure, deterministic, DOM-free view of the drivetrain. It does NOT feed back into the physics
// (forces stay the flat engineForce of RaycastVehicle): gear, RPM, shifts and load drive the HUD and the engine sound.
// RPM is wheel-locked (speed / wheel radius x ratio x final drive), with a torque-converter launch blend at a standstill,
// free-revving in neutral and in the air, a limiter bounce, and a cosmetic ease (plus a blip on downshifts) across shifts.

export interface GearboxSpec {
  /** Forward gear ratios, 1st first. */
  ratios: readonly number[];
  finalDrive: number;
  reverseRatio: number;
  /** m, driven wheel radius (the class's spec.wheelRadius). */
  wheelRadius: number;
  idleRpm: number;
  redlineRpm: number;
  limiterRpm: number;
  /** Shift-up RPM at light and at full throttle. */
  upshiftRpm: readonly [light: number, full: number];
  /** Shift down when the RPM in the current gear falls below this. */
  downshiftRpm: number;
  /** Floor it below this RPM and the box drops a gear. */
  kickdownRpm: number;
  /** s of RPM ease across an upshift / a downshift. */
  shiftTime: number;
  downshiftTime: number;
  /** Minimum s in a gear before the next shift. */
  minGearTime: number;
  /** RPM a floored throttle revs to at a standstill in 1st. */
  launchRpm: number;
}

export interface GearboxState {
  /** -1 = R, 0 = N, 1..n. */
  gear: number;
  rpm: number;
  /** Seconds of the current shift left (0 = none). */
  shiftLeft: number;
  shiftDir: -1 | 0 | 1;
  shiftFromRpm: number;
  /** s since the last gear change. */
  gearTime: number;
  /** Increments at the start of every shift. */
  shiftSeq: number;
  /** Smoothed throttle 0..1. */
  load: number;
  /** Bouncing on the limiter this tick. */
  limiter: boolean;
  /** Seconds spent on the limiter (phase of the bounce saw). Absent in old snapshots = 0. */
  limiterTime?: number;
}

export interface GearboxInput {
  /** m/s along the nose, signed. */
  fwdSpeed: number;
  latSpeed: number;
  throttle: number;
  brake: number;
  grounded: boolean;
  drifting: boolean;
  wrecked: boolean;
  /** Moving backward under the reverse pedal. */
  reversing: boolean;
}

export const GEARBOX = {
  loadTau: 0.08, // s, throttle smoothing
  slew: 25000, // rpm/s, fastest the RPM follows the wheels (a landing, a gear engaging)
  airRiseTau: 0.11, // s: free-revving up (about 0.25 s to 90%)
  airFallTau: 0.45, // s: free-revving down
  overRev: 1.04, // free-rev target at full throttle, x limiter (so full throttle reaches the limiter)
  limiterDrop: 250, // rpm of the limiter saw
  limiterPeriod: 0.07, // s
  driftShare: 0.6, // share of |latSpeed| added to the wheel speed in a slide
  blip: 300, // rpm overshoot on a downshift
  upGuard: 500, // an upshift must land at least this far above downshiftRpm
  downGuard: 400, // a downshift must land at least this far under the upshift point
  kickdownLoad: 0.9,
  kickdownMargin: 300, // the lower gear must stay this far under the full-throttle upshift point
  standstillN: 0.6, // s at rest without throttle in 1st before neutral
  wreckTau: 0.25,
} as const;

const TWO_PI = Math.PI * 2;

export function newGearbox(): GearboxState {
  return {
    gear: 0,
    rpm: 0,
    shiftLeft: 0,
    shiftDir: 0,
    shiftFromRpm: 0,
    gearTime: 0,
    shiftSeq: 0,
    load: 0,
    limiter: false,
    limiterTime: 0,
  };
}

/** Wheel-locked RPM at `speedMs` (|v|) in `gear` (-1 reverse, 0 neutral = 0), no clamping. */
export function rpmForSpeed(speedMs: number, gear: number, spec: GearboxSpec): number {
  const ratio = gear > 0 ? (spec.ratios[gear - 1] ?? 0) : gear < 0 ? spec.reverseRatio : 0;
  return ((Math.abs(speedMs) / spec.wheelRadius) * ratio * spec.finalDrive * 60) / TWO_PI;
}

const fin = (x: number): number => (Number.isFinite(x) ? x : 0);
const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (t: number): number => t * t * (3 - 2 * t);

function upPoint(spec: GearboxSpec, load: number): number {
  return lerp(spec.upshiftRpm[0], spec.upshiftRpm[1], clamp(load, 0, 1));
}

/** The gear to engage from neutral at this wheel speed: the lowest one that stays under the light upshift point. */
function pickGear(v: number, spec: GearboxSpec): number {
  const n = spec.ratios.length;
  for (let g = 1; g < n; g++) if (rpmForSpeed(v, g, spec) < spec.upshiftRpm[0] - 200) return g;
  return n;
}

function startShift(s: GearboxState, to: number, spec: GearboxSpec): void {
  s.shiftDir = to > s.gear ? 1 : -1;
  s.shiftLeft = s.shiftDir > 0 ? spec.shiftTime : spec.downshiftTime;
  s.shiftFromRpm = s.rpm;
  s.shiftSeq++;
  s.gear = to;
  s.gearTime = 0;
}

function setGear(s: GearboxState, g: number): void {
  s.gear = g;
  s.gearTime = 0;
  s.shiftLeft = 0;
  s.shiftDir = 0;
}

/** Free-revving (neutral, airborne): RPM chases a throttle target with inertia; full throttle reaches the limiter. */
function freeRev(s: GearboxState, throttle: number, spec: GearboxSpec, dt: number): void {
  const target = spec.idleRpm + throttle * (spec.limiterRpm * GEARBOX.overRev - spec.idleRpm);
  const tau = target > s.rpm ? GEARBOX.airRiseTau : GEARBOX.airFallTau;
  s.rpm += (target - s.rpm) * (1 - Math.exp(-dt / tau));
  limit(s, target > spec.limiterRpm && s.rpm > spec.limiterRpm - GEARBOX.limiterDrop - 50, spec, dt);
}

/** Limiter bounce: a saw just under the limiter, dropping `limiterDrop` rpm every `limiterPeriod` s. */
function limit(s: GearboxState, on: boolean, spec: GearboxSpec, dt: number): void {
  if (!on) {
    s.limiter = false;
    s.limiterTime = 0;
    return;
  }
  s.limiter = true;
  const t = (s.limiterTime ?? 0) + dt;
  s.limiterTime = t;
  const phase = (t % GEARBOX.limiterPeriod) / GEARBOX.limiterPeriod;
  s.rpm = spec.limiterRpm - GEARBOX.limiterDrop * phase;
}

export function stepGearbox(s: GearboxState, inp: GearboxInput, spec: GearboxSpec, dt: number): void {
  if (!(dt > 0)) return;
  const throttleIn = clamp(fin(inp.throttle), 0, 1);
  const brake = clamp(fin(inp.brake), 0, 1);
  const fwd = fin(inp.fwdSpeed);
  const lat = fin(inp.latSpeed);
  const n = spec.ratios.length;
  // reverse pedal = the brake while moving backward
  const pedal = inp.reversing ? Math.max(throttleIn, brake) : throttleIn;

  if (inp.wrecked) {
    s.load = 0;
    s.limiter = false;
    s.limiterTime = 0;
    if (s.gear !== 0) setGear(s, 0);
    s.rpm = Math.max(0, s.rpm * Math.exp(-dt / GEARBOX.wreckTau) - 800 * dt);
    if (s.rpm < 20) s.rpm = 0;
    return;
  }

  s.load = clamp(s.load + (pedal - s.load) * (1 - Math.exp(-dt / GEARBOX.loadTau)), 0, 1);
  s.gearTime += dt;
  const speed = Math.abs(fwd);

  // direction: reverse gear while backing up, out of it into neutral
  if (inp.reversing && s.gear !== -1) setGear(s, -1);
  else if (!inp.reversing && s.gear === -1) setGear(s, 0);

  // wheel speed incl. the share of the slide
  const veff = speed + (inp.drifting ? GEARBOX.driftShare * Math.abs(lat) : 0);

  if (s.gear === 0) {
    // both pedals at a standstill (the grid hold) stay in neutral and rev
    const hold = brake > 0.5 && speed < 1;
    if (inp.grounded && !inp.reversing && ((throttleIn > 0.05 && !hold) || speed > 1)) setGear(s, pickGear(veff, spec));
    else {
      freeRev(s, pedal, spec, dt);
      return;
    }
  }

  if (s.gear === -1) {
    if (!inp.grounded) freeRev(s, pedal, spec, dt);
    else follow(s, rpmForSpeed(veff, -1, spec), spec, dt);
    return;
  }

  // forward gears
  if (s.shiftLeft > 0) {
    const dur = s.shiftDir > 0 ? spec.shiftTime : spec.downshiftTime;
    s.shiftLeft -= dt;
    const target = clamp(rpmForSpeed(veff, s.gear, spec), spec.idleRpm, spec.limiterRpm);
    if (s.shiftLeft <= 0) {
      s.shiftLeft = 0;
      s.shiftDir = 0;
      s.rpm = target;
    } else {
      const p = clamp(1 - s.shiftLeft / dur, 0, 1);
      let r = lerp(s.shiftFromRpm, target, ease(p));
      if (s.shiftDir < 0) r += GEARBOX.blip * Math.sin(Math.PI * p);
      s.rpm = clamp(r, 0, spec.limiterRpm);
    }
    s.limiter = false;
    s.limiterTime = 0;
    return;
  }

  if (!inp.grounded) {
    freeRev(s, pedal, spec, dt);
    return;
  }

  // gear decisions
  const g = s.gear;
  const rpmNow = rpmForSpeed(veff, g, spec);
  const up = upPoint(spec, s.load);
  if (g === 1 && speed < 0.3 && throttleIn < 0.02 && !inp.drifting && s.gearTime > GEARBOX.standstillN) {
    setGear(s, 0);
    freeRev(s, 0, spec, dt);
    return;
  }
  if (g === 1 && speed < 0.5 && throttleIn > 0.05 && brake > 0.5) {
    setGear(s, 0); // the grid hold
    freeRev(s, pedal, spec, dt);
    return;
  }
  if (s.gearTime >= spec.minGearTime) {
    const ratioStep = g < n ? (spec.ratios[g] ?? 1) / (spec.ratios[g - 1] ?? 1) : 1;
    if (
      g < n &&
      !inp.drifting &&
      s.load > 0.08 &&
      rpmNow >= up &&
      rpmNow * ratioStep >= spec.downshiftRpm + GEARBOX.upGuard
    ) {
      startShift(s, g + 1, spec);
    } else if (g > 1) {
      const lowStep = (spec.ratios[g - 2] ?? 1) / (spec.ratios[g - 1] ?? 1);
      const lowRpm = rpmNow * lowStep;
      if (rpmNow < spec.downshiftRpm && lowRpm < up - GEARBOX.downGuard) startShift(s, g - 1, spec);
      else if (
        s.load >= GEARBOX.kickdownLoad &&
        rpmNow < spec.kickdownRpm &&
        lowRpm < spec.upshiftRpm[1] - GEARBOX.kickdownMargin
      ) {
        startShift(s, g - 1, spec);
      }
    }
    if (s.shiftLeft > 0) {
      // the shift's first tick: hold the RPM (it eases from the next tick on)
      return;
    }
  }

  // wheel-locked RPM with the launch blend in 1st
  let want = rpmForSpeed(veff, g, spec);
  if (g === 1 && want < spec.launchRpm) want = Math.max(want, lerp(spec.idleRpm, spec.launchRpm, s.load));
  want = Math.max(want, spec.idleRpm);
  follow(s, want, spec, dt);
}

/** RPM follows the wheel-locked target (slew-limited), bouncing on the limiter above it. */
function follow(s: GearboxState, want: number, spec: GearboxSpec, dt: number): void {
  want = Math.max(want, spec.idleRpm);
  if (want > spec.limiterRpm) {
    limit(s, true, spec, dt);
    return;
  }
  limit(s, false, spec, dt);
  const d = clamp(want - s.rpm, -GEARBOX.slew * dt, GEARBOX.slew * dt);
  s.rpm += d;
}
