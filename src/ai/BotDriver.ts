// BotDriver: one AI racer's brain. Owns its own seeded RNG (never the session's), so adding bots does not change any
// existing gameplay draw. DOM-free; no wall-clock reads, no Math.random.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import type { InputState } from "../types";
import type { Car } from "../vehicle/Car";
import { resolveCarSpec } from "../vehicle/CarClass";
import type { CarAssist, CarClassId, CarSpec } from "../vehicle/CarClass";
import { mulberry32 } from "../core/rng";
import { drive, newControlMemory, resetControlMemory } from "./Controller";
import { HumanModel } from "./HumanModel";
import type { Traffic } from "./Perception";
import { Tactics } from "./Tactics";
import { Combat } from "./Combat";
import { botAssist, resolveBotSkill } from "./skill";
import { Recovery } from "./Recovery";
import { rolloutLane, rolloutThreat, worldSpeedCap } from "./worldHazards";
import { RouteChooser } from "./routes";
import { hasBranches, routeView } from "../track/routeViews";
import type { ZoneSet } from "./DriftPlan";
import type { BotDebug, BotDifficulty, BotRaceView, BotSkill } from "./types";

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
  ) {
    this.spec = resolveCarSpec(carClass, assist);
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
   * One tick of driving: recovery first (a respawn clears the driving memory; a scripted recovery input, or a rejoin aim),
   * then the traffic tactics and the controller's ideal command, shaped by the human model (lag, rate limits, noise,
   * braking points, line errors, mistakes). `race` is what the driver may know of the race (null: always racing, no
   * gate or wrong-way info). The returned object is scratch, reused every tick: the caller copies it.
   */
  input(car: Car, track: TrackLayout, traffic: Traffic | null = null, race: BotRaceView | null = null): InputState {
    const dt = TUNING.sim.fixedDt;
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
      track = routeView(track, this.routes.piece, race?.closures, race?.closureKey);
    } else if (race?.closures && race.closures.length > 0) track = routeView(track, 0, race.closures, race.closureKey);
    const rec = this.recovery;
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
