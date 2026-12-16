// Cases `slow`, `carriers`, `tide`, `zones`.
import type { BotDifficulty } from "../../src/ai/types";
import type { RaceSession } from "../../src/race/RaceSession";
import { getMap } from "../../src/maps";
import type { ForceZoneSpec } from "../../src/maps/types";
import { bodyCount, bodyDims } from "../../src/race/worldEventMath";
import {
  DT, SAMPLE_DT, SAMPLE_TICKS, ai, arcOf, boxesOverlap, botCounters, f, lineOffsetFn, makeSession, packSpec, pickSpots, placeRacer, posOf, r1, r2, wrap, wrapHalf,
  type Ctx,
} from "./aiBlockedLib";

// ================================================================================================ slow
export interface SlowResult {
  map: string;
  difficulty: string;
  startArc: number;
  passedS: number | null; // seconds until the bot is >= 10 m ahead of the slow car
  followS: number; // seconds spent behind it within 40 m
  leadMeanKmh: number;
  botMinKmh: number;
  touched: boolean;
  healthLost: number;
  resets: number;
}

export async function slowCase(ctx: Ctx, mapId: string, difficulty: BotDifficulty, log: (l: string) => void): Promise<SlowResult[]> {
  const out: SlowResult[] = [];
  const s = await makeSession(ctx, mapId, { racers: [ai("bot", difficulty), { name: "slow", control: "autopilot", carClass: "striker", autopilotSpeedKmh: 60 }] });
  const L = s.track.length;
  const lineOff = await lineOffsetFn(s.track);
  // 12 evenly spread starts round the lap (a flying start 80 m ahead of each)
  for (let k = 0; k < 12; k++) {
    const d = s.debug;
    d.reset({ laps: 3 });
    (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
    const a0 = (k + 0.5) * (L / 12);
    placeRacer(s, 1, a0 + 60, lineOff(a0 + 60), 60 / 3.6);
    placeRacer(s, 0, a0, lineOff(a0), 20);
    let sn = d.snapshot();
    const t0 = sn.tick;
    const c0 = botCounters(s, 0);
    const hp0 = sn.racers[0]!.health;
    let passed: number | null = null;
    let follow = 0;
    let leadSum = 0;
    let n = 0;
    let minV = Infinity;
    let touched = false;
    for (let k = 0; k < Math.round(45 / DT); k++) {
      sn = d.advance(DT);
      const t = (sn.tick - t0) * DT;
      const a = arcOf(s.track, posOf(sn.racers[0]!)).arc;
      const b = arcOf(s.track, posOf(sn.racers[1]!)).arc;
      const gap = wrapHalf(a - b, L);
      leadSum += sn.racers[1]!.speedKmh;
      n++;
      if (k > 60) minV = Math.min(minV, sn.racers[0]!.speedKmh);
      if (gap < 0 && gap > -40) follow += DT;
      if (k % 6 === 0 && s.racers[0] && (sn.racers[0]!.health < hp0 || false)) touched = true;
      if (gap >= 10) {
        passed = t;
        break;
      }
    }
    const c1 = botCounters(s, 0);
    const r: SlowResult = {
      map: mapId,
      difficulty,
      startArc: Math.round(a0),
      passedS: passed === null ? null : r1(passed),
      followS: r1(follow),
      leadMeanKmh: r1(leadSum / Math.max(1, n)),
      botMinKmh: r1(minV),
      touched: touched || sn.racers[0]!.health < hp0,
      healthLost: r1(hp0 - sn.racers[0]!.health),
      resets: c1.resets - c0.resets,
    };
    out.push(r);
    log(`${mapId.padEnd(14)} ${difficulty.padEnd(6)} start ${String(r.startArc).padStart(4)}m ${r.passedS === null ? "NOT PASSED in 45 s" : "passed in " + f(r.passedS) + "s"}  followed ${f(r.followS)}s  lead ${f(r.leadMeanKmh, 0)} km/h  bot min ${f(r.botMinKmh, 0)}  hp-${f(r.healthLost, 0)} resets ${r.resets}`);
  }
  s.dispose();
  return out;
}

// ================================================================================================ carriers
export interface CarrierResult {
  seed: number;
  laps: number;
  simSeconds: number;
  finishers: number;
  carrierOverlaps: number; // distinct overlaps (episodes) of a bot's footprint and a carrier's
  carrierNear1m: number; // distinct episodes within 1 m of a carrier footprint (footprints grown by 1 m)
  carrierHitBots: number; // bots with at least one overlap
  stoppedNearCrossingS: number; // sum over bots of time < 5 km/h within 20 m (lap distance) of a carrier crossing
  stopEpisodes: number;
  longestStopS: number;
  carrierTimeActiveS: number;
  resets: number;
  unstuck: number;
  crossings: number[];
}

export async function carriersCase(ctx: Ctx, seed: number, log: (l: string) => void): Promise<CarrierResult> {
  const racers = packSpec("hard");
  const s = await makeSession(ctx, "container-port", { racers, gridSeed: seed });
  const d = s.debug;
  d.reset({ laps: 3 });
  const L = s.track.length;
  const wh = s.worldHazards as unknown as { events: { id: string; kind: string; index: number; lethal: boolean; crossings: { distance: number }[] }[]; eventBodies: { node: { position: { x: number; y: number; z: number }; rotationQuaternion: { y: number; w: number } | null }; parked: boolean }[][] } | null;
  const carrierEvents = (wh?.events ?? []).filter((e) => e.kind === "train" && !e.lethal);
  const crossings = carrierEvents.flatMap((e) => e.crossings.map((c) => c.distance));
  const N = racers.length;
  const overlapNow = new Uint8Array(N);
  const nearNow = new Uint8Array(N);
  const hitBot = new Uint8Array(N);
  let overlaps = 0;
  let near1 = 0;
  const stopRun = new Float64Array(N);
  let stoppedS = 0;
  let episodes = 0;
  let longest = 0;
  let activeS = 0;
  let sn = d.snapshot();
  const t0 = sn.tick;
  const done = new Uint8Array(N);
  while (true) {
    sn = d.advance(SAMPLE_TICKS * DT);
    const t = (sn.tick - t0) * DT;
    const parts: { x: number; z: number; yaw: number; hx: number; hz: number }[] = [];
    for (const e of carrierEvents) {
      const bodies = wh!.eventBodies[e.index] ?? [];
      const re = wh!.events[e.index] as never;
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i]!;
        if (b.parked) continue;
        const dm = bodyDims(re, i);
        const q = b.node.rotationQuaternion;
        parts.push({ x: b.node.position.x, z: b.node.position.z, yaw: q ? 2 * Math.atan2(q.y, q.w) : 0, hx: dm.hx, hz: dm.hz });
      }
    }
    if (parts.length) activeS += SAMPLE_DT;
    for (let i = 0; i < N; i++) {
      const r = sn.racers[i]!;
      if (r.finished) done[i] = 1;
      if (done[i]) {
        stopRun[i] = 0;
        continue;
      }
      const sp = s.racers[i]!.spec;
      let ov = false;
      let nr = false;
      for (const p of parts) {
        if (boxesOverlap(r.pos[0], r.pos[2], r.heading, sp.length, sp.width, p.x, p.z, p.yaw, p.hz * 2, p.hx * 2)) ov = true;
        if (boxesOverlap(r.pos[0], r.pos[2], r.heading, sp.length, sp.width, p.x, p.z, p.yaw, p.hz * 2 + 2, p.hx * 2 + 2)) nr = true;
      }
      if (ov && !overlapNow[i]) {
        overlaps++;
        hitBot[i] = 1;
      }
      if (nr && !nearNow[i]) near1++;
      overlapNow[i] = ov ? 1 : 0;
      nearNow[i] = nr ? 1 : 0;
      const a = arcOf(s.track, posOf(r)).arc;
      const nearX = crossings.some((c) => Math.abs(wrapHalf(a - c, L)) < 20);
      if (!r.wrecked && nearX && r.speedKmh < 5) {
        stoppedS += SAMPLE_DT;
        if (stopRun[i] === 0) episodes++;
        stopRun[i]! += SAMPLE_DT;
        longest = Math.max(longest, stopRun[i]!);
      } else stopRun[i] = 0;
    }
    if (done.every((x) => x) || t >= 240) break;
  }
  let resets = 0;
  let unstuck = 0;
  for (let i = 0; i < N; i++) {
    const c = botCounters(s, i);
    resets += c.resets;
    unstuck += c.unstuck;
  }
  const res: CarrierResult = {
    seed,
    laps: 3,
    simSeconds: r1((sn.tick - t0) * DT),
    finishers: done.reduce((p, c) => p + c, 0),
    carrierOverlaps: overlaps,
    carrierNear1m: near1,
    carrierHitBots: hitBot.reduce((p, c) => p + c, 0),
    stoppedNearCrossingS: r1(stoppedS),
    stopEpisodes: episodes,
    longestStopS: r1(longest),
    carrierTimeActiveS: r1(activeS),
    resets,
    unstuck,
    crossings: crossings.map(Math.round),
  };
  log(`carriers seed ${seed}: ${res.simSeconds}s fin ${res.finishers}/8 overlaps ${res.carrierOverlaps} (bots ${res.carrierHitBots}) within1m ${res.carrierNear1m} stopped<5km/h within 20 m of a crossing ${res.stoppedNearCrossingS}s in ${res.stopEpisodes} episodes (longest ${res.longestStopS}s) carriers moving ${res.carrierTimeActiveS}s resets ${res.resets} unstuck ${res.unstuck}`);
  s.dispose();
  void bodyCount;
  return res;
}

// ================================================================================================ tide
export interface RangeRun {
  map: string;
  difficulty: string;
  variant: string; // pre | mid | post | static | natural
  range: [number, number];
  surfaceReadings: string; // track.surfaceAt in the middle of the range at start / end
  phasesActive: string[];
  aquaplaneOnsetKmh: number;
  enteredAtS: number | null;
  speedAtEntryKmh: number | null;
  meanKmh: number | null;
  maxKmh: number | null;
  aboveOnsetS: number;
  newFloodMeanKmh: number | null; // mean speed over the cells of the range that are not puddle in the map as built (the ones the tide adds)
  newFloodAboveOnsetS: number; // seconds above the onset speed on a cell that is puddle now but was not before the phase
  spins: number;
  offRoadS: number;
  contacts: number;
  healthLost: number;
  wrecks: number;
  resets: number;
}

function surfaceRead(s: RaceSession, mid: number): string {
  try {
    return String(s.track.surfaceAt(mid));
  } catch {
    return "?";
  }
}

export async function rangeRun(
  ctx: Ctx,
  mapId: string,
  difficulty: BotDifficulty,
  variant: "pre" | "mid" | "post" | "static" | "natural",
  range: [number, number],
  phaseId: string | null,
): Promise<RangeRun> {
  const s = await makeSession(ctx, mapId, { racers: [ai("bot", difficulty)] });
  const L = s.track.length;
  const d = s.debug;
  d.reset({ laps: 3 });
  (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
  const lineOff = await lineOffsetFn(s.track);
  const [from, to] = [wrap(range[0], L), wrap(range[1], L)];
  const len = wrap(to - from, L);
  const mid = wrap(from + len / 2, L);
  const onset = (s.racers[0]!.spec as unknown as { wet?: { aquaplaneKmh?: number } }).wet?.aquaplaneKmh ?? NaN;
  // 300 m before the range, but never across the start line (a lap-triggered phase would fire by itself)
  const startArc = from - 300 >= 5 ? from - 300 : 5;
  const baseDry = new Map<number, boolean>(); // 2 m cells of the range: not puddle before any phase fired
  for (let a = from; a <= from + len; a += 2) baseDry.set(Math.round(a / 2), surfaceRead(s, wrap(a, L)) !== "puddle");
  if (variant !== "natural") placeRacer(s, 0, startArc, lineOff(startArc), 30);
  if (variant === "post" && phaseId) d.firePhase(phaseId);
  const reading0 = surfaceRead(s, mid);
  const edge0 = surfaceRead(s, wrap(from + 10, L));
  let sn = d.snapshot();
  const t0 = sn.tick;
  const c0 = botCounters(s, 0);
  const hp0 = sn.racers[0]!.health;
  let firedMid = false;
  let enteredAt: number | null = null;
  let speedAtEntry: number | null = null;
  let sum = 0;
  let n = 0;
  let mx = 0;
  let above = 0;
  let nfSum = 0;
  let nfN = 0;
  let nfAbove = 0;
  let spins = 0;
  let spinCool = 0;
  let offRoad = 0;
  let contacts = 0;
  let lastHp = hp0;
  let hitCool = 0;
  let wrecks = 0;
  let wasWrecked = false;
  const cap = variant === "natural" ? 400 : 70;
  for (let k = 0; k < Math.round(cap / DT); k++) {
    sn = d.advance(DT);
    const t = (sn.tick - t0) * DT;
    const r = sn.racers[0]!;
    const a = arcOf(s.track, posOf(r)).arc;
    const rel = wrapHalf(a - from, L);
    if (variant === "mid" && phaseId && !firedMid && rel >= -150) {
      d.firePhase(phaseId);
      firedMid = true;
    }
    const inR = rel >= 0 && rel <= len;
    if (inR) {
      if (enteredAt === null) {
        enteredAt = t;
        speedAtEntry = r.speedKmh;
      }
      sum += r.speedKmh;
      n++;
      mx = Math.max(mx, r.speedKmh);
      if (r.speedKmh > onset && surfaceRead(s, a) === "puddle") above += DT;
      if (baseDry.get(Math.round((from + rel) / 2))) {
        nfSum += r.speedKmh;
        nfN++;
        if (r.speedKmh > onset && surfaceRead(s, a) === "puddle") nfAbove += DT;
      }
    }
    if (rel >= -50 && rel <= len + 80) {
      if (r.wheelsOffRoad > 0) offRoad += DT;
      if (spinCool > 0) spinCool -= DT;
      if (Math.abs(r.slipAngle) > 0.7 && r.speedKmh > 20 && spinCool <= 0 && !r.wrecked) {
        spins++;
        spinCool = 1.5;
      }
      hitCool -= DT;
      if (r.health < lastHp - 0.5 && hitCool <= 0) {
        contacts++;
        hitCool = 0.4;
      }
      if (r.wrecked && !wasWrecked) wrecks++;
    }
    lastHp = r.health;
    wasWrecked = r.wrecked;
    if (rel > len + 80 || r.finished) break;
  }
  const c1 = botCounters(s, 0);
  const res: RangeRun = {
    map: mapId,
    difficulty,
    variant,
    range: [Math.round(from), Math.round(to)],
    surfaceReadings: `${reading0} -> ${surfaceRead(s, mid)}; edge+10 ${edge0} -> ${surfaceRead(s, wrap(from + 10, L))}`,
    phasesActive: (() => {
      try {
        return d.coursePhases().active;
      } catch {
        return [];
      }
    })(),
    aquaplaneOnsetKmh: onset,
    enteredAtS: enteredAt === null ? null : r1(enteredAt),
    speedAtEntryKmh: speedAtEntry === null ? null : r1(speedAtEntry),
    meanKmh: n ? r1(sum / n) : null,
    maxKmh: n ? r1(mx) : null,
    aboveOnsetS: r2(above),
    newFloodMeanKmh: nfN ? r1(nfSum / nfN) : null,
    newFloodAboveOnsetS: r2(nfAbove),
    spins,
    offRoadS: r2(offRoad),
    contacts,
    healthLost: r1(hp0 - sn.racers[0]!.health),
    wrecks,
    resets: c1.resets - c0.resets,
  };
  s.dispose();
  return res;
}

export function rangeLine(r: RangeRun): string {
  return `${r.map.padEnd(13)} ${r.difficulty.padEnd(6)} ${r.variant.padEnd(7)} range ${r.range[0]}-${r.range[1]} surf ${r.surfaceReadings} entry ${r.enteredAtS ?? "-"}s@${r.speedAtEntryKmh ?? "-"} mean ${r.meanKmh ?? "-"} max ${r.maxKmh ?? "-"} km/h (onset ${f(r.aquaplaneOnsetKmh, 0)}) above-onset-in-puddle ${r.aboveOnsetS}s | tide-added cells: mean ${r.newFloodMeanKmh ?? "-"} km/h, above onset ${r.newFloodAboveOnsetS}s | spins ${r.spins} off-road ${r.offRoadS}s contacts ${r.contacts} hp-${r.healthLost} wrecks ${r.wrecks} resets ${r.resets}`;
}

export async function tideCase(ctx: Ctx, mapId: string, log: (l: string) => void): Promise<RangeRun[]> {
  const map = getMap(mapId)!;
  const out: RangeRun[] = [];
  const tide = (map.phases ?? []).find((p) => p.id === "tide");
  const sc = tide?.changes.find((c) => (c as { kind: string }).kind === "surface") as { from: number; to: number; surface: string } | undefined;
  if (!tide || !sc) throw new Error(`${mapId}: no tide phase`);
  const range: [number, number] = [sc.from, sc.to];
  for (const difficulty of ["expert", "easy"] as BotDifficulty[]) {
    for (const v of ["pre", "mid", "post"] as const) {
      const r = await rangeRun(ctx, mapId, difficulty, v, range, "tide");
      out.push(r);
      log(rangeLine(r));
    }
  }
  // control: a puddle that is in the map from the start (the bots plan for it)
  const probe = await makeSession(ctx, mapId, { racers: [ai("bot", "hard")] });
  const stat = probe.track.surfaces.find((x) => x.kind === "puddle");
  probe.dispose();
  if (stat) {
    for (const difficulty of ["expert", "easy"] as BotDifficulty[]) {
      const r = await rangeRun(ctx, mapId, difficulty, "static", [stat.from, stat.to], null);
      out.push(r);
      log(rangeLine(r));
    }
  } else log(`${mapId}: no static puddle range in the map (no dry-planned control)`);
  if (mapId === "long-haul") {
    for (const difficulty of ["expert", "easy"] as BotDifficulty[]) {
      const r = await rangeRun(ctx, mapId, difficulty, "natural", range, "tide");
      out.push(r);
      log(rangeLine(r));
    }
  }
  return out;
}

// ================================================================================================ zones
export interface ZoneRun {
  map: string;
  zone: string;
  difficulty: string;
  withZones: boolean;
  distance: number;
  extentAlong: number;
  extentAcross: number;
  waitS: number;
  maxLevel: number;
  closestM: number; // closest approach to the zone centre in the road frame (along, across)
  levelAtClosest: number;
  meanKmh: number;
  maxLatSpeedMs: number; // max |sideways speed| of the car within 60 m of the zone centre
  insideActiveS: number;
  maxDevM: number; // max |lateral - line| while inside the zone volume (road frame box) and level > 0.05
  meanDevM: number;
  offRoadS: number; // wheels off the road, inside, active
  contacts: number;
  healthLost: number;
  airborneS: number; // fewer than 3 wheels grounded, inside the window
  wrecked: boolean;
  windowS: number;
  reached: boolean;
  resets: number;
}

function zoneExtents(z: ForceZoneSpec): { along: number; across: number } {
  if (z.shape === "box") return { along: z.size[0], across: z.size[1] };
  const ax = z.axis ?? "across";
  if (ax === "along") return { along: z.size[0] + z.size[1], across: z.size[1] };
  if (ax === "across") return { along: z.size[1], across: z.size[0] + z.size[1] };
  return { along: z.size[1], across: z.size[1] };
}
function dutyAt(z: ForceZoneSpec, t: number): number {
  if (z.external) return NaN;
  const d = z.duty;
  if (!d) return 1;
  const period = d.period;
  const x = (((t - (d.offset ?? 0)) % period) + period) % period;
  const on = d.onFraction * period;
  if (x >= on) return 0;
  if (d.gust) {
    const sn = Math.sin((Math.PI * x) / on);
    return sn * sn;
  }
  return 1;
}

export async function zoneRun(s: RaceSession, mapId: string, zi: number, difficulty: BotDifficulty, withZones: boolean, waitS: number, lineOff: (a: number) => number): Promise<ZoneRun> {
  const base = getMap(mapId)!;
  const zs = base.forceZones![zi]!;
  const L = s.track.length;
  const d = s.debug;
  d.reset({ laps: 3 });
  (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
  const ext = zoneExtents(zs);
  if (waitS > 0) d.advance(waitS);
  const startArc = zs.distance - 300;
  placeRacer(s, 0, startArc, lineOff(startArc), 25);
  let sn = d.snapshot();
  const t0 = sn.tick;
  const tw = (t0 * DT);
  const c0 = botCounters(s, 0);
  const hp0 = sn.racers[0]!.health;
  let inside = 0;
  let devMax = 0;
  let devSum = 0;
  let devN = 0;
  let off = 0;
  let contacts = 0;
  let lastHp = hp0;
  let hitCool = 0;
  let air = 0;
  let maxLevel = 0;
  let wrecked = false;
  let tOut: number | null = null;
  let closest = Infinity;
  let lvlClosest = 0;
  let spSum = 0;
  let spN = 0;
  let latV = 0;
  for (let k = 0; k < Math.round(60 / DT); k++) {
    sn = d.advance(DT);
    const t = (sn.tick - t0) * DT;
    const r = sn.racers[0]!;
    const a = arcOf(s.track, posOf(r));
    const rel = wrapHalf(a.arc - zs.distance, L);
    let lvl = 0;
    if (withZones) {
      try {
        lvl = d.forceZones().find((z) => z.id === zs.id)?.level ?? 0;
      } catch {
        lvl = dutyAt(zs, tw + t);
      }
    }
    maxLevel = Math.max(maxLevel, lvl);
    const cd = Math.hypot(rel, a.lateral - zs.lateral);
    if (cd < closest) {
      closest = cd;
      lvlClosest = lvl;
    }
    if (Math.abs(rel) < 60) {
      spSum += r.speedKmh;
      spN++;
      latV = Math.max(latV, Math.abs(r.lateralSpeed));
    }
    const inVol = Math.abs(rel) <= ext.along + 2 && Math.abs(a.lateral - zs.lateral) <= ext.across + 1;
    if (rel >= -60 && rel <= ext.along + 60) {
      hitCool -= DT;
      if (r.health < lastHp - 0.5 && hitCool <= 0) {
        contacts++;
        hitCool = 0.4;
      }
      if (r.wheelsGrounded < 3) air += DT;
    }
    lastHp = r.health;
    if (r.wrecked) wrecked = true;
    if (inVol && (lvl > 0.05 || !withZones)) {
      inside += DT;
      const dev = Math.abs(a.lateral - lineOff(a.arc));
      devMax = Math.max(devMax, dev);
      devSum += dev;
      devN++;
      if (r.wheelsOffRoad > 0) off += DT;
    }
    if (rel >= ext.along + 150) {
      tOut = t;
      break;
    }
  }
  const c1 = botCounters(s, 0);
  const res: ZoneRun = {
    map: mapId,
    zone: zs.id,
    difficulty,
    withZones,
    distance: Math.round(zs.distance),
    extentAlong: ext.along,
    extentAcross: ext.across,
    waitS: r1(waitS),
    maxLevel: r2(maxLevel),
    closestM: r1(closest),
    levelAtClosest: r2(lvlClosest),
    meanKmh: r1(spN ? spSum / spN : 0),
    maxLatSpeedMs: r2(latV),
    insideActiveS: r2(inside),
    maxDevM: r2(devMax),
    meanDevM: r2(devN ? devSum / devN : 0),
    offRoadS: r2(off),
    contacts,
    healthLost: r1(hp0 - sn.racers[0]!.health),
    airborneS: r2(air),
    wrecked,
    windowS: r2(tOut ?? 60),
    reached: tOut !== null,
    resets: c1.resets - c0.resets,
  };
  return res;
}

/** The wait that puts the zone at the middle of an on window when the bot arrives `tArrive` s after the placement. */
export function waitFor(zs: ForceZoneSpec, tArrive: number): number {
  const d = zs.duty;
  if (!d || zs.external) return 0;
  const on = d.onFraction * d.period;
  const want = on / 2; // seconds into the on window
  let w = want - tArrive + (d.offset ?? 0);
  w = ((w % d.period) + d.period) % d.period;
  if (w < 3) w += d.period; // let the bot's own grid run settle before the teleport
  return w;
}

export interface ZonePair {
  zone: string;
  difficulty: string;
  zoned: ZoneRun;
  control: ZoneRun;
  deltaHp: number;
  deltaWindowS: number;
}

export async function zonesCase(ctx: Ctx, mapId: string, difficulty: BotDifficulty, log: (l: string) => void, only?: string): Promise<ZonePair[]> {
  const base = getMap(mapId)!;
  const out: ZonePair[] = [];
  const ctlS = await makeSession(ctx, mapId, { racers: [ai("bot", difficulty)], mapObj: { ...base, forceZones: [] } });
  const zonS = await makeSession(ctx, mapId, { racers: [ai("bot", difficulty)] });
  const lineOff = await lineOffsetFn(ctlS.track);
  const L = ctlS.track.length;
  for (const [zi, zs] of (base.forceZones ?? []).entries()) {
    if (only && !only.split(",").includes(zs.id)) continue;
    // the time from the placement (300 m before the zone) to the zone centre, without zones, to put the zone's on window under the bot
    const dd = ctlS.debug;
    dd.reset({ laps: 3 });
    placeRacer(ctlS, 0, zs.distance - 300, lineOff(zs.distance - 300), 25);
    let tz = 0;
    for (let k = 0; k < Math.round(40 / DT); k++) {
      const sn = dd.advance(DT);
      tz += DT;
      if (wrapHalf(arcOf(ctlS.track, posOf(sn.racers[0]!)).arc - zs.distance, L) >= 0) break;
    }
    const w = waitFor(zs, tz);
    const control = await zoneRun(ctlS, mapId, zi, difficulty, false, w, lineOff);
    const zoned = await zoneRun(zonS, mapId, zi, difficulty, true, w, lineOff);
    const pair: ZonePair = { zone: zs.id, difficulty, zoned, control, deltaHp: r1(zoned.healthLost - control.healthLost), deltaWindowS: r2(zoned.windowS - control.windowS) };
    out.push(pair);
    log(`${mapId.padEnd(21)} ${zs.id.padEnd(9)} ${difficulty.padEnd(6)} wait ${f(w, 0).padStart(3)}s level ${zoned.maxLevel} (at closest ${zoned.levelAtClosest}) closest ${zoned.closestM}m inside-active ${zoned.insideActiveS}s | dev max ${zoned.maxDevM}m mean ${zoned.meanDevM}m (ctl ${control.maxDevM}/${control.meanDevM}) offroad ${zoned.offRoadS}s (ctl ${control.offRoadS}) contacts ${zoned.contacts} (ctl ${control.contacts}) hp- ${zoned.healthLost} (ctl ${control.healthLost}) airborne ${zoned.airborneS}s (ctl ${control.airborneS}) v ${zoned.meanKmh} (ctl ${control.meanKmh}) max side speed ${zoned.maxLatSpeedMs} m/s (ctl ${control.maxLatSpeedMs}) window ${zoned.windowS}s (ctl ${control.windowS}, d ${pair.deltaWindowS}) wrecked ${zoned.wrecked}/${control.wrecked} resets ${zoned.resets}/${control.resets}`);
  }
  ctlS.dispose();
  zonS.dispose();
  return out;
}

void SAMPLE_DT;
