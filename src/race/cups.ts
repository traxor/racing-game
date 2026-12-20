// The four Grand Prix cups (docs/PLAN-v39-grand-prix.md). Data only: four menu maps each, one grand map at most.
import type { CupDef } from "./cup";

export const CUPS: readonly CupDef[] = [
  {
    id: "rookie",
    name: "Rookie Cup",
    mapIds: ["pinewood-ridge", "container-port", "canal-quarter", "sunset-canyon"],
  },
  {
    id: "city",
    name: "City Cup",
    mapIds: ["canal-quarter", "skyline-loop", "stockholm", "thames-reach"],
  },
  {
    id: "hazard",
    name: "Hazard Cup",
    mapIds: ["container-port", "iron-gorge", "meridian-international", "frostline-pass"],
    laps: [4, 2, 2, 3], // the long maps' defaults would make a 24 minute cup
  },
  {
    id: "endurance",
    name: "Endurance Cup",
    mapIds: ["pinewood-ridge", "thames-reach", "five-boroughs", "iron-gorge"],
    laps: [2, 2, 1, 2],
  },
];

export function getCup(id: string): CupDef | undefined {
  return CUPS.find((c) => c.id === id);
}
