// Real-city map data from OpenStreetMap (© OpenStreetMap contributors, ODbL 1.0: https://www.openstreetmap.org/copyright).
//
//   node scripts/city-osm.mjs <city> fetch [--force]   Overpass JSON into assets-src/osm/<city>/ (committed: the source data)
//   node scripts/city-osm.mjs <city> build             src/maps/<outFile>.ts from the cached JSON (offline, deterministic)
//   node scripts/city-osm.mjs <city> png [file]        a PNG of the built plan for review (route, cuts, landmarks, water)
//
// A city is a config module scripts/cities/<city>.mjs (bbox, route, cuts, landmarks, skyline; see london.mjs). The
// builder is split in modules: cityOsmFetch (Overpass), cityOsmBuild (route graph, strip cuts, footprints, land).
// scripts/stockholm-osm.mjs is the older single-city script: Stockholm's data (maps/stockholmData.ts) comes from its
// own cache and is left alone.
import path from "node:path";
import { fetchAll, overpass } from "./cityOsmFetch.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const [city, cmd, ...rest] = process.argv.slice(2);
if (!city || !cmd) {
  console.log("usage: node scripts/city-osm.mjs <city> fetch|build|png");
  process.exit(1);
}
const cfg = (await import(`./cities/${city}.mjs`)).default;
const DIR = path.join(ROOT, "assets-src", "osm", cfg.id);
const bb = cfg.bbox;
const BOX = `${bb[0]},${bb[1]},${bb[2]},${bb[3]}`;

const ROAD_RE =
  "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street|pedestrian|primary_link|secondary_link|tertiary_link|motorway_link|trunk_link)$";

/** A config may narrow the road classes of its graph (`roadRe`): New York leaves out service roads (alleys, garages). */
function phase1() {
  const names = cfg.landmarkNames.map((n) => n.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&")).join("|");
  return [
    {
      file: "roads.json",
      query: `[out:json][timeout:240];way["highway"~"${cfg.roadRe ?? ROAD_RE}"](${BOX});out geom;`,
    },
    {
      file: "water.json",
      query: `[out:json][timeout:240];(way["natural"="water"](${BOX});rel["natural"="water"](${BOX});way["waterway"="riverbank"](${BOX});rel["waterway"="riverbank"](${BOX});way["natural"="coastline"](${BOX}););out geom(${BOX});`,
    },
    ...(cfg.water.relations ?? []).map((id) => ({
      // the river's member ways with their whole geometry (the bbox-clipped copy in water.json loses the far banks)
      file: `river${id}.json`,
      query: `[out:json][timeout:240];rel(${id});way(r)(${BOX});out geom;`,
    })),
    {
      file: "landmarks.json",
      query: `[out:json][timeout:240];nwr["name"~"^(${names})$"](${BOX});out geom(${BOX});`,
    },
  ];
}

if (cmd === "fetch") {
  const force = rest.includes("--force");
  await fetchAll(DIR, phase1(), force);
  if (rest.includes("--phase1")) process.exit(0);
  const { buildRoute } = await import("./cityOsmBuild.mjs");
  const route = buildRoute(cfg, DIR);
  // phase 2: buildings within the corridor of the route (and its branches)
  const pts = route.corridorPoints.map(([lat, lon]) => `${lat.toFixed(5)},${lon.toFixed(5)}`).join(",");
  await fetchAll(
    DIR,
    [
      {
        file: "buildings.json",
        query: `[out:json][timeout:300];(way["building"]["building"!~"^(shed|garage|garages|roof|hut|kiosk|container|static_caravan|toilets|service|carport|ruins)$"](around:${cfg.reach + 10},${pts});rel["building"]["building"!~"^(shed|garage|garages|roof|hut|kiosk|container|static_caravan|toilets|service|carport|ruins)$"](around:${cfg.reach + 10},${pts}););out geom;`,
      },
      {
        // brick railway viaducts (Tooley Street, the Southwark arches): props along the route
        file: "railways.json",
        query: `[out:json][timeout:120];way["railway"~"^(rail|light_rail)$"]["bridge"](${BOX});out geom;`,
      },
    ],
    force,
  );
} else if (cmd === "build" || cmd === "png" || cmd === "route" || cmd === "cutscan" || cmd === "cutopt") {
  const { buildAll } = await import("./cityOsmBuild.mjs");
  await buildAll(cfg, DIR, ROOT, cmd, rest);
} else {
  console.log("usage: node scripts/city-osm.mjs <city> fetch|build|png");
}
void overpass;
