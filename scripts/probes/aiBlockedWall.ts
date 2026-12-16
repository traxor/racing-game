// Case `wall`: a hard bot at a standstill beside the road with its nose 1 m from the nearest solid thing, facing it.
import type { RaceSession } from "../../src/race/RaceSession";
import type { SolidObstacle } from "../../src/track/TrackLayout";
import { DT, ai, botCounters, botRecoveryState, f, isForbidden, forbiddenRanges, makeSession, r1, wrap, type Ctx } from "./aiBlockedLib";

export const WALL_MAPS = ["canal-quarter", "skyline-loop", "container-port", "stockholm"];
const FRACS = [0.1, 0.3, 0.5, 0.7, 0.9];

function inContour(x: number, z: number, c: readonly { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const a = c[i]!;
    const b = c[j]!;
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** A solid-thing test: a tree / rock / building footprint, or the area outside the drivable boundary. */
export function makeSolidTest(s: RaceSession): (x: number, z: number) => string | null {
  const obs = s.track.obstacles as readonly SolidObstacle[];
  const cont = s.track.boundary;
  // boundary[0] is the outer loop; the rest are islands (the drivable area is inside the outer loop and outside every island)
  const cells = new Map<number, number[]>();
  const CELL = 40;
  const key = (ix: number, iz: number): number => ix * 100003 + iz;
  obs.forEach((o, i) => {
    const ext = Math.max(o.radius, o.halfAlong ?? 0, (o.length ?? 0) / 2) * 1.5 + 1;
    for (let ix = Math.floor((o.x - ext) / CELL); ix <= Math.floor((o.x + ext) / CELL); ix++)
      for (let iz = Math.floor((o.z - ext) / CELL); iz <= Math.floor((o.z + ext) / CELL); iz++) {
        const k = key(ix, iz);
        const a = cells.get(k);
        if (a) a.push(i);
        else cells.set(k, [i]);
      }
  });
  return (x, z) => {
    for (const i of cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const o = obs[i]!;
      const dx = x - o.x;
      const dz = z - o.z;
      if (o.kind === "building" || (o.halfAlong !== undefined && o.kind === "rock")) {
        const h = o.heading ?? 0;
        const c = Math.cos(h);
        const sn = Math.sin(h);
        if (Math.abs(dx * c - dz * sn) <= o.radius && Math.abs(dx * sn + dz * c) <= (o.halfAlong ?? o.radius)) return o.kind;
      } else if (Math.hypot(dx, dz) <= o.radius) return o.kind;
    }
    if (cont.length) {
      if (!inContour(x, z, cont[0]!)) return "boundary";
      for (let k = 1; k < cont.length; k++) if (inContour(x, z, cont[k]!)) return "boundary";
    }
    return null;
  };
}

export interface WallResult {
  map: string;
  spot: number;
  arc: number;
  side: "right" | "left";
  solid: string;
  distFromRoadEdgeM: number;
  skipped?: string;
  outcome?: "recovered" | "reset" | "timeout";
  secondsToRacing40?: number | null;
  unstuckAttempts?: number;
  recoveryEntries?: Record<string, number>;
  contacts?: number;
  contactsAfterFirstRecovery?: number;
  resets?: number;
  healthLost?: number;
}

export async function wallMap(ctx: Ctx, mapId: string, log: (l: string) => void): Promise<WallResult[]> {
  const s = await makeSession(ctx, mapId, { racers: [ai("bot", "hard")] });
  const L = s.track.length;
  const solid = makeSolidTest(s);
  const forb = forbiddenRanges(s, mapId);
  const carLen = s.racers[0]!.spec.length;
  const out: WallResult[] = [];
  for (const [si, frac] of FRACS.entries()) {
    let found: { arc: number; side: 1 | -1; hit: number; kind: string; cx: number; cz: number; heading: number; hw: number } | null = null;
    for (let step = 0; step < 60 && !found; step++) {
      const arc = wrap(frac * L + step * 12, L);
      if (isForbidden(forb, arc, L)) continue;
      const sp = s.track.spotAt(arc, 0, 0);
      const hw = s.track.halfWidthAt(s.track.nearest(sp.position).index);
      const h = sp.heading;
      for (const side of [1, -1] as const) {
        const rx = Math.cos(h) * side;
        const rz = -Math.sin(h) * side;
        let hit = -1;
        let kind = "";
        for (let u = hw + 0.5; u < hw + 25; u += 0.25) {
          const k = solid(sp.position.x + rx * u, sp.position.z + rz * u);
          if (k) {
            hit = u;
            kind = k;
            break;
          }
        }
        if (hit < 0) continue;
        const uc = hit - 1.0 - carLen / 2;
        if (uc < 0.5) continue;
        const cx = sp.position.x + rx * uc;
        const cz = sp.position.z + rz * uc;
        // the car footprint must be free of solids (centre and the four corners; the nose is 1 m short of the wall)
        let free = true;
        for (const [al, ac] of [[0, 0], [carLen / 2, 0.95], [carLen / 2, -0.95], [-carLen / 2, 0.95], [-carLen / 2, -0.95]] as const) {
          if (solid(cx + rx * al + rz * ac, cz + rz * al - rx * ac)) free = false;
        }
        if (!free || s.track.isOpenWater(cx, cz)) continue;
        found = { arc, side, hit, kind, cx, cz, heading: Math.atan2(rx, rz), hw };
        break;
      }
    }
    if (!found) {
      const r: WallResult = { map: mapId, spot: si, arc: Math.round(frac * L), side: "right", solid: "-", distFromRoadEdgeM: NaN, skipped: "no solid thing within 25 m of the road edge near this lap position" };
      out.push(r);
      log(`${mapId.padEnd(15)} spot ${si} @~${r.arc}m: SKIPPED (${r.skipped})`);
      continue;
    }
    const d = s.debug;
    d.reset({ laps: 3 });
    (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
    d.teleportCar(0, found.cx, found.cz, found.heading, 0, true);
    let sn = d.snapshot();
    const t0 = sn.tick;
    const c0 = botCounters(s, 0);
    const hp0 = sn.racers[0]!.health;
    let lastHp = hp0;
    let cool = 0;
    let contacts = 0;
    let contactsAfter = 0;
    let firstRec = false;
    let done: number | null = null;
    for (let k = 0; k < Math.round(60 / DT); k++) {
      sn = d.advance(DT);
      const t = (sn.tick - t0) * DT;
      const r = sn.racers[0]!;
      cool -= DT;
      if (r.health < lastHp - 0.5 && cool <= 0 && !r.wrecked) {
        contacts++;
        if (firstRec) contactsAfter++;
        cool = 0.4;
      }
      lastHp = r.health;
      const rec = botRecoveryState(s, 0);
      if (rec !== "racing" && rec !== "?") firstRec = true;
      if (t > 1 && rec === "racing" && r.speedKmh > 40 && !r.wrecked) {
        done = t;
        break;
      }
    }
    const c1 = botCounters(s, 0);
    const entries: Record<string, number> = {};
    for (const key of Object.keys(c1.recoveryEntries)) {
      const dl = c1.recoveryEntries[key]! - (c0.recoveryEntries[key] ?? 0);
      if (dl > 0 && key !== "racing") entries[key] = dl;
    }
    const resets = c1.resets - c0.resets;
    const res: WallResult = {
      map: mapId,
      spot: si,
      arc: Math.round(found.arc),
      side: found.side === 1 ? "right" : "left",
      solid: found.kind,
      distFromRoadEdgeM: r1(found.hit - found.hw),
      outcome: resets > 0 ? "reset" : done === null ? "timeout" : "recovered",
      secondsToRacing40: done === null ? null : r1(done),
      unstuckAttempts: c1.unstuck - c0.unstuck,
      recoveryEntries: entries,
      contacts,
      contactsAfterFirstRecovery: contactsAfter,
      resets,
      healthLost: r1(hp0 - sn.racers[0]!.health),
    };
    out.push(res);
    log(`${mapId.padEnd(15)} spot ${si} @${String(res.arc).padStart(4)}m ${res.side.padEnd(5)} ${res.solid.padEnd(8)} edge+${f(res.distFromRoadEdgeM)}m: ${res.outcome!.padEnd(9)} ${res.secondsToRacing40 === null ? "-" : f(res.secondsToRacing40) + "s"} unstuck ${res.unstuckAttempts} contacts ${res.contacts} (after recovery began ${res.contactsAfterFirstRecovery}) resets ${res.resets} hp-${f(res.healthLost, 0)} rec ${JSON.stringify(res.recoveryEntries)}`);
  }
  s.dispose();
  return out;
}
