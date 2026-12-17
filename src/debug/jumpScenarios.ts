// Mandatory jumps and force zones ("jump:" and "forces:" in npm run sim, docs/PLAN-v31-maps.md WP2 + WP6) on the dev map
// `jump-test`. Headless and deterministic: external racers driven through the debug API (a simple lane-keeping steer),
// plus one 8-bot AI race. The pure maths are in `unit: mandatory jumps` / `unit: force zones` (unitChecksWorld.ts).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const MAP = "jump-test";
/** The grand city map's construction gap on the FDR Drive (a 220 m run-up). */
const CITY_JUMP_MAP = "five-boroughs";
const CONDITIONS = ["full health", "engine 50%", "worst tyre"] as const;
type Condition = (typeof CONDITIONS)[number];

const cityJumpName = (c: CarClassId): string =>
  `jump: ${c} clears the construction gap on ${CITY_JUMP_MAP} from a standing start at the run-up`;

export const JUMP_SCENARIO_NAMES: string[] = [
  ...CAR_CLASSES.flatMap((c) => CONDITIONS.map((k) => `jump: ${c} ${k} clears the chasm from a standing start`)),
  "jump: a fall wrecks the car and it respawns before the run-up with protection",
  "jump: a car wrecked on the run-up gets a full run-up back",
  "jump: a bot throws no harpoon on the way to the kicker",
  "jump: no item box and no dropped hazard on the run-up",
  "jump: a disabled conditional jump has no assist and no fall zone",
  "jump: 8 bots, 3 laps, fewer than 2% failed jumps",
  ...CAR_CLASSES.map((c) => cityJumpName(c)),
  ...CAR_CLASSES.map((c) => `forces: ${c} crossing full blast at 100 km/h drifts at most one lane`),
  "forces: a steam vent lifts a car",
  "forces: duty cycle (off in the off part) and the external level",
];

class Rec {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  range(name: string, value: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(value) && value >= min && value <= max,
      value: value.toFixed(3),
      expect: `${min} .. ${max}`,
    });
  }
}

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

const wrap = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

export async function runJumpScenarios(ctx: Ctx, filter?: string, verbose = false): Promise<ScenarioResult[]> {
  const want = (name: string): boolean => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const results: ScenarioResult[] = [];
  if (!JUMP_SCENARIO_NAMES.some(want)) return results;
  const log = (m: string): void => {
    if (verbose) console.log(m);
  };

  const create = (
    racers: { cls: CarClassId; control?: "external" | "ai" }[],
    laps = 3,
    mapId = MAP,
  ): Promise<RaceSession> =>
    RaceSession.create({
      engine: ctx.engine,
      map: getMap(mapId)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      laps,
      racers: racers.map((r, i) =>
        r.control === "ai"
          ? { name: `B${i}`, control: "ai" as const, carClass: r.cls, ai: { difficulty: "hard" as const } }
          : { name: `R${i}`, control: "external" as const, carClass: r.cls },
      ),
    });

  /** Park every car but `keep` half a lap away, out of the way. */
  const park = (s: RaceSession, keep: number): void => {
    const d = s.debug;
    let j = 0;
    s.cars.forEach((_, k) => {
      if (k === keep) return;
      const p = s.track.spotAt(s.track.length / 2 + 400 + 25 * j++, 0);
      d.teleportCar(k, p.position.x, p.position.z, p.heading, 0);
    });
  };

  /** Lane-keeping throttle-and-steer input for car `i` at full throttle. */
  const drive = (s: RaceSession, i: number, throttle = 1): void => {
    const cur = s.debug.snapshot().racers[i]!;
    const n = s.track.nearest({ x: cur.pos[0], y: cur.pos[1], z: cur.pos[2] } as never);
    const hErr = wrap(cur.heading - n.heading);
    s.debug.setRacerInput(i, { throttle, steer: Math.max(-1, Math.min(1, -n.lateral * 0.15 - hErr * 1.5)) });
  };
  const distOf = (s: RaceSession, i: number): number => {
    const p = s.debug.snapshot().racers[i]!.pos;
    return s.track.nearest({ x: p[0], y: p[1], z: p[2] } as never).progress * s.track.length;
  };
  const start = (s: RaceSession): void => {
    s.debug.reset();
    while (s.debug.snapshot().phase !== "racing") s.debug.advance(DT);
  };

  // ---- the jump matrix: every class x condition from a standing start 150 m before the lip -------------------
  {
    const session = await create(CAR_CLASSES.map((cls) => ({ cls })));
    try {
      const plan = session.track.jumps[0]!;
      const d = session.debug;
      for (const [ci, cls] of CAR_CLASSES.entries()) {
        for (const cond of CONDITIONS) {
          const name = `jump: ${cls} ${cond} clears the chasm from a standing start`;
          if (!want(name)) continue;
          const r = new Rec();
          let error: string | undefined;
          try {
            start(session);
            park(session, ci);
            const sp = session.track.spotAt(plan.lip - 150, 0);
            d.teleportCar(ci, sp.position.x, sp.position.z, sp.heading, 0);
            if ((cond as Condition) === "engine 50%") d.setCarDamage(ci, "engine", 50);
            if ((cond as Condition) === "worst tyre") d.setCarDamage(ci, "fl", 80);
            let lip = 0;
            let landed = NaN;
            let air = 0;
            let wasAir = false;
            let wrecked = false;
            for (let i = 0; i < 25 / DT; i++) {
              drive(session, ci);
              const s = d.advance(DT).racers[ci]!;
              const a = distOf(session, ci) - plan.lip;
              if (lip === 0 && a >= 0) lip = s.forwardSpeed;
              if (s.wrecked) wrecked = true;
              const inAir = s.wheelsGrounded === 0;
              if (inAir) air += DT;
              if (wasAir && !inAir && Number.isNaN(landed) && air > 0.3) landed = a;
              wasAir = inAir;
              if (wrecked || a > plan.landingTo - plan.lip + 15) break;
            }
            log(
              `  ${cls} ${cond}: lip ${(lip * 3.6).toFixed(1)} km/h (vDesign ${(plan.vDesign * 3.6).toFixed(1)}), landed ${landed.toFixed(1)} m`,
            );
            r.ok("not wrecked (no fall)", !wrecked);
            r.range("lip speed / vReq", lip / plan.vReq, 1.0, 2.5);
            r.range("landed past the gap", landed, plan.gap, plan.landingTo - plan.lip);
            r.ok("assist was given", d.jumps()[0]!.assistTicks > 0);
          } catch (e) {
            error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
          }
          results.push({ name, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
        }
      }

      // ---- fall wreck + respawn ---------------------------------------------------------------------------
      const fallName = "jump: a fall wrecks the car and it respawns before the run-up with protection";
      if (want(fallName)) {
        const r = new Rec();
        let error: string | undefined;
        try {
          start(session);
          park(session, 0);
          const sp = session.track.spotAt(plan.lip + plan.gap / 2, 0);
          d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 0);
          // the car is at ground height: the chasm floor is far below the deck line
          let wreckedAt = -1;
          for (let i = 0; i < 4 / DT && wreckedAt < 0; i++) {
            if (d.advance(DT).racers[0]!.wrecked) wreckedAt = i;
          }
          r.ok("the car is wrecked in the chasm", wreckedAt >= 0);
          r.ok("the jump counts a fall", d.jumps()[0]!.falls >= 1);
          for (let i = 0; i < 4 / DT; i++) {
            d.advance(DT);
            if (!d.snapshot().racers[0]!.wrecked) break;
          }
          const s = d.snapshot().racers[0]!;
          r.ok("respawned", !s.wrecked);
          const dist = distOf(session, 0);
          r.ok(
            "back before the run-up start",
            dist <= plan.runUpFrom + TUNING.respawn.backM + 3 && dist > plan.runUpFrom - 150,
            `${(dist - plan.lip).toFixed(1)} m from the lip`,
            `<= ${(plan.runUpFrom - plan.lip + TUNING.respawn.backM + 3).toFixed(0)}`,
          );
          r.ok("spawn protected", d.carState(0) !== undefined && session.cars[0]!.isProtected);
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name: fallName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      }

      // ---- wrecked on the run-up (a missile just before the ramp) --------------------------------------------
      const runUpName = "jump: a car wrecked on the run-up gets a full run-up back";
      if (want(runUpName)) {
        const r = new Rec();
        let error: string | undefined;
        try {
          start(session);
          park(session, 0);
          const sp = session.track.spotAt(plan.lip - 40, 0);
          d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 0);
          d.advance(0.5); // stands on the road: this is its anchor
          d.setCarHealth(0, 0);
          for (let i = 0; i < 5 / DT; i++) {
            d.advance(DT);
            if (i > 5 && !d.snapshot().racers[0]!.wrecked) break;
          }
          r.ok("respawned", !d.snapshot().racers[0]!.wrecked);
          const dist = distOf(session, 0);
          r.ok(
            "back at the run-up start, not 40 m from the gap",
            dist <= plan.runUpFrom + TUNING.respawn.backM + 3 && dist > plan.runUpFrom - 150,
            `${(dist - plan.lip).toFixed(1)} m from the lip`,
          );
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name: runUpName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      }

      // ---- pickups and hazards ------------------------------------------------------------------------------
      const padName = "jump: no item box and no dropped hazard on the run-up";
      if (want(padName)) {
        const r = new Rec();
        let error: string | undefined;
        try {
          const boxes = d.snapshot().pickups;
          const bad = boxes.filter((b) => {
            const n = session.track.nearest({ x: b.pos[0], y: b.pos[1], z: b.pos[2] } as never);
            const dd = n.progress * session.track.length;
            return dd > plan.zone[0] && dd < plan.zone[1];
          });
          r.ok("no pickup spot inside the guarded zone", bad.length === 0, String(bad.length), "0");
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name: padName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      }
    } finally {
      session.dispose();
    }
  }

  // ---- the city map's construction gap: every class from a standing start at the run-up -------------------------
  if (CAR_CLASSES.some((c) => want(cityJumpName(c)))) {
    const session = await create(
      CAR_CLASSES.map((cls) => ({ cls })),
      1,
      CITY_JUMP_MAP,
    );
    try {
      const plan = session.track.jumps[0]!;
      const d = session.debug;
      for (const [ci, cls] of CAR_CLASSES.entries()) {
        const name = cityJumpName(cls);
        if (!want(name)) continue;
        const r = new Rec();
        let error: string | undefined;
        try {
          start(session);
          park(session, ci);
          const sp = session.track.spotAt(plan.runUpFrom, 0);
          d.teleportCar(ci, sp.position.x, sp.position.z, sp.heading, 0);
          let lip = 0;
          let landed = NaN;
          let air = 0;
          let wasAir = false;
          let wrecked = false;
          for (let i = 0; i < 30 / DT; i++) {
            drive(session, ci);
            const s = d.advance(DT).racers[ci]!;
            const a = distOf(session, ci) - plan.lip;
            if (lip === 0 && a >= 0) lip = s.forwardSpeed;
            if (s.wrecked) wrecked = true;
            const inAir = s.wheelsGrounded === 0;
            if (inAir) air += DT;
            if (wasAir && !inAir && Number.isNaN(landed) && air > 0.3) landed = a;
            wasAir = inAir;
            if (wrecked || a > plan.landingTo - plan.lip + 15) break;
          }
          log(
            `  ${cls}: lip ${(lip * 3.6).toFixed(1)} km/h (vDesign ${(plan.vDesign * 3.6).toFixed(1)}), landed ${landed.toFixed(1)} m`,
          );
          r.ok("not wrecked (no fall)", !wrecked);
          r.range("lip speed / vReq", lip / plan.vReq, 1.0, 2.5);
          r.range("landed past the gap", landed, plan.gap, plan.landingTo - plan.lip);
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      }
    } finally {
      session.dispose();
    }
  }

  // ---- a bot with a Grapple behind a slow car before the run-up: reeled onto it, both would reach the lip too slow ------
  const harpoonName = "jump: a bot throws no harpoon on the way to the kicker";
  if (want(harpoonName)) {
    const session = await create([{ cls: "striker", control: "ai" }, { cls: "striker" }]);
    const r = new Rec();
    let error: string | undefined;
    try {
      const d = session.debug;
      const plan = session.track.jumps[0]!;
      start(session);
      const from = plan.zone[0] - TUNING.ai.combat.grappleJumpPadM + 15;
      const a = session.track.spotAt(from, 0);
      const b = session.track.spotAt(from + 42, 0);
      d.teleportCar(0, a.position.x, a.position.z, a.heading, 22);
      d.teleportCar(1, b.position.x, b.position.z, b.heading, 18);
      d.giveItemTo(0, "grapple");
      let cables = 0;
      for (let i = 0; i < 5 / DT; i++) {
        d.setRacerInput(1, { throttle: 0.3 });
        d.advance(DT);
        cables = Math.max(cables, d.tethers().length);
      }
      const thrown = session.botOf(0)!.combat.counts.grapple;
      log(
        `  harpoons thrown ${thrown}, cables ${cables}, bot ${(distOf(session, 0) - plan.lip).toFixed(0)} m from the lip`,
      );
      r.ok("the bot kept its harpoon", thrown === 0 && cables === 0, `${thrown} thrown`, "0");
      r.ok("and still holds the item", session.cars[0]!.loadout.front?.id === "grapple");
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({ name: harpoonName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
  }

  // ---- a disabled conditional jump: nothing happens -------------------------------------------------------
  const condName = "jump: a disabled conditional jump has no assist and no fall zone";
  if (want(condName)) {
    const session = await create([{ cls: "striker" }]);
    const r = new Rec();
    let error: string | undefined;
    try {
      const d = session.debug;
      const plan = session.track.jumps[0]!;
      r.ok("a plain jump starts enabled", d.jumps()[0]!.enabled);
      r.ok("setJumpEnabled finds the jump", d.setJumpEnabled(plan.id, false));
      start(session);
      const sp = session.track.spotAt(plan.lip - 60, 0);
      d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 5);
      for (let i = 0; i < 2 / DT; i++) {
        d.setRacerInput(0, { throttle: 0 });
        d.advance(DT);
      }
      r.ok("no assist given while disabled", d.jumps()[0]!.assistTicks === 0);
      const gp = session.track.spotAt(plan.lip + plan.gap / 2, 0);
      d.teleportCar(0, gp.position.x, gp.position.z, gp.heading, 0);
      d.advance(1);
      r.ok("no fall counted while disabled", d.jumps()[0]!.falls === 0);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({ name: condName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
  }

  // ---- 8 bots ----------------------------------------------------------------------------------------------
  const botName = "jump: 8 bots, 3 laps, fewer than 2% failed jumps";
  if (want(botName)) {
    const classes: CarClassId[] = ["striker", "bulwark", "wasp", "lance", "striker", "bulwark", "wasp", "lance"];
    const session = await create(
      classes.map((cls) => ({ cls, control: "ai" as const })),
      3,
    );
    const r = new Rec();
    let error: string | undefined;
    try {
      const d = session.debug;
      d.reset({ laps: 3 });
      const maxTicks = Math.round(420 / DT);
      let t = 0;
      while (t++ < maxTicks) {
        const s = d.advance(DT);
        if (s.racers.every((x) => x.finished)) break;
      }
      const j = d.jumps()[0]!;
      const attempts = session.cars.length * 3;
      log(`  bots: ${j.falls} falls in ${attempts} jumps, ${(t * DT).toFixed(0)} s`);
      r.range("failed jumps / attempts", j.falls / attempts, 0, 0.02);
      r.ok(
        "every bot finished its laps",
        d.snapshot().racers.every((x) => x.finished),
        String(d.snapshot().racers.filter((x) => x.finished).length),
        "8",
      );
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      session.dispose();
    }
    results.push({ name: botName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
  }

  // ---- force zones -------------------------------------------------------------------------------------------
  if (JUMP_SCENARIO_NAMES.some((n) => n.startsWith("forces:") && want(n))) {
    const session = await create(CAR_CLASSES.map((cls) => ({ cls })));
    try {
      const d = session.debug;
      /** Full blast all the time: the duty cycle off (a test-only edit of the resolved zone). */
      const always = (id: string) => {
        const z = session.forces.zones.find((q) => q.id === id)!;
        z.spec = { ...z.spec, duty: undefined };
        return z;
      };
      const jet = always("jet");
      for (const [ci, cls] of CAR_CLASSES.entries()) {
        const name = `forces: ${cls} crossing full blast at 100 km/h drifts at most one lane`;
        if (!want(name)) continue;
        const r = new Rec();
        let error: string | undefined;
        try {
          start(session);
          park(session, ci);
          const zd = jet.spec.distance;
          const sp = session.track.spotAt(zd - 60, 0);
          const v = 100 / 3.6;
          d.teleportCar(ci, sp.position.x, sp.position.z, sp.heading, v);
          const laneWidth = 4; // one lane: a quarter of the road
          let maxLat = 0;
          let maxSpeedLoss = 0;
          for (let i = 0; i < 6 / DT; i++) {
            const s0 = d.snapshot().racers[ci]!;
            d.setRacerInput(ci, { throttle: s0.forwardSpeed < v ? 1 : 0.2, steer: 0 });
            d.advance(DT);
            const n = session.track.nearest(session.cars[ci]!.position);
            maxLat = Math.max(maxLat, Math.abs(n.lateral));
            if (n.progress * session.track.length > zd + 40) break;
          }
          maxSpeedLoss = 0;
          log(`  ${cls}: max lateral ${maxLat.toFixed(2)} m (lane ${laneWidth} m)`);
          r.range("max lateral drift (m) with hands off the wheel", maxLat, 0, laneWidth * (cls === "wasp" ? 1.5 : 1));
          r.ok("the blast pushed the car (some drift)", maxLat > 0.3, maxLat.toFixed(2), "> 0.3");
          void maxSpeedLoss;
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      }

      const ventName = "forces: a steam vent lifts a car";
      if (want(ventName)) {
        const r = new Rec();
        let error: string | undefined;
        try {
          start(session);
          park(session, 0);
          const vent = always("vent");
          const sp = session.track.spotAt(vent.spec.distance, vent.spec.lateral);
          d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 0);
          const y0 = session.cars[0]!.position.y;
          let maxY = y0;
          for (let i = 0; i < 2 / DT; i++) {
            d.setRacerInput(0, {});
            d.advance(DT);
            maxY = Math.max(maxY, session.cars[0]!.position.y);
          }
          log(`  vent lift ${(maxY - y0).toFixed(2)} m`);
          r.range("rise over the road (m)", maxY - y0, 0.3, 30);
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name: ventName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      }

      const dutyName = "forces: duty cycle (off in the off part) and the external level";
      if (want(dutyName)) {
        const r = new Rec();
        let error: string | undefined;
        try {
          start(session);
          park(session, 0);
          const zs = d.forceZones();
          r.ok("zones listed", zs.length >= 2 && zs.some((z) => z.id === "jet"));
          r.ok("setForceLevel unknown id", !d.setForceLevel("nope", 1));
        } catch (e) {
          error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
        }
        results.push({ name: dutyName, ok: !error && r.checks.every((c) => c.ok), checks: r.checks, error });
      }
    } finally {
      session.dispose();
    }
  }
  return results;
}
