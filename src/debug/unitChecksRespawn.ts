// Unit suites for the v28 wreck respawn (docs/PLAN-v28-respawn.md): the road anchor rules and the respawn spot maths on a
// synthetic straight road (track/roadAnchor.ts, pure), and spawn protection on CarHealth (every damage entry returns 0 while
// protected and works again after; a reset clears it). The drive tests live in `respawn:` (src/debug/respawnScenarios.ts).
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import { DamageLedger } from "../race/DamageLedger";
import { filterDmgEvents } from "../server/dmgEvents";
import type { NetEvent } from "../net/protocol";
import { gateWindow, inFlightZone, respawnSpot, anchorSample, wpIndexAt, windowOffset } from "../track/roadAnchor";
import type { AnchorContext, AnchorSample, AnchorTrack, FlightZones, RoadAnchor } from "../track/roadAnchor";
import type { NearestResult } from "../track/TrackLayout";
import { CarHealth } from "../vehicle/Damage";
import type { DamageEvent, HitSpec } from "../vehicle/Damage";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const L = 1000;
const HW = 8;
const GATES = [{ distance: 0 }, { distance: 300 }, { distance: 600 }, { distance: 850 }];

/** A straight road along +z, looped at L: waypoints every 5 m, half-width 8, flat. */
const road: AnchorTrack = {
  length: L,
  waypoints: Array.from({ length: 200 }, (_, i) => new Vector3(0, 0, i * 5)),
  halfWidthAt: () => HW,
  spotAt: (d, lateral) => ({ position: new Vector3(lateral, 0, ((d % L) + L) % L), heading: 0 }),
};

const near = (z: number, lateral = 0, height = 0): NearestResult => ({
  index: Math.round((((z % L) + L) % L) / 5) % 200,
  distance: Math.abs(lateral),
  lateral,
  progress: (((z % L) + L) % L) / L,
  heading: 0,
  height,
});

const good = (over: Partial<AnchorSample> = {}): AnchorSample => ({
  x: 0,
  y: 0,
  z: 0,
  upY: 1,
  wheelsGrounded: 4,
  wrecked: false,
  sunk: false,
  waterDepth: 0,
  ...over,
});

const ctx = (
  win: { from: number; to: number },
  zones: FlightZones = [],
  holeAt?: AnchorContext["holeAt"],
): AnchorContext => ({ track: road, window: win, zones, holeAt });

const fresh = (): RoadAnchor => ({ dist: -1, lateral: -1, y: -1 });

function anchorRules(r: UnitRecorder): void {
  const R = TUNING.respawn;
  const win = { from: 0, to: 300 };
  const a = fresh();
  r.ok("upright, grounded, on the road, in gate order: updates", anchorSample(near(120, 2), good(), ctx(win), a));
  r.eq("... and writes the lap distance, lateral and deck height", a, { dist: 120, lateral: 2, y: 0 });

  const keep = fresh();
  const no = (name: string, s: AnchorSample, n: NearestResult, c = ctx(win)): void =>
    r.ok(name, !anchorSample(n, s, c, keep) && keep.dist === -1);
  no("a wrecked car keeps the old anchor", good({ wrecked: true }), near(120));
  no("a car falling through / sunk in ice keeps it", good({ sunk: true }), near(120));
  no("a tumbling car (up.y <= 0.8) keeps it", good({ upY: 0.7 }), near(120));
  no("fewer than 3 wheels grounded keeps it", good({ wheelsGrounded: 2 }), near(120));
  r.ok("3 wheels grounded is enough", anchorSample(near(120), good({ wheelsGrounded: 3 }), ctx(win), fresh()));
  no("deep water keeps it", good({ waterDepth: R.maxWaterM + 0.1 }), near(120));

  // the kerb margin
  const edge = HW - R.edgeMarginM;
  no("on the kerb (beyond halfWidth - margin): off road, old anchor kept", good(), near(120, edge + 0.1));
  r.ok("just inside the margin: updates", anchorSample(near(120, edge - 0.1), good(), ctx(win), fresh()));
  no("on the grass: old anchor kept", good(), near(120, 20));

  // deck level at a crossover: the nearest waypoint is on another deck 11 m up
  no(
    "the car is 11 m below the deck the waypoint is on (street under an expressway)",
    good({ y: 0 }),
    near(120, 0, 11),
  );
  r.ok("the car on that deck updates", anchorSample(near(120, 0, 11), good({ y: 11.3 }), ctx(win), fresh()));

  // gate order
  no("a shortcut: a car at 700 with the gate state 0..300 keeps the old anchor", good(), near(700));
  r.ok("within the slack past the next gate (320 of 0..300)", anchorSample(near(320), good(), ctx(win), fresh()));
  no("beyond the slack (340)", good(), near(340));
  no("behind the last passed gate (990 of 0..300)", good(), near(990));
  const grid = gateWindow(GATES, -1, 0, L);
  r.eq("on the grid the window starts 60 m before the line and ends at it", grid, { from: -R.startBackM, to: 0 });
  r.ok("on the grid, behind the line: updates", anchorSample(near(990), good(), ctx(grid), fresh()));
  no("on the grid, 500 m ahead: no", good(), near(500), ctx(grid));
  const lastLeg = gateWindow(GATES, 3, 0, L);
  r.eq("after the last gate the window runs to the lap line", lastLeg, { from: 850, to: 1000 });
  r.ok("just past the line (still next gate 0, armed): updates", anchorSample(near(20), good(), ctx(lastLeg), fresh()));
  r.eq("gate window mid-lap", gateWindow(GATES, 1, 2, L), { from: 300, to: 600 });
  r.near("windowOffset wraps over the line", windowOffset(lastLeg, 10, L), 160);

  // flight zones
  const zones: FlightZones = [[100, 140]];
  no("inside a ramp flight zone: no", good(), near(120), ctx(win, zones));
  r.ok("outside it: yes", anchorSample(near(160), good(), ctx(win, zones), fresh()));
  r.ok("zone padding and wrapping", inFlightZone([[990, 1010]], 5, L) && !inFlightZone([[100, 140]], 150, L));

  // ice holes
  no(
    "on an ice hole: no",
    good({ x: 1, z: 120 }),
    near(120),
    ctx(win, [], (x, z) => Math.hypot(x - 1, z - 120) < 4),
  );
  r.eq(
    "waypoint index of a lap distance wraps",
    [wpIndexAt(road, 0), wpIndexAt(road, 1002), wpIndexAt(road, -3)],
    [0, 0, 199],
  );
}

function spotRules(r: UnitRecorder): void {
  const R = TUNING.respawn;
  const win = { from: 0, to: 300 };
  const anchor = (dist: number, lateral = 0): RoadAnchor => ({ dist, lateral, y: 0 });
  const base = respawnSpot(anchor(200, 2), ctx(win));
  r.eq(
    "backed off by backM along the road, facing the road direction, lateral kept",
    [base?.dist, base?.lateral, base?.spot.heading],
    [200 - R.backM, 2, 0],
  );
  r.eq(
    "... the spot is on the road at that distance",
    [base?.spot.position.x, base?.spot.position.z],
    [2, 200 - R.backM],
  );
  // v31 Container Port: a lane shut by a container is left for the open one (the other piece at the same distance)
  const redirected = respawnSpot({ ...anchor(200), piece: 0 }, { ...ctx(win), openRoute: (piece, d) => (piece === 0 && d > 100 ? 1 : -1) });
  r.eq("a shut lane: the respawn takes the other piece", redirected?.piece, 1);
  r.eq("an open lane is kept", respawnSpot({ ...anchor(200), piece: 0 }, { ...ctx(win), openRoute: () => -1 })?.piece, 0);
  r.eq("clamped inside the edge margin", respawnSpot(anchor(200, 7.9), ctx(win))?.lateral, HW - R.edgeMarginM);
  r.eq("clamped on the left too", respawnSpot(anchor(200, -9), ctx(win))?.lateral, -(HW - R.edgeMarginM));
  r.eq("never behind the last passed gate", respawnSpot(anchor(5), ctx(win))?.dist, 0);
  r.eq(
    "... a next-gate anchor within the slack backs off normally",
    respawnSpot(anchor(320), ctx(win))?.dist,
    320 - R.backM,
  );
  r.eq(
    "a stale anchor outside the gate window: no spot (the caller falls back to the gate)",
    respawnSpot(anchor(700), ctx(win)),
    null,
  );

  // wrap over the lap line
  const lastLeg = gateWindow(GATES, 3, 0, L);
  r.eq("past the line the back-off crosses it: 5 m past -> 997", respawnSpot(anchor(5), ctx(lastLeg))?.dist, 997);
  const grid = gateWindow(GATES, -1, 0, L);
  r.eq("on the grid it never goes behind the grid window (anchor 990)", respawnSpot(anchor(990), ctx(grid))?.dist, 982);

  // flight zone: steps back in backM increments
  const zone: FlightZones = [[170, 195]];
  const z = respawnSpot(anchor(200), ctx(win, zone));
  r.eq("a flight zone behind the anchor: steps back out of it (zone pad included)", [z?.dist, z?.steps], [160, 4]);

  // cars
  const car = { cars: [{ x: 2, z: 192 }], discs: [] };
  const c = respawnSpot(anchor(200, 2), ctx(win), car);
  r.eq("a car on the spot: another lateral at the same distance", [c?.dist, c?.steps], [192, 0]);
  r.ok("... clear of it", Math.hypot((c?.spot.position.x ?? 0) - 2, (c?.spot.position.z ?? 0) - 192) >= R.clearM);
  const wall = { cars: [-4, -2, 0, 2, 4].map((x) => ({ x, z: 192 })), discs: [] };
  r.eq("a car on every lateral: steps back", respawnSpot(anchor(200, 2), ctx(win), wall)?.steps, 1);

  // hazards
  const mine = { cars: [], discs: [{ x: 2, z: 192, r: 2 }] };
  const m = respawnSpot(anchor(200, 2), ctx(win), mine);
  r.ok(
    "a mine / strip / slick on the spot is avoided",
    m !== null && Math.hypot(m.spot.position.x - 2, m.spot.position.z - 192) >= 2 + R.hazardClearM,
  );

  // ice holes
  const hole = respawnSpot(
    anchor(200, 2),
    ctx(win, [], (x, zz, pad) => Math.hypot(x - 2, zz - 192) < 3 + pad),
  );
  r.ok(
    "an ice hole on the spot is avoided",
    hole !== null && Math.hypot(hole.spot.position.x - 2, hole.spot.position.z - 192) >= 3 + R.hazardClearM,
  );

  // nothing free
  r.eq("everything blocked up to maxBackM: no spot (fallback)", respawnSpot(anchor(200), ctx(win, [[100, 250]])), null);
}

// ------------------------------------------------------------------ protection

const hit = (hp: number, extra: Partial<HitSpec> = {}): HitSpec => ({
  hp,
  fromAngleDeg: 0,
  kind: "missile",
  partGain: 1,
  ...extra,
});

function protection(r: UnitRecorder): void {
  const S = TUNING.respawn.protectS;
  const h = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  h.startProtect(S);
  r.ok("startProtect sets protectLeft", h.protectLeft === S);
  const events: DamageEvent[] = [];
  r.eq("applyHit: nothing lost, nothing absorbed", h.applyHit(hit(30, { source: 2, item: "missile" })), {
    lost: 0,
    absorbed: 0,
  });
  r.eq("... health and parts untouched", [h.health, h.parts.reduce((a, b) => a + b, 0)], [100, 0]);
  h.drainDamageEvents(events);
  r.eq(
    "... the hit is recorded as immune (lost 0, source kept, no wreck)",
    events.map((e) => [e.source, e.lost, e.absorbed, e.wrecked, e.immune === true]),
    [[2, 0, 0, false, true]],
  );
  h.absorb = (_a, hp) => Math.max(0, hp - 20);
  h.applyHit(hit(30));
  r.ok("a shield does not soak (and is not hurt) by an immune hit", h.health === 100);
  h.absorb = null;
  r.eq("damage(): 0", h.damage(40), 0);
  h.puncture(10, 3);
  r.eq("puncture: 0", h.health, 100);
  h.setPart(6, 0);
  h.damageParts(50, [1, 1, 1, 1, 1, 1, 1], 1);
  r.eq(
    "damageParts: nothing",
    h.parts.reduce((a, b) => a + b, 0),
    0,
  );
  h.drainDamageEvents(events);
  h.impact(40); // a head-on crash, dv 40 m/s
  r.eq("impact (a hard crash): 0, no event", [h.health, h.damageEvents.length], [100, 0]);
  h.water(1.5, 1);
  r.eq("deep water: 0", [h.health, h.parts[6]], [100, 0]);
  h.knockLeft = 2;
  h.knockAir = true;
  h.roofTick(-1, false, true);
  r.eq("the roof landing: 0", h.health, 100);
  h.knockLeft = 0;

  // the state carries the timer
  const snap = h.getState();
  const h2 = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  h2.setState(snap);
  r.near("getState / setState round trip protectLeft", h2.protectLeft, S);

  // it runs down per tick, and everything works again after
  const dt = TUNING.sim.fixedDt;
  const ticks = Math.round(S / dt);
  for (let i = 0; i < ticks - 1; i++) h.protectTick(dt);
  r.ok("still protected one tick before the end", h.protectLeft > 0);
  r.eq("... and a hit still does nothing", h.applyHit(hit(30)).lost, 0);
  h.protectTick(dt);
  r.eq("protection over after protectS", h.protectLeft, 0);
  h.drainDamageEvents(events);
  const after = h.applyHit(hit(30));
  r.eq("a hit costs HP again", [after.lost, h.health], [30, 70]);
  r.ok(
    "... and parts",
    h.parts.some((p) => p > 0),
  );
  r.ok("damage() works again", h.damage(10) === 10);
  h.drainDamageEvents(events);
  r.ok("... the event is no longer immune", events.every((e) => e.immune !== true) && events.length > 0);

  // reset ends it
  const g = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  g.startProtect(S);
  g.reset();
  r.eq("reset (restore) clears the protection", g.protectLeft, 0);

  // a wrecked car cannot be protected into immortality: protection never stops a wreck state that already exists
  const w = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  w.applyHit(hit(100));
  w.checkWreck();
  r.ok("setup: wrecked", w.wrecked);
}

function ledgerAndWire(r: UnitRecorder): void {
  const led = new DamageLedger(3, () => false);
  const e: DamageEvent = {
    source: 1,
    item: "missile",
    lost: 0,
    absorbed: 0,
    kind: "missile",
    wrecked: false,
    immune: true,
  };
  led.record(0, e);
  const s = led.stats(1);
  r.eq("an immune hit is no hit dealt (0 dealt, 0 hits, 0 blocked)", [s.dealt, s.hits, s.blocked], [0, 0, 0]);
  r.eq("... and nothing taken", led.stats(0).taken, 0);

  type Dmg = Extract<NetEvent, { type: "dmg" }>;
  const dmg = (over: Partial<Dmg> = {}): NetEvent => ({
    type: "dmg",
    tick: 1,
    car: 0,
    src: 1,
    hp: 0,
    ab: 0,
    k: 0,
    ...over,
  });
  const kept = filterDmgEvents([dmg({ im: 1 })], 0) as Dmg[];
  r.eq(
    "an immune dmg event survives the per-slot filter (im kept)",
    kept.map((e) => e.im),
    [1],
  );
  r.eq("... a plain empty one is still dropped", filterDmgEvents([dmg()], 0).length, 0);
}

export function respawnSuites(): UnitSuite[] {
  return [
    { name: "unit: respawn anchor rules (kerb, gate order, flight zone, ice hole, deck)", run: anchorRules },
    { name: "unit: respawn spot (back-off, clamping, cars, hazards, gate, fallback)", run: spotRules },
    { name: "unit: spawn protection (every damage entry, timer, reset)", run: protection },
    { name: "unit: spawn protection ledger and dmg wire", run: ledgerAndWire },
  ];
}
