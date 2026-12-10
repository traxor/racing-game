// Stockholm map data from OpenStreetMap (© OpenStreetMap contributors, ODbL 1.0: https://www.openstreetmap.org/copyright).
//
//   node scripts/stockholm-osm.mjs fetch   downloads the six OSM API tiles of central Stockholm into .cache/osm-stockholm/
//   node scripts/stockholm-osm.mjs build   writes src/maps/stockholmData.ts (land polygons, building footprints,
//                                          landmark fits) from the cached tiles
//
// Projection: real metres east / north of (LAT0, LON0) (equirectangular, fine over 2 km), then the game frame
//   game x = (east - CENTER.x) * SCALE,  game z = (north - CENTER.y) * SCALE
// so the map is Stockholm at 0.55 scale (heights at HEIGHT_SCALE). x = east, z = north (heading 0 = north).
// The route (ROUTE_REAL) is real street centreline points picked from the OSM ways (driving order, closed).
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CACHE = path.join(ROOT, ".cache", "osm-stockholm");
const OUT = path.join(ROOT, "src", "maps", "stockholmData.ts");

const LAT0 = 59.327;
const LON0 = 18.062;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 110570;
const CENTER = { x: 43, y: 84 };
const SCALE = 0.55;
const HEIGHT_SCALE = 0.75;
/** Terrain half size in game metres (the map's terrain.size / 2). */
const HALF = 500;
/** Buildings further than this from the route (real metres) are left out. */
const REACH = 150;
const LEVEL = 3.3;

/** The route: real street centreline points (metres east / north of LAT0/LON0), driving order, closed. */
const ROUTE_REAL = [
  [-349, 127, "Stadshusbron W (Stadshuset)"],
  [-480, 103, "Hantverkargatan"],
  [-597, 104, "Serafimergränd S"],
  [-593, 213, "Serafimergränd"],
  [-588, 343, "Kungsbro strand"],
  [-648, 445, ""],
  [-690, 540, "Kungsbroplan"],
  [-630, 603, "Kungsbron (over Klara sjö)"],
  [-542, 627, ""],
  [-395, 710, "Kungsbron E"],
  [-310, 745, "Vasagatan N"],
  [-224, 539, "Vasaplan"],
  [-180, 468, "Klarabergsgatan W"],
  [-77, 517, ""],
  [56, 588, "Drottninggatan N"],
  [146, 409, ""],
  [274, 161, "Riksbron N"],
  [301, 111, "Riksbron S"],
  [343, 28, "Riksgatan (Riksdagshuset)"],
  [376, -30, "Stallbron S (Mynttorget)"],
  [423, 2, "Slottskajen"],
  [491, 50, ""],
  [559, 82, ""],
  [618, 114, "Slottskajen NE"],
  [650, 77, "Skeppsbron N"],
  [709, -32, ""],
  [741, -114, ""],
  [773, -205, ""],
  [777, -318, ""],
  [755, -432, ""],
  [723, -523, ""],
  [691, -577, "Slussplan"],
  [627, -573, ""],
  [559, -523, "Munkbroleden"],
  [468, -486, ""],
  [386, -459, ""],
  [332, -432, ""],
  [286, -400, ""],
  [268, -341, ""],
  [266, -273, ""],
  [268, -205, "Munkbron"],
  [222, -168, "Riddarhustorget"],
  [168, -128, "Riddarhuskajen"],
  [170, -75, ""],
  [191, -32, "Vasabron S"],
  [56, 126, "Vasabron N (Rosenbad)"],
  [-26, 141, "Tegelbacken"],
  [-115, 138, ""],
  [-268, 142, "Stadshusbron E"],
];

/** Landmarks: OSM element, the world direction of the model's "front" (local -Z), and what the model is. */
const LANDMARKS = [
  { kind: "stadshuset", ref: "relation/29368", front: "S" },
  { kind: "rosenbad", ref: "relation/279566", front: "S" },
  { kind: "riksdagshuset", ref: "relation/34395", front: "N", passageRoad: [18, 19], passage: 9.5 },
  { kind: "slottet", ref: "relation/34394", front: "N" },
  { kind: "storkyrkan", ref: "way/8049504", front: "N" },
  { kind: "riddarhuset", ref: "way/8049544", front: "N" },
  { kind: "riddarholmskyrkan", ref: "way/23841420", front: "N" },
  { kind: "tyskaKyrkan", ref: "way/8049509", front: "N" },
  { kind: "centralstationen", ref: "way/35473137", front: "W" },
  { kind: "klaraKyrka", ref: "way/163637452", front: "W" },
];

/** Land: OSM island outlines plus Norrmalm (stitched from the Mälaren shoreline and the coastline, closed round the
 *  north) and Södermalm (closed round the south). */
const ISLANDS = ["way/5004124", "way/4879618", "way/5120299", "way/4230931", "relation/2017429", "relation/2017430"];
const NORRMALM = [
  "23160992",
  "387751720",
  "387751716",
  "387751718",
  "23415913",
  "15897071",
  "179775947",
  "179775941",
  "13622995",
  "179775933",
  "839731720",
];
const SODERMALM = "relation/2017432";
/** Islands whose buildings are old town (Gamla Stan: Stadsholmen, Riddarholmen, Helgeandsholmen). */
const OLD_TOWN = ["relation/2017429", "way/5120299", "relation/2017430"];

// ------------------------------------------------------------------ fetch

async function fetchTiles() {
  fs.mkdirSync(CACHE, { recursive: true });
  const lats = [
    [59.3195, 59.327],
    [59.327, 59.3345],
  ];
  const lons = [
    [18.044, 18.056],
    [18.056, 18.068],
    [18.068, 18.08],
  ];
  let i = 0;
  for (const [a, b] of lats)
    for (const [c, d] of lons) {
      i++;
      const url = `https://api.openstreetmap.org/api/0.6/map?bbox=${c},${a},${d},${b}`;
      const res = await fetch(url, { headers: { "User-Agent": "racing-game-map-tool/1.0" } });
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      fs.writeFileSync(path.join(CACHE, `tile${i}.osm`), Buffer.from(await res.arrayBuffer()));
      console.log(`tile${i}`, res.status);
      await new Promise((r) => setTimeout(r, 1500));
    }
}

// ------------------------------------------------------------------ parse

function parse() {
  const nodes = new Map();
  const ways = new Map();
  const rels = new Map();
  const files = fs.readdirSync(CACHE).filter((f) => f.endsWith(".osm"));
  if (!files.length) throw new Error(`no tiles in ${CACHE}: run fetch first`);
  const attr = (s, k) => {
    const m = s.match(new RegExp(`\\s${k}="([^"]*)"`));
    return m ? m[1] : undefined;
  };
  const tagsOf = (body) => {
    const t = {};
    for (const m of body.matchAll(/<tag k="([^"]*)" v="([^"]*)"/g))
      t[m[1]] = m[2].replace(/&amp;/g, "&").replace(/&quot;/g, '"');
    return t;
  };
  for (const f of files) {
    const xml = fs.readFileSync(path.join(CACHE, f), "utf8");
    for (const m of xml.matchAll(/<node ([^>]*?)\/?>/g)) {
      const id = attr(" " + m[1], "id");
      const lat = +attr(" " + m[1], "lat");
      const lon = +attr(" " + m[1], "lon");
      nodes.set(id, [(lon - LON0) * KX, (lat - LAT0) * KY]);
    }
    for (const m of xml.matchAll(/<way ([^>]*)>([\s\S]*?)<\/way>/g)) {
      const id = attr(" " + m[1], "id");
      ways.set(id, { nd: [...m[2].matchAll(/<nd ref="(\d+)"/g)].map((x) => x[1]), tags: tagsOf(m[2]) });
    }
    for (const m of xml.matchAll(/<relation ([^>]*)>([\s\S]*?)<\/relation>/g)) {
      const id = attr(" " + m[1], "id");
      const members = [...m[2].matchAll(/<member type="(\w+)" ref="(\d+)" role="([^"]*)"/g)].map((x) => ({
        type: x[1],
        ref: x[2],
        role: x[3],
      }));
      rels.set(id, { members, tags: tagsOf(m[2]) });
    }
  }
  return { nodes, ways, rels };
}

// ------------------------------------------------------------------ geometry helpers

const toGame = ([x, y]) => [
  Math.round((x - CENTER.x) * SCALE * 100) / 100,
  Math.round((y - CENTER.y) * SCALE * 100) / 100,
];

function area(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  const up = [];
  for (const q of p.reverse()) {
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop();
    up.push(q);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** Minimum-area oriented rectangle: centre, edge direction angle th (radians, of the rectangle's "along" side, the
 *  longer one), half extents along / across. */
function minRect(pts) {
  const hull = convexHull(pts);
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const [x0, y0] = hull[i];
    const [x1, y1] = hull[(i + 1) % hull.length];
    const th = Math.atan2(y1 - y0, x1 - x0);
    const c = Math.cos(th);
    const s = Math.sin(th);
    let a0 = Infinity,
      a1 = -Infinity,
      b0 = Infinity,
      b1 = -Infinity;
    for (const [x, y] of hull) {
      const a = x * c + y * s;
      const b = -x * s + y * c;
      a0 = Math.min(a0, a);
      a1 = Math.max(a1, a);
      b0 = Math.min(b0, b);
      b1 = Math.max(b1, b);
    }
    const A = (a1 - a0) * (b1 - b0);
    if (!best || A < best.A) {
      const ca = (a0 + a1) / 2;
      const cb = (b0 + b1) / 2;
      best = { A, cx: ca * c - cb * s, cy: ca * s + cb * c, th, ha: (a1 - a0) / 2, hb: (b1 - b0) / 2 };
    }
  }
  if (best.hb > best.ha) best = { ...best, th: best.th + Math.PI / 2, ha: best.hb, hb: best.ha };
  return best;
}

/** Clip a polygon to the half-plane n . p <= d (Sutherland-Hodgman). */
function clipHalf(poly, nx, ny, d) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = a[0] * nx + a[1] * ny - d;
    const db = b[0] * nx + b[1] * ny - d;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = pts[i];
    const [bx, by] = pts[j];
    const L = Math.hypot(bx - ax, by - ay) || 1;
    let worst = -1,
      wd = 0;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((bx - ax) * (ay - pts[k][1]) - (ax - pts[k][0]) * (by - ay)) / L;
      if (d > wd) {
        wd = d;
        worst = k;
      }
    }
    if (wd > eps) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

function pointInPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax,
    dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function routeDist(x, y) {
  let d = Infinity;
  for (let i = 0; i < ROUTE_REAL.length; i++)
    d = Math.min(d, segDist(x, y, ROUTE_REAL[i], ROUTE_REAL[(i + 1) % ROUTE_REAL.length]));
  return d;
}

// ------------------------------------------------------------------ build

function build() {
  const { nodes, ways, rels } = parse();
  const wayPts = (id) =>
    ways
      .get(id)
      .nd.filter((n) => nodes.has(n))
      .map((n) => nodes.get(n));
  const chain = (ids) => {
    // joins ways end to end in list order (each way may need reversing)
    let pts = [];
    for (const id of ids) {
      let p = wayPts(id);
      if (pts.length) {
        const last = pts[pts.length - 1];
        const d0 = Math.hypot(p[0][0] - last[0], p[0][1] - last[1]);
        const d1 = Math.hypot(p[p.length - 1][0] - last[0], p[p.length - 1][1] - last[1]);
        if (d1 < d0) p = p.reverse();
        pts = pts.concat(p.slice(1));
      } else pts = p;
    }
    return pts;
  };
  /** Outer ring(s) of a relation, joined by shared end nodes. */
  const relRing = (id) => {
    const segs = rels
      .get(id)
      .members.filter((m) => m.type === "way" && (m.role === "outer" || m.role === "") && ways.has(m.ref))
      .map((m) => [...ways.get(m.ref).nd]);
    const rings = [];
    while (segs.length) {
      let cur = segs.shift();
      let grew = true;
      while (grew && cur[0] !== cur[cur.length - 1]) {
        grew = false;
        for (let i = 0; i < segs.length; i++) {
          const s = segs[i];
          if (s[0] === cur[cur.length - 1]) cur = cur.concat(s.slice(1));
          else if (s[s.length - 1] === cur[cur.length - 1]) cur = cur.concat([...s].reverse().slice(1));
          else if (s[s.length - 1] === cur[0]) cur = s.concat(cur.slice(1));
          else if (s[0] === cur[0]) cur = [...s].reverse().concat(cur.slice(1));
          else continue;
          segs.splice(i, 1);
          grew = true;
          break;
        }
      }
      rings.push(cur.filter((n) => nodes.has(n)).map((n) => nodes.get(n)));
    }
    return rings;
  };
  const outline = (ref) => {
    const [type, id] = ref.split("/");
    return type === "way" ? [wayPts(id)] : relRing(id);
  };

  // land, real metres
  const realHalf = HALF / SCALE;
  const box = [CENTER.x - realHalf - 50, CENTER.y - realHalf - 50, CENTER.x + realHalf + 50, CENTER.y + realHalf + 50];
  const landReal = [];
  for (const ref of ISLANDS) for (const r of outline(ref)) landReal.push({ ref, ring: r });
  const nm = chain(NORRMALM);
  nm.push([box[2] + 2000, nm[nm.length - 1][1]], [box[2] + 2000, box[3] + 2000], [nm[0][0], box[3] + 2000]);
  landReal.push({ ref: "norrmalm", ring: nm });
  const sod = relRing(SODERMALM.split("/")[1]).sort((a, b) => b.length - a.length)[0];
  sod.push([sod[sod.length - 1][0], box[1] - 2000], [sod[0][0], box[1] - 2000]);
  landReal.push({ ref: "sodermalm", ring: sod });

  const clipBox = (ring) => {
    let p = ring;
    p = clipHalf(p, 1, 0, box[2]);
    p = clipHalf(p, -1, 0, -box[0]);
    p = clipHalf(p, 0, 1, box[3]);
    p = clipHalf(p, 0, -1, -box[1]);
    return p;
  };
  const land = [];
  for (const { ref, ring } of landReal) {
    let r = ring;
    if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1);
    r = clipBox(r);
    if (r.length < 3) continue;
    // split the ring at its farthest point from the first so each half has distinct ends
    let far = 0;
    for (let k = 1; k < r.length; k++)
      if (Math.hypot(r[k][0] - r[0][0], r[k][1] - r[0][1]) > Math.hypot(r[far][0] - r[0][0], r[far][1] - r[0][1]))
        far = k;
    r = simplify(r.slice(0, far + 1), 1.2).concat(simplify([...r.slice(far), r[0]], 1.2).slice(1, -1));
    if (Math.abs(area(r)) < 50) continue;
    land.push({ ref, ring: r });
  }
  const oldTownRings = landReal.filter((l) => OLD_TOWN.includes(l.ref)).map((l) => l.ring);
  const onLand = (x, y) => landReal.some((l) => pointInPoly(l.ring, x, y));

  // landmarks
  const landmarkIds = new Set(LANDMARKS.map((l) => l.ref));
  const FRONT = { N: [0, 1], S: [0, -1], E: [1, 0], W: [-1, 0] };
  const landmarkOut = [];
  for (const lm of LANDMARKS) {
    const rings = outline(lm.ref);
    const pts = rings.flat();
    let r = minRect(pts);
    let heading;
    let hw, hd, cx, cy;
    if (lm.passageRoad) {
      // align local z with the road through the building, centre on the road line
      const [a, b] = lm.passageRoad.map((i) => ROUTE_REAL[i]);
      const dir = Math.atan2(b[0] - a[0], b[1] - a[1]); // heading of the road
      const ax = [Math.cos(dir), -Math.sin(dir)]; // local x
      const az = [Math.sin(dir), Math.cos(dir)]; // local z
      let u0 = Infinity,
        u1 = -Infinity,
        v0 = Infinity,
        v1 = -Infinity;
      for (const [x, y] of pts) {
        const u = (x - a[0]) * ax[0] + (y - a[1]) * ax[1];
        const v = (x - a[0]) * az[0] + (y - a[1]) * az[1];
        u0 = Math.min(u0, u);
        u1 = Math.max(u1, u);
        v0 = Math.min(v0, v);
        v1 = Math.max(v1, v);
      }
      hw = Math.min(-u0, u1); // symmetric about the road: the narrower side (the wider one would overhang the water)
      hd = (v1 - v0) / 2;
      const vc = (v0 + v1) / 2;
      cx = a[0] + az[0] * vc;
      cy = a[1] + az[1] * vc;
      heading = dir;
      // front = N: local -Z should point north; the road runs NNW-SSE, so flip if needed
      if (-Math.cos(heading) < 0 === FRONT[lm.front][1] > 0) heading += Math.PI;
      console.log(`  ${lm.kind}: passage frame u ${u0.toFixed(1)}..${u1.toFixed(1)} m real`);
    } else {
      // rectangle "along" direction angle th (math angle from +x); candidate headings: local z along / across
      const alongHeading = Math.atan2(Math.cos(r.th), Math.sin(r.th)); // heading of the direction (cos th, sin th)
      const cands = [0, 1, 2, 3].map((k) => alongHeading + (k * Math.PI) / 2);
      const [fx, fy] = FRONT[lm.front];
      heading = cands.reduce((best, h) =>
        -Math.sin(h) * fx - Math.cos(h) * fy > -Math.sin(best) * fx - Math.cos(best) * fy ? h : best,
      );
      const k = Math.round((heading - alongHeading) / (Math.PI / 2));
      const zAlong = ((k % 2) + 2) % 2 === 0;
      hd = zAlong ? r.ha : r.hb;
      hw = zAlong ? r.hb : r.ha;
      cx = r.cx;
      cy = r.cy;
    }
    heading = Math.atan2(Math.sin(heading), Math.cos(heading));
    const [gx, gz] = toGame([cx, cy]);
    landmarkOut.push({
      kind: lm.kind,
      x: gx,
      z: gz,
      heading: Math.round(heading * 10000) / 10000,
      halfWidth: Math.round(hw * SCALE * 100) / 100,
      halfDepth: Math.round(hd * SCALE * 100) / 100,
      ...(lm.passage ? { passage: lm.passage } : {}),
    });
  }

  // footprints
  const fps = [];
  const stats = { total: 0, far: 0, water: 0, landmark: 0, tiny: 0, split: 0 };
  const buildingRings = [];
  for (const [id, w] of ways)
    if (w.tags.building && w.tags.building !== "no" && !w.tags["building:part"])
      buildingRings.push({ ref: `way/${id}`, tags: w.tags, rings: [wayPts(id)] });
  for (const [id, r] of rels)
    if (r.tags.building && r.tags.type === "multipolygon")
      buildingRings.push({ ref: `relation/${id}`, tags: r.tags, rings: relRing(id) });
  // ways that are outer members of building relations are not buildings by themselves (their tags are usually empty)
  for (const b of buildingRings) {
    stats.total++;
    if (landmarkIds.has(b.ref)) {
      stats.landmark++;
      continue;
    }
    for (const ring of b.rings) {
      if (ring.length < 3) continue;
      const pts =
        ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring;
      const A = Math.abs(area(pts));
      if (A < 30) {
        stats.tiny++;
        continue;
      }
      const c = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]);
      if (routeDist(c[0], c[1]) > REACH) {
        stats.far++;
        continue;
      }
      if (!onLand(c[0], c[1])) {
        stats.water++;
        continue;
      }
      const gt = (k) => (b.tags[k] !== undefined ? parseFloat(b.tags[k]) : NaN);
      const oldtown = oldTownRings.some((r) => pointInPoly(r, c[0], c[1]));
      let height = gt("height");
      if (!(height > 0)) {
        const lv = gt("building:levels");
        height = (lv > 0 ? lv : oldtown ? 5 : 6) * LEVEL + 1.5;
      }
      height = Math.min(height, 80);
      const kind = b.tags.building;
      const style =
        height > 42
          ? "towers"
          : ["industrial", "warehouse", "train_station", "transportation", "parking", "retail"].includes(kind) &&
              !oldtown
            ? "warehouse"
            : oldtown
              ? "oldtown"
              : "midrise";
      // split low-fill outlines (L shapes, long bent blocks) along the long axis
      const pieces = [];
      const r0 = minRect(pts);
      const fill = A / (4 * r0.ha * r0.hb);
      if (fill < 0.62 && r0.ha > 14) {
        stats.split++;
        const n = Math.min(4, Math.max(2, Math.round(r0.ha / 14)));
        const c0 = Math.cos(r0.th),
          s0 = Math.sin(r0.th);
        const base = r0.cx * c0 + r0.cy * s0 - r0.ha;
        for (let k = 0; k < n; k++) {
          let p = clipHalf(pts, c0, s0, base + ((k + 1) * 2 * r0.ha) / n);
          p = clipHalf(p, -c0, -s0, -(base + (k * 2 * r0.ha) / n));
          if (p.length >= 3 && Math.abs(area(p)) > 20) pieces.push(minRect(p));
        }
      } else pieces.push(r0);
      for (const r of pieces) {
        if (r.hb < 1.5) continue;
        const [gx, gz] = toGame([r.cx, r.cy]);
        if (Math.abs(gx) > HALF - 5 || Math.abs(gz) > HALF - 5) continue;
        const heading = Math.atan2(Math.cos(r.th), Math.sin(r.th));
        fps.push([
          gx,
          gz,
          +(r.hb * SCALE).toFixed(2),
          +(r.ha * SCALE).toFixed(2),
          +heading.toFixed(4),
          +(height * HEIGHT_SCALE).toFixed(1),
          style,
        ]);
      }
    }
  }

  const route = ROUTE_REAL.map(([x, y, name]) => [...toGame([x, y]), name]);
  const landGame = land.map(({ ref, ring }) => ({ ref, ring: ring.map(toGame) }));
  const STYLES = ["midrise", "oldtown", "warehouse", "towers"];
  const flat = fps.flatMap((f) => [f[0], f[1], f[2], f[3], f[4], f[5], STYLES.indexOf(f[6])]);
  const lines = [];
  lines.push("// GENERATED by scripts/stockholm-osm.mjs (do not edit by hand): node scripts/stockholm-osm.mjs build");
  lines.push(
    "// Map data derived from OpenStreetMap, © OpenStreetMap contributors, available under the Open Database License",
  );
  lines.push("// (ODbL 1.0, https://www.openstreetmap.org/copyright). This file is a derived database under the ODbL.");
  lines.push(
    `// Game frame: x = (east - ${CENTER.x}) * ${SCALE}, z = (north - ${CENTER.y}) * ${SCALE} metres (real metres from ${LAT0} N ${LON0} E); heights x ${HEIGHT_SCALE}.`,
  );
  lines.push("");
  lines.push(`export const STOCKHOLM_SCALE = ${SCALE};`);
  lines.push(`export const STOCKHOLM_HEIGHT_SCALE = ${HEIGHT_SCALE};`);
  lines.push("");
  lines.push(
    "/** The route: street centreline points in the game frame, driving order, closed (name of the place, or empty). */",
  );
  lines.push(
    `export const STOCKHOLM_ROUTE: readonly (readonly [number, number, string])[] = ${JSON.stringify(route)};`,
  );
  lines.push("");
  lines.push("/** Land outlines in the game frame (islands, Norrmalm, Södermalm), clipped to the terrain square. */");
  lines.push("export const STOCKHOLM_LAND: readonly { ref: string; ring: [number, number][] }[] = [");
  for (const l of landGame) lines.push(`  { ref: ${JSON.stringify(l.ref)}, ring: ${JSON.stringify(l.ring)} },`);
  lines.push("];");
  lines.push("");
  lines.push(
    "/** Landmark fits (LandmarkSpec without heightScale): centre, heading (local -Z = the model's front), half extents. */",
  );
  lines.push(
    `export const STOCKHOLM_LANDMARKS = ${JSON.stringify(landmarkOut, null, 1).replace(/\n\s*/g, " ")} as const;`,
  );
  lines.push("");
  lines.push(
    `/** Building footprints, 7 numbers each: x, z, halfWidth, halfDepth, heading, height, style (${STYLES.map((s, i) => `${i} ${s}`).join(", ")}). */`,
  );
  lines.push("export const STOCKHOLM_FOOTPRINT_STYLES = " + JSON.stringify(STYLES) + " as const;");
  lines.push("// prettier-ignore");
  lines.push(`export const STOCKHOLM_FOOTPRINTS: readonly number[] = [`);
  for (let i = 0; i < flat.length; i += 7 * 8) lines.push("  " + flat.slice(i, i + 7 * 8).join(",") + ",");
  lines.push("];");
  lines.push("");
  fs.writeFileSync(OUT, lines.join("\n"));
  console.log(
    `wrote ${path.relative(ROOT, OUT)}: ${landGame.length} land rings (${landGame.reduce((s, l) => s + l.ring.length, 0)} points), ${fps.length} footprints, ${landmarkOut.length} landmarks`,
  );
  console.log("  buildings:", JSON.stringify(stats));
  for (const l of landmarkOut) console.log("  ", JSON.stringify(l));
}

const cmd = process.argv[2];
if (cmd === "fetch") await fetchTiles();
else if (cmd === "build") build();
else console.log("usage: node scripts/stockholm-osm.mjs fetch|build");
