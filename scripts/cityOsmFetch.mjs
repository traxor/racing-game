// Overpass fetch for scripts/city-osm.mjs: a few large queries, JSON with `out geom`, cached under assets-src/osm/<city>/
// (the raw source data, © OpenStreetMap contributors, ODbL 1.0: https://www.openstreetmap.org/copyright). Public
// Overpass servers are often at capacity, so each query tries the mirrors in turn with exponential backoff.
import fs from "node:fs";
import path from "node:path";

const MIRRORS = [
  "https://lz4.overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
const UA = "racing-game-map-tool/1.0 (hobby game, cached OSM extract)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function overpass(query, { rounds = 10 } = {}) {
  let wait = 10000;
  for (let round = 0; round < rounds; round++) {
    for (const url of MIRRORS) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
          body: "data=" + encodeURIComponent(query),
        });
        const text = await res.text();
        if (res.ok && text.trimStart().startsWith("{")) {
          const json = JSON.parse(text);
          if (json.remark && /error|timed out|runtime/i.test(json.remark)) throw new Error(json.remark);
          return text;
        }
        console.log(`  ${url}: ${res.status} ${text.slice(0, 80).replace(/\s+/g, " ")}`);
      } catch (e) {
        console.log(`  ${url}: ${String(e.message ?? e).slice(0, 100)}`);
      }
      await sleep(2000);
    }
    console.log(`  all mirrors busy, waiting ${wait / 1000} s`);
    await sleep(wait);
    wait = Math.min(wait * 2, 120000);
  }
  throw new Error("overpass: gave up");
}

/** Runs the queries of a city (cached files are kept unless `force`). `queries`: [{ file, query }]. */
export async function fetchAll(dir, queries, force) {
  fs.mkdirSync(dir, { recursive: true });
  for (const q of queries) {
    const file = path.join(dir, q.file);
    if (fs.existsSync(file) && !force) {
      console.log(`${q.file}: cached`);
      continue;
    }
    console.log(`${q.file}: fetching`);
    const text = await overpass(q.query);
    fs.writeFileSync(file, text);
    console.log(`${q.file}: ${(text.length / 1e6).toFixed(2)} MB`);
    await sleep(3000);
  }
}
