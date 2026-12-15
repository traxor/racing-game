// Build stage of scripts/city-osm.mjs: route, strip cuts, land, footprints, landmarks, skyline; emits src/maps/<outFile>.ts.
//
// Frame. Real metres east / north of (lat0, lon0) are collapsed by the strip cuts (cityOsmGeo.collapse), centred on the
// route (C, rounded) and scaled by cityScale: game x = east, game z = north (heading 0 = +Z), same as Stockholm.
import fs from "node:fs";
import path from "node:path";
import { Canvas } from "./cityOsmPng.mjs";
import { area, clipHalf, collapse, cutDist, inBand, makeCuts, minRect, overlapsBand, pointInPoly, polyDist, simplify, splitAtBands } from "./cityOsmGeo.mjs";
import { loadRoadGraph, projector, routeWaypoints } from "./cityOsmRoute.mjs";

/** Overpass `out geom(bbox)` leaves null entries for nodes outside the box: the non-null runs of a geometry. */
export function nullRuns(g) {
  const out = [];
  let cur = [];
  for (const p of g ?? []) {
    if (p) cur.push(p);
    else if (cur.length) (out.push(cur), (cur = []));
  }
  if (cur.length) out.push(cur);
  return out;
}

const readJson = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const round = (v, k = 2) => Math.round(v * 10 ** k) / 10 ** k;

/** Route (and branches) over the road graph: points in real metres with per-edge attributes. */
/**
 * Out-and-back spurs: a waypoint snapped onto a side node makes the shortest path run X, P, Q, P, Y (a dead-end
 * reversal). The tip and the return are dropped (X, P, Y); a waypoint on a dropped point moves to P. `wpAt` indexes
 * are remapped in place.
 */
function removeSpurs(chain, wpAt) {
  const keep = chain.map(() => true);
  const idx = chain.map((_, i) => i);
  let live = chain.map((_, i) => i);
  for (let again = true; again; ) {
    again = false;
    for (let k = 1; k + 1 < live.length; k++) {
      if (chain[live[k - 1]].node === chain[live[k + 1]].node) {
        keep[live[k]] = false;
        keep[live[k + 1]] = false;
        idx[live[k]] = live[k - 1];
        idx[live[k + 1]] = live[k - 1];
        live = live.filter((i) => keep[i]);
        again = true;
        break;
      }
    }
  }
  const newIndex = new Map(live.map((old, n) => [old, n]));
  const out = live.map((i) => chain[i]);
  for (let k = 0; k < wpAt.length; k++) {
    let o = wpAt[k];
    while (!keep[o]) o = idx[o];
    wpAt[k] = newIndex.get(o);
  }
  return out;
}

export function buildRoute(cfg, dir, quiet = true) {
  const g = loadRoadGraph(cfg, dir);
  const { toLL } = projector(cfg);
  const main = routeWaypoints(cfg, g, cfg.route, true, "route");
  main.chain = removeSpurs(main.chain, main.wpAt);
  const toPts = (chain) =>
    chain.map((c, i) => {
      const [x, y] = g.xy.get(c.node);
      const w = c.way ? g.ways.get(c.way) : null;
      const t = w?.tags ?? {};
      const tunnel = !!t.tunnel && t.tunnel !== "no" && !t.bridge && !(cfg.notTunnel ?? []).includes(t.name);
      const bridge = t.bridge && t.bridge !== "no" ? (t.name ?? "bridge") : null;
      return { x, y, node: c.node, street: t.name ?? "", tunnel, bridge, i };
    });
  const pts = toPts(main.chain);
  // the first point has no edge: take its attributes from the next
  pts[0].tunnel = pts[1].tunnel;
  pts[0].bridge = pts[1].bridge;
  pts[0].street = pts[1].street;
  const wp = {};
  cfg.route.forEach((w, k) => (wp[w.name] = main.wpAt[k]));
  // branches: waypoint { ref: "<main waypoint name>" } reuses its snapped node
  const branches = [];
  for (const b of cfg.branches ?? []) {
    const wps = b.route.map((w) =>
      w.ref
        ? { ...cfg.route.find((r) => r.name === w.ref), node: main.snaps[cfg.route.findIndex((r) => r.name === w.ref)].id }
        : w,
    );
    const r = routeWaypoints(cfg, g, wps, false, `branch ${b.id}`);
    r.chain = removeSpurs(r.chain, r.wpAt);
    branches.push({ id: b.id, from: b.route[0].ref, to: b.route[b.route.length - 1].ref, pts: toPts(r.chain) });
  }
  // sample points (lat, lon) along every route for the corridor query, ~100 m apart
  const corridorPoints = [];
  for (const list of [pts, ...branches.map((b) => b.pts)]) {
    let acc = 1e9;
    for (let i = 0; i < list.length; i++) {
      if (i) acc += Math.hypot(list[i].x - list[i - 1].x, list[i].y - list[i - 1].y);
      if (acc >= 100) {
        corridorPoints.push(toLL(list[i].x, list[i].y));
        acc = 0;
      }
    }
  }
  if (!quiet) {
    let len = 0;
    let cur = "";
    let run = 0;
    const lines = [];
    for (let i = 1; i < pts.length; i++) {
      const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      len += d;
      if (pts[i].street !== cur) {
        if (cur !== "" || run) lines.push(`  ${cur || "(unnamed)"}: ${run.toFixed(0)} m`);
        cur = pts[i].street;
        run = 0;
      }
      run += d;
    }
    lines.push(`  ${cur}: ${run.toFixed(0)} m`);
    console.log(lines.join("\n"));
    console.log(`route: ${pts.length} points, ${len.toFixed(0)} m real`);
    for (const b of branches) {
      let bl = 0;
      for (let i = 1; i < b.pts.length; i++) bl += Math.hypot(b.pts[i].x - b.pts[i - 1].x, b.pts[i].y - b.pts[i - 1].y);
      console.log(`branch ${b.id}: ${b.pts.length} points, ${bl.toFixed(0)} m real`);
    }
  }
  return { pts, wp, branches, corridorPoints, graph: g };
}

// ------------------------------------------------------------------ OSM outlines

/** Closed rings (arrays of [x, y] real metres) of a way or relation element; relation members joined end to end. */
function elementRings(e, toXY) {
  const key = (p) => `${p.lat},${p.lon}`;
  if (e.type === "way") {
    const g = (e.geometry ?? []).filter(Boolean);
    return g.length >= 3 ? [g.map((p) => toXY(p.lat, p.lon))] : [];
  }
  const segs = (e.members ?? [])
    .filter((m) => m.type === "way" && (m.role === "outer" || m.role === "") && m.geometry && m.geometry.every(Boolean))
    .map((m) => [...m.geometry]);
  const rings = [];
  while (segs.length) {
    let cur = segs.shift();
    let grew = true;
    while (grew && key(cur[0]) !== key(cur[cur.length - 1])) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (key(s[0]) === key(cur[cur.length - 1])) cur = cur.concat(s.slice(1));
        else if (key(s[s.length - 1]) === key(cur[cur.length - 1])) cur = cur.concat([...s].reverse().slice(1));
        else if (key(s[s.length - 1]) === key(cur[0])) cur = s.concat(cur.slice(1));
        else if (key(s[0]) === key(cur[0])) cur = [...s].reverse().concat(cur.slice(1));
        else continue;
        segs.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (cur.length >= 3) rings.push(cur.map((p) => toXY(p.lat, p.lon)));
  }
  return rings;
}

const dedupe = (ring) =>
  ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring;

// ------------------------------------------------------------------ build

export async function buildAll(cfg, dir, root, cmd, args) {
  if (cmd === "route") {
    buildRoute(cfg, dir, false);
    return;
  }
  const { toXY } = projector(cfg);
  const errors = [];
  const warn = (m) => console.log(`  warning: ${m}`);
  const fail = (m) => errors.push(m);
  const SCALE = cfg.cityScale;
  const r = buildRoute(cfg, dir);
  const cuts = makeCuts(cfg.cuts ?? [], toXY);

  // ---- landmarks (real frame): OSM outline -> oriented rectangle
  const lmJson = readJson(dir, "landmarks.json");
  const lmEl = (ref) => {
    const [type, id] = ref.split("/");
    return lmJson.elements.find((e) => e.type === type && String(e.id) === id);
  };
  const FRONT = { N: [0, 1], S: [0, -1], E: [1, 0], W: [-1, 0] };
  const landmarksReal = [];
  for (const lm of cfg.landmarks) {
    let pts = null;
    if (lm.ref) {
      const e = lmEl(lm.ref);
      if (!e) throw new Error(`landmark ${lm.kind}: ${lm.ref} not in landmarks.json`);
      pts = elementRings(e, toXY).flat();
    }
    let cx, cy, th, ha, hb;
    if (lm.at) {
      // fixed: centre, "along" angle (math angle from +x), half extents from the config (real metres)
      [cx, cy] = toXY(lm.at[0], lm.at[1]);
      th = lm.alongDeg !== undefined ? (lm.alongDeg * Math.PI) / 180 : 0;
      [ha, hb] = lm.half;
    } else {
      ({ cx, cy, th, ha, hb } = minRect(pts));
    }
    let heading, hw, hd;
    const alongHeading = Math.atan2(Math.cos(th), Math.sin(th));
    if (lm.frontDeg !== undefined) {
      // the front (local -Z) faces this compass bearing exactly
      heading = ((lm.frontDeg + 180) * Math.PI) / 180;
      const dh = ((((heading - alongHeading) % Math.PI) + Math.PI) % Math.PI);
      const zAlong = Math.min(dh, Math.PI - dh) < Math.PI / 4;
      hd = zAlong ? ha : hb;
      hw = zAlong ? hb : ha;
    } else {
      const [fx, fy] = FRONT[lm.front];
      const cands = [0, 1, 2, 3].map((k) => alongHeading + (k * Math.PI) / 2);
      heading = cands.reduce((best, h) =>
        -Math.sin(h) * fx - Math.cos(h) * fy > -Math.sin(best) * fx - Math.cos(best) * fy ? h : best,
      );
      const k = Math.round((heading - alongHeading) / (Math.PI / 2));
      const zAlong = ((k % 2) + 2) % 2 === 0;
      hd = zAlong ? ha : hb;
      hw = zAlong ? hb : ha;
    }
    if (lm.passageRoad) {
      // align local z with the route between two waypoints, centred on that line (Tower Bridge: the road runs through)
      const [a, b] = lm.passageRoad.map((n) => r.pts[r.wp[n]]);
      heading = Math.atan2(b.x - a.x, b.y - a.y);
      if (lm.passageHeadingFlip) heading += Math.PI;
      if (lm.passageCentre) {
        const mx = (a.x + b.x) / 2,
          my = (a.y + b.y) / 2;
        // slide the centre along the road axis only: keep the OSM centre's along-axis offset
        const vx = Math.sin(heading),
          vy = Math.cos(heading);
        const along = (cx - mx) * vx + (cy - my) * vy;
        cx = mx + vx * along;
        cy = my + vy * along;
      }
    }
    if (lm.half && !lm.at) [hw, hd] = lm.half; // forced half extents (real metres)
    if (lm.hwd) [hw, hd] = lm.hwd; // explicit half width (across) and depth (along), real metres
    heading = Math.atan2(Math.sin(heading), Math.cos(heading));
    landmarksReal.push({ lm, cx, cy, heading, hw, hd });
  }

  if (cmd === "cutscan") {
    cutScan(cfg, r, landmarksReal, toXY, args);
    return;
  }
  // ---- validate the cuts
  const [bx0, by0] = toXY(cfg.bbox[0], cfg.bbox[1]);
  const [bx1, by1] = toXY(cfg.bbox[2], cfg.bbox[3]);
  for (let i = 0; i < cuts.length; i++) {
    for (let j = i + 1; j < cuts.length; j++) {
      const a = cuts[i],
        b = cuts[j];
      const cross = a.nx * b.ny - a.ny * b.nx;
      if (Math.abs(cross) < 1e-6) {
        const dd = Math.abs(cutDist(a, b.cx, b.cy));
        if (dd < (a.w + b.w) / 2) fail(`cuts ${a.name} and ${b.name} overlap`);
      } else {
        // intersection of the two band centre lines: inside the bbox = the bands cross
        const t = -((b.cx - a.cx) * b.nx + (b.cy - a.cy) * b.ny) / cross;
        const px = a.cx + t * a.ny,
          py = a.cy - t * a.nx;
        // only a crossing near the lap matters (the data lies within `reach` of it)
        const nearLap = polyDist(r.pts.map((p2) => [p2.x, p2.y]), px, py) < cfg.reach + 250;
        if (nearLap && px > bx0 && px < bx1 && py > by0 && py < by1) fail(`cuts ${a.name} and ${b.name} cross inside the box`);
      }
    }
  }
  for (const c of cuts) {
    for (const L of landmarksReal) {
      const co = Math.cos(L.heading),
        si = Math.sin(L.heading);
      const corners = [
        [-1, -1],
        [-1, 1],
        [1, -1],
        [1, 1],
      ].map(([u, v]) => [L.cx + u * L.hw * co + v * L.hd * si, L.cy - u * L.hw * si + v * L.hd * co]);
      if (!L.lm.skyline && overlapsBand(c, corners)) fail(`cut ${c.name} cuts landmark ${L.lm.kind}`);
    }
    // bridges and tight corners of the route (and branches) inside a band
    for (const [list, label] of [[r.pts, "route"], ...r.branches.map((b) => [b.pts, `branch ${b.id}`])]) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (Math.abs(cutDist(c, p.x, p.y)) > c.w / 2 + 12) continue;
        if (!(cfg.cutOkBridges ?? []).includes(p.street) && (p.bridge || (cfg.bridgeNames ?? []).includes(p.street))) fail(`cut ${c.name} cuts a bridge (${p.street}, ${label})`);
        const back = list.slice(0, i).reverse().find((q) => Math.hypot(q.x - p.x, q.y - p.y) >= 30);
        const fwd = list.slice(i + 1).find((q) => Math.hypot(q.x - p.x, q.y - p.y) >= 30);
        if (back && fwd) {
          const h1 = Math.atan2(p.x - back.x, p.y - back.y);
          const h2 = Math.atan2(fwd.x - p.x, fwd.y - p.y);
          const t = Math.abs((((h2 - h1) * 180) / Math.PI + 540) % 360 - 180);
          if (t > 28 && label === "route") fail(`cut ${c.name} cuts a junction of ${label} (${p.street}, turn ${t.toFixed(0)} deg)`);
        }
      }
    }
  }
  const keepWp = new Set([...(cfg.skyline ?? []).flatMap((q) => q.refs), ...cfg.landmarks.flatMap((l) => l.passageRoad ?? [])]);
  for (const name of keepWp) {
    const p = r.pts[r.wp[name]];
    for (const c of cuts) if (Math.abs(cutDist(c, p.x, p.y)) < c.w / 2 + 10) fail(`cut ${c.name} contains reference waypoint ${name}`);
  }

  // ---- the frame
  const collapsedMain = r.pts.map((p) => collapse(cuts, [p.x, p.y]));
  const xs = collapsedMain.map((p) => p[0]),
    ys = collapsedMain.map((p) => p[1]);
  const C = [Math.round((Math.min(...xs) + Math.max(...xs)) / 20) * 10, Math.round((Math.min(...ys) + Math.max(...ys)) / 20) * 10];
  const T = (p) => {
    const q = collapse(cuts, p);
    return [round((q[0] - C[0]) * SCALE), round((q[1] - C[1]) * SCALE)];
  };

  // ---- route in game frame: split at band edges, drop what lies inside a band (it collapses onto the edge)
  function mapRoute(list) {
    const pts = [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const b = list[i + 1];
      pts.push({ ...a, p: [a.x, a.y] });
      if (!b) break;
      const ts = [];
      for (const c of cuts)
        for (const e of [-c.w / 2, c.w / 2]) {
          const da = cutDist(c, a.x, a.y) - e,
            db = cutDist(c, b.x, b.y) - e;
          if ((da < 0 && db > 0) || (da > 0 && db < 0)) ts.push(da / (da - db));
        }
      ts.sort((p, q) => p - q);
      for (const t of ts) pts.push({ ...b, p: [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t], cutEdge: true });
    }
    const out = [];
    for (const q of pts) {
      if (inBand(cuts, q.p[0], q.p[1]) >= 0 && !q.cutEdge) continue;
      const g = T(q.p);
      const last = out[out.length - 1];
      if (last && Math.hypot(last.g[0] - g[0], last.g[1] - g[1]) < 0.3) {
        if (q.cutEdge) last.cutEdge = true;
        continue;
      }
      out.push({ ...q, g });
    }
    return out;
  }
  const mainPts = mapRoute(r.pts);
  // closed: drop the duplicate last point (the chain ends on the start node)
  if (Math.hypot(mainPts[0].g[0] - mainPts[mainPts.length - 1].g[0], mainPts[0].g[1] - mainPts[mainPts.length - 1].g[1]) < 1) mainPts.pop();
  const nameByNode = new Map();
  cfg.route.forEach((w) => nameByNode.set(r.pts[r.wp[w.name]].node, w.name));
  mainPts.forEach((q) => {
    q.name = nameByNode.get(q.node) ?? "";
  });
  const isBridgeP = (x) => !!x.bridge || (cfg.bridgeNames ?? []).includes(x.street);
  const keepIdx = new Set([0]);
  mainPts.forEach((q, i) => {
    const prev = mainPts[(i - 1 + mainPts.length) % mainPts.length];
    if (q.name || q.cutEdge || q.tunnel !== prev.tunnel || isBridgeP(q) !== isBridgeP(prev)) keepIdx.add(i);
  });
  const eps = cfg.routeEps ?? 1.6;
  const simp = [];
  {
    const gp = mainPts.map((q) => q.g);
    const sp = simplify([...gp, gp[0]], eps, keepIdx);
    sp.pop();
    // simplify() filters by index, so map back by reference
    const set = new Set(sp);
    gp.forEach((g, i) => set.has(g) && simp.push(mainPts[i]));
  }
  const routeOut = simp.map((q) => [q.g[0], q.g[1], q.name]);
  const ranges = (pred, key) => {
    const out = [];
    let start = -1;
    for (let i = 0; i <= simp.length; i++) {
      const on = i < simp.length && pred(simp[i], i);
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        const a = simp[Math.max(0, start - 1)].g,
          b = simp[Math.min(simp.length - 1, i - 1)].g;
        out.push({ key: key(simp[start]), x0: a[0], z0: a[1], x1: b[0], z1: b[1] });
        start = -1;
      }
    }
    return out;
  };
  const tunnelRanges = ranges((q) => q.tunnel, () => "tunnel");
  const bridgeRanges = ranges(isBridgeP, (q) => q.bridge ?? q.street);
  const nearest = (ll) => {
    const [x, y] = T(toXY(ll[0], ll[1]));
    let bi = 0,
      bd = Infinity;
    simp.forEach((q, i) => {
      const d = Math.hypot(q.g[0] - x, q.g[1] - y);
      if (d < bd) ((bd = d), (bi = i));
    });
    return bi;
  };
  const tunnelOut = tunnelRanges.map((t) => [t.x0, t.z0, t.x1, t.z1, "tunnel"]);
  for (const t of cfg.tunnels ?? []) {
    const a = simp[nearest(t.from)].g,
      b = simp[nearest(t.to)].g;
    tunnelOut.push([a[0], a[1], b[0], b[1], t.name]);
  }
  const bridgesOut = bridgeRanges.filter((b) => Math.hypot(b.x1 - b.x0, b.z1 - b.z0) > 20).map((b) => [b.x0, b.z0, b.x1, b.z1, b.key]);

  // ---- branches
  const branchesOut = [];
  for (const b of r.branches) {
    const bp = mapRoute(b.pts);
    const keep = new Set([0, bp.length - 1]);
    bp.forEach((q, i) => q.cutEdge && keep.add(i));
    const sp = simplify(
      bp.map((q) => q.g),
      eps,
      keep,
    );
    branchesOut.push({ id: b.id, from: b.from, to: b.to, points: sp });
  }

  const polyLen = (pts, closed = true) => {
    let l = 0;
    for (let i = 0; i + (closed ? 0 : 1) < pts.length; i++) {
      const a = pts[i],
        c2 = pts[(i + 1) % pts.length];
      l += Math.hypot(c2[0] - a[0], c2[1] - a[1]);
    }
    return l;
  };
  const lapGame = polyLen(simp.map((q) => q.g));
  const lapReal = polyLen(r.pts.map((p) => [p.x, p.y]), false);
  console.log(`lap: ${lapReal.toFixed(0)} m real, ${(lapReal * SCALE).toFixed(0)} m scaled, ${lapGame.toFixed(0)} m after cuts`);
  for (const b of branchesOut) console.log(`branch ${b.id}: ${polyLen(b.points, false).toFixed(0)} m after cuts`);

  const ext = Math.max(...simp.map((q) => Math.max(Math.abs(q.g[0]), Math.abs(q.g[1]))));
  const half = cfg.half ?? Math.ceil((ext + (cfg.margin ?? 230)) / 50) * 50;
  const NCELL = Math.round((2 * half) / cfg.cell);
  console.log(`route extent ${ext.toFixed(0)} m, terrain half ${half}, ${NCELL} cells of ${cfg.cell} m`);

  // ---- water: bank polylines through the cuts, rasterised as barriers, flooded from the probes
  const waterJson = readJson(dir, "water.json");
  const bankLines = [];
  for (const id of cfg.water.relations ?? []) {
    const f = path.join(dir, `river${id}.json`);
    if (!fs.existsSync(f)) continue;
    // whole member ways (the fetch box does not clip them): their banks are real lines, no extension needed
    for (const e of readJson(dir, `river${id}.json`).elements)
      if (e.type === "way" && e.geometry) bankLines.push(e.geometry.map((p) => toXY(p.lat, p.lon)));
  }
  for (const e of waterJson.elements) {
    if (fs.existsSync(path.join(dir, `river${e.id}.json`))) continue;
    const ok = (cfg.water.relations ?? []).includes(e.id) || (cfg.water.ways ?? []).includes(e.id);
    if (!ok) continue;
    const geoms = e.type === "way" ? [e.geometry] : (e.members ?? []).filter((m) => m.role !== "inner").map((m) => m.geometry);
    for (const g of geoms) {
      if (!g) continue;
      for (const run of nullRuns(g)) {
        const line = run.map((p) => toXY(p.lat, p.lon));
        // a run cut by the fetch box continues beyond it: extend its clipped ends straight out so the banks stay closed
        const clippedStart = g[0] === null || (run[0] !== g[0] && !(g[0] && g[0].lat === run[0].lat && g[0].lon === run[0].lon));
        const last = g[g.length - 1];
        const clippedEnd = last === null || (last && (last.lat !== run[run.length - 1].lat || last.lon !== run[run.length - 1].lon));
        const ext = (a, b) => {
          const dx = b[0] - a[0],
            dy = b[1] - a[1],
            l = Math.hypot(dx, dy) || 1;
          return [b[0] + (dx / l) * 8000, b[1] + (dy / l) * 8000];
        };
        if (line.length >= 2 && clippedEnd) line.push(ext(line[line.length - 2], line[line.length - 1]));
        if (line.length >= 2 && clippedStart) line.unshift(ext(line[1], line[0]));
        bankLines.push(line);
      }
    }
  }
  const W = NCELL,
    H = NCELL;
  const barrier = new Uint8Array(W * H);
  const cellOf = ([x, z]) => [Math.floor((x + half) / cfg.cell), Math.floor((z + half) / cfg.cell)];
  const drawBarrier = (a, b) => {
    const [x0, y0] = cellOf(a),
      [x1, y1] = cellOf(b);
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) + 1;
    for (let i = 0; i <= n; i++) {
      const x = Math.round(x0 + ((x1 - x0) * i) / n),
        y = Math.round(y0 + ((y1 - y0) * i) / n);
      if (x >= 0 && y >= 0 && x < W && y < H) barrier[y * W + x] = 1;
    }
  };
  for (const line of bankLines) {
    const g = splitAtBands(cuts, line).map((p) => T(p));
    for (let i = 0; i + 1 < g.length; i++) drawBarrier(g[i], g[i + 1]);
  }
  // the fetch box closes the flood: nothing is known outside it
  {
    const e = 2;
    const ring = [[bx0 + e, by0 + e], [bx1 - e, by0 + e], [bx1 - e, by1 - e], [bx0 + e, by1 - e], [bx0 + e, by0 + e]];
    for (let i = 0; i + 1 < ring.length; i++) {
      const g = splitAtBands(cuts, [ring[i], ring[i + 1]]).map((p) => T(p));
      for (let k = 0; k + 1 < g.length; k++) drawBarrier(g[k], g[k + 1]);
    }
  }
  // jog check: where a line enters a band and where it leaves, the lateral shift the cut makes in it
  let jogMax = 0;
  const longBanks = bankLines.filter((l) => l.length > 20);
  const routeLines = [r.pts.map((p) => [p.x, p.y])];
  for (const c of cuts) {
    const tc = c.cx * c.nx + c.cy * c.ny;
    const jb = bandJog(longBanks, c.nx, c.ny, tc - c.w / 2, tc + c.w / 2);
    const jr = bandJog(routeLines, c.nx, c.ny, tc - c.w / 2, tc + c.w / 2);
    jogMax = Math.max(jogMax, jb);
    if (jb > (cfg.maxBankJog ?? 35)) fail(`cut ${c.name}: a river bank shifts ${jb.toFixed(0)} m sideways across the cut`);
    if (jr > (cfg.maxRouteJog ?? 28)) fail(`cut ${c.name}: the route shifts ${jr.toFixed(0)} m sideways across the cut`);
  }

  if (cmd === "cutopt") {
    cutOpt(cfg, r, landmarksReal, bankLines.filter((l) => l.length > 20));
    return;
  }
  const water = new Uint8Array(W * H); // 1 = water
  const stack = [];
  for (const ll of cfg.water.probes) {
    const [cxl, czl] = cellOf(T(toXY(ll[0], ll[1])));
    if (cxl < 0 || czl < 0 || cxl >= W || czl >= H) {
      warn(`water probe ${ll} is outside the terrain`);
      continue;
    }
    stack.push(czl * W + cxl);
    const before = water.reduce((a, b) => a + b, 0);
    if (barrier[czl * W + cxl]) warn(`probe ${ll} sits on a barrier`);
    while (stack.length) {
      const i = stack.pop();
      if (water[i] || barrier[i]) continue;
      water[i] = 1;
      const x = i % W,
        y = (i / W) | 0;
      if (x > 0) stack.push(i - 1);
      if (x < W - 1) stack.push(i + 1);
      if (y > 0) stack.push(i - W);
      if (y < H - 1) stack.push(i + W);
    }
    console.log(`  probe ${ll}: ${water.reduce((a, b) => a + b, 0) - before} cells`);
  }
  // barrier cells touching water on two sides belong to the water (the division line inside the river)
  const w2 = new Uint8Array(water);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!barrier[i] || water[i]) continue;
      let wet = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx,
          yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < W && yy < H && water[yy * W + xx]) wet++;
      }
      if (wet >= 2) w2[i] = 1;
    }
  // hand-drawn water the OSM polygons lack (the river east of London Bridge is no polygon): rasterised directly
  for (const poly of cfg.water.polys ?? []) {
    const ring = poly.map(([la, lo]) => toXY(la, lo));
    const g = splitAtBands(cuts, [...ring, ring[0]]).map((p) => T(p));
    const x0 = Math.min(...g.map((p) => p[0])),
      x1 = Math.max(...g.map((p) => p[0])),
      y0 = Math.min(...g.map((p) => p[1])),
      y1 = Math.max(...g.map((p) => p[1]));
    const [c0x, c0y] = cellOf([x0, y0]),
      [c1x, c1y] = cellOf([x1, y1]);
    for (let cy = Math.max(0, c0y); cy <= Math.min(H - 1, c1y); cy++)
      for (let cx = Math.max(0, c0x); cx <= Math.min(W - 1, c1x); cx++)
        if (pointInPoly(g, (cx + 0.5) * cfg.cell - half, (cy + 0.5) * cfg.cell - half)) w2[cy * W + cx] = 1;
  }
  if (cfg.water.extendToEdge) {
    // the fetch box ends the river inside the terrain square: run its two ends out to the west and east edges (width of the last
    // 12 cells) so the land splits into a north and a south bank instead of one land with a lake-shaped hole
    let x0 = W,
      x1 = -1;
    for (let i = 0; i < W * H; i++) if (w2[i]) {
      const x = i % W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
    }
    for (const [from, to, dir] of [[x0, 0, -1], [x1, W - 1, 1]]) {
      let ya = H,
        yb = -1;
      for (let y = 0; y < H; y++) for (let x = Math.min(from, from + dir * 11); x <= Math.max(from, from + dir * 11); x++) if (w2[y * W + x]) {
        if (y < ya) ya = y;
        if (y > yb) yb = y;
      }
      for (let y = ya; y <= yb; y++) for (let x = Math.min(from, to); x <= Math.max(from, to); x++) w2[y * W + x] = 1;
    }
  }
  let wcount = 0;
  for (let i = 0; i < W * H; i++) wcount += w2[i];
  console.log(`water: ${((wcount / (W * H)) * 100).toFixed(1)}% of the terrain square`);
  if (wcount / (W * H) > 0.4) fail("the river flood fill leaked (water > 40%)");
  const isWater = (x, z) => {
    const [cx, cz] = cellOf([x, z]);
    return cx >= 0 && cz >= 0 && cx < W && cz < H && w2[cz * W + cx] === 1;
  };
  const landRings = traceLand(w2, W, H, cfg.cell, half, cfg.landMinArea ?? 4000);

  // ---- footprints
  const bj = readJson(dir, "buildings.json");
  const landmarkIds = new Set(cfg.landmarks.filter((l) => l.ref).map((l) => l.ref));
  const routeReal = r.pts.map((p) => [p.x, p.y]);
  const branchReal = r.branches.map((b) => b.pts.map((p) => [p.x, p.y]));
  const dist = (x, y) => Math.min(polyDist(routeReal, x, y), ...branchReal.map((l) => polyDist(l, x, y)));
  const STYLES = ["midrise", "oldtown", "warehouse", "towers"];
  const fps = [];
  const stats = { total: 0, far: 0, water: 0, landmark: 0, tiny: 0, cut: 0, edge: 0, split: 0 };
  const LEVEL = 3.3;
  const heightOf = (t) => {
    const h = parseFloat(t.height);
    if (h > 0) return h;
    const lv = parseFloat(t["building:levels"]);
    return (lv > 0 ? lv : (cfg.defaultLevels ?? 5)) * LEVEL + 1.5;
  };
  const northBank = (cy) => cy > (cfg.riverLineY ?? 0);
  for (const e of bj.elements) {
    const ref = `${e.type}/${e.id}`;
    if (landmarkIds.has(ref)) {
      stats.landmark++;
      continue;
    }
    for (const ring of elementRings(e, toXY)) {
      const pts = dedupe(ring);
      if (pts.length < 3) continue;
      stats.total++;
      const A = Math.abs(area(pts));
      if (A < (cfg.minArea ?? 40)) {
        stats.tiny++;
        continue;
      }
      const c = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]);
      if (dist(c[0], c[1]) > cfg.reach) {
        stats.far++;
        continue;
      }
      if (cuts.some((cc) => overlapsBand(cc, pts))) {
        stats.cut++;
        continue;
      }
      const gc = T(c);
      if (isWater(gc[0], gc[1])) {
        stats.water++;
        continue;
      }
      const t = e.tags ?? {};
      const height = Math.min(heightOf(t), cfg.maxHeight ?? 150);
      const kind = t.building;
      const style =
        height > 45
          ? "towers"
          : ["industrial", "warehouse", "train_station", "transportation", "parking", "retail", "railway"].includes(kind)
            ? "warehouse"
            : t["building:material"] === "brick" || t["building:colour"] === "red"
              ? "midrise"
              : t["building:material"] === "stone" || /church|cathedral|civic|government|public|hotel|office/.test(kind ?? "")
                ? "oldtown"
                : northBank(c[1]) && (Math.abs(Math.floor(c[0] * 7 + c[1] * 3)) % 5 < 3)
                  ? "oldtown"
                  : "midrise";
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
      for (const rr of pieces) {
        if (rr.hb < 1.5) continue;
        const [gx, gz] = T([rr.cx, rr.cy]);
        if (Math.abs(gx) > half - 5 || Math.abs(gz) > half - 5) {
          stats.edge++;
          continue;
        }
        const heading = Math.atan2(Math.cos(rr.th), Math.sin(rr.th));
        fps.push([gx, gz, round(rr.hb * SCALE), round(rr.ha * SCALE), round(heading, 4), round(height * SCALE, 1), style]);
      }
    }
  }
  console.log("buildings:", JSON.stringify(stats), "->", fps.length, "footprints");

  // ---- viaducts (railway bridges near the route)
  const viaducts = [];
  if (fs.existsSync(path.join(dir, "railways.json"))) {
    for (const e of readJson(dir, "railways.json").elements) {
      const g = nullRuns(e.geometry)[0];
      if (!g) continue;
      const pts = g.map((p) => toXY(p.lat, p.lon));
      let piece = [];
      const flush = () => {
        if (piece.length >= 2) {
          const a = T(piece[0]),
            b = T(piece[piece.length - 1]);
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 40) viaducts.push([a[0], a[1], b[0], b[1]]);
        }
        piece = [];
      };
      for (const p of pts) {
        if (dist(p[0], p[1]) < 45 && inBand(cuts, p[0], p[1]) < 0) piece.push(p);
        else flush();
      }
      flush();
    }
  }
  console.log(`viaducts: ${viaducts.length}`);

  // ---- landmarks to the game frame
  const lmOut = [];
  for (const L of landmarksReal) {
    const [gx, gz] = T([L.cx, L.cy]);
    lmOut.push({
      kind: L.lm.kind,
      tier: L.lm.tier ?? "secondary",
      x: gx,
      z: gz,
      heading: round(L.heading, 4),
      halfWidth: round(L.hw * SCALE),
      halfDepth: round(L.hd * SCALE),
      ...(L.lm.passage ? { passage: L.lm.passage } : {}),
      realHeight: L.lm.realHeight,
      realHalfWidth: round(L.hw, 1),
      realHalfDepth: round(L.hd, 1),
    });
  }

  // ---- skyline silhouettes at their real bearings from reference spots (least squares)
  const skyOut = [];
  for (const s of cfg.skyline ?? []) {
    const [sx, sy] = toXY(s.ll[0], s.ll[1]);
    let a11 = 0,
      a12 = 0,
      a22 = 0,
      b1 = 0,
      b2 = 0;
    for (const name of s.refs) {
      const p = r.pts[r.wp[name]];
      const dx = sx - p.x,
        dy = sy - p.y;
      const l = Math.hypot(dx, dy);
      const ux = dx / l,
        uy = dy / l;
      const [gx, gz] = T([p.x, p.y]);
      const m11 = 1 - ux * ux,
        m12 = -ux * uy,
        m22 = 1 - uy * uy;
      a11 += m11;
      a12 += m12;
      a22 += m22;
      b1 += m11 * gx + m12 * gz;
      b2 += m12 * gx + m22 * gz;
    }
    const det = a11 * a22 - a12 * a12;
    let px = (a22 * b1 - a12 * b2) / det,
      pz = (a11 * b2 - a12 * b1) / det;
    const lim = half - 70;
    const m = Math.max(Math.abs(px), Math.abs(pz));
    if (m > lim) {
      px *= lim / m;
      pz *= lim / m;
    }
    skyOut.push({
      kind: s.kind,
      tier: "skyline",
      x: round(px),
      z: round(pz),
      heading: round(((s.headingDeg ?? 0) * Math.PI) / 180, 4),
      halfWidth: round(s.half[0] * SCALE),
      halfDepth: round(s.half[1] * SCALE),
      skyline: true,
      realHeight: s.realHeight,
      realHalfWidth: s.half[0],
      realHalfDepth: s.half[1],
    });
  }

  if (errors.length) {
    console.log("\nBUILD REFUSED:");
    for (const e of errors) console.log("  - " + e);
    if (cmd === "build") process.exitCode = 1;
  }
  console.log(`max bank jog ${jogMax.toFixed(1)} m`);

  if (cmd === "png") {
    const S = 0.5;
    const c = new Canvas(Math.round(NCELL * cfg.cell * S), Math.round(NCELL * cfg.cell * S));
    const px = ([x, z]) => [(x + half) * S, (half - z) * S];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        if (w2[y * W + x]) {
          const [x0, y0] = px([x * cfg.cell - half, (y + 1) * cfg.cell - half]);
          const s = cfg.cell * S;
          c.fillPoly([[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s]], [170, 200, 240]);
        }
    for (const line of bankLines) c.poly(splitAtBands(cuts, line).map((p) => px(T(p))), [0, 0, 0], 1, 1, false);
    for (const f of fps) {
      const co = Math.cos(f[4]),
        si = Math.sin(f[4]);
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => px([f[0] + u * f[2] * co + v * f[3] * si, f[1] - u * f[2] * si + v * f[3] * co]));
      c.fillPoly(corners, f[6] === "towers" ? [150, 90, 90] : f[6] === "oldtown" ? [190, 180, 150] : [180, 140, 120]);
    }
    for (const ring of landRings) c.poly(ring.map(px), [0, 120, 0], 1, 0, true);
    c.poly(simp.map((q) => px(q.g)), [220, 20, 20], 1, 1, true);
    for (const b of branchesOut) c.poly(b.points.map(px), [20, 140, 20], 1, 1, false);
    for (const l of [...lmOut, ...skyOut]) {
      const co = Math.cos(l.heading),
        si = Math.sin(l.heading);
      const rect = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => px([l.x + u * l.halfWidth * co + v * l.halfDepth * si, l.z - u * l.halfWidth * si + v * l.halfDepth * co]));
      c.poly(rect, l.skyline ? [180, 0, 180] : [0, 0, 200], 1, 1, true);
    }
    for (const q of simp) if (q.name) c.dot(...px(q.g), 2, [0, 0, 0]);
    const file = args[0] ?? path.join(root, "plan.png");
    c.write(file);
    console.log(`png: ${file}`);
    return;
  }
  if (errors.length) return;

  // ---- emit
  const P = cfg.prefix;
  const lines = [];
  lines.push(`// GENERATED by scripts/city-osm.mjs (do not edit by hand): node scripts/city-osm.mjs ${cfg.id} build`);
  lines.push("// Map data derived from OpenStreetMap, © OpenStreetMap contributors, available under the Open Database License");
  lines.push("// (ODbL 1.0, https://www.openstreetmap.org/copyright). This file is a derived database under the ODbL.");
  lines.push(
    `// Game frame: real metres from ${cfg.lat0} N ${cfg.lon0} E, the strip cuts removed, minus (${C[0]}, ${C[1]}), times ${SCALE}; heights x ${SCALE}.`,
  );
  lines.push("");
  lines.push(`export const ${P}_SCALE = ${SCALE};`);
  lines.push(`export const ${P}_HEIGHT_SCALE = ${SCALE};`);
  lines.push(`export const ${P}_HALF = ${half};`);
  lines.push(`export const ${P}_LAP_REAL = ${Math.round(lapReal)};`);
  lines.push("");
  lines.push("/** The lap: street points in the game frame, driving order, closed (waypoint name, or empty). */");
  lines.push(`export const ${P}_ROUTE: readonly (readonly [number, number, string])[] = ${JSON.stringify(routeOut)};`);
  lines.push("");
  lines.push("/** Covered stretches of the route: start x, z, end x, z, name (the map turns them into tunnel arcs). */");
  lines.push(`export const ${P}_TUNNELS: readonly (readonly [number, number, number, number, string])[] = ${JSON.stringify(tunnelOut)};`);
  lines.push("");
  lines.push("/** Named bridges on the route: start x, z, end x, z, name (Tower Bridge is its own range for the bascule event). */");
  lines.push(`export const ${P}_BRIDGES: readonly (readonly [number, number, number, number, string])[] = ${JSON.stringify(bridgesOut)};`);
  lines.push("");
  lines.push("/** Optional extra roads (MapDefinition.branches): control points between two main-route waypoints (`from`, `to`). */");
  lines.push(`export const ${P}_BRANCHES: readonly { id: string; from: string; to: string; points: readonly (readonly [number, number])[] }[] = [`);
  for (const b of branchesOut)
    lines.push(`  { id: ${JSON.stringify(b.id)}, from: ${JSON.stringify(b.from)}, to: ${JSON.stringify(b.to)}, points: ${JSON.stringify(b.points)} },`);
  lines.push("];");
  lines.push("");
  lines.push("/** Brick railway viaducts beside the route: start x, z, end x, z. */");
  lines.push(`export const ${P}_VIADUCTS: readonly (readonly [number, number, number, number])[] = ${JSON.stringify(viaducts)};`);
  lines.push("");
  lines.push("/** Land outlines in the game frame (the river is everything else), clipped to the terrain square. */");
  lines.push(`export const ${P}_LAND: readonly { ref: string; ring: [number, number][] }[] = [`);
  landRings.forEach((ring, i) => lines.push(`  { ref: "land${i}", ring: ${JSON.stringify(ring)} },`));
  lines.push("];");
  lines.push("");
  lines.push("/** Landmark fits (LandmarkSpec without heightScale; real* = the real figures for the proportion checks), then skyline silhouettes. */");
  lines.push(`export const ${P}_LANDMARKS = ${JSON.stringify([...lmOut, ...skyOut], null, 1).replace(/\n\s*/g, " ")} as const;`);
  lines.push("");
  lines.push(`/** Building footprints, 7 numbers each: x, z, halfWidth, halfDepth, heading, height, style (${STYLES.map((s, i) => `${i} ${s}`).join(", ")}). */`);
  lines.push(`export const ${P}_FOOTPRINT_STYLES = ${JSON.stringify(STYLES)} as const;`);
  lines.push("// prettier-ignore");
  lines.push(`export const ${P}_FOOTPRINTS: readonly number[] = [`);
  const flat = fps.flatMap((f) => [f[0], f[1], f[2], f[3], f[4], f[5], STYLES.indexOf(f[6])]);
  for (let i = 0; i < flat.length; i += 7 * 8) lines.push("  " + flat.slice(i, i + 7 * 8).join(",") + ",");
  lines.push("];");
  lines.push("");
  lines.push("/** The strip cuts that were applied (real metres): name, bearing of the normal (degrees), width. For the unit checks. */");
  lines.push(`export const ${P}_CUTS = ${JSON.stringify(cuts.map((c) => ({ name: c.name, normalDeg: c.normalDeg, width: c.w })))} as const;`);
  lines.push("");
  const out = path.join(root, "src", "maps", `${cfg.outFile}.ts`);
  fs.writeFileSync(out, lines.join("\n"));
  console.log(
    `wrote ${path.relative(root, out)}: ${routeOut.length} route points, ${landRings.length} land rings, ${fps.length} footprints, ${lmOut.length} landmarks + ${skyOut.length} skyline`,
  );
}

/** Boundary loops of the land cells (1 - water), smoothed and simplified: [x, z] rings in game metres. */
function traceLand(water, W, H, cell, half, minArea) {
  const land = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? (water[y * W + x] ? 0 : 1) : 0);
  // directed boundary edges with land on the left; vertices at cell corners (W+1) x (H+1)
  const next = new Map();
  const vid = (x, y) => y * (W + 1) + x;
  const add = (x0, y0, x1, y1) => {
    const k = vid(x0, y0);
    if (!next.has(k)) next.set(k, []);
    next.get(k).push([x1, y1]);
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!land(x, y)) continue;
      if (!land(x, y - 1)) add(x, y, x + 1, y); // bottom edge, going east (land above = left)
      if (!land(x + 1, y)) add(x + 1, y, x + 1, y + 1); // right edge, going north
      if (!land(x, y + 1)) add(x + 1, y + 1, x, y + 1); // top edge, going west
      if (!land(x - 1, y)) add(x, y + 1, x, y); // left edge, going south
    }
  const rings = [];
  for (const [k0, outs] of next) {
    while (outs.length) {
      const sx = k0 % (W + 1),
        sy = (k0 / (W + 1)) | 0;
      const ring = [[sx, sy]];
      let [cx, cy] = outs.pop();
      let guard = 0;
      while ((cx !== sx || cy !== sy) && guard++ < 4e6) {
        ring.push([cx, cy]);
        const o = next.get(vid(cx, cy));
        if (!o || !o.length) break;
        const px = ring[ring.length - 2][0],
          py = ring[ring.length - 2][1];
        const dx = cx - px,
          dy = cy - py;
        let pick = 0;
        for (let i = 0; i < o.length; i++) {
          const cross = dx * (o[i][1] - cy) - dy * (o[i][0] - cx);
          if (cross > 0) pick = i;
        }
        [cx, cy] = o.splice(pick, 1)[0];
      }
      rings.push(ring);
    }
  }
  const out = [];
  for (const ring of rings) {
    let pts = ring.map(([x, y]) => [x * cell - half, y * cell - half]);
    if (area(pts) < minArea) continue; // holes (negative) and specks
    for (let it = 0; it < 2; it++) {
      const n = pts.length;
      pts = pts.map((p, i) => {
        const a = pts[(i - 1 + n) % n],
          b = pts[(i + 1) % n];
        const onEdge = Math.abs(Math.abs(p[0]) - half) < 1e-6 || Math.abs(Math.abs(p[1]) - half) < 1e-6;
        return onEdge ? p : [0.25 * a[0] + 0.5 * p[0] + 0.25 * b[0], 0.25 * a[1] + 0.5 * p[1] + 0.25 * b[1]];
      });
    }
    let far = 0;
    for (let k = 1; k < pts.length; k++)
      if (Math.hypot(pts[k][0] - pts[0][0], pts[k][1] - pts[0][1]) > Math.hypot(pts[far][0] - pts[0][0], pts[far][1] - pts[0][1])) far = k;
    const s = simplify(pts.slice(0, far + 1), 0.9).concat(simplify([...pts.slice(far), pts[0]], 0.9).slice(1, -1));
    out.push(s.map((p) => [round(p[0], 1), round(p[1], 1)]));
  }
  return out;
}

/** Which strips of a given normal bearing may be cut: scans the centre of a band along its normal and lists the free
 *  intervals (no landmark, bridge, waypoint or sharp corner within the band) with the route crossings there. */
function cutScan(cfg, r, landmarksReal, toXY, args) {
  const normalDeg = Number(args[0] ?? 90);
  const half = Number(args[1] ?? 40); // half band width to test
  const blocked = blockedMap(cfg, r, landmarksReal, normalDeg, half);
  const proj = (x, y) => x * Math.sin((normalDeg * Math.PI) / 180) + y * Math.cos((normalDeg * Math.PI) / 180);
  const list = r.pts;
  const lo = -1800,
    hi = 3000;
  const xs = [];
  for (let t = lo; t <= hi; t += 5) xs.push(t);
  scanReport(blocked, xs, half, normalDeg, list, proj);
  void toXY;
}

/** The positions (5 m steps along the normal) where a band of half width `half` would touch a landmark, bridge, sharp
 *  corner of the route, or a reference waypoint. */
export function blockedMap(cfg, r, landmarksReal, normalDeg, half) {
  const b = (normalDeg * Math.PI) / 180;
  const nx = Math.sin(b),
    ny = Math.cos(b);
  const proj = (x, y) => x * nx + y * ny;
  const blocked = new Map();
  const mark = (a, c, why) => {
    for (let t = Math.floor((a - half - 12) / 5) * 5; t <= c + half + 12; t += 5) blocked.set(t, why);
  };
  for (const L of landmarksReal) {
    const co = Math.cos(L.heading),
      si = Math.sin(L.heading);
    const ps = [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ].map(([u, v]) => proj(L.cx + u * L.hw * co + v * L.hd * si, L.cy - u * L.hw * si + v * L.hd * co));
    mark(Math.min(...ps) - 6, Math.max(...ps) + 6, L.lm.kind);
  }
  const list = r.pts;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (!(cfg.cutOkBridges ?? []).includes(p.street) && (p.bridge || (cfg.bridgeNames ?? []).includes(p.street))) mark(proj(p.x, p.y), proj(p.x, p.y), "bridge " + p.street);
    const back = list.slice(0, i).reverse().find((q) => Math.hypot(q.x - p.x, q.y - p.y) >= 30);
    const fwd = list.slice(i + 1).find((q) => Math.hypot(q.x - p.x, q.y - p.y) >= 30);
    if (back && fwd) {
      const h1 = Math.atan2(p.x - back.x, p.y - back.y);
      const h2 = Math.atan2(fwd.x - p.x, fwd.y - p.y);
      const t = Math.abs((((h2 - h1) * 180) / Math.PI + 540) % 360 - 180);
      if (t > 28) mark(proj(p.x, p.y), proj(p.x, p.y), `corner ${p.street} ${t.toFixed(0)}`);
    }
  }
  const keepWp = new Set([...(cfg.skyline ?? []).flatMap((q) => q.refs), ...cfg.landmarks.flatMap((l) => l.passageRoad ?? [])]);
  for (const [name, i] of Object.entries(r.wp)) if (keepWp.has(name)) mark(proj(list[i].x, list[i].y), proj(list[i].x, list[i].y), "wp " + name);
  for (const bch of r.branches)
    for (const p of [bch.pts[0], bch.pts[bch.pts.length - 1]]) mark(proj(p.x, p.y), proj(p.x, p.y), "branch end");
  return blocked;
}

function scanReport(blocked, xs, half, normalDeg, list, proj) {
  const hi = xs[xs.length - 1];
  let runStart = null;
  const out = [];
  for (const t of xs) {
    if (!blocked.has(t)) runStart ??= t;
    if ((blocked.has(t) || t === hi) && runStart !== null) {
      if (t - runStart >= 10) out.push([runStart, t - 5]);
      runStart = null;
    }
  }
  const crossings = (t) => {
    let n = 0;
    for (let i = 0; i + 1 < list.length; i++) {
      const a = proj(list[i].x, list[i].y),
        c = proj(list[i + 1].x, list[i + 1].y);
      if ((a - t) * (c - t) < 0) n++;
    }
    return n;
  };
  {
    const parts = [];
    let cur = null;
    for (const t of xs) {
      const why = blocked.get(t);
      if (why && (!cur || cur.why !== why)) (cur = { a: t, c: t, why }, parts.push(cur));
      else if (why) cur.c = t;
      else cur = null;
    }
    console.log("blocked: " + parts.map((q) => `${q.a}..${q.c} ${q.why}`).join("; "));
  }
  console.log(`free strips normal ${normalDeg}, half ${half} (offset from lat0/lon0, real metres):`);
  for (const [a, c] of out) {
    const mid = Math.round((a + c) / 2 / 10) * 10;
    console.log(`  ${a}..${c} (${c - a + 1} m wide, usable width ${c - a - 2 * half + 10}) crossings at centre: ${crossings(mid)}`);
  }
}

/** Lateral shift between where a polyline enters a band's first edge and leaves by its second (worst pair). */
function bandJog(lines, nx, ny, t0, t1) {
  let worst = 0;
  for (const line of lines) {
    const ev = [];
    for (let i = 0; i + 1 < line.length; i++) {
      const A = line[i],
        B = line[i + 1];
      const a = A[0] * nx + A[1] * ny,
        b = B[0] * nx + B[1] * ny;
      for (const [edge, which] of [
        [t0, 0],
        [t1, 1],
      ])
        if ((a - edge) * (b - edge) < 0) {
          const u = (a - edge) / (a - b);
          ev.push({ i, u, which, x: A[0] + (B[0] - A[0]) * u, y: A[1] + (B[1] - A[1]) * u });
        }
    }
    ev.sort((p, q) => p.i - q.i || p.u - q.u);
    for (let k = 0; k + 1 < ev.length; k++) {
      if (ev[k].which === ev[k + 1].which) continue;
      const dx = ev[k + 1].x - ev[k].x,
        dy = ev[k + 1].y - ev[k].y;
      worst = Math.max(worst, Math.abs(dx * ny - dy * nx));
    }
  }
  return worst;
}

/** Looks for the widest cut in each region of the lap: over bearings and widths, free of landmarks / bridges / corners,
 *  with the lateral jog of the banks and of the route inside the limits. Prints the best few per region. */
function cutOpt(cfg, r, landmarksReal, banks) {
  const route = [r.pts.map((p) => [p.x, p.y])];
  const regions = cfg.cutRegions ?? [];
  const found = regions.map(() => []);
  const [dLo, dHi] = cfg.cutDegrees ?? [60, 120];
  for (let deg = dLo; deg <= dHi; deg += cfg.cutDegStep ?? 3) {
    const bb = (deg * Math.PI) / 180,
      nx = Math.sin(bb),
      ny = Math.cos(bb);
    for (const W of cfg.cutWidths ?? [320, 280, 240, 200, 160, 120]) {
      const blocked = blockedMap(cfg, r, landmarksReal, deg, W / 2);
      for (let t = -1800; t <= 3000; t += 10) {
        if (blocked.has(t)) continue;
        const jb = bandJog(banks, nx, ny, t - W / 2, t + W / 2);
        if (jb > (cfg.maxBankJog ?? 35)) continue;
        const jr = bandJog(route, nx, ny, t - W / 2, t + W / 2);
        if (jr > (cfg.maxRouteJog ?? 28)) continue;
        const x = t * ny; // northing of the band centre on the line through the origin
        regions.forEach((rg, i) => x >= rg[0] && x <= rg[1] && found[i].push({ W, deg, t, x: Math.round(x), jb: Math.round(jb), jr: Math.round(jr) }));
      }
    }
  }
  regions.forEach((rg, i) => {
    found[i].sort((a, b) => b.W - a.W || a.jb + a.jr - (b.jb + b.jr));
    console.log(`region ${rg}: ` + found[i].slice(0, cfg.cutShow ?? 6).map((f) => `W${f.W} deg${f.deg} x${f.x} t${f.t} jog ${f.jb}/${f.jr}`).join(" | "));
  });
}
