// Ramp flight numbers per class (node scripts/run-ts.mjs scripts/probes/rampMath.ts): rest/centre heights, air box
// placement, take-off speed bands through the air trigger, landing zones at design and 1.3x design speed.
import { TUNING } from "../../src/config/tuning";
import type { RampSpec } from "../../src/maps/types";
import {
  airBoxPlacement,
  airBoxSpeedBand,
  airTriggerHalf,
  boxCentreLift,
  carCentreHeight,
  landingZone,
  rampAngle,
  rampFlight,
} from "../../src/track/rampFlight";
import { CAR_CLASSES, resolveCarSpec } from "../../src/vehicle/CarClass";

export default async function (): Promise<void> {
  const V = TUNING.ramps.designSpeed;
  const specs: RampSpec[] = [
    { distance: 0, lateral: 0, width: 4.5, length: 7, height: 1.2, kind: "kicker", airBox: true },
    { distance: 0, lateral: 0, width: 4.5, length: 6.5, height: 1.1, kind: "kicker", airBox: true },
    { distance: 0, lateral: 0, width: 5, length: 8, height: 0.8, kind: "table" },
  ];
  for (const grade of [0, 0.03]) {
    for (const s of specs) {
      const th = rampAngle(s);
      const f = rampFlight(V, th, { drop: s.height, downGrade: grade });
      const box = airBoxPlacement(s, { downGrade: grade });
      console.log(
        `${s.kind} L${s.length} H${s.height} ${((th * 180) / Math.PI).toFixed(1)}deg grade ${grade}: apex ${f.apexDistance.toFixed(1)} m rise ${f.apexRise.toFixed(2)}, landing ${f.landingDistance.toFixed(1)} m; zone@1 ${landingZone(s, V, { downGrade: grade }).map((x) => x.toFixed(1))} @1.3 ${landingZone(s, V * 1.3, { downGrade: grade }).map((x) => x.toFixed(1))}; box d ${box.distance.toFixed(1)} h ${box.height.toFixed(2)}`,
      );
      for (const id of CAR_CLASSES) {
        const spec = resolveCarSpec(id);
        const ch = carCentreHeight(spec);
        const xb = box.distance;
        const band = airBoxSpeedBand(
          s,
          { distance: xb, centreHeight: -grade * xb + box.height + boxCentreLift() },
          airTriggerHalf(),
          { centreHeight: ch, halfHeight: spec.height / 2, halfLength: spec.length / 2 },
          { downGrade: grade },
        );
        console.log(`   ${id}: centre ${ch.toFixed(2)} band ${band ? band.map((v) => (v * 3.6).toFixed(0)).join("-") + " km/h" : "MISS"} (${band ? ((band[0] / V - 1) * 100).toFixed(0) + "%/+" + ((band[1] / V - 1) * 100).toFixed(0) + "%" : ""})`);
      }
    }
  }
}
