// ArenaBrain (v40 WP3, docs/PLAN-v40-battle-arena.md "Bots"): one bot's driving in a battle arena. No racing line, no gates: a small state
// machine (Roam / Hunt / Fetch / Flee, `arenaDecide.ts`) picks a goal every `decideS`, a cost field on the 4 m `ArenaGraph` turns the goal into
// a point to steer at, and a pure-pursuit steer plus a speed rule (grip, turn angle, the goal's distance) drive it. Stuck (standing while it
// wants to move) = Recover: reverse with the opposite lock for a moment. `HumanModel.post` shapes the command (lag, rate limits, noise) and
// `Combat.stepArena` fires. Deterministic: its own seeded RNG, nothing read from the wall clock.
import { TUNING } from "../../config/tuning";
import type { TrackLayout } from "../../track/TrackLayout";
import type { InputState } from "../../types";
import type { Car } from "../../vehicle/Car";
import { canFillAny } from "../../weapons/loadout";
import { eventZoneAt } from "../../race/worldEventMath";
import { maxSteerAngle, type ControlMemory } from "../Controller";
import type { Combat } from "../Combat";
import type { HumanModel } from "../HumanModel";
import { HZ_BARRIER, HZ_MINE, HZ_OIL, HZ_SPIKES, type Traffic } from "../Perception";
import type { BotDifficulty, BotRaceView } from "../types";
import { zoneRetreatPoint } from "../../arena/zone";
import { arenaGraph, type ArenaGraph, type PathPoint } from "./ArenaGraph";
import {
  decide,
  nearestThreat,
  NO_CHOICE,
  type ArenaChoice,
  type ArenaEnemy,
  type ArenaSense,
  type ArenaSkill,
  type ArenaSpot,
} from "./arenaDecide";

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

export type ArenaDrive = "drive" | "recover" | "hold";

export class ArenaBrain {
  private choice: ArenaChoice = NO_CHOICE;
  private ticksToDecide = 0;
  private roamOrder: number[] = [];
  private roamAt = 0;
  private roamTicks = 0;
  /** The goal point (world) and the cost field the path to it follows (null: aim straight at it). */
  private goalX = 0;
  private goalZ = 0;
  private goalField: Float32Array | null = null;
  private goalValid = false;
  private enemyId = -1;
  private stillTicks = 0;
  private holdTicks = 0;
  /** Ticks left of a forced Roam (after a long hold at the crane: another goal, not the one behind the drop zone). */
  private forceRoam = 0;
  private recoverTicks = 0;
  private recoverSide = 1;
  /** Counters (tests and tuning). */
  readonly counts = {
    decisions: 0,
    recoveries: 0,
    holds: 0,
    roamLegs: 0,
    byState: { roam: 0, hunt: 0, fetch: 0, flee: 0 },
  };
  /** What the last tick did. */
  drive: ArenaDrive = "drive";
  private readonly pp: PathPoint = { x: 0, z: 0, left: 0 };
  private readonly sense: { enemies: ArenaEnemy[]; boxes: ArenaSpot[]; kits: ArenaSpot[] } = {
    enemies: [],
    boxes: [],
    kits: [],
  };
  private readonly ideal: InputState = {
    throttle: 0,
    brake: 0,
    steer: 0,
    drift: false,
    useItem: false,
    useSecondary: false,
    useFront: false,
    lookBack: false,
    reset: false,
  };
  private chaserM = Infinity;
  private fleeing = false;

  constructor(
    private readonly racerIndex: number,
    difficulty: BotDifficulty,
    private rng: () => number,
    private readonly aLatBase: () => number,
  ) {
    this.skill = TUNING.ai.arena.difficulty[difficulty];
    this.decideTicks = Math.max(1, Math.round(TUNING.ai.arena.decideS / TUNING.sim.fixedDt));
  }

  readonly skill: ArenaSkill;
  private readonly decideTicks: number;

  /** The state the brain is in (roam / hunt / fetch / flee), "recover" while it backs out of a jam. */
  get state(): string {
    return this.drive === "recover" ? "recover" : this.choice.state;
  }

  get goal(): { x: number; z: number; valid: boolean } {
    return { x: this.goalX, z: this.goalZ, valid: this.goalValid };
  }

  get target(): ArenaChoice {
    return this.choice;
  }

  /** A respawn or a new race: drop the plan. */
  reset(rng: () => number): void {
    this.rng = rng;
    this.choice = NO_CHOICE;
    this.ticksToDecide = 0;
    this.roamOrder = [];
    this.roamAt = 0;
    this.roamTicks = 0;
    this.goalValid = false;
    this.goalField = null;
    this.stillTicks = 0;
    this.holdTicks = 0;
    this.forceRoam = 0;
    this.recoverTicks = 0;
    this.drive = "drive";
    this.counts.decisions = this.counts.recoveries = this.counts.holds = this.counts.roamLegs = 0;
    this.counts.byState = { roam: 0, hunt: 0, fetch: 0, flee: 0 };
  }

  /** Respawned: the plan and the stuck timers go (the counters stay). */
  forget(): void {
    this.choice = NO_CHOICE;
    this.ticksToDecide = 0;
    this.goalValid = false;
    this.goalField = null;
    this.stillTicks = 0;
    this.holdTicks = 0;
    this.forceRoam = 0;
    this.recoverTicks = 0;
    this.drive = "drive";
  }

  /** A neutral command (a wrecked car): the scratch the human model shapes. */
  idleInput(): InputState {
    const i = this.ideal;
    i.throttle = i.brake = i.steer = 0;
    i.drift = i.useItem = i.useSecondary = i.useFront = i.lookBack = i.reset = false;
    return i;
  }

  /** One tick. Returns the (scratch) command from the human model. */
  step(
    car: Car,
    track: TrackLayout,
    mem: ControlMemory,
    traffic: Traffic | null,
    race: BotRaceView | null,
    human: HumanModel,
    combat: Combat,
    combatOff: boolean,
    countdown: boolean,
    dt: number,
  ): InputState {
    const A = TUNING.ai.arena;
    const g = arenaGraph(track);
    const spec = car.spec;
    const ideal = this.ideal;
    ideal.throttle = ideal.brake = ideal.steer = 0;
    ideal.drift = ideal.useItem = ideal.useSecondary = ideal.useFront = ideal.lookBack = ideal.reset = false;
    const px = car.position.x;
    const pz = car.position.z;
    const heading = car.heading;
    const vFwd = car.forwardSpeed;
    const vTop = (spec.maxSpeedKmh / 3.6) * car.mods.topSpeed;
    if (countdown) {
      // held on the grid: full throttle ready for GO
      ideal.throttle = 1;
      this.drive = "drive";
      combat.idle();
      return human.post(ideal, dt, true);
    }
    // ---- decide
    if (this.ticksToDecide-- <= 0 || !this.goalValid) {
      this.ticksToDecide = this.decideTicks;
      this.decideNow(car, track, g, traffic, race);
    }
    // ---- goal -> the point to steer at
    let ax = this.goalX;
    let az = this.goalZ;
    let goalDist = Math.hypot(ax - px, az - pz);
    if (this.choice.state === "hunt") {
      // an enemy moves: its latest position plus a lead (skill), its field for the way round cover
      const f = traffic?.frameAt(0);
      if (f && this.enemyId >= 0 && this.enemyId < f.count) {
        const lead = Math.min(this.skill.lead, goalDist / Math.max(vFwd, 6));
        ax = f.x[this.enemyId]! + f.vx[this.enemyId]! * lead;
        az = f.z[this.enemyId]! + f.vz[this.enemyId]! * lead;
        goalDist = Math.hypot(ax - px, az - pz);
      }
    }
    if (this.goalField && !g.clearLine(px, pz, ax, az)) {
      g.waypoint(this.goalField, px, pz, A.lookM, this.pp);
      if (this.pp.left < Infinity) {
        ax = this.pp.x;
        az = this.pp.z;
      }
    }
    // ---- dynamic hazards in the way: oil, spikes, mines, barriers push the aim point sideways
    if (traffic) {
      const w = traffic.world;
      const fx = Math.sin(heading);
      const fz = Math.cos(heading);
      for (let k = 0; k < w.hazardCount; k++) {
        const kind = w.hKind[k]!;
        if (kind !== HZ_OIL && kind !== HZ_SPIKES && kind !== HZ_MINE && kind !== HZ_BARRIER) continue;
        const dx = w.hx[k]! - px;
        const dz = w.hz[k]! - pz;
        const along = dx * fx + dz * fz;
        if (along < 1 || along > A.hazardAvoidM) continue;
        const across = dx * fz - dz * fx; // + = to the right of the nose
        if (Math.abs(across) > 3.5) continue;
        const push = (1 - along / A.hazardAvoidM) * 6 + 2;
        const side = across >= 0 ? -1 : 1; // away from it
        ax += fz * push * side;
        az -= fx * push * side;
      }
    }
    // ---- world events (the crane): never drive into the drop zone while it is warned or occupied
    let hold = false;
    const wa = race?.world;
    if (wa) {
      const inside = eventZoneAt(wa.events, wa.seed, wa.t, wa.forced, px, pz, A.zonePadM, A.zoneLeadS);
      if (!inside) {
        const reach = Math.max(8, Math.abs(vFwd) * 1.2 + 6);
        const hx = px + Math.sin(heading) * reach;
        const hz = pz + Math.cos(heading) * reach;
        if (eventZoneAt(wa.events, wa.seed, wa.t, wa.forced, hx, hz, A.zonePadM, A.zoneLeadS)) hold = true;
      }
    }
    // ---- steering: pure pursuit
    const ddx = ax - px;
    const ddz = az - pz;
    const ld = Math.max(Math.hypot(ddx, ddz), 1);
    const alpha = wrapAngle(Math.atan2(ddx, ddz) - heading);
    const kPursuit = (2 * Math.sin(alpha)) / ld;
    const vSpeed = car.speedKmh / 3.6;
    const maxAngle = Math.max(maxSteerAngle(spec, vSpeed, car.mods.steerAngle), 0.02);
    const wheelbase = 2 * spec.wheelBaseHalf;
    let kSteer = kPursuit;
    if (Math.abs(alpha) > 0.6) {
      // the aim is far off the nose: ask for more of the full lock (a U-turn on open floor)
      const kLock = Math.tan(maxAngle) / wheelbase;
      kSteer = Math.sign(alpha) * Math.max(Math.abs(kPursuit), kLock * clamp((Math.abs(alpha) - 0.6) / 0.8, 0, 1));
    }
    let delta = Math.atan(wheelbase * kSteer);
    const C = TUNING.ai.control;
    if (vFwd > 4) {
      const rWanted = vFwd * kSteer;
      delta += clamp(
        (C.yawGain * (wheelbase * (rWanted - car.yawRate))) / vFwd,
        -C.yawMaxExtra * maxAngle,
        C.yawMaxExtra * maxAngle,
      );
    }
    if (vSpeed > 8) {
      const beta = Math.atan2(car.lateralSpeed, Math.max(Math.abs(vFwd), 5));
      const ex = Math.abs(beta) - C.slipDeadband;
      if (ex > 0) delta += C.counterSteerGain * ex * Math.sign(beta);
    }
    const steer = clamp(delta / maxAngle, -1, 1);
    // ---- speed
    const cruise = vTop * this.skill.cruise;
    let vWant = cruise;
    const k = Math.abs(kSteer);
    if (k > 1e-3) vWant = Math.min(vWant, Math.sqrt(Math.max(this.aLatBase(), 4) / k));
    vWant *= clamp(1.15 - Math.abs(alpha) / 1.3, 0.35, 1); // slow for a big turn
    vWant = Math.max(vWant, Math.min(6, cruise)); // but a turn needs some speed: a car at a crawl on full lock does not come round
    if (this.choice.state === "fetch" || this.choice.state === "roam")
      vWant = Math.min(vWant, Math.max(9, goalDist * 0.55)); // ease onto a pickup
    if (this.choice.state === "hunt" && goalDist < 20) {
      const f = traffic?.frameAt(0);
      const ev =
        f && this.enemyId >= 0 && this.enemyId < f.count ? Math.hypot(f.vx[this.enemyId]!, f.vz[this.enemyId]!) : 0;
      if (this.skill.ram === 0 || goalDist < A.huntStopM) vWant = Math.min(vWant, Math.max(ev + 4, 8));
    }
    if (hold) vWant = 0;
    this.drive = hold ? "hold" : "drive";
    if (hold) {
      this.counts.holds++;
      if (++this.holdTicks > A.holdMaxS / dt) {
        // waiting for the crane is fine for a moment; after that another errand, backing away from the zone first
        this.holdTicks = 0;
        this.forceRoam = Math.round(6 / dt);
        this.roamAt++;
        this.recoverTicks = Math.round(A.reverseS / dt);
        this.recoverSide = 1;
        this.goalValid = false;
      }
    } else this.holdTicks = 0;
    // ---- stuck: standing while wanting to move
    const wanting = !hold && vWant > 1;
    if (wanting && Math.abs(vFwd) < A.stuckKmh / 3.6) this.stillTicks++;
    else if (Math.abs(vFwd) > (A.stuckKmh / 3.6) * 1.5 || !wanting) this.stillTicks = 0;
    if (this.recoverTicks > 0) {
      this.recoverTicks--;
      this.drive = "recover";
      // reverse (brake held at a stand), the nose swings toward the goal with the opposite lock
      ideal.steer = -Math.sign(alpha || this.recoverSide);
      ideal.brake = 1;
      ideal.throttle = 0;
    } else if (this.stillTicks > A.stuckS / dt) {
      this.stillTicks = 0;
      this.recoverTicks = Math.round(A.reverseS / dt);
      this.recoverSide = alpha >= 0 ? 1 : -1;
      this.counts.recoveries++;
      this.goalValid = false; // plan again from where it ends up
    } else {
      const err = vWant - vFwd;
      ideal.steer = steer;
      if (err >= 0) ideal.throttle = clamp(err / 3, 0, 1);
      else if (err < -1.2 && vFwd > 1) ideal.brake = clamp(-err / 5, 0, 1); // (a brake at a stand would be reverse)
      if (vWant === 0 && vFwd < 1) {
        ideal.throttle = 0;
        ideal.brake = 0;
      }
    }
    mem.steer = ideal.steer;
    mem.vStar = vWant;
    // ---- combat
    this.fleeing = this.choice.state === "flee";
    this.chaserM = Infinity;
    if (traffic) {
      const f = traffic.frameAt(0);
      if (f) {
        const fx = Math.sin(heading);
        const fz = Math.cos(heading);
        for (let j = 0; j < f.count && j < traffic.world.racers; j++) {
          if (j === this.racerIndex || f.wrecked[j] === 1) continue;
          const dx = f.x[j]! - px;
          const dz = f.z[j]! - pz;
          const behind = -(dx * fx + dz * fz);
          if (behind <= 0 || Math.abs(dx * fz - dz * fx) > 6) continue;
          if (behind < this.chaserM) this.chaserM = behind;
        }
      }
    }
    if (combatOff) combat.idle();
    else {
      const wantBoost =
        this.drive === "drive" &&
        Math.abs(alpha) < 0.2 &&
        vFwd > 8 &&
        (this.choice.state === "flee" ||
          (this.choice.state === "hunt" && goalDist > 35) ||
          (this.choice.state !== "roam" && goalDist > 60)) &&
        g.clearLine(px, pz, px + Math.sin(heading) * 30, pz + Math.cos(heading) * 30);
      combat.stepArena(car, track, mem, traffic, race, { chaserM: this.chaserM, wantBoost, fleeing: this.fleeing });
    }
    const out = human.post(ideal, dt, false);
    out.useItem = combat.pressing;
    out.useSecondary = combat.pressingSecondary;
    out.useFront = combat.pressingFront;
    out.lookBack = combat.lookBack;
    const free = combat.breakFreeSteer;
    if (free !== 0) {
      out.steer = free;
      out.drift = true;
      out.brake = 0;
    }
    return out;
  }

  /** Builds the sense, decides, and sets the goal. */
  private decideNow(
    car: Car,
    track: TrackLayout,
    g: ArenaGraph,
    traffic: Traffic | null,
    race: BotRaceView | null,
  ): void {
    const px = car.position.x;
    const pz = car.position.z;
    // v0.61.0 Last car standing: the safe zone. Nothing outside the radius it will have in `circleLeadS` is worth a trip, and a bot
    // outside it (or about to be) goes back in before anything else.
    const zone = race?.arenaZone ?? null;
    const zoneLimit = zone ? zone.rLead - TUNING.ai.arena.circleMarginM : Infinity;
    const outsideZone = (x: number, z: number): boolean =>
      zone !== null && Math.hypot(x - zone.cx, z - zone.cz) > zoneLimit;
    const S = this.sense;
    S.enemies.length = 0;
    S.boxes.length = 0;
    S.kits.length = 0;
    const world = traffic?.world;
    const f = traffic?.frameAt(0);
    if (f && world) {
      for (let j = 0; j < f.count && j < world.racers; j++) {
        if (j === this.racerIndex || f.wrecked[j] === 1) continue;
        const c = world.cars[j];
        if (!c || c.wrecked || outsideZone(f.x[j]!, f.z[j]!)) continue;
        S.enemies.push({
          i: j,
          x: f.x[j]!,
          z: f.z[j]!,
          dist: Math.hypot(f.x[j]! - px, f.z[j]! - pz),
          hp: clamp(c.health / c.spec.damage.maxHealth, 0, 1),
          protect: f.protect[j] === 1,
        });
      }
    }
    const mine = g.field([{ x: px, z: pz }]);
    if (world) {
      track.pickupSpots.forEach((p, i) => {
        if (world.pickupActive[i] === 1 && !outsideZone(p.x, p.z)) S.boxes.push({ i, cost: g.costAt(mine, p.x, p.z) });
      });
      track.repairKitSpots.forEach((p, i) => {
        if (world.repairActive[i] === 1 && !outsideZone(p.x, p.z)) S.kits.push({ i, cost: g.costAt(mine, p.x, p.z) });
      });
    }
    const hp = clamp(car.health / car.spec.damage.maxHealth, 0, 1);
    const sense: ArenaSense = {
      hp,
      wantsBox: canFillAny(car.loadout, car.spec.perk),
      armed: car.loadout.roof !== null,
      enemies: S.enemies,
      boxes: S.boxes,
      kits: S.kits,
    };
    let next = decide(this.choice, sense, this.skill);
    if (this.forceRoam > 0) {
      this.forceRoam -= this.decideTicks;
      next = { state: "roam", target: -1, kit: false };
    }
    this.choice = next;
    this.counts.decisions++;
    this.counts.byState[next.state]++;
    this.enemyId = -1;
    this.goalField = null;
    switch (next.state) {
      case "hunt": {
        const e = S.enemies.find((x) => x.i === next.target)!;
        this.enemyId = e.i;
        this.goalX = e.x;
        this.goalZ = e.z;
        this.goalField = g.field([{ x: e.x, z: e.z }]);
        break;
      }
      case "fetch": {
        const p = next.kit ? track.repairKitSpots[next.target]! : track.pickupSpots[next.target]!;
        this.goalX = p.x;
        this.goalZ = p.z;
        this.goalField = g.field([{ x: p.x, z: p.z }], `${next.kit ? "kit" : "box"}:${next.target}`);
        break;
      }
      case "flee": {
        if (next.kit) {
          const p = track.repairKitSpots[next.target]!;
          this.goalX = p.x;
          this.goalZ = p.z;
          this.goalField = g.field([{ x: p.x, z: p.z }], `kit:${next.target}`);
        } else this.fleeGoal(track, g, mine, car, S.enemies);
        break;
      }
      default:
        this.roamGoal(track, g, car);
    }
    if (zone && outsideZone(px, pz)) this.retreatIntoZone(g, zone, px, pz);
    this.goalValid = true;
  }

  private readonly retreatPt = { x: 0, z: 0 };

  /** Outside the safe zone: the goal becomes a free spot well inside it (the choice is dropped: this is the errand now). */
  private retreatIntoZone(g: ArenaGraph, zone: NonNullable<BotRaceView["arenaZone"]>, px: number, pz: number): void {
    const A = TUNING.ai.arena;
    const pt = zoneRetreatPoint(zone, zone.rLead, px, pz, A.circleMarginM * 2, this.retreatPt);
    const i = g.nearestFree(pt.x, pt.z);
    const gx = i >= 0 ? g.centreX(i) : pt.x;
    const gz = i >= 0 ? g.centreZ(i) : pt.z;
    this.choice = { state: "roam", target: -1, kit: false };
    this.enemyId = -1;
    this.goalX = gx;
    this.goalZ = gz;
    this.goalField = g.field([{ x: gx, z: gz }], `zone:${i}`);
  }

  /** Away from the nearest enemy: the reachable hotspot furthest from it (a box / kit spot), else straight away. */
  private fleeGoal(
    track: TrackLayout,
    g: ArenaGraph,
    mine: Float32Array,
    car: Car,
    enemies: readonly ArenaEnemy[],
  ): void {
    const px = car.position.x;
    const pz = car.position.z;
    const threat = nearestThreat({ hp: 0, wantsBox: false, armed: false, enemies, boxes: [], kits: [] }, 1e9);
    const tx = threat ? threat.x : px;
    const tz = threat ? threat.z : pz;
    let bi = -1;
    let bs = -Infinity;
    track.pickupSpots.forEach((p, i) => {
      const cost = g.costAt(mine, p.x, p.z);
      if (cost > 80) return;
      const score = Math.hypot(p.x - tx, p.z - tz) - cost * 0.4;
      if (score > bs) {
        bs = score;
        bi = i;
      }
    });
    if (bi >= 0) {
      const p = track.pickupSpots[bi]!;
      this.goalX = p.x;
      this.goalZ = p.z;
      this.goalField = g.field([{ x: p.x, z: p.z }], `box:${bi}`);
      return;
    }
    const dx = px - tx;
    const dz = pz - tz;
    const d = Math.hypot(dx, dz) || 1;
    this.goalX = px + (dx / d) * 40;
    this.goalZ = pz + (dz / d) * 40;
    this.goalField = null;
  }

  /** Patrol the item boxes in a seeded order. */
  private roamGoal(track: TrackLayout, g: ArenaGraph, car: Car): void {
    const spots = track.pickupSpots;
    if (spots.length === 0) {
      const b = track.arena!.bounds;
      this.goalX = (b.minX + b.maxX) / 2;
      this.goalZ = (b.minZ + b.maxZ) / 2;
      return;
    }
    if (this.roamOrder.length !== spots.length) {
      this.roamOrder = spots.map((_, i) => i);
      for (let i = this.roamOrder.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [this.roamOrder[i], this.roamOrder[j]] = [this.roamOrder[j]!, this.roamOrder[i]!];
      }
    }
    this.roamTicks += this.decideTicks;
    const cur = spots[this.roamOrder[this.roamAt]!]!;
    const arrived = Math.hypot(cur.x - car.position.x, cur.z - car.position.z) < 9;
    if (arrived || this.roamTicks * TUNING.sim.fixedDt > 15 || !this.goalValid) {
      if (arrived || this.roamTicks * TUNING.sim.fixedDt > 15) this.roamAt = (this.roamAt + 1) % this.roamOrder.length;
      this.roamTicks = 0;
      this.counts.roamLegs++;
    }
    const idx = this.roamOrder[this.roamAt]!;
    const p = spots[idx]!;
    this.goalX = p.x;
    this.goalZ = p.z;
    this.goalField = g.field([{ x: p.x, z: p.z }], `box:${idx}`);
  }
}
