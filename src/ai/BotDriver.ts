// BotDriver: one AI racer's brain. Owns its own seeded RNG (never the session's), so adding bots does not change any
// existing gameplay draw. DOM-free; no wall-clock reads, no Math.random.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import type { InputState } from "../types";
import type { Car } from "../vehicle/Car";
import { resolveCarSpec } from "../vehicle/CarClass";
import type { CarAssist, CarClassId, CarSpec } from "../vehicle/CarClass";
import type { CarTune } from "../vehicle/carTune";
import { mulberry32 } from "../core/rng";
import { drive, newControlMemory, resetControlMemory } from "./Controller";
import { HumanModel } from "./HumanModel";
import { HZ_BARRIER, type Traffic } from "./Perception";
import { Tactics } from "./Tactics";
import { Combat } from "./Combat";
import { botAssist, resolveBotSkill } from "./skill";
import { Recovery } from "./Recovery";
import { rearGap } from "./Escape";
import { floodSpeedCap } from "./floodCap";
import { racingLine } from "./RacingLine";
import { rolloutLane, rolloutThreat, worldSpeedCap } from "./worldHazards";
import { RouteChooser } from "./routes";
import { rampPlan } from "./Ramps";
import { rampsOffMask } from "./jumpState";
import { hasBranches, routeView } from "../track/routeViews";
import type { ZoneSet } from "./DriftPlan";
import { ArenaBrain } from "./arena/ArenaBrain";
import type { BotDebug, BotDifficulty, BotRaceView, BotSkill, BotWhy } from "./types";

/** Small integer hash (xorshift-multiply) so neighbouring racer indices give unrelated seeds. */
export function hashIndex(i: number): number {
  let x = (i + 1) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

export class BotDriver {
  private rng: () => number;
  private skillValue: BotSkill;
  private readonly mem = newControlMemory();
  private readonly humanModel: HumanModel;
  private readonly tactics: Tactics;
  private readonly recovery = new Recovery();
  /** v40: the brain of a bot in a battle arena (built on the first tick on an arena track; null on every other map). */
  private arenaBrain: ArenaBrain | null = null;
  private routes: RouteChooser;
  /** The route piece the car physically stands on (0 = the main road), from the last `input`. */
  private physPiece = 0;
  private readonly combatMind: Combat;
  /** Test option: the bot ignores pickup boxes and boost pads and never fires (clean pace measurements). Off by default. */
  combatOff = false;
  /** Test option: the bot never presses drift and plans every corner for grip (the powerslide scenario's reference lap). */
  driftOff = false;
  /** Ticks since GO, counted from the countdown's last tick (huge: this driver never saw a countdown, no launch window). */
  private goTicks = 1e9;

  constructor(
    readonly racerIndex: number,
    readonly difficulty: BotDifficulty,
    readonly carClass: CarClassId,
    private seed: number = TUNING.sim.rngSeed,
    /**
     * The performance bonus of the car this bot drives (default: its difficulty's, expert only). A bot that drives a
     * plain car (a protocol test client on a human seat) passes IDENTITY_ASSIST so it plans with the car it has.
     */
    readonly assist: CarAssist = botAssist(difficulty),
    /** Upgrades (ai/skill.ts `botTune`): the tune of the car this bot drives; it replaces the assist. Absent = stock / assisted. */
    readonly tune?: CarTune,
  ) {
    this.spec = resolveCarSpec(carClass, assist, tune);
    this.rng = mulberry32(this.seedFor());
    this.skillValue = resolveBotSkill(difficulty, this.rng);
    this.humanModel = new HumanModel(this.rng, this.skillValue);
    this.routes = new RouteChooser(this.routeSeed(), this.spec);
    this.tactics = new Tactics(this.skillValue, racerIndex, this.spec, TUNING.sim.fixedDt);
    this.combatMind = new Combat(this.skillValue, racerIndex, this.spec, TUNING.sim.fixedDt);
    this.combatMind.seed = this.seedFor();
  }

  private seedFor(): number {
    return (this.seed ^ hashIndex(this.racerIndex)) >>> 0;
  }

  /** The race's item seed (RaceSession rngSeed); only the route preference reads it (see routeSeed). */
  private raceSeed: number = TUNING.sim.rngSeed;

  /** The route preference's seed: the bot's own, mixed with the race's seed, so a grid slot does not prefer the same branch in
   *  every race (a menu or server race draws a fresh seed). At the default seed it is the bot's own: the sim is unchanged. */
  private routeSeed(): number {
    return (this.seedFor() ^ (this.raceSeed ^ TUNING.sim.rngSeed)) >>> 0;
  }

  /** Sets the race's seed (the session, before each race's reset) and rebuilds the route preference from it. */
  setRaceSeed(seed: number): void {
    if (seed === this.raceSeed) return;
    this.raceSeed = seed;
    this.routes = new RouteChooser(this.routeSeed(), this.spec);
  }

  /** Load-time priming of the route choice's lap times (ai/prime.ts); nothing on a map without branches. */
  primeRoutes(track: TrackLayout): Generator<undefined> {
    return this.routes.prime(track, this.aLatBase);
  }

  /** The route piece this bot is driving (0 = the main road; debug / scenarios). */
  get routePiece(): number {
    return this.routes.piece;
  }

  /** The resolved spec of this bot's car (the plain class, or the assisted one). */
  readonly spec: CarSpec;

  /** The cornering budget before adaptation: the class's skidpad number x the skill's grip usage x the assist's grip. */
  get aLatBase(): number {
    return TUNING.ai.classGrip[this.carClass] * this.skillValue.gripUsage * this.assist.grip;
  }

  get skill(): BotSkill {
    return this.skillValue;
  }

  /** Changes the base seed and resets (tests: several seeds of one racer index). */
  setSeed(seed: number): void {
    this.seed = seed;
    this.reset();
  }

  /** Reseeds the RNG and re-resolves the skill (session reset). */
  reset(): void {
    this.rng = mulberry32(this.seedFor());
    this.skillValue = resolveBotSkill(this.difficulty, this.rng);
    resetControlMemory(this.mem);
    this.goTicks = 1e9;
    this.humanModel.reset(this.rng, this.skillValue);
    this.tactics.reset(this.skillValue, TUNING.sim.fixedDt);
    this.recovery.reset();
    this.routes.reset();
    this.combatMind.reset(this.skillValue, TUNING.sim.fixedDt);
    this.combatMind.seed = this.seedFor();
    this.tactics.itemOffset = 0;
    this.tactics.rampTake = -1;
    this.tactics.itemSpeedCap = Infinity;
    this.arenaBrain?.reset(this.rng);
  }

  /** The arena brain (tests read its counters); null until the bot has driven in an arena. */
  get arena(): ArenaBrain | null {
    return this.arenaBrain;
  }

  /** Test and tuning switch: slide with these per-zone parameters instead of the baked table's (null: the table's). */
  setDriftZones(zones: ZoneSet | null): void {
    this.mem.drift.custom = zones;
    this.mem.drift.zones = zones;
    if (!zones) this.mem.driftPlanFor = null; // read the table again at the next tick
  }

  /** This bot may powerslide at all: its skill and its class allow it (`driftOff` is the test switch on top). */
  get driftUsable(): boolean {
    return this.skillValue.driftUse > 0;
  }

  /**
   * v32 WP4: a crane's container has come down in the lane the bot is in, ahead of it (a lane change is no longer possible: a wall
   * of containers lies between the two lanes), and the other lane stays open for the time a reverse to the fork and the drive back in
   * take: ask recovery to back out to the fork mouth, and take the other route from there. Only the schedule is read (`routeClosedAt`).
   */
  private rerouteCheck(track: TrackLayout, lap: number, physical: number, speedKmh: number, closedAt: BotRaceView["routeClosedAt"]): void {
    const rec = this.recovery;
    rec.lapNow = lap;
    rec.rerouteWanted = false;
    const R = TUNING.ai.route;
    if (!closedAt || speedKmh > R.rerouteKmh) return;
    for (const b of track.branches!) {
      if (lap <= b.from + R.rerouteBackM || lap >= b.to) continue;
      // cranes ahead of the bot only: one it has passed no longer shuts anything for it
      if (!closedAt(physical, 0, lap, b.to)) continue;
      const other = physical === 0 ? b.piece : 0;
      if (closedAt(other, R.rerouteAheadS, b.from, b.to)) continue;
      rec.rerouteWanted = true;
      rec.rerouteLap = b.from + R.rerouteBackM;
      this.routes.piece = other;
      return;
    }
  }

  /**
   * One tick of driving: recovery first (a respawn clears the driving memory; a scripted recovery input, or a rejoin aim),
   * then the traffic tactics and the controller's ideal command, shaped by the human model (lag, rate limits, noise,
   * braking points, line errors, mistakes). `race` is what the driver may know of the race (null: always racing, no
   * gate or wrong-way info). The returned object is scratch, reused every tick: the caller copies it.
   */
  input(car: Car, track: TrackLayout, traffic: Traffic | null = null, race: BotRaceView | null = null): InputState {
    const dt = TUNING.sim.fixedDt;
    if (track.arena) return this.arenaInput(car, track, traffic, race, dt);
    if (hasBranches(track)) {
      const n = track.nearest(car.position);
      const hp = car.health / car.spec.damage.maxHealth;
      this.routes.view(
        track,
        n.progress * track.length,
        (this.physPiece = n.piece ?? 0),
        this.aLatBase,
        race?.closedPieces,
        hp < 0.5,
        race?.routeClosedAt,
        car.forwardSpeed,
      );
      this.rerouteCheck(track, n.progress * track.length, this.physPiece, car.speedKmh, race?.routeClosedAt);
      track = routeView(track, this.routes.piece, race?.closures, race?.closureKey);
    } else if (race?.closures && race.closures.length > 0) track = routeView(track, 0, race.closures, race.closureKey);
    // a conditional mandatory jump (Tower Bridge): which of its two cached speed profiles this tick (ai/jumpState.ts)
    const rp = rampPlan(track);
    this.mem.rampsOff =
      rp.condCount > 0 && race?.jumpOn
        ? rampsOffMask(rp, race.jumpOn, track.nearest(car.position, this.mem.hint < 0 ? undefined : this.mem.hint).progress * track.length, car.forwardSpeed, track.length)
        : 0;
    const rec = this.recovery;
    rec.rampsOff = this.mem.rampsOff;
    if (rec.begin(car)) {
      resetControlMemory(this.mem);
      this.humanModel.forget();
      this.tactics.forget();
      this.combatMind.forget();
    }
    const dm = this.mem.drift;
    dm.enabled = !this.driftOff && this.driftUsable;
    dm.cls = this.carClass;
    dm.tier = this.skillValue.driftUse;
    const mods = this.humanModel.pre(this.mem, Math.max(car.forwardSpeed, 0), track, dt);
    // the launch window: the countdown and a second after GO (see TUNING.ai.launch)
    const countdown = race !== null && race.countdown;
    if (countdown) this.goTicks = 0;
    else if (this.goTicks < 1e9) this.goTicks++;
    mods.goT = this.goTicks * dt;
    mods.launch = countdown || mods.goT <= TUNING.ai.launch.launchS;
    const aLatBase = this.aLatBase;
    // what the escape needs to know about the surroundings: the room behind and the nearest car
    rec.rearGapM = Infinity;
    rec.carNearM = Infinity;
    rec.nosedIn = this.tactics.hasRaced && this.tactics.nosedIn;
    rec.raced = this.tactics.hasRaced;
    rec.escape.clearCars();
    if (traffic !== null) {
      const f0 = traffic.frameAt(0);
      if (f0) {
        const R = TUNING.ai.recovery;
        for (let i = 0; i < f0.count; i++) {
          if (i === this.racerIndex) continue;
          const dn = Math.hypot(f0.x[i]! - car.position.x, f0.z[i]! - car.position.z);
          if (dn >= R.escapeCarsM) continue;
          // a car that stands (parked, wrecked, wedged) is something to plan round; one that moves makes it a jam
          if (this.tactics.stillSeconds(i) >= R.escapeStandS) rec.escape.addCar(f0.x[i]!, f0.z[i]!, f0.heading[i]!, f0.halfL[i]!, f0.halfW[i]!);
          else if (dn < rec.carNearM) rec.carNearM = dn;
        }
      }
    }
    if (traffic !== null) {
      // barriers are no cars and not on the hazard grid: without them the escape planned its way out through one
      const w = traffic.world;
      for (let k = 0; k < w.hazardCount; k++) {
        if (w.hKind[k] !== HZ_BARRIER || Math.hypot(w.hx[k]! - car.position.x, w.hz[k]! - car.position.z) >= TUNING.ai.recovery.escapeCarsM) continue;
        // (a barrier is wider than long: its discs run across its heading)
        rec.escape.addCar(w.hx[k]!, w.hz[k]!, w.hYaw[k]! + Math.PI / 2, w.hHalfAcross[k]!, w.hHalfAlong[k]!);
      }
    }
    if (traffic !== null && rec.state !== "racing") {
      const f = traffic.frameAt(0);
      if (f)
        rec.rearGapM = rearGap(f.count, f.x, f.z, f.halfL, f.halfW, this.racerIndex, car.position.x, car.position.z, car.heading, car.spec.length / 2, car.spec.width / 2, 30);
    }
    if (
      rec.step(
        car,
        track,
        race,
        mods,
        aLatBase,
        this.mem.steer,
        this.mem.out.throttle,
        this.mem.vStar,
        this.tactics.name !== "line" || this.mem.drift.state !== 0,
        this.tactics.boxedSide,
        dt,
      )
    ) {
      this.combatMind.idle();
      this.tactics.itemOffset = 0;
      this.tactics.rampTake = -1;
      this.tactics.itemSpeedCap = Infinity;
      if (rec.state === "unstuck") this.tactics.releaseOvertake();
      return rec.out;
    }
    if (rec.state === "racing") {
      this.combatMind.routePiece = this.routes.piece;
      if (this.combatOff) this.combatMind.idle();
      else this.combatMind.step(car, track, this.mem, traffic, race, aLatBase, dt);
      this.tactics.itemOffset = this.combatMind.itemOffset;
      this.tactics.routePiece = this.routes.piece;
      this.tactics.rampTake = this.combatMind.rampTake;
      this.tactics.itemSpeedCap = Math.min(this.combatMind.speedCap, this.combatMind.smokeCap);
      if (race?.surfaceKey) {
        // a phase has changed the road surface (a flood): puddles the cached line and profiles do not have
        const A = TUNING.ai.rain;
        const capMs = Math.max(A.minKmh, car.spec.wet.aquaplaneKmh - A.marginKmh - A.fearMarginKmh * Math.min(1, Math.max(0, mods.fear))) / 3.6;
        const fl = floodSpeedCap(racingLine(track), track.nearest(car.position).index, track.length, capMs, (d) => track.surfaceAt(d));
        this.tactics.itemSpeedCap = Math.min(this.tactics.itemSpeedCap, fl);
      }
      if (race?.world) {
        race.world.carPiece = this.physPiece !== 0 ? this.physPiece : this.routes.piece; // the road it stands on wins: a bot shoved into the other lane
        const wcap = worldSpeedCap(
          race.world,
          car.forwardSpeed,
          this.skillValue.reactionMs,
          this.skillValue.mistakeRate,
          this.seedFor(),
        );
        this.tactics.itemSpeedCap = Math.min(this.tactics.itemSpeedCap, wcap);
        // a landing rolling along the road (Meridian): a lane beside its fuselage, clear of the engines, before it arrives
        const plane = rolloutThreat(race.world, car.forwardSpeed);
        if (plane) {
          const nr = track.nearest(car.position);
          const rx = Math.cos(nr.heading);
          const rz = -Math.sin(nr.heading);
          const planeLat = nr.lateral + (plane.x - car.position.x) * rx + (plane.z - car.position.z) * rz;
          const lane = rolloutLane(planeLat, nr.lateral, track.halfWidthAt(nr.index), car.spec.width / 2);
          if (lane !== null) this.tactics.itemOffset = lane - this.mem.lineOffset;
        }
      }
      this.tactics.step(car, track, this.mem, traffic, mods, dt);
      this.combatMind.passing = this.tactics.overtaking;
      // lining up for a ramp on a clear road: follow the road at the ramp's centre line (Combat moves that lateral)
      mods.centreActive = this.combatMind.rampTake >= 0 && this.tactics.lineMode;
      mods.centreLat = this.combatMind.rampLateral;
    } else if (this.combatMind.rampTake >= 0 || mods.centreActive) {
      mods.centreActive = false;
      // a rejoin or the water: a ramp take in progress is given up
      this.combatMind.dropRamp();
      this.tactics.rampTake = -1;
      this.tactics.itemSpeedCap = Infinity;
    }
    // no slide in traffic: not while overtaking / defending / avoiding, nor with another car beside or just ahead / behind
    mods.driftBlock = false;
    if (dm.enabled) {
      // no slide on a detour for an item (the line is moved), under a boost (the speed the zone was tuned for is gone) or at a ramp take
      if (this.tactics.name !== "line" || this.tactics.itemOffset !== 0 || car.boosting) mods.driftBlock = true;
      else if (traffic !== null) {
        const f = traffic.frameAt(0);
        if (f) {
          const r2 = TUNING.ai.drift.trafficM * TUNING.ai.drift.trafficM;
          for (let k = 0; k < f.count && !mods.driftBlock; k++) {
            if (k === this.racerIndex) continue;
            const dx = f.x[k]! - car.position.x;
            const dz = f.z[k]! - car.position.z;
            if (dx * dx + dz * dz < r2) mods.driftBlock = true;
          }
        }
      }
    }
    const ideal = drive(car, track, this.mem, aLatBase, dt, mods);
    if (countdown) return this.humanModel.holdLaunch();
    const out = this.humanModel.post(ideal, dt, mods.launch);
    out.useItem = this.combatMind.pressing;
    out.useSecondary = this.combatMind.pressingSecondary;
    out.useFront = this.combatMind.pressingFront;
    out.lookBack = this.combatMind.lookBack;
    // a harpoon of someone else's is on this bot: steer hard with the drift button to cut it (Combat.towedFree)
    const free = this.combatMind.breakFreeSteer;
    if (free !== 0) {
      out.steer = free;
      out.drift = true;
      out.brake = 0;
    }
    if (rec.machine.pressReset) out.reset = true;
    return out;
  }

  /** v40: one tick in a battle arena (ai/arena/ArenaBrain): no racing line, no gates, no recovery by lap position. */
  private arenaInput(car: Car, track: TrackLayout, traffic: Traffic | null, race: BotRaceView | null, dt: number): InputState {
    const brain = (this.arenaBrain ??= new ArenaBrain(this.racerIndex, this.difficulty, this.rng, () => this.aLatBase));
    if (car.wrecked) {
      // a respawn comes back as a new life: no plan survives it
      brain.forget();
      this.humanModel.forget();
      this.combatMind.forget();
      resetControlMemory(this.mem);
      return this.humanModel.post(brain.idleInput(), dt, false);
    }
    const countdown = race !== null && race.countdown;
    return brain.step(car, track, this.mem, traffic, race, this.humanModel, this.combatMind, this.combatOff, countdown, dt);
  }

  /** Why the bot does what it does this tick (the sim's race trace, debug/raceTrace). Reads only; nothing calls it in a real race. */
  explain(car: Car): BotWhy {
    if (this.arenaBrain && this.arenaBrain.counts.decisions > 0) {
      return {
        state: this.arenaBrain.state,
        holds: [],
        lead: null,
        leadGapM: Infinity,
        offsetM: 0,
        targetM: 0,
        corridor: false,
        shut: false,
        leg: null,
        planned: false,
        stuckBy: "",
        wantMs: this.mem.vStar,
        throttle: 0,
        brake: 0,
        steer: this.mem.steer,
      };
    }
    const rec = this.recovery;
    const racing = rec.state === "racing" || rec.state === "rejoin";
    const out = racing ? this.mem.out : rec.out;
    return {
      state: rec.state === "racing" ? this.tactics.name : rec.state,
      // (the tactics do not run outside the racing state: their last limits mean nothing there)
      ...(rec.state === "racing"
        ? this.tactics.explain(Math.max(car.forwardSpeed, 0), TUNING.sim.fixedDt)
        : { holds: [], lead: null, leadGapM: Infinity, offsetM: 0, targetM: 0, corridor: false, shut: false }),
      leg: racing ? null : rec.machine.phase,
      planned: rec.escapePlanned,
      stuckBy: rec.machine.stuckBy,
      wantMs: this.mem.vStar,
      throttle: out.throttle,
      brake: out.brake,
      steer: out.steer,
    };
  }

  /** The human model (tests read its counters). */
  get human(): HumanModel {
    return this.humanModel;
  }

  /** Controller state for tests and tuning (the wired values of the last tick). */
  get control(): Readonly<typeof this.mem> {
    return this.mem;
  }

  /** The recovery state machine (tests read its counters). */
  get recover(): Recovery {
    return this.recovery;
  }

  /** The traffic tactics (tests read its counters). */
  get tactic(): Tactics {
    return this.tactics;
  }

  /** The item decisions (tests read its counters). */
  get combat(): Combat {
    return this.combatMind;
  }

  debug(): BotDebug {
    return {
      combat: this.combatMind.intent,
      state: this.recovery.state === "racing" ? this.tactics.name : this.recovery.state,
      targetOffset: this.mem.lineOffset + this.humanModel.mods.offsetM + this.tactics.offset,
      targetSpeed: this.mem.vStar,
      gripScale: this.mem.gripScale,
    };
  }
}
