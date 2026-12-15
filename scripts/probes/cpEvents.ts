// Container Port: lists the world events (kind, crossing lap distance) and the item rows next to them.
//   node scripts/run-ts.mjs scripts/probes/cpEvents.ts
import { CONTAINER_PORT, CONTAINER_PORT_LENGTH } from "../../src/maps/containerPort";

export default async function (): Promise<void> {
  console.log("lap", CONTAINER_PORT_LENGTH.toFixed(1));
  for (const e of CONTAINER_PORT.events ?? [])
    console.log(e.id, e.kind, "crossings", e.crossings.map((c) => c.toFixed(0)).join(","), "period", e.schedule.periodS);
  console.log("rows", (CONTAINER_PORT.itemRows ?? []).map((r) => r.distance.toFixed(0)).join(" "));
  console.log("boost", (CONTAINER_PORT.boostPads ?? []).map((r) => r.distance.toFixed(0)).join(" "));
}
