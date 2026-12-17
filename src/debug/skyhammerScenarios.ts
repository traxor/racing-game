// Skyhammer scenarios ("skyhammer: ..." in npm run sim, docs/PLAN-v26-skyhammer.md section 8): the leader-stopper in real headless
// sessions. A second racer is always the leader (parked dummies hold no race position); every shot is a real flight
// (press -> climb -> cruise -> dive -> blast), so the tests also cover the cover geometry of the maps. Deterministic: fixed ticks.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { TrackLayout } from "../track/TrackLayout";
import type { DebugApi, ItemId, RacerSpec } from "../types";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { DamageEvent } from "../vehicle/Damage";
import { SkyMissile } from "../weapons/SkyMissile";
import { carCovered, coveredAt } from "../weapons/cover";
import { splashHpAt } from "../weapons/blast";
import { rampExtent } from "../track/rampFlight";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAXHP = TUNING.damage.maxHealth;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

class Rec {
  readonly checks: Check[] = [];
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  equal<T>(name: string, value: T, expected: T, detail = ""): void {
    this.checks.push({ name, ok: value === expected, value: detail || String(value), expect: String(expected) });
  }
}

interface SeenDamage extends DamageEvent {
  target: number;
}

interface Rig {
  session: RaceSession;
  d: DebugApi;
  track: TrackLayout;
  /** Every damage event of the session. */
  ev: SeenDamage[];
  /** Puts car `car` on the road at lap distance `arc`, `lateral` m to the right, facing along the road (or back), at `speed` m/s. */
  place(car: number, arc: number, lateral?: number, speed?: number, back?: boolean): void;
}

const racer = (name: string, carClass: CarClassId = "striker"): RacerSpec => ({ name, control: "external", carClass });

async function withRig<T>(ctx: Ctx, mapId: string, racers: RacerSpec[], fn: (rg: Rig) => T | Promise<T>): Promise<T> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
  });
  try {
    const d = session.debug;
    const track = session.track;
    const L = track.length;
    d.reset({ laps: 3 });
    const ev: SeenDamage[] = [];
    session.onDamageEvent = (target, e) => ev.push({ ...e, target });
    const place: Rig["place"] = (car, arc, lateral = 0, speed = 0, back = false) => {
      const spot = track.spotAt(((arc % L) + L) % L, lateral, 0);
      d.teleportCar(car, spot.position.x, spot.position.z, spot.heading + (back ? Math.PI : 0), speed);
    };
    // the map's parked dummies are out of the way
    const nd = session.cars.length - session.racers.length;
    for (let i = 0; i < nd; i++) place(session.racers.length + i, 0, 0, 0);
    return await fn({ session, d, track, ev, place });
  } finally {
    session.dispose();
  }
}

export const SKYHAMMER_SCENARIO_NAMES = [
  "skyhammer: open road hit (damage, credit, throw, flight time)",
  "skyhammer: a healthy car of every class survives one hit",
  "skyhammer: no target or shooter under cover keeps the charge",
  "skyhammer: a leader that finished is not the target",
  "skyhammer: Flares in the cruise make it miss",
  "skyhammer: Smoke breaks the lock",
  "skyhammer: a target wrecked in flight is not hit and the missile ends",
  "skyhammer: Rear guard and Ram plate do not absorb the direct hit",
  "skyhammer: splash on a neighbour is credited to the shooter",
  "skyhammer: Frostline tunnel keeps its leader safe",
  "skyhammer: Frostline leader leaving the tunnel before the dive is hit",
  "skyhammer: Pinewood bridge: the lower road is safe, the deck is hit",
  "skyhammer: Skyline expressway: the street is safe, the deck is hit",
  "skyhammer: Frostline ice lane: the blast breaks the ice",
  "skyhammer: determinism",
  "skyhammer: Pinewood kicker: a leader in the air is hit",
  "skyhammer: Frostline: a leader that drives into the tunnel in the cruise is safe",
  "skyhammer: Frostline: a leader that drives out of the tunnel in the cruise is hit",
  "skyhammer: splash on a neighbour: a Rear guard takes it from its sector",
];

const WEAPON_KIND = "skyhammer";
const liveSky = (s: RaceSession): SkyMissile | null =>
  (s.liveWeapons.find((w) => w.kind === WEAPON_KIND && !w.done) as SkyMissile | undefined) ?? null;

/** What one flight did to the target car (index `target`), advancing until the missile is gone (or `maxS`). */
interface Shot {
  /** Seconds from the press to the missile ending. */
  flightS: number;
  /** HP the target had before / the lowest after. */
  hp0: number;
  hpMin: number;
  /** Highest point of the target above its starting height, m. */
  peakUp: number;
  /** Lowest upY seen after the hit. */
  minUpY: number;
  wrecked: boolean;
  /** The target's speed (m/s) just before the missile ended and 0.5 s later. */
  vBefore: number;
  vAfter: number;
  /** The press launched a missile. */
  launched: boolean;
  /** Ice states the target went through ("falling" / "sunk") and whether it ended as a "drowned" wreck. */
  iceSeen: Set<string>;
  drowned: boolean;
}

function speedOf(d: DebugApi, car: number): number {
  const s = d.snapshot().racers[car]!;
  return s.forwardSpeed;
}

/**
 * Fires the Skyhammer of `shooter` at the leader (`target`) and runs the flight to its end, then `afterS` more seconds;
 * `each(tick)` runs every tick (a leader that is driven, a Flares press ...).
 */
function shoot(
  rg: Rig,
  shooter: number,
  target: number,
  afterS = 4,
  each?: (tSincePress: number) => void,
  maxS = 12,
): Shot {
  const { d, session } = rg;
  d.giveItemTo(shooter, "skyhammer");
  const s0 = d.snapshot();
  const hp0 = s0.racers[target]!.health;
  const y0 = s0.racers[target]!.pos[1];
  d.pressUseItem(shooter, "primary");
  d.advance(DT);
  const out: Shot = {
    flightS: 0,
    hp0,
    hpMin: hp0,
    peakUp: 0,
    minUpY: 1,
    wrecked: false,
    vBefore: 0,
    vAfter: 0,
    launched: liveSky(session) !== null,
    iceSeen: new Set<string>(),
    drowned: false,
  };
  let t = DT;
  let ended = false;
  let tEnd = 0;
  let vPrev = speedOf(d, target);
  while (t < maxS && (!ended || t < tEnd + afterS)) {
    each?.(t);
    d.advance(DT);
    t += DT;
    const live = liveSky(session) !== null;
    if (!live && !ended && out.launched) {
      ended = true;
      tEnd = t;
      out.flightS = t;
      out.vBefore = vPrev;
    }
    if (!ended) vPrev = speedOf(d, target);
    const s = d.snapshot().racers[target]!;
    out.hpMin = Math.min(out.hpMin, s.health);
    out.peakUp = Math.max(out.peakUp, s.pos[1] - y0);
    if (ended) out.minUpY = Math.min(out.minUpY, s.upY);
    out.wrecked ||= s.wrecked;
    if (s.iceState && s.iceState !== "none") out.iceSeen.add(s.iceState);
    if (s.wreckCause === "drowned") out.drowned = true;
    if (ended && t >= tEnd + 0.5 && out.vAfter === 0) out.vAfter = s.forwardSpeed;
  }
  return out;
}

/** Throttle toward `kmh`/3.6 m/s and a steer that follows the road centre line (so a driven target does not crash into the scenery). */
function followRoad(rg: Rig, car: number, speed: number, lateral = 0): void {
  const p = rg.d.snapshot().racers[car]!;
  const n = rg.track.nearest(new Vector3(p.pos[0], p.pos[1], p.pos[2]));
  const hErr = Math.atan2(Math.sin(p.heading - n.heading), Math.cos(p.heading - n.heading));
  const steer = Math.max(-1, Math.min(1, -(n.lateral - lateral) * 0.15 - hErr * 1.5));
  rg.d.setRacerInput(
    car,
    p.forwardSpeed < speed ? { throttle: Math.min(1, (speed - p.forwardSpeed) * 0.8 + 0.2), steer } : { steer },
  );
}

/** The Seeker's throw on a parked car straight ahead: the comparison for the height. */
async function seekerPeak(ctx: Ctx, cls: CarClassId): Promise<number> {
  return withRig(ctx, "test-oval", [racer("s", cls), racer("t", cls)], (rg) => {
    const { d } = rg;
    rg.place(0, 30);
    rg.place(1, 90);
    d.advance(0.5);
    const y0 = d.snapshot().racers[1]!.pos[1];
    d.giveItemTo(0, "missile");
    d.pressUseItem(0, "primary");
    let peak = 0;
    for (let i = 0; i < 4 / DT; i++) {
      d.advance(DT);
      peak = Math.max(peak, d.snapshot().racers[1]!.pos[1] - y0);
    }
    return peak;
  });
}

/** Runs the Skyhammer scenarios whose names match `filter`. */
export async function runSkyhammerScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  const run = async (name: string, fn: (r: Rec) => Promise<void>): Promise<void> => {
    if (!want(name)) return;
    const rec = new Rec();
    let error: string | undefined;
    try {
      await fn(rec);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    results.push({ name, ok: !error && rec.checks.every((c) => c.ok), checks: rec.checks, error });
  };

  await run(SKYHAMMER_SCENARIO_NAMES[0]!, async (r) => {
    const seeker = await seekerPeak(ctx, "striker");
    await withRig(ctx, "test-oval", [racer("shooter"), racer("leader")], (rg) => {
      const { d, ev, session } = rg;
      rg.place(0, 30);
      rg.place(1, 110);
      d.advance(0.5);
      r.equal("the shooter is behind: the other car leads", d.snapshot().racers[1]!.position, 1);
      const shot = shoot(rg, 0, 1, 6);
      r.ok("it launched", shot.launched);
      r.range("flight time, press to impact (s)", shot.flightS, 3.5, 6.2);
      const first = ev.find((e) => e.target === 1);
      r.ok("the leader was hit", first !== undefined);
      r.range(
        "the direct hit costs the Seeker's HP",
        first?.lost ?? 0,
        TUNING.damage.missileDamage - 0.01,
        TUNING.damage.missileDamage + 0.01,
      );
      r.equal("credited to the shooter", first?.source, 0);
      r.equal("under the item Skyhammer", first?.item, "skyhammer");
      r.ok(
        "every later loss of the leader (landing) is the Skyhammer's too",
        ev.filter((e) => e.target === 1).every((e) => e.item === "skyhammer"),
      );
      r.equal("the shooter lost nothing", ev.filter((e) => e.target === 0).length, 0);
      r.ok("not wrecked from full HP", !shot.wrecked);
      r.range("throw height above the road (m)", shot.peakUp, 2.5, 20);
      r.ok(
        "at least 2x the Seeker's throw on the same class",
        shot.peakUp >= 2 * seeker,
        `${shot.peakUp.toFixed(2)} vs ${seeker.toFixed(2)}`,
        ">= 2x",
      );
      const s = d.snapshot().racers[1]!;
      r.ok("upright and on its wheels again 6 s after the impact", s.upY > 0.7 && s.wheelsGrounded >= 3 && !s.wrecked);
      r.equal("the missile is gone", session.liveWeapons.length, 0);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[1]!, async (r) => {
    for (const cls of CAR_CLASSES) {
      for (const kmh of [0, 80, 120, 160]) {
        await withRig(ctx, "test-oval", [racer("s"), racer("l", cls)], (rg) => {
          const { d } = rg;
          rg.place(0, 30);
          rg.place(1, 110, 0, kmh / 3.6);
          d.advance(0.3);
          // the driver straightens the car (a blast can swing it; driving on blind would run it into the boundary)
          const drive = (): void =>
            d.setRacerInput(
              1,
              kmh > 0
                ? {
                    // (v29: the 120 / 160 km/h cars lift off, a Wasp that keeps its speed off-road would run into the boundary)
                    throttle: kmh >= 120 ? 0 : 0.45,
                    brake: kmh >= 120 ? 0.25 : 0,
                    steer: Math.max(-1, Math.min(1, -d.snapshot().racers[1]!.heading * 1.5)),
                  }
                : null,
            );
          const shot = shoot(rg, 0, 1, 5, drive);
          const label = `${cls} at ${kmh} km/h`;
          r.ok(
            `${label}: not wrecked`,
            !shot.wrecked && shot.launched,
            JSON.stringify(rg.ev.filter((e) => e.target === 1).map((e) => [e.kind, Math.round(e.lost * 10) / 10])),
          );
          const loss = shot.hp0 - shot.hpMin;
          const armor = d.snapshot().racers[1]!.maxHealth / MAXHP;
          r.range(
            `${label}: HP lost (the car keeps at least 4 HP)`,
            loss,
            TUNING.damage.missileDamage * 0.6,
            shot.hp0 - 4,
          );
          r.range(`${label}: throw height (m)`, shot.peakUp, 1.5, 25);
          void armor;
        });
      }
    }
  });

  await run(SKYHAMMER_SCENARIO_NAMES[2]!, async (r) => {
    // alone with the parked dummies: nobody holds a race position
    await withRig(ctx, "test-oval", [racer("alone")], (rg) => {
      const { d } = rg;
      rg.place(0, 30);
      d.advance(0.3);
      d.giveItemTo(0, "skyhammer");
      d.pressUseItem(0, "primary");
      d.advance(5 * DT);
      r.equal("no target: nothing launched", liveSky(rg.session), null);
      r.equal("no target: the charge is kept", d.snapshot().racers[0]!.loadout.roof?.id, "skyhammer");
      r.equal("no target: a refused press starts no supply cooldown", rg.session.skyhammerLockS, 0);
    });
    // a shooter inside the Frostline tunnel
    await withRig(ctx, "frostline-pass", [racer("shooter"), racer("leader")], (rg) => {
      const { d, track } = rg;
      const tun = track.tunnels[0]!;
      const mid = (tun.from + tun.to) / 2;
      rg.place(0, mid);
      rg.place(1, mid + 60);
      d.advance(0.5);
      d.giveItemTo(0, "skyhammer");
      d.pressUseItem(0, "primary");
      d.advance(5 * DT);
      r.equal("under cover (tunnel): nothing launched", liveSky(rg.session), null);
      r.equal("under cover (tunnel): the charge is kept", d.snapshot().racers[0]!.loadout.roof?.id, "skyhammer");
      // out in the open the same press launches
      rg.place(0, tun.from - 200);
      rg.place(1, tun.from - 100);
      d.advance(0.5);
      d.pressUseItem(0, "primary");
      d.advance(5 * DT);
      r.ok("in the open the press launches", liveSky(rg.session) !== null);
      const cd = TUNING.weapons.skyhammer.rollCooldownS;
      r.range("the launch starts the supply cooldown (s left)", rg.session.skyhammerLockS, cd - 6 * DT, cd);
      d.advance(cd - 1);
      r.range("1 s before its end the cooldown still runs (s left)", rg.session.skyhammerLockS, 0.8, 1.01);
      d.advance(1.1);
      r.equal("after the cooldown boxes give it again", rg.session.skyhammerLockS, 0);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[3]!, async (r) => {
    await withRig(ctx, "test-oval", [racer("shooter"), racer("second"), racer("leader")], (rg) => {
      const { d, session } = rg;
      rg.place(0, 30);
      rg.place(1, 90);
      rg.place(2, 150);
      d.advance(0.5);
      d.giveItemTo(0, "skyhammer");
      d.pressUseItem(0, "primary");
      d.advance(3 * DT);
      const sky = liveSky(session);
      r.ok("the leader is the target", sky?.targetCar === session.racers[2]);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[4]!, async (r) => {
    await withRig(ctx, "test-oval", [racer("shooter"), racer("leader")], (rg) => {
      const { d } = rg;
      rg.place(0, 30);
      rg.place(1, 110, 0, 25);
      d.advance(0.3);
      d.giveItemTo(1, "flares");
      let flared = false;
      const shot = shoot(rg, 0, 1, 3, (t) => {
        d.setRacerInput(1, { throttle: 0.6 });
        if (!flared && t >= 1.2) {
          flared = true;
          d.pressUseItem(1, "secondary");
        }
      });
      r.ok("flares fired in the cruise", flared);
      r.ok(
        "the leader is not hit by the direct blast",
        shot.hp0 - shot.hpMin < TUNING.damage.missileDamage * 0.5,
        (shot.hp0 - shot.hpMin).toFixed(1),
      );
      r.ok("not thrown", shot.peakUp < 1.5, shot.peakUp.toFixed(2));
      r.ok("the missile still came down (ended)", shot.flightS > 0);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[5]!, async (r) => {
    await withRig(ctx, "test-oval", [racer("shooter"), racer("leader")], (rg) => {
      const { d, session } = rg;
      rg.place(0, 30);
      rg.place(1, 110);
      d.advance(0.3);
      d.giveItemTo(1, "smoke");
      d.pressUseItem(1, "secondary");
      d.advance(0.5);
      d.giveItemTo(0, "skyhammer");
      d.pressUseItem(0, "primary");
      d.advance(DT);
      const sky = liveSky(session);
      r.ok("launched at the leader", sky?.targetCar === session.racers[1]);
      let lost = -1;
      for (let t = 0; t < 5 && lost < 0; t += DT) {
        d.advance(DT);
        if (sky && sky.targetCar === null) lost = t;
      }
      r.ok("the lock is lost while the leader sits in smoke", lost >= 0, lost.toFixed(2));
      r.range(
        "... after about loseLockS (s)",
        lost,
        TUNING.weapons.smoke.loseLockS - 0.1,
        TUNING.weapons.smoke.loseLockS + 0.5,
      );
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[6]!, async (r) => {
    await withRig(ctx, "test-oval", [racer("shooter"), racer("leader")], (rg) => {
      const { d, session } = rg;
      rg.place(0, 30);
      rg.place(1, 110);
      d.advance(0.3);
      let wrecked = false;
      const shot = shoot(rg, 0, 1, 1, (t) => {
        if (!wrecked && t > 1.5) {
          wrecked = true;
          d.setCarDamage(1, "all", 100);
        }
      });
      r.ok("the leader was wrecked in flight", wrecked);
      r.ok("the missile ended", shot.flightS > 0 && liveSky(session) === null);
      r.ok("it did not take a wreck's HP again", d.snapshot().racers[1]!.wrecked || d.snapshot().racers[1]!.health > 0);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[7]!, async (r) => {
    await withRig(ctx, "test-oval", [racer("shooter"), racer("leader")], (rg) => {
      const { d, ev } = rg;
      rg.place(0, 30);
      rg.place(1, 110);
      d.advance(0.3);
      d.giveItemTo(1, "ramplate");
      d.giveItemTo(1, "rearguard");
      const l = d.snapshot().racers[1]!.loadout;
      const frontHp = l.front?.hp ?? 0;
      const rearHp = l.rear?.hp ?? 0;
      r.ok("the leader carries both shields", frontHp > 0 && rearHp > 0, `${frontHp} ${rearHp}`);
      const shot = shoot(rg, 0, 1, 1);
      const first = ev.find((e) => e.target === 1);
      r.equal("nothing was absorbed", first?.absorbed ?? -1, 0);
      r.range(
        "the full direct damage",
        first?.lost ?? 0,
        TUNING.damage.missileDamage - 0.01,
        TUNING.damage.missileDamage + 0.01,
      );
      const l2 = d.snapshot().racers[1]!.loadout;
      r.equal("front shield untouched", l2.front?.hp ?? 0, frontHp);
      r.equal("rear shield untouched", l2.rear?.hp ?? 0, rearHp);
      void shot;
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[8]!, async (r) => {
    await withRig(ctx, "test-oval", [racer("shooter"), racer("leader"), racer("neighbour")], (rg) => {
      const { d, ev } = rg;
      rg.place(0, 30);
      rg.place(1, 110);
      rg.place(2, 110, 5.5); // beside the leader, inside the blast radius
      d.advance(0.3);
      // the neighbour must not lead: put it a hair behind (position 2)
      rg.place(2, 108, 5.5);
      d.advance(0.1);
      const pos = d.snapshot().racers.map((s) => s.position);
      r.equal("the leader leads", pos[1], 1);
      shoot(rg, 0, 1, 2);
      const mine = ev.filter((e) => e.target === 2);
      r.ok("the neighbour took splash damage", mine.length > 0 && mine.reduce((a, e) => a + e.lost, 0) > 0.5);
      r.ok(
        "... credited to the shooter",
        mine.every((e) => e.source === 0 && e.item === "skyhammer"),
      );
      r.ok("... less than the direct hit", mine.reduce((a, e) => a + e.lost, 0) < TUNING.damage.missileDamage);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[9]!, async (r) => {
    await withRig(ctx, "frostline-pass", [racer("shooter"), racer("leader")], (rg) => {
      const { d, track, ev } = rg;
      const tun = track.tunnels[0]!;
      const mid = (tun.from + tun.to) / 2;
      rg.place(0, tun.from - 150);
      rg.place(1, mid, 0, 28);
      d.advance(0.4);
      const shot = shoot(rg, 0, 1, 2, undefined, 12);
      r.ok("launched", shot.launched);
      r.equal(
        "the leader lost no HP",
        ev.filter((e) => e.target === 1).reduce((a, e) => a + e.lost, 0),
        0,
        JSON.stringify(ev.filter((e) => e.target === 1)),
      );
      r.ok("not thrown", shot.peakUp < 0.6, shot.peakUp.toFixed(2));
      r.range("no meaningful speed change (m/s)", Math.abs(shot.vAfter - shot.vBefore), 0, 2.5);
      r.ok("the missile ended", liveSky(rg.session) === null);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[10]!, async (r) => {
    await withRig(ctx, "frostline-pass", [racer("shooter"), racer("leader")], (rg) => {
      const { d, track, ev } = rg;
      const tun = track.tunnels[0]!;
      // inside the tunnel at launch, out of it (open sky) 4 s later
      rg.place(0, tun.to - 400);
      rg.place(1, tun.to - 60, 0, 30);
      d.advance(0.4);
      const shot = shoot(rg, 0, 1, 3, () => d.setRacerInput(1, { throttle: 1 }), 12);
      const lost = ev.filter((e) => e.target === 1).reduce((a, e) => a + e.lost, 0);
      r.ok("launched", shot.launched);
      r.ok(
        "the leader that drove out of the tunnel was hit",
        lost >= TUNING.damage.missileDamage * 0.9,
        lost.toFixed(1),
      );
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[11]!, async (r) => {
    await crossover(ctx, r, "pinewood-ridge");
  });
  await run(SKYHAMMER_SCENARIO_NAMES[12]!, async (r) => {
    await crossover(ctx, r, "skyline-loop");
  });

  await run(SKYHAMMER_SCENARIO_NAMES[13]!, async (r) => {
    await withRig(ctx, "frostline-pass", [racer("shooter"), racer("leader")], (rg) => {
      const { d, track, session } = rg;
      const ice = track.surfaces[0]!;
      const mid = (ice.from + ice.to) / 2;
      rg.place(0, mid - 120);
      rg.place(1, mid, 0, 0);
      d.advance(0.4);
      const p0 = d.snapshot().racers[1]!.pos;
      const shot = shoot(rg, 0, 1, 2, undefined, 20);
      r.ok("launched", shot.launched);
      const holes = session.iceHoles?.list ?? [];
      r.equal("a hole opened", holes.length, 1);
      const h = holes[0];
      r.range("... under the leader's spot (m)", h ? Math.hypot(h.x - p0[0], h.z - p0[2]) : 99, 0, 1);
      r.equal("... credited to the shooter", h?.owner, 0);
      // a car thrown 4 m up and pushed against its travel lands off the hole: the sink itself is covered by the ice: hole scenarios
      r.ok("the leader was thrown", shot.peakUp > 1.5, shot.peakUp.toFixed(2));
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[14]!, async (r) => {
    const once = (): Promise<string> =>
      withRig(ctx, "test-oval", [racer("shooter"), racer("leader")], (rg) => {
        const { d } = rg;
        rg.place(0, 30);
        rg.place(1, 110, 0, 20);
        d.advance(0.3);
        shoot(rg, 0, 1, 3, () => d.setRacerInput(1, { throttle: 0.4 }));
        const s = d.snapshot();
        return JSON.stringify(
          s.racers.map((c) => [c.pos.map((x) => Math.round(x * 1000)), c.health, c.hitCount, c.upY.toFixed(3)]),
        );
      });
    const a = await once();
    const b = await once();
    r.ok("two identical runs end in the identical state", a === b);
  });

  await run(SKYHAMMER_SCENARIO_NAMES[15]!, async (r) => {
    const map = getMap("pinewood-ridge")!;
    const spec = map.ramps![0]!;
    const V = TUNING.ramps.designSpeed;
    const approach = V * 9;
    const runUp = spec.distance + rampExtent(spec)[0];
    for (const cls of ["striker", "wasp"] as const) {
      await withRig(ctx, "pinewood-ridge", [racer("shooter"), racer("leader", cls)], (rg) => {
        const { d, track, ev, session } = rg;
        interface Trial {
          launched: boolean;
          flightS: number;
          airAtImpact: boolean;
          airTicks: number;
          lost: number;
          hit: boolean;
          wrecked: boolean;
          settled: boolean;
          airWindow: [number, number];
          tpUsed: number;
          state?: string;
          settleS: number;
          minUpY: number;
          flipS: number;
        }
        const drive = (): void => {
          const p = d.snapshot().racers[1]!;
          const n = track.nearest(new Vector3(p.pos[0], p.pos[1], p.pos[2]));
          const hErr = Math.atan2(Math.sin(p.heading - n.heading), Math.cos(p.heading - n.heading));
          const steer = Math.max(-1, Math.min(1, -(n.lateral - spec.lateral) * 0.15 - hErr * 1.5));
          d.setRacerInput(
            1,
            p.forwardSpeed < V ? { throttle: Math.min(1, (V - p.forwardSpeed) * 0.8 + 0.2), steer } : { steer },
          );
        };
        const setup = (): void => {
          d.reset({ laps: 3 });
          ev.length = 0;
          for (let i = 0; i < session.cars.length - session.racers.length; i++)
            rg.place(session.racers.length + i, 0, 0, 0);
          rg.place(0, runUp - approach - 60, spec.lateral);
          rg.place(1, runUp - approach, spec.lateral, V);
        };
        // a trial: the leader drives the run-up; the press comes `tp` s after the start (tp < 0: no press, only the air window)
        const trial = (tp: number): Trial => {
          setup();
          const out: Trial = {
            launched: false,
            flightS: 0,
            airAtImpact: false,
            airTicks: 0,
            lost: 0,
            hit: false,
            wrecked: false,
            settled: false,
            airWindow: [NaN, NaN],
            settleS: NaN,
            minUpY: 1,
            flipS: 0,
            tpUsed: tp,
          };
          let t = 0;
          const tick = (): void => {
            drive();
            d.advance(DT);
            t += DT;
            if (d.snapshot().racers[1]!.wheelsGrounded === 0) {
              out.airTicks++;
              if (Number.isNaN(out.airWindow[0])) out.airWindow[0] = t;
              out.airWindow[1] = t;
            }
          };
          if (tp < 0) {
            while (t < approach / V + 3) tick();
            return out;
          }
          while (t < tp) tick();
          let lastAir = false;
          let sinceEnd = -1;
          let shotT = 0;
          let upsideMin = 1;
          const shot = shoot(
            rg,
            0,
            1,
            10,
            () => {
              const c = d.snapshot().racers[1]!;
              shotT += DT;
              if (c.upY < 0.35) out.flipS = shotT; // the last tick on its roof / side, from the press
              if (liveSky(session)) lastAir = c.wheelsGrounded === 0;
              else {
                sinceEnd = sinceEnd < 0 ? 0 : sinceEnd + DT;
                upsideMin = Math.min(upsideMin, c.upY);
                if (Number.isNaN(out.settleS) && c.upY > 0.7 && c.wheelsGrounded >= 3 && !c.wrecked)
                  out.settleS = sinceEnd;
              }
              drive();
            },
            20,
          );
          out.minUpY = upsideMin;
          out.launched = shot.launched;
          out.flightS = shot.flightS;
          out.airAtImpact = lastAir;
          out.lost = ev.filter((e) => e.target === 1).reduce((a, e) => a + e.lost, 0);
          out.hit = ev.some((e) => e.target === 1 && e.item === "skyhammer" && e.source === 0);
          out.wrecked = shot.wrecked;
          const s = d.snapshot().racers[1]!;
          out.settled = out.settleS <= 6 && s.upY > 0.7 && !s.wrecked && s.forwardSpeed > 5;
          out.state = JSON.stringify([s.upY, s.wheelsGrounded, s.wrecked, s.forwardSpeed, s.health, s.pos]);
          return out;
        };
        const probe = trial(-1);
        r.ok(
          `${cls}: the leader leaves the kicker`,
          probe.airTicks > 0,
          probe.airWindow.map((x) => x.toFixed(2)).join(".."),
        );
        const mid = (probe.airWindow[0] + probe.airWindow[1]) / 2;
        // fixed point: press (mid - flight time) s into the run until the impact lands in the air window
        let best: Trial | null = null;
        let flight = 4.5;
        for (let i = 0; i < 6 && !best?.airAtImpact; i++) {
          const tr = trial(Math.max(0, Math.round((mid - flight) / DT) * DT));
          if (!best || tr.airAtImpact) best = tr;
          if (tr.flightS > 0) flight = tr.flightS;
        }
        // not converged: scan the press time around the estimate (deterministic, 0.1 s steps)
        for (let k = 1; k <= 12 && !best?.airAtImpact; k++) {
          for (const sgn of [1, -1]) {
            const tr = trial(Math.max(0, Math.round((mid - flight + sgn * k * 0.1) / DT) * DT));
            if (tr.airAtImpact) best = tr;
          }
        }
        const b = best!;
        r.ok(`${cls}: launched`, b.launched);
        r.ok(
          `${cls}: the dive arrives while the leader is airborne (press at ${b.tpUsed.toFixed(2)} s, flight ${b.flightS.toFixed(2)} s, air ${probe.airWindow[0].toFixed(2)}..${probe.airWindow[1].toFixed(2)} s)`,
          b.airAtImpact,
        );
        r.ok(`${cls}: the missile detonated (not timed out)`, b.flightS > 0 && b.flightS < 8, b.flightS.toFixed(2));
        r.ok(`${cls}: the hit is credited to the shooter`, b.hit);
        r.ok(
          `${cls}: HP lost covers the direct hit (Seeker HP x armor)`,
          b.lost >= TUNING.damage.missileDamage * 0.9,
          b.lost.toFixed(1),
          `>= ${(TUNING.damage.missileDamage * 0.9).toFixed(1)}`,
        );
        if (cls === "striker") r.ok("striker: not wrecked from full HP", !b.wrecked);
        r.ok(
          `${cls}: upright, on its wheels and racing 5 s after`,
          b.settled,
          `settle ${b.settleS.toFixed(2)} s, min upY ${b.minUpY.toFixed(2)} ${b.state}`,
        );
        // impacts 0.4 s and 0.75 s earlier. The 0.75 s one lands with the wheels still on the ramp and leaves the car on its roof
        // sliding backward at ~18 m/s: the roof scrub (TUNING.car.flipScrubDecel) must stop it and the 1.2 s recovery turn it back.
        for (const dt of [0.4, 0.75]) {
          const e = trial(Math.max(0, Math.round((b.tpUsed - dt) / DT) * DT));
          r.ok(
            `${cls}: impact ${dt} s earlier (air ${e.airAtImpact}): settles, HP ${e.lost.toFixed(1)}, min upY ${e.minUpY.toFixed(2)}`,
            e.hit && (dt > 0.5 || e.airAtImpact) && e.settleS <= 6 && e.flipS < e.flightS + 6,
            `settle ${e.settleS.toFixed(2)} s, last flipped ${e.flipS.toFixed(2)} s after the press (flight ${e.flightS.toFixed(2)}) ${e.state}`,
          );
        }
        r.equal(`${cls}: no missile left`, session.liveWeapons.length, 0);
      });
    }
  });

  await run(SKYHAMMER_SCENARIO_NAMES[16]!, async (r) => {
    await withRig(ctx, "frostline-pass", [racer("shooter"), racer("leader")], (rg) => {
      const { d, track, ev, session } = rg;
      const tun = track.tunnels[0]!;
      rg.place(0, tun.from - 250);
      rg.place(1, tun.from - 70, 0, 30);
      d.advance(0.4);
      const lead = session.cars[1]!;
      r.ok("at launch the leader is in the open", !carCovered(session, lead));
      const y0 = d.snapshot().racers[1]!.pos[1];
      let coveredAtImpact = false;
      let hOver = 0;
      const shot = shoot(rg, 0, 1, 2, () => {
        followRoad(rg, 1, 30);
        if (liveSky(session)) {
          coveredAtImpact = carCovered(session, lead);
          hOver = Math.max(hOver, Math.abs(d.snapshot().racers[1]!.pos[1] - y0));
        }
      });
      r.ok("launched", shot.launched);
      r.ok("the cover state is true for the leader at impact", coveredAtImpact);
      const lost = ev.filter((e) => e.target === 1).reduce((a, e) => a + e.lost, 0);
      r.equal("the leader lost no HP", lost, 0, JSON.stringify(ev.filter((e) => e.target === 1)));
      r.range("no meaningful speed change (m/s)", Math.abs(shot.vAfter - shot.vBefore), 0, 2.5);
      r.ok("no height change (not thrown)", shot.peakUp < 0.6, shot.peakUp.toFixed(2));
      r.range("the missile ended in a plausible time (s)", shot.flightS, 2, 9);
      r.equal("no projectile left", session.liveWeapons.length, 0);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[17]!, async (r) => {
    await withRig(ctx, "frostline-pass", [racer("shooter"), racer("leader")], (rg) => {
      const { d, track, ev, session } = rg;
      const tun = track.tunnels[0]!;
      rg.place(0, tun.from - 250);
      rg.place(1, tun.to - 50, 0, 30);
      d.advance(0.4);
      const lead = session.cars[1]!;
      r.ok("the shooter is in the open", !carCovered(session, session.cars[0]!));
      r.ok("at launch the leader is in the tunnel", carCovered(session, lead));
      let coveredAtImpact = true;
      const shot = shoot(rg, 0, 1, 3, () => {
        followRoad(rg, 1, 30);
        if (liveSky(session)) coveredAtImpact = carCovered(session, lead);
      });
      r.ok("launched", shot.launched);
      r.ok("the leader is in the open at impact", !coveredAtImpact);
      const lost = ev.filter((e) => e.target === 1).reduce((a, e) => a + e.lost, 0);
      r.ok("it was hit for the Seeker's HP", lost >= TUNING.damage.missileDamage * 0.9, lost.toFixed(1));
      r.ok(
        "credited to the shooter",
        ev.some((e) => e.target === 1 && e.source === 0 && e.item === "skyhammer"),
      );
      r.ok("not wrecked", !shot.wrecked);
      r.equal("no projectile left", session.liveWeapons.length, 0);
    });
  });

  await run(SKYHAMMER_SCENARIO_NAMES[18]!, async (r) => {
    // Real behaviour (weapons/blast.ts): the DIRECT hit is `fromAbove` (no sector shield intercepts it) but the SPLASH on a
    // neighbour is an ordinary rocket hit through Car.applyHit: a Rear guard takes it when the blast comes from its sector.
    const M = TUNING.weapons.skyhammer;
    const once = (guard: boolean, back: boolean) =>
      withRig(ctx, "test-oval", [racer("shooter"), racer("leader"), racer("neighbour")], (rg) => {
        const { d, ev, session } = rg;
        rg.place(0, 30);
        rg.place(1, 110);
        // 5 m behind the leader and 3 m to the side; `back`: facing backwards, so the blast comes from behind it (the guard's sector)
        rg.place(2, 105, 3, 0, back);
        d.advance(0.3);
        if (guard) d.giveItemTo(2, "rearguard");
        const rearHp0 = d.snapshot().racers[2]!.loadout.rear?.hp ?? 0;
        const nb = session.cars[2]!;
        const lead = session.cars[1]!;
        let dist = 0;
        shoot(rg, 0, 1, 1, () => {
          if (liveSky(session)) dist = Vector3.Distance(nb.position, lead.position);
        });
        const mine = ev.filter((e) => e.target === 2);
        return {
          lost: mine.reduce((a, e) => a + e.lost, 0),
          absorbed: mine.reduce((a, e) => a + e.absorbed, 0),
          rearHp0,
          rearHp1: d.snapshot().racers[2]!.loadout.rear?.hp ?? 0,
          dist,
          armor: d.snapshot().racers[2]!.maxHealth / MAXHP,
          credited: mine.length > 0 && mine.every((e) => e.source === 0 && e.item === "skyhammer"),
        };
      });
    const open = await once(false, true);
    const behind = await once(true, true);
    const side = await once(true, false);
    const expect = splashHpAt(TUNING.damage.missileDamage, M.splashHp, open.dist, M.blastRadius) * open.armor;
    r.range("the neighbour is inside the blast radius (m)", open.dist, 0.5, M.blastRadius - 1);
    r.range(
      "no guard: splash = missileDamage x splashHp x (1 - d / radius) x armor (HP)",
      open.lost,
      expect * 0.9,
      expect * 1.1,
    );
    r.ok("... credited to the shooter / Skyhammer", open.credited);
    r.ok("... less than the direct hit", open.lost < TUNING.damage.missileDamage);
    r.ok("a Rear guard is mounted", behind.rearHp0 > 0, String(behind.rearHp0));
    r.range(
      "blast from behind a guarded neighbour: the guard takes the whole splash (HP absorbed)",
      behind.absorbed,
      open.lost - 0.01,
      open.lost + 0.01,
    );
    r.equal("... the neighbour loses no HP", behind.lost, 0);
    r.range(
      "... and the guard's HP falls by what it absorbed",
      behind.rearHp0 - behind.rearHp1,
      behind.absorbed - 0.01,
      behind.absorbed + 0.01,
    );
    r.ok(
      "blast from the side of a guarded neighbour: outside the rear sector, nothing absorbed",
      side.absorbed === 0 && side.lost > 0,
      `${side.absorbed.toFixed(2)} / ${side.lost.toFixed(2)}`,
    );
  });

  return results;
}

/**
 * Map crossovers (a road that passes over another): finds the waypoint pair that lies on top of each other with the biggest height
 * difference, then fires at a leader on the lower road (safe: the deck is cover) and at one on the deck (hit).
 */
async function crossover(ctx: Ctx, r: Rec, mapId: string): Promise<void> {
  const map = getMap(mapId)!;
  const probe = await withRig(ctx, mapId, [racer("a"), racer("b")], (rg) => {
    const wp = rg.track.waypoints;
    const L = rg.track.length;
    let best: { lo: number; hi: number; dy: number } | null = null;
    for (let i = 0; i < wp.length; i++) {
      for (let j = i + 1; j < wp.length; j++) {
        const a = wp[i]!;
        const b = wp[j]!;
        const dxz = Math.hypot(a.x - b.x, a.z - b.z);
        const dy = Math.abs(a.y - b.y);
        const along = Math.abs(i - j) * (L / wp.length);
        if (dxz < 3 && dy > 4 && along > 120 && (!best || dy > best.dy)) {
          best = a.y < b.y ? { lo: i, hi: j, dy } : { lo: j, hi: i, dy };
        }
      }
    }
    if (!best) return null;
    const step = L / wp.length;
    return { lo: best.lo * step, hi: best.hi * step, dy: best.dy, L };
  });
  void map;
  r.ok(`${mapId}: a crossover exists`, probe !== null);
  if (!probe) return;
  const L = probe.L;
  // the leader is the car on the crossover; the shooter 150 m behind it, in the open
  for (const level of ["lo", "hi"] as const) {
    const arc = level === "lo" ? probe.lo : probe.hi;
    await withRig(ctx, mapId, [racer("shooter"), racer("leader")], (rg) => {
      const { d, ev } = rg;
      let back = 150;
      // a shooter that would stand under cover itself is moved further back until the press is allowed
      for (; back <= 400; back += 50) {
        rg.place(0, arc - back);
        rg.place(1, arc, 0, 0);
        d.advance(0.3);
        const spot = d.snapshot().racers[0]!.pos;
        if (!coveredAt(rg.session, spot[0], spot[1], spot[2])) break;
      }
      const first = d.snapshot().racers;
      r.equal(`${mapId} ${level}: the car on the crossover leads`, first[1]!.position, 1);
      const shot = shoot(rg, 0, 1, 2);
      r.ok(`${mapId} ${level}: launched`, shot.launched);
      const lost = ev.filter((e) => e.target === 1).reduce((a, e) => a + e.lost, 0);
      if (level === "lo") {
        r.equal(`${mapId} lower road under the deck: no HP lost`, lost, 0);
        r.ok(`${mapId} lower road: not thrown`, shot.peakUp < 0.6, shot.peakUp.toFixed(2));
      } else {
        r.ok(`${mapId} deck: hit for the Seeker's HP`, lost >= TUNING.damage.missileDamage * 0.95, lost.toFixed(1));
        r.ok(`${mapId} deck: thrown`, shot.peakUp > 1.5, shot.peakUp.toFixed(2));
      }
      void L;
    });
  }
  // a car on the deck is in the blast of a missile that lands on the lower road? (the deck is above: the blast is at ground level
  // below it, the deck car is not in line of sight)
}

export type { ItemId };
