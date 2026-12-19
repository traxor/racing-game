// Unit suite: car perks (docs/PLAN-v37-cars-and-customization.md): the resolved perk numbers of every class, what a pickup
// mounts and tops up to for the owner (and for a class without the perk), and the drift exit state machine of the Torque push.
import { TUNING } from "../config/tuning";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { newDriftPhaseState, stepDriftPhase } from "../vehicle/driftModel";
import type { DriftStepInput } from "../vehicle/driftModel";
import { addItem, canAccept, emptyLoadout, itemMetaFor, mountItem } from "../weapons/loadout";
import type { ItemId } from "../types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const perkOf = (c: CarClassId) => resolveCarSpec(c).perk;

function resolved(r: UnitRecorder): void {
  r.eq("striker perk", perkOf("striker"), { chargeScale: { boost: 1.2 } });
  r.eq("bulwark perk", perkOf("bulwark"), { shieldHp: { rearguard: 80 } });
  r.eq("wasp perk", perkOf("wasp"), { extraCharges: { flares: 1, smoke: TUNING.weapons.smoke.burstFuel } });
  r.eq("lance perk", perkOf("lance"), { protectS: 3 });
  r.eq("hauler perk", perkOf("hauler"), { extraCharges: { oil: 1, spikes: 1, mine: 1, barrier: 1 } });
  r.eq("torque perk", perkOf("torque").driftExitPush?.minHoldS, 0.6);
  r.eq("interceptor perk", perkOf("interceptor"), { takedownHp: 25 });
  r.eq("courier perk", perkOf("courier"), { chargeScale: { gatling: 1.3 }, hornetCount: 7 });
  r.ok(
    "every class has a frozen perk object",
    CAR_CLASSES.every((c) => Object.isFrozen(perkOf(c))),
  );
  r.ok(
    "an assisted spec keeps the perk",
    resolveCarSpec("courier", { topSpeed: 1.05, engine: 1.06, grip: 1.03 }).perk.hornetCount === 7,
  );
}

function charges(r: UnitRecorder): void {
  const mounted = (c: CarClassId, id: ItemId): { charges: number; hp: number } => mountItem(id, perkOf(c));
  r.eq("courier gatling rounds", mounted("courier", "gatling").charges, 104);
  r.eq("striker gatling rounds", mounted("striker", "gatling").charges, 80);
  r.eq("courier gatling cap", itemMetaFor("gatling", perkOf("courier")).maxCharges, 156);
  r.eq("striker gatling cap", itemMetaFor("gatling", perkOf("striker")).maxCharges, 120);
  r.eq("striker boost fuel", mounted("striker", "boost").charges, 36);
  r.eq("striker boost cap", itemMetaFor("boost", perkOf("striker")).maxCharges, 54);
  r.eq("lance boost fuel", mounted("lance", "boost").charges, 30);
  r.eq("bulwark rear guard hp", mounted("bulwark", "rearguard").hp, 80);
  r.eq("bulwark ram plate hp", mounted("bulwark", "ramplate").hp, 60);
  r.eq("striker rear guard hp", mounted("striker", "rearguard").hp, 60);
  r.eq("wasp flares", [mounted("wasp", "flares").charges, itemMetaFor("flares", perkOf("wasp")).maxCharges], [3, 3]);
  r.eq("wasp smoke", [mounted("wasp", "smoke").charges, itemMetaFor("smoke", perkOf("wasp")).maxCharges], [45, 60]);
  r.eq("striker flares", mounted("striker", "flares").charges, 2);
  for (const id of ["oil", "spikes", "mine", "barrier"] as const) {
    r.eq(`hauler ${id}`, [mounted("hauler", id).charges, itemMetaFor(id, perkOf("hauler")).maxCharges], [2, 2]);
    r.eq(`torque ${id}`, mounted("torque", id).charges, 1);
  }
  // a top-up respects the perk's cap, and a class without the perk is full at the base cap
  const l = emptyLoadout();
  addItem(l, "gatling", perkOf("courier"));
  r.ok("courier gatling takes a top-up from 104", canAccept(l, "gatling", perkOf("courier")));
  addItem(l, "gatling", perkOf("courier"));
  r.eq("courier gatling topped up to the cap, not past it", l.roof!.charges, 156);
  r.ok("... and then refuses", !canAccept(l, "gatling", perkOf("courier")));
  const s = emptyLoadout();
  addItem(s, "gatling", perkOf("striker"));
  addItem(s, "gatling", perkOf("striker"));
  r.eq("striker gatling cap 120", s.roof!.charges, 120);
  const h = emptyLoadout();
  addItem(h, "mine", perkOf("hauler"));
  r.ok("hauler mine at 2 refuses a third", !canAccept(h, "mine", perkOf("hauler")) || h.rear!.charges === 1);
  addItem(h, "mine", perkOf("hauler"));
  r.eq("hauler mine capped at 2", h.rear!.charges, 2);
  // a charged shield is refreshed to the perk's hit points
  const b = emptyLoadout();
  addItem(b, "rearguard", perkOf("bulwark"));
  b.rear!.hp = 10;
  r.ok("a bulwark guard below 80 HP takes a refresh", canAccept(b, "rearguard", perkOf("bulwark")));
  addItem(b, "rearguard", perkOf("bulwark"));
  r.eq("refreshed to 80", b.rear!.hp, 80);
}

const STEP: DriftStepInput = {
  drift: true,
  steer: 1,
  throttle: 1,
  brake: 0,
  speedKmh: 120,
  grounded: 4,
  beta: 0.5,
  targetBeta: 0.8,
  yawErr: 0,
  dt: 1 / 60,
};

function driftExit(r: UnitRecorder): void {
  const spec = { ...resolveCarSpec("torque") };
  const plain = { ...resolveCarSpec("striker") };
  const run = (
    s: typeof spec,
    holdS: number,
    opts: { spinAt?: number; swapAt?: number; releaseAfterSwapS?: number } = {},
  ): { clean: number; ticks: number } => {
    const st = newDriftPhaseState();
    let clean = 0;
    let ticks = 0;
    const total = holdS + 4;
    for (let t = 0; t < total; t += STEP.dt) {
      ticks++;
      const holding = t < holdS;
      const inp: DriftStepInput = {
        ...STEP,
        drift: holding,
        beta: holding ? 0.5 : Math.max(0, 0.5 - (t - holdS) * 3),
        yawErr: holding ? 0.5 : 0,
      };
      if (opts.spinAt !== undefined && t >= opts.spinAt && holding) inp.beta = 1.6; // past driftSpinBeta
      if (opts.swapAt !== undefined && t >= opts.swapAt) inp.steer = -1; // held: the side flips after driftSwitchTime
      stepDriftPhase(st, inp, s);
      if (st.cleanExit) clean++;
    }
    return { clean, ticks };
  };
  r.eq("a 1.0 s slide released: one clean exit", run(spec, 1.0).clean, 1);
  r.eq("a 0.4 s slide released: none", run(spec, 0.4).clean, 0);
  r.eq("a striker's slide: none (no perk)", run(plain, 1.0).clean, 0);
  r.eq("a spin out: none", run(spec, 1.5, { spinAt: 1.0 }).clean, 0);
  // counter-steer swap at 0.3 s (the side flips after driftSwitchTime), released 0.3 s after the flip: held time restarted
  r.eq("a swap then an early release: none", run(spec, 0.3 + spec.driftSwitchTime + 0.2, { swapAt: 0.3 }).clean, 0);
  r.eq(
    "a swap then a long hold and release: one",
    run(spec, 0.3 + spec.driftSwitchTime + 1.0, { swapAt: 0.3 }).clean,
    1,
  );
}

export function perkSuites(): UnitSuite[] {
  return [
    {
      name: "unit: car perks",
      run: (r) => {
        resolved(r);
        charges(r);
        driftExit(r);
      },
    },
  ];
}
