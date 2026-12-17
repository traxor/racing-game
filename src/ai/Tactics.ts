// Traffic tactics of one bot: follow, overtake, defend, avoid. Each decision (every TUNING.ai.tactics.period ticks, about
// 10 Hz) reads the bot's delayed view of the other cars (ai/Perception), moved forward by the view's age at constant
// velocity, and picks
//   * a lateral offset from the racing line (the target, slewed per tick: 1.5 m/s, faster only to avoid a crash, back to
//     the line in about a second), and
//   * a speed limit for traffic: a follow gap (time gap by aggression) or a comfortable stop behind whatever is in the
//     lane. The limit is re-evaluated every tick from the last decision's gap, so braking does not wait for 10 Hz.
// Every candidate path is checked against every car's predicted path over a 2 s horizon (box to box separation); an
// overtake starts only through a clear path, holds its side for a minimum time, and ends once the car is passed.
// Alone on the track (or with nobody near) the output is exactly "no offset, no limit", so a lone bot drives the line.
// Pure and DOM-free: no clock, no RNG, preallocated scratch (nothing allocated per tick except the `nearest` result).
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import type { Car } from "../vehicle/Car";

import type { CarSpec } from "../vehicle/CarClass";
import type { ControlMemory, DriveMods } from "./Controller";
import { cornersOf, delayTicks, wallLimits } from "./HumanModel";
import type { Corner } from "./RacingLine";
import { racingLine } from "./RacingLine";
import type { RacingLine } from "./RacingLine";
import { longitudinalModel } from "./SpeedProfile";
import { HZ_BARRIER, HZ_HOLE, HZ_SKY, WORLD_HAZARDS } from "./Perception";
import type { Traffic } from "./Perception";
import { HazardAwareness, hash01 } from "./HazardAwareness";
import { onOtherRoad } from "./forks";
import { rampGone, rampPlan } from "./Ramps";
import { Obstructions, carIsObstruction, hazardIsObstruction } from "./Obstructions";
import { Corridor, CorridorInput, CorridorResult, MAX_STATIONS, VERDICT_SHUT, offsetAt } from "./Corridor";
import type { BotHold, BotSkill, BotWhy } from "./types";

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const lerp2 = (pair: readonly number[], t: number): number => pair[0]! + (pair[1]! - pair[0]!) * t;

type Mode = "line" | "follow" | "overtake" | "defend" | "avoid";

export class Tactics {
  /** Current tactic for the debug view: line, follow, overtake L/R, defend, avoid. */
  name = "line";
  /** Decisions made, overtakes started, defences made (tests and tuning read them). */
  readonly counts = {
    decisions: 0,
    overtakes: 0,
    defends: 0,
    avoids: 0,
    hazardDecisions: 0,
    lateBrakes: 0,
    rams: 0,
    patientPasses: 0,
    /** Decisions with an obstruction in range, and those where the corridor found no way round (shut). */
    corridors: 0,
    shuts: 0,
    squeezes: 0,
  };

  private mode: Mode = "line";
  private tick = 0;
  /** The commanded offset from the line now (m), and its target. */
  private T = 0;
  private Tc = 0;
  private itemOnly = false; // the target is the item offset alone (refreshed every tick)
  private fast = false; // the slew uses the avoid rate
  private vNow = 0; // forward speed at the last step, m/s
  private standT = 0; // seconds at a standstill
  private capId = -1; // the car (or hazard id) the follow limit is for
  private raced = false; // the car has been at racing speed since the start or the last respawn: stopped again, it is in a jam, not on a grid
  private dNow = 0; // my lateral (m) at the last decision
  private launched = false; // the car has been above pullOutMs since the start or the last respawn (not a standing start any more)
  private side = 0; // + right / - left, of the overtake
  private passId = -1; // car index being passed
  private commitUntil = 0;
  private defendCorner = -1; // corner (start index) already defended on this approach
  private defendUntil = 0;
  // follow / stop limit from the last decision
  private capActive = false;
  private capGap0 = 0;
  private capV = 0;
  private capTick = 0;
  private capGapWanted = 0;
  private emergency = false;
  private stillSide = 0; // the side a stopped car just ahead (not yet cleared) has to be passed on, 0 none
  private tooCloseSide = 0; // ... and the side (+1 right, -1 left) it is to be passed on
  private halfWidth = 8; // road half width at the bot (last decision)
  private pullCap = Infinity; // speed limit (m/s) for approaching a stood-still car that must be turned round
  private settleW = -1; // after the launch window: 0..1 blend from the launch follow gap to the normal one (-1: not settling)
  private inLaunch = false; // the launch window: the grid is still packed, so the follow gap is the launch gap
  private blind = false; // the launch assumption: the delayed view still shows the grid cars parked (they launch too)
  private tooClose = false; // a stopped car so close ahead that the bot cannot steer round it: hold (and back off)
  private readonly bounds = { lo: 0, hi: 0 }; // scratch of offsetBounds
  private hwOf: ((j: number) => number) | null = null; // the track's half-width lookup, bound once (a tactics object serves one track)
  private readonly bComf: number;
  private readonly halfA: number;
  private readonly halfL: number;
  private readonly phase: number;
  private delay: number;
  // scratch: the others in the bot's frame (rs ahead of the bot, rd centre lateral, ...)
  private rId = new Int32Array(0);
  private rs = new Float64Array(0);
  private rd = new Float64Array(0);
  private rvA = new Float64Array(0);
  private rvL = new Float64Array(0);
  private rEA = new Float64Array(0);
  private rEL = new Float64Array(0);
  private rW = new Uint8Array(0);
  private rP = new Uint8Array(0); // 1 = spawn-protected (v28)
  private rBehind = new Uint8Array(0);
  /** 1 = a hazard the bot steers round but never brakes for (oil, spikes, mine): no follow cap, no emergency, not a stopped car. */
  private rSoft = new Uint8Array(0);
  /** What this bot has seen lying on the road. */
  readonly awareness: HazardAwareness;
  private rm = 0;
  /** Scratch ids from here on are hazards (virtual cars), the ones below are cars. */
  private hazBase = 0;
  /** Seconds each car (by racer index) has been standing still, as seen at the decisions. */
  private still = new Float64Array(0);
  // the bot's frame for the current decision
  private sMe = 0;
  private dev0 = 0;
  private vEval = 0;
  private lineRef: RacingLine | null = null;
  private lineSpacing = 1;
  // racecraft numbers of this bot's skill (TUNING.ai.tactics.push lerped by skill.push; the plain numbers at push 0)
  private rateM = 0;
  private keepSepM = 0;
  private gapMul = 1;
  private cornerGapM = 1;
  private fasterM = 0;
  private closingM = 0;
  private startBaseM = 0;
  private startSpeedS = 0;
  private touchTolM = 0;
  private swingM = 0; // share of the racing line's sideways swing the lane-change rate makes up for
  private defendBehindM = 0;
  private lateMaxM = 0;
  private followPatienceS = Infinity;
  private followId = -1; // the car this bot has been following, and for how long (s)
  private followT = 0;
  private lateNow = 0; // m: the braking point shift of a late-braking pass in progress (0 = none)
  private lateSeen = false; // ... and the braking zone of its corner has been entered
  private lateUntil = 0; // tick at which the shift is dropped whatever happens
  private ramming = false; // the follow limit is lifted for a car this bot is about to ram
  private hardSep = 0; // the smallest separation to anything but a soft hazard in the last evalSep
  private firstSep = 0; // the separation at the first horizon step of the last evalSep (the nearest car's)
  // v32 corridor (ai/Obstructions + ai/Corridor): a lateral path round what will not get out of the way
  /** 1 = the car has been seen moving in this race (a car that stops then is in a queue or recovering: it needs corridor.stillS to count as an obstruction; one that never moved is parked). */
  private everMoved = new Uint8Array(0);

  /** Seconds car `id` has stood still, as this bot has seen it (0 while it moves or before the first decision). */
  stillSeconds(id: number): number {
    return id < this.still.length ? this.still[id]! : 0;
  }
  private readonly obs = new Obstructions();
  private readonly corr = new Corridor();
  private readonly cIn = new CorridorInput();
  private readonly cOut = new CorridorResult();
  /** 1 = an obstruction the corridor plans round (never a lead, not in the path check); 0 = a car / hazard the old rules handle. */
  private rObs = new Uint8Array(0);
  private corrActive = false; // the corridor drives the lateral target (an obstruction is in range and a way round exists)
  private corrShut = false; // an obstruction is in range and no way round exists
  private corrBlockGap = Infinity; // bumper gap to the obstruction that shuts the road (m)
  private corrTarget = 0; // the offset (m from the line) the corridor wants now
  private corrV = Infinity; // speed to be at when reaching the first obstruction (Infinity: none)
  private corrGap0 = 0; // gap to it at the last decision
  private corrTick = 0;
  private corrStop = false; // the limit is a stop (shut) rather than a squeeze speed
  private corrPrevS0 = 0; // the previous plan: the bot's arc at the time, the station spacing, count and lateral per station
  private corrPrevDs = 0;
  private corrPrevN = -1;
  private corrPrevTick = 0;
  private readonly corrPrev = new Float64Array(MAX_STATIONS + 1);
  private humanOff = 0; // the human model's line error at the last step (m)

  constructor(
    private skill: BotSkill,
    readonly selfIndex: number,
    spec: CarSpec,
    dt: number,
  ) {
    this.bComf = longitudinalModel(spec).brakeDecel * TUNING.ai.tactics.brakeShare;
    this.halfA = spec.length / 2;
    this.halfL = spec.width / 2;
    this.phase = selfIndex % TUNING.ai.tactics.period;
    this.awareness = new HazardAwareness(selfIndex);
    this.delay = delayTicks(skill.reactionMs, dt);
    this.cacheSkill();
  }

  setSkill(skill: BotSkill, dt: number): void {
    this.skill = skill;
    this.delay = delayTicks(skill.reactionMs, dt);
    this.cacheSkill();
  }

  /** The racecraft numbers for the skill's `push` (push 0: exactly the plain TUNING.ai.tactics numbers). */
  private cacheSkill(): void {
    const C = TUNING.ai.tactics;
    const P = C.push;
    const p = this.skill.push;
    this.rateM = lerp2(P.rate, p);
    this.keepSepM = lerp2(P.keepSep, p);
    this.gapMul = lerp2(P.timeGapMul, p);
    this.cornerGapM = lerp2(P.cornerGapScale, p);
    this.fasterM = lerp2(P.fasterMarginMs, p);
    this.closingM = lerp2(P.closingMs, p);
    this.startBaseM = lerp2(P.startBaseM, p);
    this.startSpeedS = lerp2(P.startSpeedS, p);
    this.touchTolM = lerp2(P.touchTolM, p);
    this.swingM = lerp2(P.swingComp, p);
    this.defendBehindM = lerp2(P.defendBehindM, p);
    this.lateMaxM = lerp2(P.lateBrakeM, p);
    this.followPatienceS = p >= C.followMinPush ? C.followPatienceS / p : Infinity;
  }

  reset(skill: BotSkill, dt: number): void {
    this.setSkill(skill, dt);
    this.counts.decisions =
      this.counts.overtakes =
      this.counts.defends =
      this.counts.avoids =
      this.counts.hazardDecisions =
      this.counts.lateBrakes =
      this.counts.rams =
      this.counts.patientPasses =
      this.counts.corridors =
      this.counts.shuts =
      this.counts.squeezes =
        0;
    this.awareness.reset();
    this.forget();
    this.itemOffset = 0;
  }

  /** Drops the decision state (mode, offsets, commitments, caps) but keeps the counters (a respawn or a recovery). */
  forget(): void {
    this.name = "line";
    this.mode = "line";
    this.tick = 0;
    // the awareness stamps hazards with this clock: left alone, the old epoch's stamps stay in the future for as long as the
    // race had run, and `tick - first >= delay` never held again (the bot drove into the oil it had seen)
    this.awareness.reset();
    this.T = this.Tc = 0;
    this.itemOnly = false;
    this.fast = false;
    this.side = 0;
    this.passId = -1;
    this.commitUntil = 0;
    this.defendCorner = -1;
    this.defendUntil = 0;
    this.capActive = false;
    this.still.fill(0);
    this.everMoved.fill(0);
    this.tooClose = false;
    this.stillSide = 0;
    this.pullCap = Infinity;
    this.launched = false;
    this.raced = false;
    this.standT = 0;
    this.emergency = false;
    this.followId = -1;
    this.followT = 0;
    this.lateNow = 0;
    this.lateSeen = false;
    this.ramming = false;
    this.corrOff();
  }

  /** The corridor is not in play: no plan, no limit. */
  private corrOff(): void {
    this.corrActive = false;
    this.corrShut = false;
    this.corrBlockGap = Infinity;
    this.corrV = Infinity;
    this.corrPrevN = -1;
    this.rObs.fill(0);
  }

  /**
   * The offset a pickup box, boost pad or dodge asks for (m from the line, 0 = none; ai/Combat). Lowest priority: it only
   * replaces "stay on the line", so an overtake, a defence or an avoid in progress ignore it; the path check still applies.
   */
  itemOffset = 0;
  private itemLimited = false; // the last item target was cut by the road
  /** The jump ramp (track.ramps index) the bot is taking on purpose for its air box (ai/Combat), -1 = none. While set,
   *  the item offset is applied as it is (Combat moves it in absolute terms), no overtake or defence starts, and that
   *  ramp is not kept clear of. */
  rampTake = -1;
  /** Speed limit (m/s) of the ramp take (ai/Combat), Infinity = none. */
  itemSpeedCap = Infinity;
  /** The route piece the bot drives (0 = the main road; BotDriver sets it each tick): hazards on another piece are not its business. */
  routePiece = 0;
  /** Conditional jumps taken as FREE this tick (`ControlMemory.rampsOff`): a kicker that is gone while its jump is off is no band, no corridor wall. */
  private rampsOff = 0;
  // the lateral band (m from the line) that keeps clear of the ramps ahead (ai/Ramps), refreshed by rampBand
  private bandLo = -Infinity;
  private bandHi = Infinity;

  /** Gives up an overtake in progress (a back-off: the side is chosen afresh once the car is rolling again). */
  releaseOvertake(): void {
    if (this.mode !== "overtake") return;
    this.mode = "line";
    this.passId = -1;
    this.side = 0;
    this.commitUntil = 0;
    this.Tc = this.T = 0;
    this.name = "line";
  }

  /** The offset now (m from the line; + = right). */
  get offset(): number {
    return this.T;
  }

  /**
   * Held at a standstill right behind a stopped car, too close to steer round it (a grid slot behind a parked car): the
   * way out is to back off first (ai/Recovery's short idle time).
   */
  get boxedIn(): boolean {
    return this.tooClose && this.vNow < 1;
  }

  /** The speed limits in force at speed `vMe`, lowest first, and what the bot follows (the sim's race trace; on demand only). */
  explain(vMe: number, dt: number): Pick<BotWhy, "holds" | "lead" | "leadGapM" | "offsetM" | "targetM" | "corridor" | "shut"> {
    const holds: BotHold[] = [];
    const add = (by: string, capMs: number): void => {
      if (capMs < Infinity) holds.push({ by, capMs });
    };
    if (this.capActive && !this.ramming) add("behind", this.limitFor(this.capGap0 - (vMe - this.capV) * (this.tick - this.capTick) * dt, this.capV, vMe));
    if (this.tooClose) add("standing-start", 0);
    if (this.corrV < Infinity) {
      const g = this.corrGap0 - vMe * (this.tick - this.corrTick) * dt - (this.corrStop ? TUNING.ai.corridor.stopGapM : 1);
      add(this.corrStop ? "shut" : "squeeze", Math.sqrt(this.corrV * this.corrV + 2 * this.bComf * Math.max(g, 0)));
    }
    add("crawl", this.pullCap);
    add("item", this.itemSpeedCap);
    if (this.emergency && !this.ramming) add("emergency", Math.max(0, vMe - TUNING.ai.tactics.emergencyDropMs));
    holds.sort((a, b) => a.capMs - b.capMs);
    return {
      holds,
      lead: !this.capActive ? null : this.capId >= this.hazBase ? "hazard" : this.capId,
      leadGapM: this.capActive ? this.capGap0 : Infinity,
      offsetM: this.T,
      targetM: this.Tc,
      corridor: this.corrActive,
      shut: this.corrShut,
    };
  }

  /** The car has raced (not a standing start). */
  get hasRaced(): boolean {
    return this.raced;
  }

  /** Something that will not move (a barrier, a parked or wrecked car) stands right in front of the nose. */
  get nosedIn(): boolean {
    const C = TUNING.ai.tactics;
    for (let i = 0; i < this.rm; i++) {
      const id = this.rId[i]!;
      if (this.rSoft[i] === 1 || this.rs[i]! <= 0 || this.rs[i]! - this.rEA[i]! - this.halfA > C.nosedGapM) continue;
      if (!(id >= this.hazBase || this.rW[i] === 1 || this.everMoved[id] === 0)) continue;
      if (this.still[id]! < C.pullOutStillS) continue;
      if (Math.abs(this.rd[i]! - this.dNow) < this.rEL[i]! + this.halfL + C.nosedMarginM) return true;
    }
    return false;
  }

  /** The side (+1 right, -1 left) the car boxed in should point its nose to, for backing off (0: not boxed in). */
  get boxedSide(): number {
    return this.boxedIn ? this.tooCloseSide : 0;
  }

  /** v32: an obstruction is in range and the corridor found no way round it at any speed (the road is shut for this bot). Read-only. */
  get shut(): boolean {
    return this.corrShut;
  }

  /** v32: the bumper gap (m) to the obstruction that shuts the road, Infinity when it is not shut. Read-only. */
  get blockDistM(): number {
    return this.corrShut ? this.corrBlockGap : Infinity;
  }

  /** The bot drives its line (plus any item offset): no overtake, defence or avoid going on. */
  get lineMode(): boolean {
    return this.mode === "line" && !this.fast;
  }

  /** How many cars (not hazards) the last decision perceived (tests: a car hidden by smoke is not among them). */
  get perceivedCars(): number {
    let n = 0;
    for (let i = 0; i < this.rm; i++) if (this.rId[i]! < this.hazBase) n++;
    return n;
  }

  /** Whether the bot is committed to an overtake (tests). */
  get overtaking(): boolean {
    return this.mode === "overtake";
  }

  /**
   * One tick: decides on the cadence, then writes `mods.trafficOffsetM` and `mods.speedCap`. `traffic` null = nobody else.
   */
  step(car: Car, track: TrackLayout, mem: ControlMemory, traffic: Traffic | null, mods: DriveMods, dt: number): void {
    const C = TUNING.ai.tactics;
    this.tick++;
    this.rampsOff = mem.rampsOff;
    const vMe = Math.max(car.forwardSpeed, 0);
    this.vNow = vMe;
    this.inLaunch = mods.launch && mods.goT <= TUNING.ai.launch.launchS;
    const LC = TUNING.ai.launch;
    this.settleW = !this.inLaunch && mods.goT <= LC.launchS + LC.settleS ? (mods.goT - LC.launchS) / LC.settleS : -1;
    this.blind = mods.launch && mods.goT < this.delay * dt + TUNING.ai.launch.viewS;
    if (vMe > TUNING.ai.tactics.pullOutMs) this.launched = true;
    if (vMe > TUNING.ai.corridor.crawlMs) this.raced = true;
    this.standT = vMe < 1 ? this.standT + dt : 0;
    this.humanOff = mods.offsetM;
    // a late-braking pass in progress: the braking point moves later by the margin until the corner is entered
    if (this.lateNow > 0) {
      if (mods.shiftActive) {
        mods.shiftM += this.lateNow;
        this.lateSeen = true;
      } else if (this.lateSeen || this.tick >= this.lateUntil) {
        this.lateNow = 0;
        this.lateSeen = false;
      }
    }
    if (this.standT > TUNING.ai.tactics.pullOutStillS) this.launched = false; // stopped again (beside the parked car): a standing start once more
    if (traffic && (this.tick + this.phase) % C.period === 0) this.decide(car, track, mem, traffic, vMe, dt);
    else if (!traffic && this.mode === "line") {
      this.Tc = this.itemTarget(track, mem.lineIndex);
      this.pullCap = Infinity;
    } else if (this.itemOnly && this.mode === "line") this.Tc = this.itemTarget(track, mem.lineIndex); // every tick: no 10 Hz staircase
    // speed limit for traffic, from the last decision's gap
    let cap = Infinity;
    if (this.capActive && !this.ramming && !(this.blind && this.capGap0 > TUNING.ai.launch.minGapM)) {
      const gap = this.capGap0 - (vMe - this.capV) * (this.tick - this.capTick) * dt;
      cap = this.limitFor(gap, this.capV, vMe);
    }
    if (this.tooClose) cap = 0;
    if (this.corrV < Infinity) {
      // an obstruction ahead: be at the planned speed (a squeeze crawl, or a stop when shut) when reaching it, braking comfortably
      const g = this.corrGap0 - vMe * (this.tick - this.corrTick) * dt - (this.corrStop ? TUNING.ai.corridor.stopGapM : 1);
      cap = Math.min(cap, Math.sqrt(this.corrV * this.corrV + 2 * this.bComf * Math.max(g, 0)));
    }
    cap = Math.min(cap, this.pullCap, this.itemSpeedCap);
    if (this.emergency && !this.ramming) cap = Math.min(cap, Math.max(0, vMe - C.emergencyDropMs));
    mods.speedCap = cap;
    if (this.rampTake >= 0 && this.mode === "line" && !this.fast) {
      // lining up for a ramp: Combat's offset already moves at a lateral rate in absolute terms (the line swings away
      // from the ramp there, so a slew relative to the line would lag it)
      this.Tc = this.T = this.itemTarget(track, mem.lineIndex);
    }
    // beside a jump ramp: the target never crosses its footprint, and an offset that is already inside it (a ramp take
    // given up, a late lane change) leaves at the avoid rate
    this.rampBand(track, mem.lineIndex, vMe);
    this.Tc = this.inBand(this.Tc);
    // an item detour the road no longer fits (the line swept towards an edge) is taken back at the avoid rate, not the slow return rate
    const outside =
      this.inBand(this.T) !== this.T ||
      (this.itemLimited && this.mode === "line" && Math.abs(this.Tc) < Math.abs(this.T));
    // offset slew
    const diff = this.Tc - this.T;
    if (diff !== 0) {
      const rate = this.rateFor(this.T, this.Tc, this.fast || outside);
      const m = rate * dt;
      if (this.swingM > 0 && !(this.fast || outside) && this.lineRef !== null) {
        // the offset is relative to a line that can swing across the road (a sweeper at 50 m/s moves it 3-4 m/s sideways): the
        // lane change is limited as a movement over the road, not over the line, else a car that wants to pass on the side the
        // line swings towards is carried along with the line and never gets clear of the car it is passing
        const sw = this.lineSwing(mem.lineIndex, vMe) * this.swingM;
        const up = Math.max(0, rate - sw) * dt;
        const down = Math.max(0, rate + sw) * dt;
        this.T = diff > up ? this.T + up : diff < -down ? this.T - down : this.Tc;
      } else this.T = diff > m ? this.T + m : diff < -m ? this.T - m : this.Tc;
    }
    // the whole commanded offset (line + the human's + this one) stays inside the road (and, beside bridge parapets, the
    // wall margin) over the next stretch: the offset is relative to a line that can swing across the road (a chicane, a
    // bridge), and a relative offset kept from before the swing drove cars off the road edge at full speed or into the
    // inner parapet
    const line = racingLine(track);
    const ahead = Math.ceil((vMe * 2 * TUNING.ai.human.offsetBlendS) / (track.length / line.n));
    offsetBounds(
      wallLimits(track),
      line.offset,
      (this.hwOf ??= (j: number): number => track.halfWidthAt(j)),
      mem.lineIndex,
      ahead,
      C.roadMargin,
      mods.offsetM,
      this.bounds,
    );
    mods.trafficOffsetM = clamp(this.T, this.bounds.lo, this.bounds.hi);
  }

  /** How fast the racing line moves sideways under a car at waypoint `idx` and speed `v` (m/s, + = to the right). */
  private lineSwing(idx: number, v: number): number {
    const line = this.lineRef!;
    const n = line.n;
    return ((line.offset[(idx + 2) % n]! - line.offset[(idx - 2 + n) % n]!) / (4 * this.lineSpacing)) * v;
  }

  private rateFor(from: number, to: number, fast: boolean): number {
    const C = TUNING.ai.tactics;
    if (fast) return C.avoidRate;
    if (to === 0) return Math.max(this.rateM, Math.abs(from) / C.returnS);
    return this.rateM;
  }

  /** The speed that still allows a comfortable stop in `gap` m behind a car of speed `vj`, and a follow gap. */
  private limitFor(gap: number, vj: number, vMe: number): number {
    const C = TUNING.ai.tactics;
    const g = Math.max(gap, 0);
    const L = TUNING.ai.launch;
    const normal =
      this.capGapWanted > 0
        ? this.capGapWanted
        : Math.max(C.minGapM, lerp2(C.timeGapS, this.skill.aggression) * this.gapMul * vMe);
    const w = this.inLaunch ? 0 : this.settleW; // < 0: normal
    const wanted = w < 0 ? normal : L.gapM + (normal - L.gapM) * w;
    let follow = vj + C.followGain * (g - wanted);
    // settling: hold station behind a leader that is moving (it is accelerating away, the gap opens by itself), never brake
    // to open the gap; a leader that stands or brakes still gets the stop term
    if (w >= 0 && g >= L.gapM) follow = Math.max(follow, vj);
    const stopGap = w < 0 ? C.stopGapM : L.gapM + (C.stopGapM - L.gapM) * w;
    const stop = Math.sqrt(vj * vj + 2 * this.bComf * Math.max(g - stopGap, 0));
    return Math.max(0, Math.min(follow, stop));
  }

  private lineOffAt(s: number): number {
    const line = this.lineRef!;
    const n = line.n;
    return line.offset[((Math.round(s / this.lineSpacing) % n) + n) % n]!;
  }

  private decide(car: Car, track: TrackLayout, mem: ControlMemory, traffic: Traffic, vMe: number, dt: number): void {
    const C = TUNING.ai.tactics;
    this.counts.decisions++;
    const ageTicks = Math.min(this.delay, traffic.available);
    const f = traffic.frameAt(ageTicks);
    if (!f) return;
    const age = ageTicks * dt;
    const L = track.length;
    const line = racingLine(track);
    this.lineRef = line;
    this.lineSpacing = L / line.n;
    if (this.rId.length < f.count + WORLD_HAZARDS) this.allocScratch(f.count + WORLD_HAZARDS);
    if (this.still.length < f.count + WORLD_HAZARDS) this.still = new Float64Array(f.count + WORLD_HAZARDS);
    if (this.everMoved.length < f.count) this.everMoved = new Uint8Array(f.count);
    for (let j = 0; j < f.count; j++) {
      const stopped = Math.abs(f.vAlong[j]!) < C.pullOutStoppedMs && Math.abs(f.vLat[j]!) < C.pullOutStoppedMs;
      this.still[j] = stopped ? this.still[j]! + C.period * dt : 0;
      if (!stopped) this.everMoved[j] = 1;
    }

    // ---- me
    const near = track.nearest(car.position, mem.hint < 0 ? undefined : mem.hint);
    const sMe = near.progress * L;
    this.sMe = sMe;
    this.dNow = near.lateral;
    this.dev0 = near.lateral - this.lineOffAt(sMe);
    const idx = near.index;

    // ---- the others, in my frame, moved forward by the age of the view
    let m = 0;
    const half = L / 2;
    const myY = car.position.y;
    const smoke = traffic.world.smoke !== null && traffic.world.smoke.count > 0 ? traffic.world.smoke : null;
    const SM = TUNING.ai.smoke;
    const launchA = TUNING.ai.launch.accelMs2;
    const branched = (track.branches?.length ?? 0) > 0;
    for (let j = 0; j < f.count; j++) {
      if (j === this.selfIndex) continue;
      // smoke on the line to the other car (any cloud, the bot's own included): a late, noisy view of it, or none at all
      let fj = f;
      let ageJ = age;
      let noise = 0;
      if (smoke !== null) {
        const occ = smoke.segmentOcclusion(car.position.x, car.position.y, car.position.z, f.x[j]!, f.y[j]!, f.z[j]!);
        if (occ >= SM.delayOcc) {
          const dist = Math.hypot(f.x[j]! - car.position.x, f.z[j]! - car.position.z);
          if (occ >= SM.blindOcc && dist > SM.seeNearM) continue;
          const extra = Math.round((occ * SM.extraDelayS) / dt);
          fj = traffic.frameAt(ageTicks + extra) ?? f;
          ageJ = age + (fj === f ? 0 : extra * dt);
          noise = (hash01(j * 7919 + this.selfIndex, (this.tick / C.period) | 0) - 0.5) * 2 * SM.noiseM * occ;
        }
      }
      let vAj = fj.vAlong[j]!;
      let rel = fj.s[j]! + vAj * ageJ - sMe;
      // the launch window: a car that already moves in the delayed view is still accelerating (all the grid cars launch), so
      // it is faster and further on than the view says
      if ((this.inLaunch || this.settleW >= 0) && vAj > C.pullOutStoppedMs) {
        rel += 0.5 * launchA * ageJ * ageJ;
        vAj += launchA * ageJ;
      }
      rel -= L * Math.round(rel / L);
      if (rel < C.relRange[0]! || rel > C.relRange[1]! || Math.abs(rel) > half) continue;
      if (Math.abs(fj.y[j]! - myY) > C.sameLevelM) continue;
      if (branched && onOtherRoad(track, fj.s[j]!, fj.piece[j]!, this.routePiece)) continue; // on the other road of a fork: a wall between
      const vL = clamp(fj.vLat[j]!, -C.maxSideSpeed, C.maxSideSpeed);
      this.rId[m] = j;
      this.rs[m] = rel;
      this.rd[m] = fj.d[j]! + vL * ageJ + noise;
      this.rvA[m] = vAj;
      this.rvL[m] = vL;
      this.rEA[m] = fj.extA[j]!;
      this.rEL[m] = fj.extL[j]!;
      this.rW[m] = fj.wrecked[j]!;
      this.rP[m] = fj.protect[j]!;
      this.rBehind[m] = rel < -(fj.extA[j]! + this.halfA) ? 1 : 0;
      this.rSoft[m] = 0;
      m++;
    }
    this.hazBase = f.count;
    m = this.addHazards(track, traffic, f.count, sMe, myY, m);
    this.rm = m;
    if (m === 0) {
      this.idle(this.itemTarget(track, idx));
      return;
    }

    const aggr = this.skill.aggression;
    const hw = track.halfWidthAt(idx);
    this.halfWidth = hw;
    const T0 = this.T;
    this.rampBand(track, idx, vMe);
    this.planCorridor(track, near.lateral, vMe, aggr, idx);
    if (this.corrActive) this.releaseOvertake(); // the corridor's path replaces a pass in progress (and any defence / item detour below)

    // speed assumed over the horizon: the limit the current lane already implies
    this.vEval = vMe;
    const lead0 = this.findLead(this.dev0, this.dev0, vMe, 1);
    if (lead0 >= 0) this.vEval = Math.min(vMe, this.capSpeedFor(lead0, vMe));

    // ---- the intent: stay on the line, overtake, defend
    let want = 0;
    let mode: Mode = "line";
    let sideNow = this.side;
    const committed = this.tick < this.commitUntil;
    let leadI = this.findLead(this.dev0 + 0, this.T, vMe, 0);
    if (this.mode === "overtake" && !this.corrActive) {
      const pi = this.indexOfCar(this.passId);
      const passed = pi < 0 || this.rs[pi]! < -(this.rEA[pi]! + this.halfA + C.passClearM);
      if (passed && !committed) {
        this.mode = "line";
        this.passId = -1;
        this.side = 0;
        sideNow = 0;
      } else if (pi >= 0 && !passed) {
        mode = "overtake";
        want = this.overtakeOffset(pi, sideNow, hw, aggr);
        leadI = pi;
        // (a hazard that is being passed: a later-noticed neighbour that blocks the chosen side ends the pass too)
        if (
          this.finalGap(pi, want) < C.finalGapMin ||
          (this.rId[pi]! >= this.hazBase && this.evalSep(want, false, vMe) < 0)
        ) {
          // the road no longer has room on that side: give the overtake up
          this.mode = "line";
          this.passId = -1;
          this.side = 0;
          this.commitUntil = 0;
          sideNow = 0;
          mode = "line";
          want = 0;
        }
      } else {
        mode = "overtake"; // passed but still committed: hold the side until the minimum time is over
        want = this.inBand(T0);
      }
    }
    if (mode === "line" && leadI >= 0 && aggr >= C.minAggression && this.rampTake < 0 && !this.blind && !this.corrActive) {
      const gap = this.rs[leadI]! - this.rEA[leadI]! - this.halfA;
      const vj = this.rvA[leadI]!;
      // (a bot with push that has trailed the same car for followPatienceS tries to pass it without a pace advantage)
      const patient =
        this.followT >= this.followPatienceS && this.followId === this.rId[leadI] && this.rId[leadI]! < this.hazBase;
      const faster = mem.vStar > vj + this.fasterM || vMe - vj > this.closingM || patient;
      if (faster && gap < this.startBaseM + this.startSpeedS * vMe && this.rs[leadI]! > 0) {
        const pref = this.preferredSide(track, idx, leadI, hw);
        const need = lerp2(C.overtakeSep, aggr);
        // a car that has stood still keeps its side: switching sides at a standstill wedges the bot beside it
        // (a barrier is no car: both sides are tried, a row of them may leave room on one side only)
        const stoppedLead = this.still[this.rId[leadI]!]! >= C.pullOutStillS && this.rId[leadI]! < this.hazBase;
        // (the inside of the next corner is the first choice, but a side that leaves the line far away from the lead's lane makes
        // the bot hold a straight path against the line's swing, through a slalom it never gets clear: the side the line takes
        // anyway comes first when the preferred one needs more than swingSideM from the line and the other clearly less; only for a car much slower than the bot, so pack passes keep the corner rule)
        let first = pref;
        if (!stoppedLead && !this.inLaunch && C.swingSideM > 0 && vj < vMe * C.swingSideRatio && vj > C.swingSideLeadMs) {
          const dPref = Math.abs(this.overtakeOffset(leadI, pref, hw, aggr));
          if (dPref > C.swingSideM && Math.abs(this.overtakeOffset(leadI, -pref, hw, aggr)) < dPref - C.swingSideGainM) first = -pref;
        }
        for (let k = 0; k < (stoppedLead ? 1 : 2); k++) {
          const s = k === 0 ? first : -first;
          if (this.stillSide !== 0 && s !== this.stillSide) continue; // never across a stopped car's other side
          const cand = this.overtakeOffset(leadI, s, hw, aggr);
          if (this.finalGap(leadI, cand) >= C.finalGapMin && this.evalSep(cand, false, vMe) >= need) {
            this.mode = "overtake";
            this.side = s;
            this.passId = this.rId[leadI]!;
            this.commitUntil = this.tick + Math.round(C.commitS / dt);
            this.counts.overtakes++;
            if (patient && !(mem.vStar > vj + this.fasterM || vMe - vj > this.closingM)) this.counts.patientPasses++;
            mode = "overtake";
            want = cand;
            sideNow = s;
            break;
          }
        }
      }
    }
    if (mode === "line" && !this.corrActive) {
      const def = this.rampTake < 0 ? this.defendOffset(track, idx, hw, vMe, dt) : null;
      if (def !== null) {
        mode = "defend";
        want = def;
      } else if (this.itemOffset !== 0 && !this.stoodStillAhead(leadI)) {
        // a box or pad (or a dodge): kept inside the road, and still checked against the traffic below
        want = this.itemTarget(track, idx);
      }
    }

    if (this.corrActive) {
      // the corridor's path: a lane change at the avoid rate when it leaves the line, else the line itself
      want = this.corrTarget;
      if (Math.abs(want) > TUNING.ai.corridor.deviatesM || Math.abs(T0) > TUNING.ai.corridor.deviatesM) mode = "avoid";
    }

    // ---- check the path; avoid when it is not clear
    const required = mode === "overtake" ? Math.min(this.keepSepM, lerp2(C.overtakeSep, aggr)) : this.keepSepM;
    let fast = this.corrActive && mode === "avoid";
    let chosen = want;
    let sep = this.evalSep(want, fast, vMe);
    if (sep < required) {
      if (this.corrActive) {
        // the corridor's path meets moving traffic: the old rules decide this time, and they must see the obstructions again
        // (the candidates below would otherwise be judged as if the parked car were not there)
        this.rObs.fill(0, 0, this.rm);
        this.corrActive = false;
        this.corrV = Infinity;
        this.corrPrevN = -1;
      }
      fast = true;
      mode = "avoid";
      this.counts.avoids++;
      const ahead = idx; // road limits at the car; the offset limit keeps the car centre inside the road edge
      const lim = track.halfWidthAt(ahead) - C.roadMargin;
      const off0 = this.lineOffAt(sMe + vMe * 0.8);
      let best = want;
      let bestScore = -Infinity;
      let bestSep = -Infinity;
      const dir = Math.sign(this.Tc - this.dev0) || Math.sign(this.dev0);
      for (let k = -C.avoidSteps; k <= C.avoidSteps + 1; k++) {
        let cand: number;
        if (k === C.avoidSteps + 1)
          cand = 0; // back to the line
        else if (k === 0) cand = this.Tc;
        else cand = this.dev0 + k * C.avoidStepM;
        const lo = -lim - off0;
        const hi = lim - off0;
        cand = this.inBand(clamp(cand, Math.min(lo, 0), Math.max(hi, 0)));
        const cs = this.evalSep(cand, true, vMe);
        const score =
          cs + (Math.sign(cand - this.dev0) === dir && dir !== 0 ? C.avoidKeepBonus : 0) - 0.02 * Math.abs(cand - want);
        if (score > bestScore) {
          bestScore = score;
          best = cand;
          bestSep = cs;
        }
      }
      chosen = best;
      sep = bestSep;
    }
    this.fast = fast;
    this.Tc = chosen;
    // the box / pad offset alone (nothing to avoid) follows the item every tick, between the decisions
    this.itemOnly = mode === "line" && !this.corrActive && chosen === want && this.itemOffset !== 0 && sep >= required;
    // a crash that is about to happen (clear now, overlapping within the horizon) is an emergency; boxes already touching
    // at standstill are not (nothing the brakes do changes that, and a pile of stopped cars must be able to creep apart)
    // (a soft hazard -- a slick, a strip, a mine -- never makes an emergency: it is steered round when there is room, driven
    // over when there is none; a bot that stands inside a freshly dropped slick used to brake to a stop for it, and the pack
    // queued behind it)
    this.emergency = false;
    if (sep < 0) {
      this.evalSep(chosen, fast, vMe);
      // (not in the launch window: the grid cars all accelerate, and the delayed view of a launching car is slower than it is)
      this.emergency = this.firstSep > 0 && this.hardSep < -this.touchTolM && !this.inLaunch;
    }

    // ---- the speed limit for what is in the lane the bot will be in
    const leadF = this.findLead(this.dev0, chosen, vMe, 2);
    if (leadF >= 0) {
      const gap = this.rs[leadF]! - this.rEA[leadF]! - this.halfA;
      this.capActive = true;
      this.capGap0 = gap;
      this.capId = this.rId[leadF]!;
      this.capV = Math.max(this.rvA[leadF]!, 0);
      this.capTick = this.tick;
      // a wider gap before and in corners: the car ahead brakes there, and the bot must not need more than the grip allows
      const scale = this.nextCorner(track, idx, C.cornerGapRangeM) || this.inCorner(track, idx) ? this.cornerGapM : 1;
      this.capGapWanted = Math.max(C.minGapM, lerp2(C.timeGapS, aggr) * this.gapMul * vMe) * scale;
      const lim = this.limitFor(gap, this.capV, vMe);
      if (mode === "line" && lim < vMe + 1 && !this.blind) mode = "follow";
      const ram = this.ramPush(car, track, idx, leadF, gap, vMe, chosen);
      if (ram && !this.ramming) this.counts.rams++;
      this.ramming = ram;
    } else {
      this.capActive = false;
      this.ramming = false;
    }
    // how long the bot has been held behind the same car (a push bot passes it after followPatienceS)
    if (mode === "follow" && leadF >= 0 && this.rId[leadF]! < this.hazBase) {
      const id = this.rId[leadF]!;
      if (id === this.followId) this.followT += C.period * dt;
      else {
        this.followId = id;
        this.followT = 0;
      }
    } else if (mode !== "overtake") {
      this.followId = -1;
      this.followT = 0;
    }
    if (mode === "overtake") this.lateBrakePass(track, idx, sideNow);
    else if (this.lateNow > 0 && !this.lateSeen) this.lateNow = 0; // the pass is off before the braking zone: brake as the profile says
    this.tooClose = !this.blind && this.stoppedCarTooClose(car, near.heading, near.lateral, vMe);
    if (this.blind) {
      this.pullCap = Infinity;
      this.stillSide = 0;
    }
    this.name = this.label(mode, sideNow);
  }

  /**
   * v32: lists the things in range that will not get out of the way (ai/Obstructions: a car that has stood still, a wreck, a
   * barrier) and plans a lateral path round them (ai/Corridor). With a way round (clear / squeeze) they are marked in `rObs`
   * (not a lead, not in the path check) and `corrTarget` / `corrV` carry the plan; shut = no way round at any speed: the old
   * rules stay in charge, plus a stop limit. Nothing is planned in the launch window (the delayed view of the grid shows
   * launching cars parked) or when nothing is in range.
   */
  private planCorridor(track: TrackLayout, lateral: number, vMe: number, aggr: number, idx: number): void {
    const K = TUNING.ai.corridor;
    const C = TUNING.ai.tactics;
    this.rObs.fill(0, 0, this.rm);
    this.corrActive = false;
    this.corrShut = false;
    this.corrBlockGap = Infinity;
    this.corrV = Infinity;
    this.obs.clear();
    if (this.blind || this.inLaunch || (vMe < K.minSpeedMs && !this.raced)) {
      this.corrPrevN = -1;
      return;
    }
    const lookM = clamp(lerp2(K.lookS, aggr) * Math.max(vMe, 10), K.lookMinM, K.lookMaxM);
    let tail = 0;
    for (let i = 0; i < this.rm; i++) {
      if (this.rSoft[i] === 1) continue;
      const id = this.rId[i]!;
      const isHaz = id >= this.hazBase;
      const rel = this.rs[i]!;
      const ea = this.rEA[i]!;
      if (rel < -(ea + this.halfA + 1) || rel - ea - this.halfA > lookM) continue;
      const yes = isHaz
        ? hazardIsObstruction(true, this.rvA[i]!, this.rvL[i]!, C.pullOutStoppedMs)
        : carIsObstruction(this.still[id]!, this.rW[i] === 1, this.rvA[i]!, this.rvL[i]!, this.everMoved[id] === 1 ? K.stillS : K.parkedS, K.wreckedMs);
      if (!yes) continue;
      this.obs.add(i, rel, this.rd[i]!, ea, this.rEL[i]!, isHaz);
      if (rel + ea + this.halfA > tail) tail = rel + ea + this.halfA;
    }
    if (this.obs.count === 0) {
      this.corrPrevN = -1;
      return;
    }
    this.counts.corridors++;
    const dt = TUNING.sim.fixedDt;
    const line = this.lineRef!;
    const nW = line.n;
    const L = nW * this.lineSpacing;
    const inp = this.cIn;
    const ds = Math.max(K.stationM, (tail + 12) / (MAX_STATIONS - 1));
    const n = clamp(Math.ceil((tail + 3 * ds) / ds), 2, MAX_STATIONS);
    inp.n = n;
    inp.ds = ds;
    inp.startLat = lateral;
    // a box or pad detour (ai/Combat) moves the wanted line: the plan is made round that line, so it never gives the box up for
    // a parked car that stands nowhere near the path to it
    const shift = this.itemOffset !== 0 ? this.itemTarget(track, idx) : 0;
    inp.v = vMe;
    inp.halfW = this.halfL;
    inp.halfA = this.halfA;
    const p = inp.p;
    p.cellM = K.cellM;
    p.clearM = lerp2(C.sideClearM, aggr);
    p.minClearM = K.minClearM;
    p.lineClearM = K.lineClearM;
    p.edgeM = C.roadMargin;
    p.edgeSqueezeM = Math.min(K.edgeSqueezeM, C.roadMargin);
    p.rateMps = lerp2(K.rateMps, aggr);
    p.slopeMax = K.slopeMax;
    p.squeezeMs = K.squeezeMs;
    p.minPlanMs = K.minPlanMs;
    p.speedSteps = K.speedSteps;
    p.devW = K.devW;
    p.moveW = K.moveW;
    p.hystW = K.hystW;
    p.brake = this.bComf;
    p.softM = K.softM;
    p.lagS = K.lagS;
    p.softW = K.softW;
    const wall = wallLimits(track);
    const plan = rampPlan(track);
    const hasRamps = plan.ramps.length > 0;
    const usePrev = this.corrPrevN >= 0 && this.tick - this.corrPrevTick <= Math.round(K.holdS / dt);
    for (let k = 0; k <= n; k++) {
      const sAbs = this.sMe + k * ds;
      const j = ((Math.round(sAbs / this.lineSpacing) % nW) + nW) % nW;
      inp.line[k] = line.offset[j]! + shift;
      inp.hw[k] = track.halfWidthAt(j);
      inp.wall[k] = wall[j]!;
      const o = hasRamps ? plan.owner[j]! : -1;
      if (o >= 0 && o !== this.rampTake && !rampGone(plan.ramps[o]!, this.rampsOff)) {
        inp.bandLo[k] = plan.lo[j]!;
        inp.bandHi[k] = plan.hi[j]!;
      } else {
        inp.bandLo[k] = -Infinity;
        inp.bandHi[k] = Infinity;
      }
      let pv = NaN;
      if (usePrev) {
        let du = sAbs - this.corrPrevS0;
        du -= L * Math.round(du / L);
        const u = du / this.corrPrevDs;
        if (u >= 0 && u <= this.corrPrevN) {
          const k0 = Math.min(Math.floor(u), this.corrPrevN - 1);
          const f = u - k0;
          pv = this.corrPrevN === 0 ? this.corrPrev[0]! : this.corrPrev[k0]! * (1 - f) + this.corrPrev[k0 + 1]! * f;
        }
      }
      inp.prev[k] = pv;
    }
    const res = this.cOut;
    this.corr.solve(inp, this.obs, res);
    if (res.verdict === VERDICT_SHUT) {
      // no way round at any speed: the old rules (follow / stop, avoid, back off) stay in charge, with a stop limit on top
      this.corrShut = true;
      this.corrBlockGap = res.blockGap;
      // (a bot that is already crawling, a standing start beside a parked car: no stop limit on top; the old pull-out rules
      // creep it round, as before)
      this.corrV = vMe < K.crawlMs ? Infinity : 0;
      this.corrGap0 = res.blockGap;
      this.corrTick = this.tick;
      this.corrStop = true;
      this.corrPrevN = -1;
      this.counts.shuts++;
      return;
    }
    if (res.verdict === 1) this.counts.squeezes++;
    else if (res.lineFree && !usePrev) {
      // the wanted line already clears everything in range (a car parked beside the road, a dummy off the line): nothing to plan,
      // the old rules and the drift plan stay in charge exactly as without an obstruction
      this.corrPrevN = -1;
      return;
    }
    for (let k = 0; k <= n; k++) this.corrPrev[k] = res.lat[k]!;
    this.corrPrevS0 = this.sMe;
    this.corrPrevDs = ds;
    this.corrPrevN = n;
    this.corrPrevTick = this.tick;
    for (let o = 0; o < this.obs.count; o++) this.rObs[this.obs.ref[o]!] = 1;
    this.corrActive = true;
    const look = clamp(K.aheadS * Math.max(vMe, 5), 4, 25);
    let rel = offsetAt(res, look) + shift;
    // the human model's own line error is added on top of the offset: take it out as far as the plan leaves the line
    // (only through a squeeze or at a crawl, where a driver places the car with care: at speed with full clearance the driver's
    // own error stays, as on any other line)
    if (res.verdict === 1 || vMe < K.carefulMs) rel -= this.humanOff * Math.min(1, Math.abs(rel));
    this.corrTarget = this.inBand(rel);
    this.corrV = res.capV;
    this.corrGap0 = res.capGap;
    this.corrTick = this.tick;
    this.corrStop = false;
  }

  /**
   * A stopped car ahead that the bot cannot pass any more: its lateral clearance now plus what the car can still gain
   * by turning in the gap (the heading already pointing away, then a turning circle) is less than the passing clearance.
   * Only on a standing start (the grid, a respawn): a car that has been rolling has placed itself earlier, and in a jam
   * the usual path checks (creeping round) work.
   */
  private stoppedCarTooClose(car: Car, trackHeading: number, lateral: number, vMe: number): boolean {
    const C = TUNING.ai.tactics;
    this.pullCap = Infinity;
    this.stillSide = 0;
    if (vMe > C.pullOutMs * 2) return false;
    let yaw = car.heading - trackHeading;
    yaw -= 2 * Math.PI * Math.round(yaw / (2 * Math.PI)); // + = pointing right of the road direction
    for (let i = 0; i < this.rm; i++) {
      const rel = this.rs[i]!;
      if (rel <= 0 || this.rSoft[i] === 1 || this.still[this.rId[i]!]! < C.pullOutStillS) continue;
      if (this.rObs[i] === 1) continue; // the corridor has a way round it (it plans nothing on a standing start: the old rule stays there)
      const gap = rel - this.rEA[i]! - this.halfA;
      if (gap > C.pullOutRangeM) continue;
      const need = this.rEL[i]! + this.halfL + C.pullOutMarginM;
      const diff = lateral - this.rd[i]!;
      if (Math.abs(diff) >= need) continue; // already clear of it
      // the side to pass on: the one the racing line takes (the same for every decision, so the back-off and the pass
      // agree), unless the road has no room there
      const away = this.stillPassSide(i, need);
      if (this.stillSide === 0) this.stillSide = away;
      const g = Math.max(gap, 0);
      const reach = Math.max(0, away * Math.sin(yaw)) * g + (g * g) / (2 * C.turnRadiusM);
      if (Math.abs(diff) + reach < need) {
        if (this.launched || vMe > C.pullOutMs) {
          this.pullCap = Math.min(this.pullCap, C.pullCrawlMs); // rolling and too close: no faster than a crawl
          continue;
        }
        this.tooCloseSide = away;
        return true;
      }
      // enough room to turn out: arrive no sooner than the lateral move takes
      const tLat = (need - Math.abs(diff)) / this.rateM;
      this.pullCap = Math.min(this.pullCap, Math.max(C.pullCrawlMs, g / (tLat + 0.3)));
    }
    return false;
  }

  /**
   * The late-braking pass: a bot with push that is passing a car on the inside of a corner ahead and has its nose level with
   * (or within `lateAheadM` of the tail of) that car brakes `lateMaxM` later than its profile says, so it carries the lead
   * it has into the corner instead of dropping back for the braking zone. Latched until the corner is entered (a shift that
   * came and went inside the braking zone would be a brake spike). The profile's own corner speed is never raised: only
   * the braking point moves, by a margin that stays inside the grip the profile assumes (measured, docs/AI.md "Racecraft").
   */
  private lateBrakePass(track: TrackLayout, idx: number, side: number): void {
    const C = TUNING.ai.tactics;
    if (this.lateMaxM <= 0 || this.lateNow > 0) return;
    const pi = this.indexOfCar(this.passId);
    if (pi < 0 || this.rId[pi]! >= this.hazBase || this.rW[pi] === 1) return;
    const cor = this.nextCorner(track, idx, C.lateBrakeRangeM);
    if (!cor || cor.side !== side) return;
    const ext = this.rEA[pi]! + this.halfA;
    const rel = this.rs[pi]!;
    if (rel > ext + C.lateAheadM || rel < -ext) return;
    this.lateNow = this.lateMaxM;
    this.lateSeen = false;
    this.lateUntil = this.tick + Math.round(C.lateHoldS / TUNING.sim.fixedDt);
    this.counts.lateBrakes++;
  }

  /**
   * A bot with a live Ram plate closing on a clearly slower, moving car straight ahead in its lane on a straight does not
   * lift for it (the follow limit and the emergency brake are off): it passes round it if the path check finds room, else
   * the plate does its work. Never at a parked or crawling car, a hazard or a wreck, and only with the health to take it.
   */
  private ramPush(
    car: Car,
    track: TrackLayout,
    idx: number,
    lead: number,
    gap: number,
    vMe: number,
    lane: number,
  ): boolean {
    const R = TUNING.ai.tactics.ram;
    if (this.skill.push < R.minPush) return false;
    const plate = car.loadout.front;
    if (plate === null || plate.id !== "ramplate" || plate.hp <= 0) return false;
    if (car.health < R.minHpFrac * car.spec.damage.maxHealth) return false;
    if (this.rId[lead]! >= this.hazBase || this.rW[lead] === 1 || this.rP[lead] === 1 || this.rSoft[lead] === 1)
      return false; // never at a protected car (v28)
    const vj = this.rvA[lead]!;
    if (vj < R.minLeadMs || vMe - vj < R.closeMs || gap > R.gapM || gap < 0) return false;
    const mine = this.lineOffAt(this.sMe + this.rs[lead]!) + lane;
    if (Math.abs(this.rd[lead]! - mine) > R.aimM) return false;
    if (this.nextCorner(track, idx, R.straightM) || this.inCorner(track, idx)) return false;
    return true;
  }

  private label(mode: Mode, side: number): string {
    if (mode === "overtake") return side > 0 ? "overtake R" : "overtake L";
    return mode;
  }

  /** The item offset (ai/Combat) kept inside the road at waypoint `idx`. */
  private itemTarget(track: TrackLayout, idx: number): number {
    if (this.itemOffset === 0) return 0;
    // The car steers to the line's point ~0.4 s ahead (Combat's `lineHere`): where the line runs towards an edge there, the
    // offset must fit the road there too, not only under the car (else the detour carried the wheels off the road on the
    // approach to a corner, costing 1-2 s of grass and a rejoin). The tightest bounds over the way to that point apply.
    const line = racingLine(track);
    const n = line.n;
    const h = track.length / n;
    const reach = Math.round(clamp(this.vNow * 0.4, 8, 40) / h);
    let lo = -Infinity;
    let hi = Infinity;
    for (let k = 0; k <= reach; k += Math.max(1, reach >> 1)) {
      const j = (idx + k) % n;
      const lim = track.halfWidthAt(j) - TUNING.ai.tactics.roadMargin;
      const off = line.offset[j]!;
      lo = Math.max(lo, -lim - off);
      hi = Math.min(hi, lim - off);
    }
    this.rampBand(track, idx, this.vNow);
    const fit = clamp(this.itemOffset, Math.min(lo, 0), Math.max(hi, 0));
    this.itemLimited = fit !== this.itemOffset;
    return this.inBand(fit);
  }

  /**
   * The lateral band (m from the line) that keeps the car clear of the jump ramps over the next max(30 m, 2.5 s) of road
   * (ai/Ramps: beside a ramp the line passes, the car centre stays `clearanceM` off its side edge), except the ramp being
   * taken on purpose. The line itself is always inside (0 is in the band). Cheap: nothing is scanned away from ramps.
   */
  private rampBand(track: TrackLayout, idx: number, vMe: number): void {
    this.bandLo = -Infinity;
    this.bandHi = Infinity;
    const plan = rampPlan(track);
    if (plan.ramps.length === 0 || plan.soon[idx] !== 1) return;
    const line = racingLine(track);
    const n = line.n;
    const steps = Math.ceil(Math.max(30, vMe * 2.5) / (track.length / n));
    for (let k = -1; k <= steps; k++) {
      const j = (((idx + k) % n) + n) % n;
      const o = plan.owner[j]!;
      if (o < 0 || o === this.rampTake || rampGone(plan.ramps[o]!, this.rampsOff)) continue;
      const off = line.offset[j]!;
      if (plan.lo[j]! - off > this.bandLo) this.bandLo = plan.lo[j]! - off;
      if (plan.hi[j]! - off < this.bandHi) this.bandHi = plan.hi[j]! - off;
    }
  }

  /** `x` (m from the line) kept inside the last ramp band (the line, 0, always is). */
  private inBand(x: number): number {
    return clamp(x, Math.min(this.bandLo, 0), Math.max(this.bandHi, 0));
  }

  private idle(item: number): void {
    if (this.mode === "overtake" && this.tick >= this.commitUntil) {
      this.mode = "line";
      this.passId = -1;
      this.side = 0;
    }
    this.Tc = this.mode === "overtake" ? this.Tc : item;
    this.fast = false;
    this.capActive = false;
    this.tooClose = false;
    this.stillSide = 0;
    this.pullCap = Infinity; // a stood-still obstacle that was cleared away (a despawned barrier) must not leave a crawl limit behind
    this.emergency = false;
    this.corrOff();
    this.name = this.mode === "overtake" ? this.label("overtake", this.side) : "line";
  }

  /**
   * Appends the hazards this bot knows (ai/HazardAwareness) to the scratch as stopped virtual cars: id `count + k`, centre and
   * footprint from the world view. A barrier is a hard obstacle like a parked car; oil, spikes and mines are "soft" (steered
   * round, never braked for). Returns the new scratch length.
   */
  private addHazards(track: TrackLayout, traffic: Traffic, count: number, sMe: number, myY: number, m0: number): number {
    const C = TUNING.ai.tactics;
    const w = traffic.world;
    const dt = TUNING.sim.fixedDt;
    if (this.counts.decisions % 50 === 0) {
      this.awareness.pruneToLive(w.hId, w.hazardCount);
    }
    if (w.hazardCount === 0) return m0;
    const L = this.lineSpacing * this.lineRef!.n;
    const half = L / 2;
    let m = m0;
    let any = false;
    for (let k = 0; k < w.hazardCount; k++) {
      let rel = w.hs[k]! - sMe;
      rel -= L * Math.round(rel / L);
      if (rel < C.relRange[0]! || rel > C.relRange[1]! || Math.abs(rel) > half) continue;
      if (Math.abs(w.hy[k]! - myY) > C.sameLevelM) continue;
      if (w.hKind[k] !== HZ_SKY && onOtherRoad(track, w.hs[k]!, w.hPiece[k]!, this.routePiece)) continue; // lies on the other road of a fork
      if (w.hKind[k] === HZ_SKY) {
        // a Skyhammer's reticle: only expert bystanders steer round it, the car it falls on never (it would run from itself)
        if (this.skill.push < TUNING.ai.combat.skyBystanderMinPush || w.hOwner[k] === this.selfIndex) continue;
      } else if (
        !this.awareness.knows(
          w.hId[k]!,
          w.hOwner[k]!,
          rel,
          this.tick,
          this.skill,
          this.delay,
          dt,
          w.hKind[k] === HZ_HOLE,
        )
      )
        continue;
      // a hole is steered round like a slick (soft: an early lateral offset, no follow cap); only a barrier is braked for
      const barrier = w.hKind[k] === HZ_BARRIER;
      const id = count + k;
      this.rId[m] = id;
      this.rs[m] = rel;
      this.rd[m] = w.hd[k]!;
      this.rvA[m] = w.hvA[k]!;
      this.rvL[m] = clamp(w.hvL[k]!, -C.maxSideSpeed, C.maxSideSpeed);
      this.rEA[m] = w.hExtA[k]!;
      this.rEL[m] = w.hExtL[k]!;
      this.rW[m] = 1; // never a car to defend against
      this.rBehind[m] = rel < -(w.hExtA[k]! + this.halfA) ? 1 : 0;
      this.rSoft[m] = barrier ? 0 : 1;
      this.still[id] =
        barrier && Math.abs(w.hvA[k]!) < C.pullOutStoppedMs && Math.abs(w.hvL[k]!) < C.pullOutStoppedMs ? 1e9 : 0;
      m++;
      any = true;
    }
    if (any) this.counts.hazardDecisions++;
    return m;
  }

  private allocScratch(n: number): void {
    this.rId = new Int32Array(n);
    this.rs = new Float64Array(n);
    this.rd = new Float64Array(n);
    this.rvA = new Float64Array(n);
    this.rvL = new Float64Array(n);
    this.rEA = new Float64Array(n);
    this.rEL = new Float64Array(n);
    this.rW = new Uint8Array(n);
    this.rP = new Uint8Array(n);
    this.rBehind = new Uint8Array(n);
    this.rSoft = new Uint8Array(n);
    this.rObs = new Uint8Array(n);
  }

  private indexOfCar(id: number): number {
    for (let i = 0; i < this.rm; i++) if (this.rId[i] === id) return i;
    return -1;
  }

  /**
   * The nearest car ahead that is in the bot's lane when it will be there: the path goes from deviation `dev` to `target`
   * (m from the line) at the lane-change rate. Returns its scratch index, or -1. `kind` 0 = for overtake decisions (a
   * margin as wide as the lane), 1/2 = the follow limit (narrow margin).
   */
  private findLead(dev: number, target: number, vMe: number, kind: number): number {
    const C = TUNING.ai.tactics;
    const margin = kind === 0 ? C.laneMargin : C.capLaneMargin;
    let best = -1;
    let bestGap = Infinity;
    const rate = this.rateFor(dev, target, this.fast);
    for (let i = 0; i < this.rm; i++) {
      const rel = this.rs[i]!;
      if (rel <= 0 || this.rSoft[i] === 1 || this.rObs[i] === 1) continue;
      const gap = rel - this.rEA[i]! - this.halfA;
      if (gap >= bestGap) continue;
      const closing = Math.max(vMe - this.rvA[i]!, 1);
      const ta = Math.min(Math.max(gap, 0) / closing, vMe < C.slowMs ? C.slowHorizonS : C.horizonS);
      const T = dev + clamp(target - dev, -rate * ta, rate * ta);
      const dLane = this.lineOffAt(this.sMe + rel) + T;
      if (Math.abs(this.rd[i]! + this.rvL[i]! * ta - dLane) < this.rEL[i]! + this.halfL + margin) {
        best = i;
        bestGap = gap;
      }
    }
    return best;
  }

  /** The speed limit (m/s) implied by car `i` right now. */
  private capSpeedFor(i: number, vMe: number): number {
    const gap = this.rs[i]! - this.rEA[i]! - this.halfA;
    return this.limitFor(gap, Math.max(this.rvA[i]!, 0), vMe);
  }

  /** Centre-lateral offset (from the line) that passes car `i` on `side` with the lateral gap of the skill. */
  private overtakeOffset(i: number, side: number, hw: number, aggr: number): number {
    const C = TUNING.ai.tactics;
    const dTarget = this.rd[i]! + side * (this.rEL[i]! + this.halfL + lerp2(C.sideClearM, aggr));
    const lim = hw - C.roadMargin;
    const off = this.lineOffAt(this.sMe + this.rs[i]!);
    return this.inBand(clamp(dTarget, -lim, lim) - off);
  }

  /** Lateral gap (m, box to box) between car `i` and the bot once it has reached offset `cand` beside it. */
  private finalGap(i: number, cand: number): number {
    const dMe = this.lineOffAt(this.sMe + this.rs[i]!) + cand;
    return Math.abs(this.rd[i]! - dMe) - (this.rEL[i]! + this.halfL);
  }

  /**
   * `i` (a lead, or -1) is a hard obstacle that has stood still (a barrier, a parked or wrecked car) close ahead: a box or
   * pad detour beside it is dropped. At a crawl the horizon sees no collision, so a bot whose box lay behind the obstacle
   * (Frostline Pass: a barrier dropped on an item row) otherwise waited in front of it for the box and the pack queued up.
   */
  private stoodStillAhead(i: number): boolean {
    if (i < 0 || this.rSoft[i] === 1) return false;
    const C = TUNING.ai.tactics;
    return this.still[this.rId[i]!]! >= C.pullOutStillS && this.rs[i]! > 0 && this.rs[i]! < 2 * C.pullOutRangeM;
  }

  /** The side (+1 right) to pass a stopped car on: the racing line's side, unless the road has no room there. */
  private stillPassSide(i: number, need: number): number {
    // (a line right through the car's centre is no side: take the one the bot is on)
    const gapToLine = this.lineOffAt(this.sMe + this.rs[i]!) - this.rd[i]!;
    const lineSide = Math.abs(gapToLine) < 0.3 ? (this.dev0 + this.lineOffAt(this.sMe) >= this.rd[i]! ? 1 : -1) : gapToLine > 0 ? 1 : -1;
    const C = TUNING.ai.tactics;
    const room = this.halfWidth - C.roadMargin - lineSide * this.rd[i]!;
    const side = room >= need + 0.5 ? lineSide : -lineSide;
    return side;
  }

  /** Which side to pass on: the inside of a corner starting soon, else the side with more road. */
  private preferredSide(track: TrackLayout, idx: number, i: number, hw: number): number {
    const C = TUNING.ai.tactics;
    if (Math.abs(this.rvA[i]!) < C.stationaryMs) {
      // a parked or stopped car: pass on the side the racing line already takes
      return this.stillPassSide(i, this.rEL[i]! + this.halfL + C.pullOutMarginM);
    }
    const cor = this.nextCorner(track, idx, C.insideCornerM);
    if (cor) return cor.side;
    const d = this.rd[i]!;
    return hw - d >= hw + d ? 1 : -1;
  }

  /** Whether waypoint `idx` is inside a corner. */
  private inCorner(track: TrackLayout, idx: number): boolean {
    const n = this.lineRef!.n;
    for (const c of cornersOf(track)) if ((idx - c.start + n) % n <= (c.end - c.start + n) % n) return true;
    return false;
  }

  /** The next corner whose turn-in is within `maxM` ahead (not one the bot is in), or null. */
  private nextCorner(track: TrackLayout, idx: number, maxM: number): Corner | null {
    const corners = cornersOf(track);
    const n = this.lineRef!.n;
    const h = this.lineSpacing;
    let best: Corner | null = null;
    let bestD = Infinity;
    for (const c of corners) {
      const toStart = (c.start - idx + n) % n;
      const len = (c.end - c.start + n) % n;
      if ((idx - c.start + n) % n <= len) continue; // inside it
      const d = toStart * h;
      if (d <= maxM && d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  /** A defensive move toward the inside of the corner ahead (once per approach), or null. */
  private defendOffset(track: TrackLayout, idx: number, hw: number, vMe: number, dt: number): number | null {
    const C = TUNING.ai.tactics;
    if (this.skill.aggression < C.defendMinAggression) return null;
    const cor = this.nextCorner(track, idx, C.defendCornerM[1]!);
    if (!cor) {
      this.defendCorner = -1;
      return null;
    }
    const n = this.lineRef!.n;
    const toStart = ((cor.start - idx + n) % n) * this.lineSpacing;
    if (this.defendCorner === cor.start) {
      // already defended: hold the move until shortly before the turn-in
      return this.tick < this.defendUntil && toStart > C.defendReleaseM ? this.Tc : null;
    }
    if (toStart < C.defendCornerM[0]!) return null;
    let behind = false;
    for (let i = 0; i < this.rm; i++) {
      const rel = this.rs[i]!;
      const ahead = rel > 0;
      // a car alongside (overlapping lengthwise): never move
      if (
        Math.abs(rel) < this.rEA[i]! + this.halfA + 2 &&
        Math.abs(this.rd[i]! - (this.dev0 + this.lineOffAt(this.sMe))) < 5
      )
        return null;
      if (!ahead && -rel < this.defendBehindM && this.rvA[i]! > vMe - 0.5 && this.rW[i] === 0) behind = true;
    }
    if (!behind) return null;
    this.defendCorner = cor.start;
    this.defendUntil = this.tick + Math.round((toStart - C.defendReleaseM) / Math.max(vMe, 10) / dt);
    this.counts.defends++;
    const lim = hw - C.roadMargin;
    const lineOff = this.lineOffAt(this.sMe + toStart * 0.5);
    const target = this.inBand(clamp(lineOff + cor.side * C.defendOffsetM, -lim, lim) - lineOff);
    return cor.side > 0 ? Math.max(target, 0) : Math.min(target, 0);
  }

  /**
   * Minimum box separation (m) between the bot and every other car over the horizon along a path that moves from the
   * current deviation toward `cand` at the lane-change rate. Positive = clear. Cars behind the bot only count when the
   * candidate is worse than holding the lane (a faster car behind is its driver's business, not a reason to move).
   */
  private evalSep(cand: number, fast: boolean, vMe: number): number {
    const C = TUNING.ai.tactics;
    const steps = C.horizonSteps;
    const dtS = C.horizonS / steps;
    const dev0 = this.dev0;
    const rate = this.rateFor(dev0, cand, fast);
    const v = Math.max(this.vEval, 0.5 * vMe);
    let minSep = Infinity;
    let minHard = Infinity;
    let first = Infinity;
    for (let i = 0; i < this.rm; i++) {
      if (this.rObs[i] === 1) continue; // the corridor plans round it
      let sepC = Infinity;
      let sepH = Infinity;
      let sepLast = Infinity;
      let sep1 = Infinity;
      const behind = this.rBehind[i] === 1;
      for (let k = 1; k <= steps; k++) {
        const t = k * dtS;
        const sT = v * t;
        const T = dev0 + clamp(cand - dev0, -rate * t, rate * t);
        const dT = this.lineOffAt(this.sMe + sT) + T;
        const gapA = Math.abs(this.rs[i]! + this.rvA[i]! * t - sT) - (this.rEA[i]! + this.halfA);
        const dj = this.rd[i]! + this.rvL[i]! * t;
        const gapL = Math.abs(dj - dT) - (this.rEL[i]! + this.halfL);
        const sep = gapA > gapL ? gapA : gapL;
        if (sep < sepC) sepC = sep;
        if (k === 1) sep1 = sep;
        sepLast = sep;
        if (k === 1 && sep < first && (!behind || sep < this.keepSepM) && this.rSoft[i] !== 1) first = sep;
        if (behind) {
          const dH = this.lineOffAt(this.sMe + sT) + dev0;
          const gl = Math.abs(dj - dH) - (this.rEL[i]! + this.halfL);
          const sh = gapA > gl ? gapA : gl;
          if (sh < sepH) sepH = sh;
        }
      }
      // already overlapping a still hazard at the start (a car parked in a slick, nose to a barrier): the overlap is the same for
      // every candidate, so judge the path by where it ends: a candidate that gets out must beat one that stays
      if (this.rId[i]! >= this.hazBase && sep1 < 0 && Math.abs(this.rvA[i]!) < C.pullOutStoppedMs && Math.abs(this.rvL[i]!) < C.pullOutStoppedMs) sepC = sepLast;
      if (behind && sepH < this.keepSepM && sepC >= sepH - 0.05) continue; // no worse than holding the lane
      if (sepC < minSep) minSep = sepC;
      if (this.rSoft[i] !== 1 && sepC < minHard) minHard = sepC;
    }
    this.firstSep = first;
    this.hardSep = minHard;
    return minSep;
  }
}

/**
 * The range of traffic offsets (m from the line, + = right) that keeps the car centre `margin` inside the road edge (and
 * inside `wall[j]`, the half-width the bridge parapets leave) at every waypoint over the next `ahead` waypoints from
 * `from`, given the line's lateral offsets and the human model's own offset `human`. 0 (the line) is always inside.
 * Pure; writes `out`.
 */
export function offsetBounds(
  wall: ArrayLike<number>,
  lineOffset: ArrayLike<number>,
  halfWidthAt: (j: number) => number,
  from: number,
  ahead: number,
  margin: number,
  human: number,
  out: { lo: number; hi: number },
): void {
  const n = lineOffset.length;
  let lo = -Infinity;
  let hi = Infinity;
  for (let k = 0; k <= ahead; k++) {
    const j = (from + k) % n;
    const w = Math.min(wall[j]!, halfWidthAt(j) - margin);
    lo = Math.max(lo, -w - lineOffset[j]! - human);
    hi = Math.min(hi, w - lineOffset[j]! - human);
  }
  out.lo = Math.min(lo, 0);
  out.hi = Math.max(hi, 0);
}
