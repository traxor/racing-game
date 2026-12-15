// unit: map cards (v31 WP14, src/ui/menu/mapCard.ts): every menu map gets the expected size class, a lap estimate in range
// and the hazard icons its data implies; the rail sorts Sprint, Circuit, Grand.
import { MAPS } from "../maps";
import { buildSetupModel, setupMapOf } from "../ui/menu/raceSetupModel";
import type { SetupInput } from "../ui/menu/raceSetupModel";
import { HAZARD_ICON_INNER } from "../ui/menu/hazardIcons";
import { MAP_HAZARD_ORDER, approxLapSeconds, formatApproxLap, mapCardFacts, type MapHazard } from "../ui/menu/mapCard";
import { trackLength } from "../ui/menu/menuLogic";
import type { MapScale } from "../maps/types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const EXPECTED: Record<string, { size: MapScale; hazards: MapHazard[] }> = {
  "pinewood-ridge": { size: "sprint", hazards: [] },
  "sunset-canyon": { size: "sprint", hazards: [] },
  "canal-quarter": { size: "sprint", hazards: ["jump"] },
  "skyline-loop": { size: "sprint", hazards: [] },
  "frostline-pass": { size: "sprint", hazards: [] },
  stockholm: { size: "sprint", hazards: [] },
  "container-port": { size: "sprint", hazards: ["train", "crane", "branches"] },
  "iron-gorge": { size: "circuit", hazards: ["train", "rockfall", "jump"] },
  "meridian-international": { size: "circuit", hazards: ["aircraft"] },
  "thames-reach": { size: "circuit", hazards: ["rain", "bascule", "branches"] },
  "long-haul": { size: "grand", hazards: ["train", "rain", "rockfall", "jump", "branches"] },
  "five-boroughs": { size: "grand", hazards: ["train", "jump", "branches"] },
};

function cards(r: UnitRecorder): void {
  r.eq("12 menu maps", MAPS.length, 12);
  for (const m of MAPS) {
    const e = EXPECTED[m.id];
    if (!e) {
      r.ok(`${m.id}: has an expectation`, false);
      continue;
    }
    const facts = mapCardFacts(m, trackLength(m.controlPoints));
    r.eq(`${m.id}: size`, facts.size, e.size);
    r.eq(`${m.id}: hazards`, facts.hazards.join(","), e.hazards.join(","));
    r.range(`${m.id}: approximate lap (s)`, facts.lapSeconds, 30, 480);
  }
  r.eq("lap text", formatApproxLap(approxLapSeconds(15233)), "6:50");
  r.ok(
    "every hazard has an icon and a place in the order",
    MAP_HAZARD_ORDER.every((k) => (HAZARD_ICON_INNER[k] ?? "").length > 20),
  );
}

function sorting(r: UnitRecorder): void {
  const input: SetupInput = {
    mode: "offline",
    maps: MAPS.map(setupMapOf),
    selectedMapId: "pinewood-ridge",
    laps: 3,
    bots: { count: 5, difficulty: "medium" },
    players: [],
    myId: 0,
    hostId: 0,
    car: { classId: "striker", color: [0.1, 0.2, 0.3], isDefault: true },
  };
  const rail = buildSetupModel(input).rail;
  const order = rail.map((x) => x.sizeLabel);
  const rank = (s: string): number => ["Sprint", "Circuit", "Grand"].indexOf(s);
  r.ok(
    "rail sorted Sprint, Circuit, Grand",
    order.every((s, i) => i === 0 || rank(order[i - 1]!) <= rank(s)),
  );
  r.eq(
    "rail keeps the menu order inside a size",
    rail
      .slice(0, 3)
      .map((x) => x.id)
      .join(","),
    "pinewood-ridge,sunset-canyon,canal-quarter",
  );
  r.eq(
    "grand maps come last",
    rail
      .slice(-2)
      .map((x) => x.id)
      .join(","),
    "long-haul,five-boroughs",
  );
  r.eq("rail keeps every map", rail.length, MAPS.length);
}

export function mapCardSuites(): UnitSuite[] {
  return [
    { name: "unit: map cards (size, lap time, hazards)", run: cards },
    { name: "unit: map cards sort the rail by size", run: sorting },
  ];
}
