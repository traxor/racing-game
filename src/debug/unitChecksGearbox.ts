// Unit suite: the automatic gearbox (vehicle/gearbox.ts) per car class. Pure logic, synthetic speed profiles.
import { CAR_CLASSES, gearboxSpecOf, resolveCarSpec } from "../vehicle/CarClass";
import { newGearbox, rpmForSpeed, stepGearbox } from "../vehicle/gearbox";
import type { GearboxInput, GearboxSpec, GearboxState } from "../vehicle/gearbox";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = 1 / 60;
const KMH = 1 / 3.6;

const base = (o: Partial<GearboxInput> = {}): GearboxInput => ({
  fwdSpeed: 0,
  latSpeed: 0,
  throttle: 0,
  brake: 0,
  grounded: true,
  drifting: false,
  wrecked: false,
  reversing: false,
  ...o,
});

interface Tick {
  gear: number;
  rpm: number;
  seq: number;
  from: number;
  shifting: boolean;
  limiter: boolean;
}

/** Runs `ticks` steps; `f(i)` gives the input of tick i. Returns the per-tick trace. */
function run(s: GearboxState, spec: GearboxSpec, ticks: number, f: (i: number) => GearboxInput): Tick[] {
  const out: Tick[] = [];
  for (let i = 0; i < ticks; i++) {
    stepGearbox(s, f(i), spec, DT);
    out.push({
      gear: s.gear,
      rpm: s.rpm,
      seq: s.shiftSeq,
      from: s.shiftFromRpm,
      shifting: s.shiftLeft > 0,
      limiter: s.limiter,
    });
  }
  return out;
}

function gearbox(r: UnitRecorder): void {
  for (const id of CAR_CLASSES) {
    const car = resolveCarSpec(id);
    const spec = gearboxSpecOf(car);
    const n = spec.ratios.length;
    const vMax = car.maxSpeedKmh * KMH;
    const vBoost = car.boostMaxSpeedKmh * KMH;
    const tag = `${id}:`;

    // --- full-throttle acceleration, 8 m/s^2 up to the boost cap, then 2 s held
    const accTicks = Math.ceil(vBoost / 8 / DT);
    const acc = (i: number): GearboxInput => base({ fwdSpeed: Math.min(vBoost, (i + 1) * DT * 8), throttle: 1 });
    const s = newGearbox();
    const tr = run(s, spec, accTicks + 120, acc);
    const gears: number[] = [];
    for (const t of tr) if (gears[gears.length - 1] !== t.gear) gears.push(t.gear);
    r.eq(
      `${tag} full throttle upshifts 1..${n} in order, no downshift`,
      gears,
      Array.from({ length: n }, (_, i) => i + 1),
    );
    r.eq(`${tag} shiftSeq counts the ${n - 1} shifts`, s.shiftSeq, n - 1);
    // rpm across every shift: from the shift point to the end of the shift
    let worstLo = 1;
    let worstHi = 0;
    let maxStep = 0;
    for (let i = 1; i < tr.length; i++) {
      const t = tr[i]!;
      const p = tr[i - 1]!;
      if (!t.limiter && !p.limiter) maxStep = Math.max(maxStep, Math.abs(t.rpm - p.rpm));
      if (p.shifting && !t.shifting && t.seq === p.seq) {
        const ratio = t.rpm / p.from;
        worstLo = Math.min(worstLo, ratio);
        worstHi = Math.max(worstHi, ratio);
      }
    }
    r.range(`${tag} rpm after an upshift is 60-82% of the shift point (lowest)`, worstLo, 0.6, 0.82);
    r.range(`${tag} ... (highest)`, worstHi, 0.6, 0.82);
    r.range(`${tag} rpm moves smoothly (largest per-tick step, rpm)`, maxStep, 0, 500);
    r.ok(`${tag} boost beyond the top gear bounces on the limiter`, tr[tr.length - 1]!.limiter);
    r.ok(
      `${tag} rpm stays in 0..limiter`,
      tr.every((t) => t.rpm >= 0 && t.rpm <= spec.limiterRpm + 1e-6),
    );
    const topAtMax = rpmForSpeed(vMax, n, spec) / spec.redlineRpm;
    r.range(`${tag} maxSpeed in top gear is 75-92% of the redline`, topAtMax, 0.75, 0.92);
    r.range(
      `${tag} boostMax in top gear is at the limiter (+-6%)`,
      rpmForSpeed(vBoost, n, spec) / spec.limiterRpm,
      0.99,
      1.06,
    );

    // --- cruise: constant and slowly oscillating speed never shifts more than once
    for (const frac of [0.08, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95, 1]) {
      const v = vMax * frac;
      for (const wobble of [0, 0.01]) {
        const sc = newGearbox();
        const t2 = run(sc, spec, 60 * 12, (i) =>
          base({ fwdSpeed: v * (1 + wobble * Math.sin(i * DT * 1.6)), throttle: 0.3 }),
        );
        const gs = t2.filter((t, i) => i > 0 && t.gear !== t2[i - 1]!.gear).length;
        if (gs > 1) r.ok(`${tag} cruise at ${Math.round(v * 3.6)} km/h (wobble ${wobble}) shifted ${gs} times`, false);
      }
    }
    r.ok(
      `${tag} cruise never hunts (constant and +-1% speed, 11 speeds)`,
      !r.checks.some((c) => !c.ok && c.name.startsWith(`${tag} cruise at`)),
    );

    // --- kickdown: in top gear at low rpm, flooring it drops a gear and lands under the redline
    {
      const v = (spec.kickdownRpm - 400) / rpmForSpeed(1, n, spec);
      const sk = newGearbox();
      sk.gear = n;
      sk.rpm = rpmForSpeed(v, n, spec);
      sk.gearTime = 5;
      run(sk, spec, 120, () => base({ fwdSpeed: v, throttle: 0.3 }));
      r.eq(`${tag} part throttle at ${Math.round(sk.rpm)} rpm holds top gear`, sk.gear, n);
      const kt = run(sk, spec, 90, () => base({ fwdSpeed: v, throttle: 1 }));
      r.ok(
        `${tag} kickdown drops a gear when floored`,
        kt.some((t) => t.gear < n),
      );
      r.ok(
        `${tag} ... and lands under the redline`,
        kt.every((t) => t.rpm < spec.redlineRpm),
      );
    }

    // --- braking from top speed to a standstill: downshifts in order, ends in 1 or N
    {
      const sb = newGearbox();
      run(sb, spec, accTicks, acc);
      const v0 = vMax;
      const bt = run(sb, spec, 60 * 14, (i) => base({ fwdSpeed: Math.max(0, v0 - 7 * i * DT), brake: 1 }));
      const bg: number[] = [];
      for (const t of bt) if (bg[bg.length - 1] !== t.gear) bg.push(t.gear);
      const downs = bg.filter((g, i) => i > 0 && g >= 1 && bg[i - 1]! >= 1);
      r.ok(
        `${tag} braking downshifts one gear at a time (${bg.join(">")})`,
        downs.every((g) => g === bg[bg.indexOf(g) - 1]! - 1) && bg.every((g, i) => i === 0 || g < bg[i - 1]!),
      );
      r.ok(`${tag} braking ends in 1 or N`, sb.gear === 0 || sb.gear === 1);
      r.ok(`${tag} braking passes every gear down to 1`, bg.includes(1));
    }

    // --- reverse, launch, grid hold, neutral
    {
      const sr = newGearbox();
      run(sr, spec, 60, () => base({ fwdSpeed: -5, brake: 1, reversing: true }));
      r.eq(`${tag} reverse gives gear -1`, sr.gear, -1);
      r.near(`${tag} reverse rpm is wheel-locked`, sr.rpm, rpmForSpeed(5, -1, spec), 1);
      run(sr, spec, 60, () => base({ fwdSpeed: 0, throttle: 0 }));
      r.ok(`${tag} out of reverse at rest: neutral`, sr.gear === 0);

      const sl = newGearbox();
      run(sl, spec, 60, () => base({ throttle: 1 }));
      r.eq(`${tag} flooring it at a standstill engages 1st`, sl.gear, 1);
      r.range(`${tag} ... and revs to the launch rpm`, sl.rpm, spec.launchRpm * 0.95, spec.launchRpm * 1.05);
      const si = newGearbox();
      run(si, spec, 90, () => base());
      r.eq(`${tag} idle: neutral`, si.gear, 0);
      r.near(`${tag} ... at the idle rpm`, si.rpm, spec.idleRpm, 5);
      const sg = newGearbox();
      run(sg, spec, 120, () => base({ throttle: 1, brake: 1 }));
      r.eq(`${tag} both pedals at a standstill stay in neutral`, sg.gear, 0);
      r.ok(`${tag} ... and rev`, sg.rpm > spec.launchRpm);
    }

    // --- airborne: gear held, revs to the limiter at full throttle, falls when lifted
    {
      const sa = newGearbox();
      run(sa, spec, 120, (i) => base({ fwdSpeed: Math.min(vMax * 0.5, i * DT * 8), throttle: 0.5 }));
      const g0 = sa.gear;
      const at = run(sa, spec, 120, () => base({ fwdSpeed: vMax * 0.5, throttle: 1, grounded: false }));
      r.eq(
        `${tag} airborne holds the gear`,
        at.every((t) => t.gear === g0),
        true,
      );
      r.ok(`${tag} airborne full throttle sets the limiter`, sa.limiter && sa.rpm > spec.limiterRpm - 400);
      run(sa, spec, 240, () => base({ fwdSpeed: vMax * 0.5, throttle: 0, grounded: false }));
      r.ok(
        `${tag} airborne lift: revs fall`,
        !sa.limiter && sa.rpm < spec.idleRpm + (spec.limiterRpm - spec.idleRpm) * 0.2,
      );
    }

    // --- drift raises the rpm, wrecked switches the engine off
    {
      const v = vMax * 0.5;
      const mk = (drifting: boolean): GearboxState => {
        const sd = newGearbox();
        run(sd, spec, 120, () => base({ fwdSpeed: v, throttle: 0.6 }));
        run(sd, spec, 120, () => base({ fwdSpeed: v, latSpeed: drifting ? 8 : 0, drifting, throttle: 0.6 }));
        return sd;
      };
      const flat = mk(false);
      const slide = mk(true);
      r.ok(
        `${tag} a slide flares the revs (${Math.round(flat.rpm)} -> ${Math.round(slide.rpm)})`,
        slide.rpm > flat.rpm + 100 || slide.gear > flat.gear,
      );
      const sw = newGearbox();
      run(sw, spec, 120, () => base({ fwdSpeed: v, throttle: 1 }));
      run(sw, spec, 120, () => base({ fwdSpeed: v, wrecked: true }));
      r.eq(`${tag} wrecked: rpm 0`, sw.rpm, 0);
      r.eq(`${tag} wrecked: no load`, sw.load, 0);
    }

    // --- determinism and finiteness (including junk inputs)
    {
      const a = newGearbox();
      const b = newGearbox();
      run(a, spec, accTicks, acc);
      run(b, spec, accTicks, acc);
      r.eq(`${tag} deterministic`, a, b);
      const sf = newGearbox();
      let x = 12345;
      const rnd = (): number => (x = (x * 1664525 + 1013904223) >>> 0) / 4294967296;
      let finite = true;
      for (let i = 0; i < 6000; i++) {
        stepGearbox(
          sf,
          base({
            fwdSpeed: i % 997 === 0 ? NaN : (rnd() - 0.3) * vBoost * 1.3,
            latSpeed: (rnd() - 0.5) * 30,
            throttle: rnd() * 1.4 - 0.2,
            brake: rnd(),
            grounded: rnd() > 0.2,
            drifting: rnd() > 0.7,
            wrecked: rnd() > 0.97,
            reversing: rnd() > 0.9,
          }),
          spec,
          DT,
        );
        if (
          ![sf.rpm, sf.load, sf.gear, sf.shiftLeft, sf.shiftFromRpm].every(Number.isFinite) ||
          sf.gear > n ||
          sf.gear < -1
        )
          finite = false;
      }
      r.ok(`${tag} all values finite over 6000 random ticks`, finite);
    }
  }
}

export function gearboxSuites(): UnitSuite[] {
  return [{ name: "unit: gearbox", run: gearbox }];
}
