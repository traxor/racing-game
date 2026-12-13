// WP0 corner study (docs/PLAN-v25-bot-skill.md). Two modes, no behaviour change:
//   node scripts/run-ts.mjs scripts/probes/cornerStudy.ts corners <map> <class> [difficulty=expert] [laps=4]
//     one lone AI bot (combat off); per corner of cornersOf(track): radius, turn, banking, speeds, lateral acceleration
//     reached versus the bot's budget and versus what the physics allows, exit throttle cap, slip. Analyses lap index 2
//     (the 3rd lap; laps >= 4 so a corner across the start line has its samples).
//   node scripts/run-ts.mjs scripts/probes/cornerStudy.ts slide <class> [quick=0] [kmh=60,80,...] [deg=60,90,...]
//     scripted (no AI) grip-vs-powerslide comparison on the test oval's paved infield, see the header of runSlide().
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { TUNING } from "../../src/config/tuning";
import { RaceSession } from "../../src/race/RaceSession";
import { cornersOf } from "../../src/ai/HumanModel";
import { findCorners, racingLine } from "../../src/ai/RacingLine";
import { resolveCarSpec } from "../../src/vehicle/CarClass";
import { tyreLoadFactor } from "../../src/vehicle/driftModel";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { CarSpec } from "../../src/vehicle/CarClass";
import type { DebugApi, DebugSnapshot, InputState } from "../../src/types";

const DT = TUNING.sim.fixedDt;
const G = Math.abs(TUNING.sim.gravity);
const DEG = Math.PI / 180;
const wrap = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** The lateral acceleration (m/s^2, horizontal, flat road) the tyres can give a car at speed v: per wheel
 *  maxLat = mu * tyreLoadFactor(N / N_static) * N (RaycastVehicle.ts ~l.678-681), N = (m g + downforce v^2) / 4
 *  on flat ground, so a = mu * (g + downforce v^2 / m) * tyreLoadFactor(1 + downforce v^2 / (m g)), mu = mean of
 *  frontMu and rearMu (the mean the vehicle itself uses for its yaw-rate cap, l.553). */
export function aLatPhysics(spec: CarSpec, v: number): number {
  const df = (spec.downforce * v * v) / spec.mass;
  const mu = 0.5 * (spec.frontMu + spec.rearMu);
  return mu * (G + df) * tyreLoadFactor(1 + df / G, spec.loadSensitivity);
}

/** The same on a road banked by `bank` rad (+ = outer edge higher, the bank helps). Force balance in the road frame (n = normal,
 *  s = down-slope): N = m g cos(b) + m a sin(b) + downforce; m a cos(b) = f + m g sin(b); f <= mu N tyreLoadFactor(N / (m g)).
 *  -> a = (g sin b + mu' (g cos b + df)) / (cos b - mu' sin b), iterated for the load factor. Reduces to aLatPhysics at b = 0.
 *  (A model: it ignores crest / dip vertical curvature, the cornering scrub and the tyre slip needed to make the force.) */
export function aLatBanked(spec: CarSpec, v: number, bank: number): number {
  const df = (spec.downforce * v * v) / spec.mass;
  const mu = 0.5 * (spec.frontMu + spec.rearMu);
  const sb = Math.sin(bank);
  const cb = Math.cos(bank);
  let a = aLatPhysics(spec, v);
  for (let i = 0; i < 12; i++) {
    const ratio = cb + (a * sb) / G + df / G;
    const m2 = mu * tyreLoadFactor(ratio, spec.loadSensitivity);
    a = (G * sb + m2 * (G * cb + df)) / Math.max(0.2, cb - m2 * sb);
  }
  return a;
}

const f1 = (x: number): string => x.toFixed(1);
const f2 = (x: number): string => x.toFixed(2);

// =============================================================================================== mode A: corners
interface Tick {
  D: number; // unwrapped lap distance (lap * L + progress * L)
  t: number;
  x: number;
  y: number;
  z: number;
  v: number; // horizontal speed (m/s)
  yaw: number;
  slip: number; // deg
  thr: number;
  brk: number;
  vStar: number; // the bot's profile target speed (m/s)
  off: number; // wheels off road
  bank: number; // road banking under the car, rad (+ = outer edge higher for the turn it is in; sign by road side, see bankAtCar)
  roadSide: number;
}

async function runCorners(wasmBinary: ArrayBuffer, args: string[]): Promise<void> {
  const [map = "pinewood-ridge", cls = "striker", diff = "expert", lapsS = "4", minDegS = ""] = args;
  const laps = Number(lapsS);
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: diff as never } }],
  });
  const d = s.debug;
  const bot = s.botOf(0)!;
  bot.combatOff = true;
  bot.combat.forceRampTake = false;
  d.reset({ laps });
  const track = s.track;
  const L = track.length;
  const n = track.waypoints.length;
  const h = L / n;
  const spec = resolveCarSpec(cls as never);
  const line = racingLine(track);
  const budget = TUNING.ai.classGrip[cls as "striker"] * bot.skill.gripUsage;
  const ticks: Tick[] = [];
  const cap = 600 * 60;
  let sn: DebugSnapshot = d.snapshot();
  for (let i = 0; i < cap; i++) {
    sn = d.advance(DT);
    const p = sn.player;
    const ai = sn.racers[0]!.ai;
    const nr = track.nearest(new Vector3(p.pos[0], p.pos[1], p.pos[2]));
    const wpn = track.waypoints[nr.index]!;
    const wpa = track.waypoints[(nr.index + 1) % n]!;
    const wpb = track.waypoints[(nr.index - 1 + n) % n]!;
    let tx = wpa.x - wpb.x;
    let tz = wpa.z - wpb.z;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    const dd = Math.min(3, track.halfWidthAt(nr.index) * 0.6);
    // right-of-travel is (tz, -tx); crossSlope > 0 when the right side is higher
    const crossSlope = Math.atan2(track.heightAt(wpn.x + tz * dd, wpn.z - tx * dd, wpn.y) - track.heightAt(wpn.x - tz * dd, wpn.z + tx * dd, wpn.y), 2 * dd);
    ticks.push({
      bank: crossSlope,
      roadSide: 0,
      D: sn.lap * L + sn.progress * L,
      t: sn.raceTime,
      x: p.pos[0],
      y: p.pos[1],
      z: p.pos[2],
      v: Math.hypot(p.forwardSpeed, p.lateralSpeed),
      yaw: p.yawRate,
      slip: Math.abs(p.slipAngle) / DEG,
      thr: s.appliedInputs[0]!.throttle,
      brk: s.appliedInputs[0]!.brake,
      vStar: ai ? ai.targetSpeed : 0,
      off: p.wheelsOffRoad,
    });
    if (sn.phase === "finished" || sn.lap >= laps) break;
  }
  // analysis lap: index laps-2 when there are 4+ laps (the 3rd), else the last full one; samples after it stay for wraps
  const lapIdx = Math.max(1, Math.min(2, laps - 1));
  const lo = lapIdx * L;
  const hi = lo + L;
  const inLap = ticks.filter((k) => k.D >= lo && k.D < hi);
  const lapTime = inLap.length ? inLap[inLap.length - 1]!.t - inLap[0]!.t : NaN;

  // course (velocity direction) and lateral acceleration per tick, from positions +-W ticks apart
  const W = 6;
  const course = ticks.map((_, i) => {
    const a = ticks[Math.max(0, i - W)]!;
    const b = ticks[Math.min(ticks.length - 1, i + W)]!;
    return Math.atan2(b.x - a.x, b.z - a.z);
  });
  const aLat = ticks.map((_, i) => {
    const i0 = Math.max(0, i - W);
    const i1 = Math.min(ticks.length - 1, i + W);
    if (i1 - i0 < 2) return 0;
    const rate = wrap(course[i1]! - course[i0]!) / ((i1 - i0) * DT);
    return Math.abs(ticks[i]!.v * rate);
  });

  console.log(
    `# corners ${map} ${cls} ${diff}  laps ${laps}, analysed lap index ${lapIdx}  L=${f1(L)} m, ${n} wp (h=${f2(h)} m)  lap time ${f2(lapTime)} s (samples ${inLap.length})`,
  );
  console.log(
    `# bot budget aLat = classGrip ${TUNING.ai.classGrip[cls as "striker"]} x gripUsage ${f2(bot.skill.gripUsage)} = ${f2(budget)} m/s^2;` +
      ` physics a_max(v) (flat) at 60/110/160 km/h = ${[60, 110, 160].map((k) => f1(aLatPhysics(spec, k / 3.6))).join(" / ")}`,
  );
  console.log(
    "# cols: apexD apex distance (m) | Rl/Rc min radius of the racing line / centreline (m) | turn deg (sum |kappa|, net) | bank deg at apex" +
      " (+ = outside higher, helps; from road heights +-d across; phys uses the per-tick bank under the car) | hw half width | vIn/vMin/vOut km/h at corner start / min / end |" +
      " tC s through corner | vP*min = min profile target km/h | aPk / aMn = peak / mean lateral accel (m/s^2, from path) | phys = physics limit at the" +
      " peak-tick speed, incl. bank | utPk / ut90 / utM = max / 90th percentile / mean over the corner's ticks of (lateral accel / physics limit at that tick's speed and bank) | thrM mean throttle apex->end | capT ticks apex->end with thr<0.95 and no brake" +
      " (capS = sum (1-thr) dt there, s; capB = the same counting only ticks where speed < 0.97 x the profile target) | slip max slip deg",
  );
  console.log(
    "apexD   Rl   Rc  turn(net) bank  hw |  vIn vMin vOut   tC | vP*min | aPk  aMn | phys utPk ut90 utM | thrM capT capS capB | slip",
  );
  interface Row {
    apexD: number;
    tC: number;
    capS: number;
    capT: number;
    util: number;
    utilM: number;
    bank: number;
    vPk: number;
    line: string;
  }
  const rows: Row[] = [];
  let timeInCorners = 0;
  let totCapS = 0;
  let totCapBelow = 0;
  let totCapT = 0;
  const cornerList = minDegS ? findCorners(track, Number(minDegS)) : cornersOf(track);
  console.log(`# corner list: ${minDegS ? `findCorners(track, ${minDegS} deg)` : `cornersOf(track) = findCorners(track, ${TUNING.ai.human.cornerMinTurningDeg} deg)`}: ${cornerList.length} corners`);
  for (const c of cornerList) {
    const d0 = c.start * h;
    let d1 = c.end * h;
    if (d1 < d0) d1 += L;
    const dApex = c.peak * h + (c.peak * h < d0 ? L : 0);
    const D0 = lo + d0;
    const D1 = lo + d1;
    const DA = lo + dApex;
    const seg = ticks.filter((k) => k.D >= D0 && k.D <= D1);
    if (seg.length < 3) continue;
    const idx = (k: Tick): number => ticks.indexOf(k);
    const tC = seg[seg.length - 1]!.t - seg[0]!.t;
    timeInCorners += tC;
    let minV = Infinity;
    let maxSlip = 0;
    let vStarMin = Infinity;
    let aPk = 0;
    let vAtPk = 0;
    let bankAtPk = 0;
    let sumA = 0;
    let sumPhys = 0;
    const ratios: number[] = [];
    for (const k of seg) {
      const i = idx(k);
      minV = Math.min(minV, k.v);
      maxSlip = Math.max(maxSlip, k.slip);
      if (k.vStar > 0) vStarMin = Math.min(vStarMin, k.vStar);
      if (aLat[i]! > aPk) {
        aPk = aLat[i]!;
        vAtPk = k.v;
        bankAtPk = -c.side * k.bank;
      }
      sumA += aLat[i]!;
      const ph = aLatBanked(spec, k.v, -c.side * k.bank);
      sumPhys += ph;
      ratios.push(aLat[i]! / ph);
    }
    // banking at the apex waypoint: road height across the centreline
    const wp = track.waypoints[c.peak % n]!;
    const wp2 = track.waypoints[(c.peak + 1) % n]!;
    const wp0 = track.waypoints[(c.peak - 1 + n) % n]!;
    let tx = wp2.x - wp0.x;
    let tz = wp2.z - wp0.z;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    const rx = tz; // right of the driving direction (x right, z forward)
    const rz = -tx;
    const dd = Math.min(3, track.halfWidthAt(c.peak) * 0.6);
    const hR = track.heightAt(wp.x + rx * dd, wp.z + rz * dd, wp.y);
    const hL = track.heightAt(wp.x - rx * dd, wp.z - rz * dd, wp.y);
    const bankRad = Math.atan2(c.side * (hL - hR), 2 * dd); // + = outside higher (banked into the turn)
    const bank = bankRad / DEG;
    const physPk = aLatBanked(spec, vAtPk, bankAtPk);
    // exit throttle: apex -> corner end
    const exit = ticks.filter((k) => k.D >= DA && k.D <= D1);
    let thrSum = 0;
    let capT = 0;
    let capS = 0;
    let capBelowS = 0;
    for (const k of exit) {
      thrSum += k.thr;
      if (k.thr < 0.95 && k.brk < 0.05) {
        capT++;
        capS += (1 - k.thr) * DT;
        // the cap only costs time while the car is below the speed the profile wants (above it the throttle just holds the target)
        if (k.v < 0.97 * k.vStar) capBelowS += (1 - k.thr) * DT;
      }
    }
    totCapS += capS;
    totCapBelow += capBelowS;
    totCapT += capT;
    ratios.sort((a, b) => a - b);
    const util = ratios[Math.floor(0.9 * (ratios.length - 1))]!; // 90th percentile of the per-tick a / physics
    const utilPk = ratios[ratios.length - 1]!;
    const meanPhys = sumPhys / seg.length;
    const utilM = sumA / seg.length / meanPhys;
    let kMax = 0;
    for (let j = 0; j <= (c.end - c.start + n) % n; j++) kMax = Math.max(kMax, Math.abs(line.kappa[(c.start + j) % n]!));
    const turnDeg = (c.turning * 180) / Math.PI;
    const netDeg = (Math.abs(c.netTurning) * 180) / Math.PI;
    const row =
      `${f1(dApex % L).padStart(6)} ${f1(1 / kMax).padStart(4)} ${f1(1 / c.peakKappa).padStart(4)} ${f1(turnDeg).padStart(5)}(${f1(netDeg).padStart(4)}) ` +
      `${f1(bank).padStart(4)} ${f1(track.halfWidthAt(c.peak)).padStart(3)} | ` +
      `${f1(seg[0]!.v * 3.6).padStart(4)} ${f1(minV * 3.6).padStart(4)} ${f1(seg[seg.length - 1]!.v * 3.6).padStart(4)} ${f2(tC).padStart(5)} | ` +
      `${f1(vStarMin * 3.6).padStart(5)}  | ${f1(aPk).padStart(4)} ${f1(sumA / seg.length).padStart(4)} | ` +
      `${f1(physPk).padStart(4)} ${f2(utilPk).padStart(5)} ${f2(util).padStart(5)} ${f2(utilM).padStart(5)} | ${f2(thrSum / Math.max(1, exit.length)).padStart(4)} ${String(capT).padStart(4)} ${f2(capS).padStart(5)} ${f2(capBelowS).padStart(5)} | ${f1(maxSlip)}`;
    console.log(row);
    rows.push({ apexD: dApex % L, tC, capS, capT, util, utilM, bank, vPk: vAtPk, line: row });
  }
  // lap summary
  console.log(
    `\nLAP SUMMARY ${map} ${cls} ${diff}: lap ${f2(lapTime)} s | in corners ${f2(timeInCorners)} s (${f1((100 * timeInCorners) / lapTime)}%), on straights/other ${f2(lapTime - timeInCorners)} s | exit throttle cap (apex->end, no brake): ${totCapT} ticks (${f2(totCapT * DT)} s with thr<0.95), throttle deficit ${f2(totCapS)} s-equivalent (${f1((100 * totCapS) / lapTime)}% of lap); of which while below 97% of the profile target speed (the part that can cost time): ${f2(totCapBelow)} s-equivalent (${f1((100 * totCapBelow) / lapTime)}% of lap)`,
  );
  const top = [...rows].sort((a, b) => b.tC - a.tC).slice(0, 5);
  console.log("TOP 5 corners by time through them:");
  for (const r of top) console.log("  " + r.line);
  const wU = rows.reduce((a, r) => a + r.utilM * r.tC, 0) / Math.max(1e-9, rows.reduce((a, r) => a + r.tC, 0));
  console.log(`time-weighted mean util (mean a / physics) over corners: ${f2(wU)}; max ut90 ${f2(Math.max(...rows.map((r) => r.util)))}; min ut90 ${f2(Math.min(...rows.map((r) => r.util)))}`);
  s.dispose();
}

// ================================================================================================= mode B: slide
/*
 * Scripted grip-vs-powerslide study on the test oval's paved infield (x -52..52, z -210..100), driving +Z, a right turn.
 * Coordinates: u = z + 85 along the OLD direction, w = x + 42 to the right. The CORRIDOR is an ideal corner: an entry
 * strip (u <= 0, |w| <= 5), a constant-width arc around C = (u 0, w 16) (inner radius 10 + 1 m car margin = 11, outer
 * 22 - 1 = 21) from angle 0 to theta, and an exit strip around the line through Cexit = C + 16 (sin th, -cos th)
 * with direction (cos th, sin th), |across| <= 5. The car CENTRE must stay inside (max violation is penalised and a
 * run with any violation > VIOL_TOL is invalid). Common start: u = -120 (z -205), w = w0, heading 0, entry speed v0.
 * Common finish: the car centre passes 60 m beyond Cexit along the new direction; time is measured from the start.
 * Both variants must also finish with the velocity direction within 10 deg of the new direction.
 * Each variant is optimised by a seeded random-start + coordinate-descent search over its parameters.
 */
const U0 = -85;
const W0 = -42;
const CORR_HALF = 5;
const IN_R = 11;
const OUT_R = 21;
const CEN_R = 16;
const FIN_M = 60;
const VIOL_TOL = 0.25;
const HEAD_TOL = 10 * DEG;

interface Geo {
  th: number;
  cu: number;
  cw: number;
  eu: number;
  ew: number;
  du: number;
  dw: number;
}
function geo(thDeg: number): Geo {
  const th = thDeg * DEG;
  return { th, cu: 0, cw: CEN_R, eu: CEN_R * Math.sin(th), ew: CEN_R - CEN_R * Math.cos(th), du: Math.cos(th), dw: Math.sin(th) };
}
/** metres the point (u, w) is outside the corridor (0 inside) */
function violation(g: Geo, u: number, w: number): number {
  // entry strip
  const a = Math.hypot(Math.max(0, u), Math.max(0, Math.abs(w) - CORR_HALF));
  // exit strip
  const pu = u - g.eu;
  const pw = w - g.ew;
  const along = pu * g.du + pw * g.dw;
  const across = -pu * g.dw + pw * g.du;
  const b = Math.hypot(Math.max(0, -along), Math.max(0, Math.abs(across) - CORR_HALF));
  // wedge
  const qu = u - g.cu;
  const qw = w - g.cw;
  const r = Math.hypot(qu, qw);
  const alpha = Math.atan2(qu, -qw);
  const angEx = Math.max(0, -alpha, alpha - g.th) * r;
  const radEx = Math.max(0, IN_R - r, r - OUT_R);
  const c = Math.hypot(angEx, radEx);
  return Math.min(a, b, c);
}

interface Params {
  kind: "grip" | "slide";
  v: number[]; // values (not indices)
}

interface Outcome {
  cost: number;
  valid: boolean;
  T: number;
  vOut: number;
  viol: number;
  headErr: number; // deg
  uMax: number;
  wMax: number;
  wMin: number;
  tTurn: number;
  slipMax: number;
  aPk: number;
  note: string;
}

/** worst corridor violation of the ideal grip path: entry straight at w0, circle rho from ut, exit straight */
function gripGeomWorst(g: Geo, rho: number, w0: number, ut: number): number {
  let worst = 0;
  for (let u = -120; u <= ut; u += 4) worst = Math.max(worst, violation(g, u, w0));
  for (let a = 0; a <= g.th; a += 0.05) worst = Math.max(worst, violation(g, ut + rho * Math.sin(a), w0 + rho * (1 - Math.cos(a))));
  const ex = ut + rho * Math.sin(g.th);
  const ew = w0 + rho * (1 - Math.cos(g.th));
  for (let m = 0; m <= 30; m += 5) worst = Math.max(worst, violation(g, ex + g.du * m, ew + g.dw * m));
  return worst;
}

const GRIP_NAMES = ["rho", "w0", "ut", "fs", "exitLeadDeg"];
const GRIP_GRIDS = [
  [12, 15, 18, 22, 26, 30, 35, 42, 50, 60, 75, 95, 120, 150],
  [-5, -4, -3, -2, -1, 0],
  [-100, -90, -80, -72, -64, -56, -48, -44, -40, -36, -32, -28, -24, -20, -16, -12, -8, -4, 0, 4, 8, 12, 16, 20],
  [0.86, 0.9, 0.94, 0.97, 1.0, 1.03],
  [0, 10, 20, 30, 45],
];
const SLIDE_NAMES = ["w0", "ue", "leadDeg", "flick", "vApp", "slideThr"];
const SLIDE_GRIDS = [
  [-5, -4, -3, -2, -1, 0],
  [-60, -51, -45, -39, -33, -27, -21, -15, -9, -6, -3, 0, 3, 6, 9, 12, 18, 24],
  [0, 8, 16, 24, 32, 42, 52, 64, 76, 90, 105],
  [0, 1, 2], // 0 none, 1 lift 0.35 s, 2 brake 0.25 s
  [40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180],
  [1, 0.6, 0.3],
];

/** a speed v (m/s) at which a circle of radius rho is at the physics limit (fixed point of v^2 = rho a(v)) */
function vCircle(spec: CarSpec, rho: number): number {
  let v = 20;
  for (let i = 0; i < 40; i++) v = Math.sqrt(rho * aLatPhysics(spec, v));
  return v;
}

function steerFor(spec: CarSpec, v: number, yawDemand: number): number {
  // wheel angle that gives that yaw rate (kinematic bicycle) and the steer input that makes it (RaycastVehicle ~l.410)
  const L = 2 * spec.wheelBaseHalf;
  const vm = Math.max(v, 3);
  const delta = Math.atan((yawDemand * L) / vm);
  const ratio = clamp(v / (spec.maxSpeedKmh / 3.6), 0, 1);
  const maxA = spec.steerAngleAtTopSpeed + (spec.maxSteerAngle - spec.steerAngleAtTopSpeed) * (1 - Math.pow(ratio, spec.steerCurve));
  return clamp(delta / maxA, -1, 1);
}

class Runner {
  constructor(
    readonly d: DebugApi,
    readonly spec: CarSpec,
  ) {}

  /** one scripted run; `ctl` decides the input each tick from the state */
  run(kmh: number, thDeg: number, p: Params): Outcome {
    const g = geo(thDeg);
    const d = this.d;
    const spec = this.spec;
    const grip = p.kind === "grip";
    const w0 = p.v[0]!;
    // controller state
    let braking = false;
    let vd = 0;
    let vdPrev = 0;
    let released = false;
    let pressed = false;
    let flickLeft = 0;
    let turnDone = false;
    let integ = 0;
    // quick geometric reject for the grip variant: the ideal circle must fit the corridor
    let rho = 0;
    let ut = 0;
    let vc = 0;
    let fs = 1;
    let exitLead = 0;
    let vApp = 0;
    let ue = 0;
    let lead = 0;
    let flick = 0;
    let slideThr = 1;
    if (grip) {
      rho = p.v[0]!;
      // the grip variant's w0 / ut are 1 and 2
    }
    let w0g = 0;
    if (grip) {
      rho = p.v[0]!;
      w0g = p.v[1]!;
      ut = p.v[2]!;
      fs = p.v[3]!;
      exitLead = p.v[4]! * DEG;
      vc = fs * vCircle(spec, rho);
      const worst = gripGeomWorst(g, rho, w0g, ut);
      if (worst > VIOL_TOL) {
        return { cost: 500 + 50 * worst, valid: false, T: NaN, vOut: NaN, viol: worst, headErr: NaN, uMax: NaN, wMax: NaN, wMin: NaN, tTurn: NaN, slipMax: NaN, aPk: NaN, note: "geometry" };
      }
    } else {
      ue = p.v[1]!;
      lead = p.v[2]! * DEG;
      flick = p.v[3]!;
      vApp = p.v[4]! / 3.6;
      slideThr = p.v[5]!;
    }
    const wStart = grip ? w0g : w0;
    d.reset();
    d.teleport(W0 + wStart, U0 - 120, 0, kmh / 3.6);
    let sn = d.snapshot();
    let tick = 0;
    let maxViol = 0;
    let uMax = -1e9;
    let wMax = -1e9;
    let wMin = 1e9;
    let slipMax = 0;
    let aPk = 0;
    const vdHist: number[] = [];
    const posHist: number[][] = [];
    let tTurn = NaN;
    let prevAlong = -Infinity;
    let prevT = 0;
    let T = NaN;
    let vOut = NaN;
    let finHead = NaN;
    let ending = false;
    const maxTicks = 40 * 60;
    for (; tick < maxTicks; tick++) {
      const pl = sn.player;
      const u = pl.pos[2] - U0;
      const w = pl.pos[0] - W0;
      const v = Math.hypot(pl.forwardSpeed, pl.lateralSpeed);
      const psi = pl.heading;
      const vdNow = wrap(pl.heading - pl.slipAngle);
      vd = tick === 0 ? vdNow : vd + wrap(vdNow - vdPrev); // unwrapped velocity direction (a 180 deg turn crosses +-pi)
      vdPrev = vdNow;
      const t = tick * DT;
      // path measures
      maxViol = Math.max(maxViol, violation(g, u, w));
      uMax = Math.max(uMax, u);
      wMax = Math.max(wMax, w);
      wMin = Math.min(wMin, w);
      slipMax = Math.max(slipMax, Math.abs(pl.slipAngle) / DEG);
      // lateral acceleration from the PATH (positions 12 ticks apart), not from the snapshot's slip angle
      vdHist.push(Math.atan2(w, u));
      posHist.push([u, w]);
      if (posHist.length > 24) {
        const a0 = posHist[posHist.length - 25]!;
        const a1 = posHist[posHist.length - 13]!;
        const a2 = posHist[posHist.length - 1]!;
        const c1 = Math.atan2(a1[1] - a0[1], a1[0] - a0[0]);
        const c2 = Math.atan2(a2[1] - a1[1], a2[0] - a1[0]);
        aPk = Math.max(aPk, v * Math.abs(wrap(c2 - c1) / (12 * DT)));
      }
      if (Number.isNaN(tTurn) && vd >= g.th - 3 * DEG) tTurn = t;
      // finish: along the new direction beyond Cexit
      const along = (u - g.eu) * g.du + (w - g.ew) * g.dw;
      const acrossF = -(u - g.eu) * g.dw + (w - g.ew) * g.du;
      if (along >= FIN_M && vd >= 0.6 * g.th && Math.abs(acrossF) <= CORR_HALF + 1) {
        const f = prevAlong < FIN_M ? (FIN_M - prevAlong) / (along - prevAlong) : 1;
        T = prevT + clamp(f, 0, 1) * DT;
        vOut = v * 3.6;
        finHead = Math.abs(wrap(vd - g.th));
        ending = true;
        break;
      }
      prevAlong = along;
      prevT = t;
      if (pl.wrecked || pl.upY < 0.5) break;

      // ------------------------------------------------ control
      const inp: Partial<InputState> = { throttle: 0, brake: 0, steer: 0, drift: false };
      // the steering follower: heading target from the path section the car is in
      let psiD = 0;
      let yawFF = 0;
      const sliding = !grip && pressed && !released;
      if (grip) {
        const cu = ut;
        const cw = w0g + rho;
        const ru = u - cu;
        const rw = w - cw;
        const phi = Math.atan2(ru, -rw);
        const rr = Math.hypot(ru, rw);
        if (turnDone || phi > g.th || vd >= g.th - 2 * DEG) {
          turnDone = true;
        }
        if (!turnDone && u >= ut && phi >= -0.02) {
          psiD = phi + Math.atan(0.12 * (rr - rho));
          yawFF = v / rho;
        } else if (!turnDone) {
          psiD = -Math.atan(0.08 * (w - w0g));
        }
        if (turnDone) {
          const across = -(u - g.eu) * g.dw + (w - g.ew) * g.du;
          psiD = g.th - clamp(Math.atan(0.06 * across), -0.15, 0.15);
        }
        // speed
        const dist = ut - u;
        if (!turnDone && u < ut) {
          const target = vc;
          if (v > target + 0.2) {
            if (braking || (v * v - target * target) / (2 * Math.max(dist, 0.3)) >= 11) {
              braking = true;
              inp.brake = 1;
            }
          } else {
            braking = false;
            inp.throttle = v < target - 0.5 ? 1 : clamp((target - v) * 0.8, 0, 1);
          }
          if (braking && v <= target) braking = false;
        } else if (!turnDone) {
          // on the circle: hold vc, full throttle over the last exitLead of the turn
          if (vd >= g.th - exitLead) inp.throttle = 1;
          else if (v > vc + 0.5) inp.brake = 0.3;
          else inp.throttle = clamp((vc - v) * 0.8 + 0.25, 0, 1);
        } else inp.throttle = 1;
        const wd = psiD - psi;
        integ = clamp(integ + 0.5 * wrap(wd) * DT, -0.4, 0.4);
        const yawD = yawFF * (turnDone ? 0 : 1) + 3 * wrap(wd) + integ;
        inp.steer = steerFor(spec, v, yawD);
      } else {
        // slide: approach on w0, then drift + full steer from ue, release at theta - lead, then straight out
        if (!pressed && u < ue) {
          psiD = -Math.atan(0.08 * (w - w0));
          const dist = ue - u;
          const target = vApp;
          if (v > target + 0.2) {
            if (braking || (v * v - target * target) / (2 * Math.max(dist, 0.3)) >= 11) {
              braking = true;
              inp.brake = 1;
            }
          } else {
            braking = false;
            inp.throttle = v < target - 0.5 ? 1 : clamp((target - v) * 0.8, 0, 1);
          }
          if (braking && v <= target) braking = false;
          // flick in the last 0.35 s / 0.25 s before the press (only if the speed is at the target)
          if (flick === 1 && dist < v * 0.35) inp.throttle = 0;
          if (flick === 2 && dist < v * 0.25) {
            inp.throttle = 0;
            inp.brake = 1;
          }
          const wd = psiD - psi;
          integ = clamp(integ + 0.5 * wrap(wd) * DT, -0.4, 0.4);
          inp.steer = steerFor(spec, v, 3 * wrap(wd) + integ);
        } else if (!released && vd < g.th - lead) {
          pressed = true;
          inp.drift = true;
          inp.steer = 1;
          inp.throttle = slideThr;
          if (flickLeft > 0) flickLeft--;
        } else {
          released = true;
          const across = -(u - g.eu) * g.dw + (w - g.ew) * g.du;
          psiD = g.th - clamp(Math.atan(0.06 * across), -0.15, 0.15);
          inp.throttle = 1;
          const wd = psiD - psi;
          integ = clamp(integ + 0.5 * wrap(wd) * DT, -0.4, 0.4);
          inp.steer = steerFor(spec, v, 3 * wrap(wd) + integ);
        }
      }
      void sliding;
      if (process.env.TRACE && tick % 6 === 0)
        console.log(
          `    t ${t.toFixed(2)} u ${u.toFixed(1)} w ${w.toFixed(1)} v ${(v * 3.6).toFixed(0)} hd ${(psi / DEG).toFixed(0)} vd ${(vd / DEG).toFixed(0)} slip ${(pl.slipAngle / DEG).toFixed(0)} yaw ${pl.yawRate.toFixed(2)} thr ${inp.throttle} brk ${inp.brake} st ${inp.steer!.toFixed(2)} dr ${inp.drift ? 1 : 0} phase ${pl.driftPhase} viol ${violation(g, u, w).toFixed(1)}`,
        );
      d.setInput(inp);
      sn = d.advance(DT);
    }
    const viol = maxViol;
    const head = finHead / DEG;
    const finished = ending && Number.isFinite(T);
    const valid = finished && viol <= VIOL_TOL && finHead <= HEAD_TOL;
    const cost = finished ? T + 6 * Math.max(0, viol - 0.1) + 0.3 * Math.max(0, head - 5) : 900 + tick * 0.001;
    return { cost, valid, T, vOut, viol, headErr: head, uMax, wMax, wMin, tTurn, slipMax, aPk, note: finished ? "" : "no finish" };
  }
}

/** seeded random start + coordinate descent over discrete grids; returns the best (lowest cost) */
function search(
  kind: "grip" | "slide",
  grids: number[][],
  evalFn: (v: number[]) => Outcome,
  seed: number,
  starts: number,
  descents: number,
  initial: number[][] = [],
): { v: number[]; out: Outcome; evals: number } {
  let st = seed >>> 0;
  const rnd = (): number => {
    st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
    return st / 4294967296;
  };
  const memo = new Map<string, Outcome>();
  const ev = (ix: number[]): Outcome => {
    const key = ix.join(",");
    let o = memo.get(key);
    if (!o) {
      o = evalFn(ix.map((j, k) => grids[k]![j]!));
      memo.set(key, o);
    }
    return o;
  };
  void kind;
  const pts: { ix: number[]; o: Outcome }[] = [];
  for (const v0 of initial) {
    const ix = v0.map((x, k) => grids[k]!.indexOf(x));
    pts.push({ ix, o: ev(ix) });
  }
  for (let i = 0; i < starts; i++) {
    const ix = grids.map((g) => Math.floor(rnd() * g.length));
    pts.push({ ix, o: ev(ix) });
  }
  pts.sort((a, b) => a.o.cost - b.o.cost);
  let best = pts[0]!;
  for (let k = 0; k < Math.min(descents, pts.length); k++) {
    let cur = pts[k]!;
    let improved = true;
    let guard = 0;
    while (improved && guard++ < 30) {
      improved = false;
      for (let dim = 0; dim < grids.length; dim++) {
        for (const dl of [-2, -1, 1, 2]) {
          const j = cur.ix[dim]! + dl;
          if (j < 0 || j >= grids[dim]!.length) continue;
          const ix = cur.ix.slice();
          ix[dim] = j;
          const o = ev(ix);
          if (o.cost < cur.o.cost - 1e-6) {
            cur = { ix, o };
            improved = true;
          }
        }
      }
    }
    if (cur.o.cost < best.o.cost) best = cur;
  }
  return { v: best.ix.map((j, k) => grids[k]![j]!), out: best.o, evals: memo.size };
}

async function runSlide(wasmBinary: ArrayBuffer, args: string[]): Promise<void> {
  const [cls = "striker", quick = "0", kmhArg, degArg] = args;
  const speeds = kmhArg ? kmhArg.split(",").map(Number) : [60, 80, 100, 130, 160];
  const angles = degArg ? degArg.split(",").map(Number) : [60, 90, 120, 180];
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "p", control: "external", carClass: cls as never }],
  });
  const spec = resolveCarSpec(cls as never);
  const run = new Runner(s.debug, spec);
  const q = quick === "1";
  // calibration: steady-state lateral acceleration measured (full steer, speed held) vs the formula aLatPhysics (tyre limit only)
  for (const kmh of [60, 110, 160]) {
    const d = s.debug;
    d.reset();
    d.teleport(-50, -205, 0, kmh / 3.6);
    let sumA = 0;
    let sumV = 0;
    let nn = 0;
    for (let i = 0; i < 180; i++) {
      const v = Math.hypot(d.snapshot().player.forwardSpeed, d.snapshot().player.lateralSpeed);
      d.setInput({ steer: 1, throttle: clamp((kmh / 3.6 - v) * 0.8 + 0.3, 0, 1) });
      const pl = d.advance(DT).player;
      if (i >= 72) {
        sumA += Math.hypot(pl.forwardSpeed, pl.lateralSpeed) * pl.yawRate;
        sumV += Math.hypot(pl.forwardSpeed, pl.lateralSpeed);
        nn++;
      }
    }
    const vm = sumV / nn;
    console.log(`# calibration ${cls}: full-steer circle at ${kmh} km/h (mean v ${f1(vm * 3.6)}): measured a = v*yawRate ${f1(sumA / nn)} m/s^2 vs formula ${f1(aLatPhysics(spec, vm))} (bot classGrip ${TUNING.ai.classGrip[cls as "striker"]})`);
  }
  console.log(`# slide study, class ${cls}: grip (best over ${GRIP_NAMES.join(",")}) vs powerslide (best over ${SLIDE_NAMES.join(",")})`);
  console.log(`# corridor: corner of inner radius 10 m, centre line radius ${CEN_R}, car-centre half width ${CORR_HALF} m around the centre line (radii ${IN_R}..${OUT_R} on the arc); start 120 m before the corner at entry speed; finish ${FIN_M} m past the corner exit along the new direction; max centre excursion outside the corridor ${VIOL_TOL} m, final velocity direction within 10 deg.`);
  console.log("# T = time start -> finish (s). Verdict: SLIDE FASTER / TIE (within 0.1 s) / SLIDE SLOWER, delta = T_grip - T_slide (+ = slide faster).");
  console.log("# 'u+' = furthest the car centre went along the old direction past the corner start (m), 'w' = lateral range (m).");
  for (const kmh of speeds) {
    for (const deg of angles) {
      const t0 = Date.now();
      // grip stage 1: every (rho, w0, ut) whose ideal circle fits the corridor, simulated at fs 1.0 / lead 10; stage 2: descent from the best
      const g = geo(deg);
      const feas: number[][] = [];
      for (const rho of GRIP_GRIDS[0]!) for (const w0 of GRIP_GRIDS[1]!) for (const ut of GRIP_GRIDS[2]!) if (gripGeomWorst(g, rho, w0, ut) <= VIOL_TOL) feas.push([rho, w0, ut, 1.0, 10]);
      const stride = Math.max(1, Math.ceil(feas.length / (q ? 60 : 200)));
      const seeds0 = feas.filter((_, i) => i % stride === 0);
      const scored = seeds0.map((v) => ({ v, o: run.run(kmh, deg, { kind: "grip", v }) })).sort((a, b) => a.o.cost - b.o.cost);
      const gr = search("grip", GRIP_GRIDS, (v) => run.run(kmh, deg, { kind: "grip", v }), 11 + deg + kmh + Number(process.env.SEEDADD ?? 0), 0, q ? 3 : 6, scored.slice(0, q ? 3 : 6).map((x) => x.v));
      gr.evals += seeds0.length;
      const sl = search("slide", SLIDE_GRIDS, (v) => run.run(kmh, deg, { kind: "slide", v }), 77 + deg + kmh + Number(process.env.SEEDADD ?? 0), q ? 40 : 120, q ? 2 : 5);
      const fmt = (names: string[], o: { v: number[]; out: Outcome }): string =>
        o.out.valid
          ? `T ${f2(o.out.T)} vOut ${f1(o.out.vOut)} turnDone@${f2(o.out.tTurn)} slipMax ${f1(o.out.slipMax)} aPk ${f1(o.out.aPk)} u+ ${f1(o.out.uMax)} w ${f1(o.out.wMin)}..${f1(o.out.wMax)} viol ${f2(o.out.viol)} head ${f1(o.out.headErr)} [${names.map((n, i) => `${n}=${o.v[i]}`).join(" ")}]`
          : `NO VALID RUN (best cost ${f2(o.out.cost)}, T ${f2(o.out.T)}, viol ${f2(o.out.viol)}, head ${f1(o.out.headErr)}, ${o.out.note}) [${names.map((n, i) => `${n}=${o.v[i]}`).join(" ")}]`;
      let verdict = "n/a";
      let delta = NaN;
      if (gr.out.valid && sl.out.valid) {
        delta = gr.out.T - sl.out.T;
        verdict = Math.abs(delta) <= 0.1 ? "TIE" : delta > 0 ? "SLIDE FASTER" : "SLIDE SLOWER";
      } else if (gr.out.valid) verdict = "SLIDE NO VALID RUN";
      else if (sl.out.valid) verdict = "GRIP NO VALID RUN";
      console.log(`\n${cls} ${kmh} km/h x ${deg} deg  => ${verdict}  delta(grip-slide) ${Number.isFinite(delta) ? (delta >= 0 ? "+" : "") + f2(delta) : "n/a"} s   (${gr.evals}+${sl.evals} runs, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
      console.log("   grip : " + fmt(GRIP_NAMES, gr));
      console.log("   slide: " + fmt(SLIDE_NAMES, sl));
      if (process.env.TRACE) {
        console.log("  grip trace:");
        run.run(kmh, deg, { kind: "grip", v: gr.v });
        console.log("  slide trace:");
        run.run(kmh, deg, { kind: "slide", v: sl.v });
      }
    }
  }
  s.dispose();
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [mode, ...rest] = args;
  if (mode === "corners") return runCorners(wasmBinary, rest);
  if (mode === "slide") return runSlide(wasmBinary, rest);
  console.log("usage: cornerStudy.ts corners <map> <class> [difficulty] [laps] | slide <class> [quick=0|1] [kmh,..] [deg,..]");
}
