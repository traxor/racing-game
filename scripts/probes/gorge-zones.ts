// Lap ranges of iron-gorge's hazards: node scripts/run-ts.mjs scripts/probes/gorge-zones.ts
import { getMap } from "../../src/maps";

export default async function (): Promise<void> {
  const m = getMap("iron-gorge")!;
  for (const z of m.rockfall ?? []) console.log(z.id, z.road.from.toFixed(0), z.road.to.toFixed(0));
  for (const j of m.jumps ?? []) console.log("jump", m.ramps![j.kicker]!.distance.toFixed(0), j.gap);
  for (const p of m.phases ?? []) console.log("phase", p.id, JSON.stringify(p.changes));
  console.log("tunnel", JSON.stringify(m.tunnels));
}
