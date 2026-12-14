// Probe: every class x {full, engine 50%, worst tyre} from a standing start 150 m before the jump-test lip (full throttle,
// no steering), prints the lip speed, the landing, and whether the car cleared the chasm. The `jump:` suite is the real test.
//   node scripts/run-ts.mjs scripts/probes/jumpProbe.ts [map-id]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const map = getMap(args[0] ?? "jump-test")!;
  const DT = TUNING.sim.fixedDt;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: CAR_CLASSES.map((c) => ({ name: c, control: "external" as const, carClass: c })),
  });
  const d = s.debug;
  const plan = s.track.jumps[0]!;
  console.log(
    `lip ${plan.lip.toFixed(1)} gap ${plan.gap} runUp ${plan.runUp} vReq ${(plan.vReq * 3.6).toFixed(1)} vDesign ${(plan.vDesign * 3.6).toFixed(1)} km/h landingTo ${plan.landingTo.toFixed(1)}`,
  );
  for (const cond of ["full", "engine50", "tyre"] as const) {
    for (let ci = 0; ci < CAR_CLASSES.length; ci++) {
      d.reset();
      while (d.snapshot().phase !== "racing") d.advance(DT);
      for (let k = 0; k < CAR_CLASSES.length; k++) {
        const p = s.track.spotAt(plan.lip + 300 + 30 * k, 0);
        d.teleportCar(k, p.position.x, p.position.z, p.heading, 0);
      }
      const start = s.track.spotAt(plan.lip - 150, 0);
      d.teleportCar(ci, start.position.x, start.position.z, start.heading, 0);
      if (cond === "engine50") d.setCarDamage(ci, "engine", 50);
      if (cond === "tyre") d.setCarDamage(ci, "fl", 80);
      let lip = 0;
      let landed = NaN;
      let air = 0;
      let wasAir = false;
      let wrecked = false;
      for (let i = 0; i < 20 / DT; i++) {
        const cur = d.snapshot().racers[ci]!;
        const nc = s.track.nearest({ x: cur.pos[0], y: cur.pos[1], z: cur.pos[2] } as never);
        let hErr = cur.heading - nc.heading;
        while (hErr > Math.PI) hErr -= 2 * Math.PI;
        while (hErr < -Math.PI) hErr += 2 * Math.PI;
        d.setRacerInput(ci, { throttle: 1, steer: Math.max(-1, Math.min(1, -nc.lateral * 0.15 - hErr * 1.5)) });
        const r = d.advance(DT).racers[ci]!;
        const n = s.track.nearest({ x: r.pos[0], y: r.pos[1], z: r.pos[2] } as never);
        const a = n.progress * s.track.length - plan.lip;
        if (lip === 0 && a >= 0) lip = r.forwardSpeed;
        if (r.wrecked) wrecked = true;
        const inAir = r.wheelsGrounded === 0;
        if (inAir) air += DT;
        if (wasAir && !inAir && Number.isNaN(landed) && air > 0.3) landed = a;
        wasAir = inAir;
        if (a > plan.landingTo - plan.lip + 20 || wrecked) break;
      }
      console.log(
        `${CAR_CLASSES[ci]} ${cond}: lip ${(lip * 3.6).toFixed(1)} km/h, air ${air.toFixed(2)} s, landed ${landed.toFixed(1)} m (gap ${plan.gap}) ${wrecked ? "WRECKED" : "ok"}`,
      );
    }
  }
  s.dispose();
}
