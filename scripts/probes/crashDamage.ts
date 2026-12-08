// Crash damage table: node scripts/run-ts.mjs scripts/probes/crashDamage.ts [map] [class]
// Drives a car into the oval's outer boundary wall at a range of speeds and angles (90 = head-on, 15 = a scrape) and prints
// the HP lost (START_HP=<n> starts every run at that health), the peak crash size (dv per tick) and whether it wrecked. The car coasts (no throttle) for the last metres.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import type { CarClassId } from "../../src/vehicle/CarClass";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [mapId = "test-oval", cls = "striker"] = args;
  const map = getMap(mapId)!;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "p", control: "local", carClass: cls as CarClassId }],
  });
  const d = s.debug;
  const R = TUNING.track.turnRadius;
  const wallX = R + TUNING.track.halfWidth + map.boundary.distance;
  const DT = 1 / 60;
  const rows: string[] = [];
  for (const kmh of [40, 70, 100, 130, 160, 190]) {
    for (const deg of [90, 45, 20]) {
      d.reset();
      const th = (deg * Math.PI) / 180;
      const back = 14; // m before the wall, along the heading
      const x = wallX - back * Math.sin(th);
      const z = -80 - back * Math.cos(th);
      d.teleport(x, z, th, kmh / 3.6);
      if (process.env.START_HP) d.setHealth(Number(process.env.START_HP));
      d.setInput({ throttle: 0 });
      const car = s.racers[0]!;
      let peak = 0;
      let lost = 0;
      let prevH = car.hp.health;
      let wrecked = false;
      for (let t = 0; t < 3; t += DT) {
        d.advance(DT);
        peak = Math.max(peak, car.hp.peakDv);
        const h = car.hp.health;
        if (h < prevH) lost += prevH - h;
        prevH = h;
        if (car.hp.wrecked) wrecked = true;
      }
      rows.push(`${String(kmh).padStart(3)} km/h ${String(deg).padStart(2)} deg  peak dv ${peak.toFixed(1).padStart(5)}  hp lost ${lost.toFixed(1).padStart(5)}  engine ${car.hp.parts[6]!.toFixed(0).padStart(3)}${wrecked ? "  WRECKED" : ""}`);
    }
  }
  console.log(`${mapId} ${cls} (maxHealth ${(s.racers[0]!.hp as unknown as { maxHealth: number }).maxHealth})`);
  for (const r of rows) console.log(r);
  s.dispose();
}
