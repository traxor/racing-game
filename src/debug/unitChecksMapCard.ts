// unit: map cards (v31 WP14, src/ui/menu/mapCard.ts): every menu map gets the expected size class, a lap estimate in range
// and the hazard icons its data implies; the rail sorts Sprint, Circuit, Grand.
import { DEV_MAPS, MAPS } from "../maps";
import { defaultCarLook } from "../vehicle/carLook";
import { TRACK_SORTS, buildSetupModel, setupMapOf, sortSetupMaps } from "../ui/menu/raceSetupModel";
import { sanitizeTrackSort } from "../app/Settings";
import type { SetupInput, SetupMap } from "../ui/menu/raceSetupModel";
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
    car: { classId: "striker", look: defaultCarLook([0.1, 0.2, 0.3]), isDefault: true },
  };
  const rail = buildSetupModel(input).rail;
  r.eq(
    "rail keeps the menu order (maps/index.ts MAPS: mixed sizes and settings)",
    rail.map((x) => x.id).join(","),
    MAPS.map((m) => m.id).join(","),
  );
  // the order mixes sizes: no long run of one size (at most 3 in a row)
  let run = 1;
  let longest = 1;
  for (let i = 1; i < rail.length; i++) {
    run = rail[i]!.sizeLabel === rail[i - 1]!.sizeLabel ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  r.ok("rail mixes the sizes (at most 3 of a size in a row)", longest <= 3, `${longest}`, "<= 3");
  const withDev = buildSetupModel({ ...input, maps: [...MAPS, ...DEV_MAPS].reverse().map(setupMapOf) }).rail;
  r.ok(
    "dev maps come last",
    withDev.slice(-DEV_MAPS.length).every((x) => DEV_MAPS.some((m) => m.id === x.id)),
  );
  r.eq("rail keeps every map", rail.length, MAPS.length);
}

/** The track sorts: every map once, in order both ways, dev maps last; the default order has no direction. */
function trackSorts(r: UnitRecorder): void {
  const base: SetupInput = {
    mode: "offline",
    maps: [...MAPS, ...DEV_MAPS].map(setupMapOf),
    selectedMapId: "pinewood-ridge",
    laps: 3,
    bots: { count: 5, difficulty: "medium" },
    players: [],
    myId: 0,
    hostId: 0,
    car: { classId: "striker", look: defaultCarLook([0.1, 0.2, 0.3]), isDefault: true },
  };
  const menu = MAPS.map(setupMapOf);
  const rank: Record<string, (m: SetupMap) => number> = {
    difficulty: (m) => ["easy", "medium", "hard"].indexOf(m.difficulty),
    length: () => 0,
  };
  for (const { value: sort } of TRACK_SORTS) {
    for (const desc of [false, true]) {
      const name = `${sort} ${desc ? "desc" : "asc"}`;
      const model = buildSetupModel({ ...base, sort, sortDesc: desc });
      r.eq(`${name}: model sort`, `${model.sort} ${model.sortDesc}`, `${sort} ${desc && sort !== "default"}`);
      r.eq(`${name}: every map once`, new Set(model.rail.map((x) => x.id)).size, MAPS.length + DEV_MAPS.length);
      r.ok(
        `${name}: dev maps last`,
        model.rail.slice(-DEV_MAPS.length).every((x) => x.dev),
      );
      const list = sortSetupMaps(menu, sort, desc);
      if (sort === "default") {
        r.eq(`${name}: menu order`, list.map((m) => m.id).join(","), MAPS.map((m) => m.id).join(","));
        continue;
      }
      const sign = desc ? -1 : 1;
      const key = rank[sort]!;
      r.ok(
        `${name}: in order (then lap length)`,
        list.every((m, i) => {
          if (i === 0) return true;
          const p = list[i - 1]!;
          const d = sign * (key(m) - key(p));
          return d > 0 || (d === 0 && sign * (m.lengthM - p.lengthM) >= 0);
        }),
      );
      r.eq(
        `${name}: the reverse of the other direction`,
        list.map((m) => m.id).join(","),
        [...sortSetupMaps(menu, sort, !desc)]
          .reverse()
          .map((m) => m.id)
          .join(","),
      );
    }
  }
  const byLen = sortSetupMaps(menu, "length");
  r.eq("length: shortest map first", byLen[0]!.id, [...menu].sort((a, b) => a.lengthM - b.lengthM)[0]!.id);
  const byDiff = sortSetupMaps(menu, "difficulty");
  r.eq(
    "difficulty: easy first, hard last",
    `${byDiff[0]!.difficulty},${byDiff[byDiff.length - 1]!.difficulty}`,
    "easy,hard",
  );
  // votes keep the menu order's tie-break whatever this player's sort
  const voters = (votes: string[]): SetupInput => ({
    ...base,
    mode: "host",
    myId: 1,
    hostId: 1,
    players: votes.map((v, i) => ({
      id: i + 1,
      name: `P${i + 1}`,
      color: [1, 1, 1],
      carClass: "striker",
      inRace: false,
      vote: v,
    })),
  });
  const tie = voters(["stockholm", "thames-reach"]); // length sort lists Stockholm first, the menu Thames Reach
  r.eq(
    "most voted tie-break ignores the sort (menu order: Thames Reach)",
    buildSetupModel({ ...tie, sort: "length" }).rail.find((x) => x.mostVoted)?.id,
    "thames-reach",
  );
  r.eq("sanitize: known sort kept", sanitizeTrackSort("length"), "length");
  r.eq("sanitize: unknown falls back", sanitizeTrackSort("type"), "default");
  r.eq("sanitize: missing falls back", sanitizeTrackSort(undefined), "default");
}

export function mapCardSuites(): UnitSuite[] {
  return [
    { name: "unit: map cards (size, lap time, hazards)", run: cards },
    { name: "unit: map cards keep the menu order, dev maps last", run: sorting },
    { name: "unit: track rail sorts (difficulty, length, both directions)", run: trackSorts },
  ];
}
