// Route from OSM ways for scripts/city-osm.mjs: a road graph from roads.json, waypoints snapped to named ways, shortest
// paths between them (cheaper on the streets the config names, one-way streets respected).
import fs from "node:fs";
import path from "node:path";

export function projector(cfg) {
  const kx = 111320 * Math.cos((cfg.lat0 * Math.PI) / 180);
  const ky = 110570;
  return {
    toXY: (lat, lon) => [(lon - cfg.lon0) * kx, (lat - cfg.lat0) * ky],
    toLL: (x, y) => [cfg.lat0 + y / ky, cfg.lon0 + x / kx],
  };
}

const CLASS_COST = {
  motorway: 1,
  trunk: 1,
  primary: 1,
  secondary: 1,
  tertiary: 1.25,
  unclassified: 1.5,
  residential: 1.8,
  living_street: 3,
  service: 4,
  pedestrian: 5,
};
const classCost = (hw) => CLASS_COST[hw?.replace(/_link$/, "")] ?? 2;

class Heap {
  constructor() {
    this.a = [];
  }
  push(k, v) {
    const a = this.a;
    a.push([k, v]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}

export function loadRoadGraph(cfg, dir) {
  const { toXY } = projector(cfg);
  const j = JSON.parse(fs.readFileSync(path.join(dir, "roads.json"), "utf8"));
  const xy = new Map(); // node id -> [x, y]
  const adj = new Map(); // node id -> [{ to, len, way, fwd }]
  const ways = new Map();
  for (const e of j.elements) {
    if (e.type !== "way" || !e.geometry || e.geometry.length < 2) continue;
    ways.set(e.id, e);
    const t = e.tags ?? {};
    let ow = t.oneway === "yes" || t.junction === "roundabout" ? 1 : t.oneway === "-1" ? -1 : 0;
    if (cfg.ignoreOneway?.(t)) ow = 0;
    e.ow = ow;
    for (let i = 0; i < e.nodes.length; i++) xy.set(e.nodes[i], toXY(e.geometry[i].lat, e.geometry[i].lon));
    for (let i = 0; i + 1 < e.nodes.length; i++) {
      const a = e.nodes[i],
        b = e.nodes[i + 1];
      const len = Math.hypot(xy.get(a)[0] - xy.get(b)[0], xy.get(a)[1] - xy.get(b)[1]);
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push({ to: b, len, way: e.id, against: ow === -1 });
      adj.get(b).push({ to: a, len, way: e.id, against: ow === 1 });
    }
  }
  // keep only the biggest connected component (stray pieces of footway-like roads would trap a snap)
  const comp = new Map();
  let bestComp = -1,
    bestSize = 0;
  let cid = 0;
  for (const id of adj.keys()) {
    if (comp.has(id)) continue;
    const stack = [id];
    comp.set(id, cid);
    let size = 0;
    while (stack.length) {
      const u = stack.pop();
      size++;
      for (const e of adj.get(u)) if (!comp.has(e.to)) (comp.set(e.to, cid), stack.push(e.to));
    }
    if (size > bestSize) (bestSize = size), (bestComp = cid);
    cid++;
  }
  for (const id of [...xy.keys()]) if (comp.get(id) !== bestComp) xy.delete(id);
  return { xy, adj, ways };
}

/** Nearest graph node to (x, y) on a way named like one of `streets`, with a one-way-aware flow along `dir` (unit vector
 *  of travel): the node must be enterable from behind and leavable ahead (so the router picks the right carriageway). */
function snap(g, x, y, streets, dir) {
  const flowOK = (id) => {
    let out = !dir,
      inn = !dir;
    const p = g.xy.get(id);
    for (const e of g.adj.get(id) ?? []) {
      const q = g.xy.get(e.to);
      if (!q) continue;
      const bx = q[0] - p[0],
        by = q[1] - p[1];
      const l = Math.hypot(bx, by) || 1;
      const along = (bx * dir?.[0] + by * dir?.[1]) / l;
      if (!dir) continue;
      if (!e.against && along > 0.3) out = true; // can leave ahead
      // arrives from behind: the edge n -> b is marked wrong-way when b -> n is the legal direction
      if ((e.against || g.ways.get(e.way).ow === 0) && along < -0.3) inn = true;
    }
    return out && inn;
  };
  let best = null,
    bd = Infinity,
    bestAny = null,
    bdAny = Infinity;
  for (const [id, p] of g.xy) {
    const d = Math.hypot(p[0] - x, p[1] - y);
    if (d < bdAny) {
      bdAny = d;
      bestAny = id;
    }
    if (d < bd && streets.length) {
      const named = g.adj.get(id)?.some((e) => streets.includes(g.ways.get(e.way).tags?.name));
      if (named && flowOK(id)) {
        bd = d;
        best = id;
      }
    }
  }
  if (best !== null && bd < 120) return { id: best, d: bd };
  return { id: bestAny, d: bdAny };
}

function dijkstra(g, from, to, streets, offStreet = 3.5, wrongWay = 30, label = "") {
  const dist = new Map([[from, 0]]);
  const prev = new Map();
  const h = new Heap();
  h.push(0, from);
  while (h.size) {
    const [d, u] = h.pop();
    if (d > (dist.get(u) ?? Infinity)) continue;
    if (u === to) break;
    for (const e of g.adj.get(u) ?? []) {
      const w = g.ways.get(e.way);
      const name = w.tags?.name;
      let c = e.len * classCost(w.tags?.highway);
      if (!streets.includes(name)) c *= offStreet;
      if (e.against) c *= wrongWay;
      const nd = d + c;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        prev.set(e.to, { u, way: e.way });
        h.push(nd, e.to);
      }
    }
  }
  if (!dist.has(to)) throw new Error(`route: no path (${label})`);
  const out = [];
  for (let n = to; n !== from; ) {
    const p = prev.get(n);
    out.push({ node: n, way: p.way });
    n = p.u;
  }
  out.push({ node: from, way: null });
  return out.reverse();
}

/**
 * Routes a list of waypoints ({ ll, street, also?, name? }) over the graph. Returns the node chain with per-edge tags.
 * `closed`: the last waypoint routes back to the first.
 */
export function routeWaypoints(cfg, g, wps, closed, label) {
  const { toXY } = projector(cfg);
  const snaps = wps.map((w, k) => {
    if (w.node) return { id: w.node, d: 0 };
    const [x, y] = toXY(w.ll[0], w.ll[1]);
    // direction of travel here: from the previous waypoint to the next
    const pw = wps[(k - 1 + wps.length) % wps.length];
    const nw = wps[(k + 1) % wps.length];
    const [px, py] = k === 0 && !closed ? [x, y] : toXY(pw.ll?.[0] ?? w.ll[0], pw.ll?.[1] ?? w.ll[1]);
    const [nx, ny] = k === wps.length - 1 && !closed ? [x, y] : toXY(nw.ll?.[0] ?? w.ll[0], nw.ll?.[1] ?? w.ll[1]);
    const dl = Math.hypot(nx - px, ny - py);
    const dir = w.dirDeg !== undefined
      ? [Math.sin((w.dirDeg * Math.PI) / 180), Math.cos((w.dirDeg * Math.PI) / 180)]
      : dl > 1 ? [(nx - px) / dl, (ny - py) / dl] : null;
    const s = snap(g, x, y, [w.street, ...(w.also ?? [])].filter(Boolean), dir);
    if (s.d > 60) console.log(`  warning ${label}: waypoint "${w.name ?? w.street}" snapped ${s.d.toFixed(0)} m away`);
    return s;
  });
  const chain = [];
  const legCount = closed ? wps.length : wps.length - 1;
  const wpAt = [];
  for (let i = 0; i < legCount; i++) {
    const a = wps[i];
    const b = wps[(i + 1) % wps.length];
    const streets = [a.street, b.street, ...(a.also ?? []), ...(a.legStreets ?? [])].filter(Boolean);
    const path = dijkstra(g, snaps[i].id, snaps[(i + 1) % wps.length].id, streets, a.offStreet ?? 3.5, 30, `${label}: ${a.name} -> ${b.name}`);
    wpAt.push(i === 0 ? 0 : chain.length - 1);
    for (let k = i === 0 ? 0 : 1; k < path.length; k++) chain.push(path[k]);
    if (i === 0) chain[0].way = null;
  }
  wpAt.push(chain.length - 1);
  return { chain, wpAt, snaps };
}
