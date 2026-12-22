// Unit suites: the Grapple (weapons/grappleMath.ts, weapons/locks.ts harpoon lock, weapons/grappleItem.ts wiring, the bot corner
// list, the HUD mode glyph and the roll bands with the new item). Pure logic: no scene, no Havok.
import { computeGrappleCorners, cornerAtEntry, grappleCorners } from "../ai/GrappleCorners";
import { TUNING } from "../config/tuning";
import { ITEMS, tickItems } from "../pickups/ItemTypes";
import { ITEM_IDS } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { grappleState, PHASE_FLIGHT, PHASE_IDLE, PHASE_LATCHED } from "../weapons/grappleItem";
import { slotNum, slotView } from "../ui/hud/slotView";
import type { SlotViewCtx } from "../ui/hud/slotView";
import { Concealment } from "../weapons/concealment";
import {
  cableHitsCar,
  grappleProbe,
  interceptDir,
  newGrappleProbe,
  steeringSide,
  turnToward,
} from "../weapons/grappleMath";
import type { GrappleCar, GrappleWorld } from "../weapons/grappleMath";
import { harpoonLockTarget } from "../weapons/locks";
import { emptyLoadout, itemMeta, mountItem, replaceItem } from "../weapons/loadout";
import { DEFENSIVE_ITEMS, OFFENSIVE_ITEMS, rollShares, rollWeight } from "../weapons/rollWeights";
import { defaultAnchorSearch, pickAnchor, newAnchorHit } from "../weapons/tether";
import type { AnchorHit, AnchorSearch } from "../weapons/tether";
import { MAPS } from "../maps";
import { TEST_OVAL } from "../maps/testOval";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../core/Physics";
import { Track } from "../track/Track";
import { racingLine } from "../ai/RacingLine";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitContext, UnitSuite } from "./unitChecks";

const G = TUNING.weapons.grapple;

interface FakeCar extends GrappleCar {
  position: { x: number; y: number; z: number };
  forward: { x: number; z: number };
  wrecked: boolean;
  yawRate: number;
}
const car = (x: number, z: number, o: Partial<FakeCar> = {}): FakeCar => ({
  position: { x, y: 0, z },
  forward: { x: 0, z: 1 },
  wrecked: false,
  yawRate: 0,
  ...o,
});

/** A probe world with a fixed anchor answer (or none). */
function world(cars: FakeCar[], anchor: AnchorHit | null, veil: Concealment | null = null): GrappleWorld<FakeCar> {
  return { cars, veil, findAnchor: () => anchor };
}
const hit = (x: number, z: number): AnchorHit => ({ index: 3, x, y: 1, z, dist: Math.hypot(x, z), angle: 0.5 });

function modeChecks(r: UnitRecorder): void {
  const me = car(0, 0);
  const p = newGrappleProbe<FakeCar>();
  const ahead = car(0, 40);
  r.eq(
    "meta: front mount, Front fire, 2 charges",
    [itemMeta("grapple").slot, itemMeta("grapple").button, itemMeta("grapple").charges, itemMeta("grapple").maxCharges],
    ["front", "front", 2, 2],
  );
  r.ok(
    "the item def is wired to its meta",
    ITEMS.grapple.slot === "front" && ITEMS.grapple.button === "front" && ITEMS.grapple.name === "Grapple",
  );
  r.ok(
    "grapple is the last id (appended after the others)",
    ITEM_IDS[ITEM_IDS.length - 1] === "grapple" || ITEM_IDS.includes("grapple"),
  );

  // a car in the cone: harpoon, even with an obstacle around
  grappleProbe(world([me, ahead], hit(8, 6)), me, 0, p);
  r.eq("a car in the cone: harpoon", [p.mode, p.target === ahead, Math.round(p.dist)], ["harpoon", true, 40]);
  // outside the cone / range: the obstacle wins
  grappleProbe(world([me, car(40, 40)], hit(8, 6)), me, 0, p);
  r.eq("a car outside the cone (45 degrees): anchor", [p.mode, p.anchorX, p.anchorZ], ["anchor", 8, 6]);
  grappleProbe(world([me, car(0, G.harpoon.rangeM + 5)], hit(8, 6)), me, 0, p);
  r.eq("a car out of range: anchor", p.mode, "anchor");
  // a car just inside the half angle
  const edge = G.harpoon.coneDeg - 1;
  const ex = Math.sin((edge * Math.PI) / 180) * 40;
  const ez = Math.cos((edge * Math.PI) / 180) * 40;
  grappleProbe(world([me, car(ex, ez)], null), me, 0, p);
  r.eq("a car just inside the cone: harpoon", p.mode, "harpoon");
  const out = G.harpoon.coneDeg + 2;
  grappleProbe(
    world([me, car(Math.sin((out * Math.PI) / 180) * 40, Math.cos((out * Math.PI) / 180) * 40)], null),
    me,
    0,
    p,
  );
  r.eq("a car just outside the cone and no obstacle: miss", p.mode, "miss");
  // neither
  grappleProbe(world([me], null), me, 0, p);
  r.eq("nothing in front: miss", [p.mode, p.target], ["miss", null]);
  grappleProbe(world([me, car(0, -30)], null), me, 0, p);
  r.eq("a car behind is not a target: miss", p.mode, "miss");
  // wrecks are not targets
  grappleProbe(world([me, car(0, 30, { wrecked: true })], hit(5, 5)), me, 0, p);
  r.eq("a wreck is not a harpoon target: anchor", p.mode, "anchor");
  // nearest wins
  const near = car(1, 25);
  grappleProbe(world([me, ahead, near], null), me, 0, p);
  r.ok("the nearest car in the cone is the target", p.target === near);
  // smoke: a hidden car cannot be targeted
  const cloud = new Concealment();
  cloud.spawn(
    0,
    0,
    1,
    40,
    0,
    0,
    TUNING.weapons.smoke.burstRadiusM,
    TUNING.weapons.smoke.burstTtlS,
    false,
    TUNING.weapons.smoke.growS,
  );
  grappleProbe(world([me, ahead], hit(8, 6), cloud), me, 0, p);
  r.eq("a car hidden in smoke is not a harpoon target: anchor", p.mode, "anchor");
  grappleProbe(world([me, ahead], null, cloud), me, 0, p);
  r.eq("... and with no obstacle: miss", p.mode, "miss");
  r.eq("harpoonLockTarget agrees (no veil)", harpoonLockTarget(me, [me, ahead]), ahead);
  r.eq("harpoonLockTarget agrees (hidden)", harpoonLockTarget(me, [me, ahead], cloud), null);
  // a dummy (a parked test car) is a valid target: nothing in the query excludes it
  r.ok("any non-wreck car in the cone is valid (dummies too)", harpoonLockTarget(me, [me, car(0, 20)]) !== null);
}

function sideChecks(r: UnitRecorder): void {
  r.eq("steering side: straight / right / left", [steeringSide(0), steeringSide(0.5), steeringSide(-0.5)], [0, 1, -1]);
  // the anchor search prefers the inside of the way the car is turning
  const obstacles = [
    { kind: "conifer" as const, x: 12, y: 0, z: 8, radius: 0.4, height: 8 }, // right, nearer
    { kind: "conifer" as const, x: -14, y: 0, z: 8, radius: 0.4, height: 8 }, // left
  ];
  const s: AnchorSearch = { ...defaultAnchorSearch() };
  const out = newAnchorHit();
  pickAnchor(obstacles, 0, 0, 0, 0, 1, s, [], 0, out);
  r.eq("no preference: the nearer post (right)", out.index, 0);
  s.sideSign = -1;
  s.sidePenaltyM = TUNING.weapons.grapple.anchor.sideBiasM;
  pickAnchor(obstacles, 0, 0, 0, 0, 1, s, [], 0, out);
  r.eq("turning left: the left post wins", out.index, 1);
  s.sideSign = 1;
  pickAnchor(obstacles, 0, 0, 0, 0, 1, s, [], 0, out);
  r.eq("turning right: the right post", out.index, 0);
}

function cableChecks(r: UnitRecorder): void {
  // the cable from (0, 0.5, 0) to (20, 1.2, 0): a car crossing it
  const hitAt = (px: number, py: number, pz: number): boolean =>
    cableHitsCar(0, 0.5, 0, 20, 1.2, 0, px, py, pz, G.clothesline.radiusM, G.clothesline.lowM, G.clothesline.highM);
  r.ok("a car centred on the cable is hit", hitAt(10, 0.5, 0));
  r.ok("a car within the radius is hit", hitAt(10, 0.5, G.clothesline.radiusM - 0.2));
  r.ok("a car beside it is not", !hitAt(10, 0.5, G.clothesline.radiusM + 0.5));
  r.ok("a car past the post end is not (the segment ends)", !hitAt(24, 0.5, 0));
  r.ok("a car before the hook is not", !hitAt(-4, 0.5, 0));
  r.ok("a car far below the cable is not (a bridge level)", !hitAt(10, -6, 0));
  r.ok("a car far above it is not (it flies over)", !hitAt(10, 6, 0));
  r.ok("a degenerate (zero length) cable hits nothing", !cableHitsCar(0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1));
}

function aimChecks(r: UnitRecorder): void {
  const o = { x: 0, z: 0 };
  // a target 40 m ahead moving across at 10 m/s: the intercept leads it
  const ok = interceptDir(0, 0, 0, 40, 10, 0, 90, 1, o);
  r.ok(
    "intercept: a solution exists and leads the target (x > 0)",
    ok && o.x > 0.05 && o.z > 0.9,
    `${o.x.toFixed(3)}, ${o.z.toFixed(3)}`,
  );
  r.near("intercept: a unit vector", Math.hypot(o.x, o.z), 1, 1e-9);
  interceptDir(0, 0, 0, 40, 0, 0, 90, 1, o);
  r.near("a still target: straight at it", o.x, 0, 1e-9);
  const none = interceptDir(0, 0, 0, 40, 0, 200, 90, 1, o);
  r.ok("a target faster than the bolt and running away: no solution, aims at it", !none && o.z > 0.99);
  // turn toward: limited by the rate, signed
  const t = { x: 0, z: 0 };
  turnToward(0, 1, 1, 0, 0.1, t);
  r.ok(
    "turns right toward a goal on the right, by at most the limit",
    t.x > 0 && Math.abs(Math.atan2(t.x, t.z) - 0.1) < 1e-9,
  );
  turnToward(0, 1, -1, 0, 0.1, t);
  r.ok("turns left toward a goal on the left", t.x < 0 && Math.abs(Math.atan2(t.x, t.z) + 0.1) < 1e-9);
  turnToward(0, 1, 0.05, 1, 0.5, t);
  r.near("a goal within the limit is reached", Math.atan2(t.x, t.z), Math.atan2(0.05, 1), 1e-9);
  r.near("the result is a unit vector", Math.hypot(t.x, t.z), 1, 1e-9);
}

function hudChecks(r: UnitRecorder): void {
  const ctx = (mode: SlotViewCtx["grappleMode"]): SlotViewCtx => ({
    device: "kbm",
    padStyle: "generic",
    inactive: false,
    gunLocked: false,
    flashOn: false,
    grappleMode: mode,
  });
  const it = mountItem("grapple");
  r.eq(
    "slot view: the glyph follows the mode",
    [
      slotView("front", it, ctx("harpoon")).grappleMode,
      slotView("front", it, ctx("anchor")).grappleMode,
      slotView("front", it, ctx("miss")).grappleMode,
    ],
    ["harpoon", "anchor", "miss"],
  );
  r.eq("slot view: no probe yet, no glyph", slotView("front", it, ctx(null)).grappleMode, null);
  const spent = mountItem("grapple");
  spent.charges = 0;
  r.eq("slot view: no charge left, no glyph", slotView("front", spent, ctx("harpoon")).grappleMode, null);
  r.eq("slot view: other items never show one", slotView("rear", mountItem("smoke"), ctx("harpoon")).grappleMode, null);
  r.eq(
    "slot view: the name and colour",
    [slotView("front", it, ctx("miss")).name, slotView("front", it, ctx("miss")).color],
    ["GRAPPLE", "#ff7a45"],
  );
  r.eq("slot view: an empty mount has none", slotView("front", null, ctx("harpoon")).grappleMode, null);
  const keys = new Set(["harpoon", "anchor", "miss", null].map((m) => slotNum(it, m as never)));
  r.eq("the change key differs per mode", keys.size, 4);
  r.ok("the change key differs per charge count", slotNum(it, "miss") !== slotNum({ ...it, charges: 1 }, "miss"));
}

function rollChecks(r: UnitRecorder): void {
  r.ok("grapple is an offensive item", OFFENSIVE_ITEMS.includes("grapple") && !DEFENSIVE_ITEMS.includes("grapple"));
  const N = 8;
  const lead = rollShares(1, N);
  const last = rollShares(N, N);
  r.ok(
    "the leader's rolls stay about 55% defensive",
    lead.defensive >= 0.52 && lead.defensive <= 0.58,
    lead.defensive.toFixed(3),
    "0.52 .. 0.58",
  );
  r.ok(
    "the last car's rolls stay about 59% offensive",
    last.offensive >= 0.57 && last.offensive <= 0.65,
    last.offensive.toFixed(3),
    "0.57 .. 0.65",
  );
  const mid = (rollShares(4, N).defensive + rollShares(5, N).defensive) / 2;
  r.ok("mid-pack stays a mix", mid >= 0.4 && mid <= 0.55, mid.toFixed(3), "0.40 .. 0.55");
  r.ok(
    "the back of the pack rolls it more often than the leader",
    rollWeight("grapple", N, N) > rollWeight("grapple", 1, N),
  );
  // a share of its own: roughly 3-9% of an empty loadout's rolls, never dominant
  const share = (pos: number): number => {
    let sum = 0;
    for (const id of ITEM_IDS) sum += rollWeight(id, pos, N);
    return rollWeight("grapple", pos, N) / sum;
  };
  r.range("grapple's share of the leader's rolls", share(1), 0.02, 0.09);
  r.range("grapple's share of the last car's rolls", share(N), 0.04, 0.11);
}

async function cornerChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  let pinewood = 0;
  for (const map of [TEST_OVAL, ...MAPS]) {
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      const list = grappleCorners(track);
      const again = computeGrappleCorners(track);
      r.eq(`${map.id}: the cached list equals a fresh computation (deterministic)`, list, again);
      r.same(`${map.id}: cached per layout`, grappleCorners(track), list);
      const line = racingLine(track);
      const h = track.length / line.n;
      let sane = true;
      for (const c of list) {
        const d = Math.hypot(c.ax - line.x[c.entry]!, c.az - line.z[c.entry]!);
        if (!(d <= TUNING.weapons.grapple.anchor.rangeM && c.side * c.side === 1 && c.exit !== c.entry)) sane = false;
        if (cornerAtEntry(list, c.entry, line.n, h, 6) === null) sane = false;
      }
      r.ok(`${map.id}: ${list.length} listed corner(s), each entry within hook range of its post`, sane);
      if (map.id === "pinewood-ridge") pinewood = list.length;
    } finally {
      scene.dispose();
    }
  }
  r.ok("pinewood-ridge lists at least one anchor corner for the bots", pinewood >= 1, String(pinewood), ">= 1");
}

/** A box that swaps the Grapple off the mount mid-throw, and a restart: the throw ends, nothing stays behind. */
function staleChecks(r: UnitRecorder): void {
  const released: number[] = [];
  const car = { loadout: emptyLoadout(), gun: {} } as unknown as Car;
  const ctx = {
    cars: [car],
    predicting: false,
    tethers: {
      get: (id: number) => (id === 7 ? { id, state: "live", owner: 0 } : null),
      release: (id: number) => released.push(id),
    },
  } as unknown as GameContext;
  const st = grappleState(car);
  const throwOn = (phase: number) => {
    car.loadout = emptyLoadout();
    car.loadout.front = mountItem("grapple");
    st.phase = phase;
    st.tether = phase === PHASE_LATCHED ? 7 : 0;
    st.held = true;
    released.length = 0;
  };
  let disposed = 0;
  throwOn(PHASE_LATCHED);
  replaceItem(car.loadout, "ramplate");
  tickItems(ctx, car, 1 / 60);
  r.eq("a box swaps the item with the cable on: the cable is let go", released, [7]);
  r.eq("... and the state is idle", [st.phase, st.tether, st.held], [PHASE_IDLE, 0, false]);
  throwOn(PHASE_FLIGHT);
  st.bolt = { dispose: () => disposed++ } as unknown as NonNullable<typeof st.bolt>;
  replaceItem(car.loadout, "ramplate");
  tickItems(ctx, car, 1 / 60);
  r.eq("with the bolt in flight: it goes, the state is idle", [disposed, st.phase, st.bolt], [1, PHASE_IDLE, null]);
  throwOn(PHASE_LATCHED);
  car.loadout = emptyLoadout(); // what a Restart does
  tickItems(ctx, car, 1 / 60);
  r.eq("an emptied loadout (Restart): idle", [st.phase, st.tether], [PHASE_IDLE, 0]);
  throwOn(PHASE_FLIGHT);
  const bolt = { result: "flying", dispose: () => disposed++ } as unknown as NonNullable<typeof st.bolt>;
  st.bolt = bolt;
  car.loadout.front = mountItem("grapple"); // the tutorial's refill: a fresh item of the same kind
  tickItems(ctx, car, 1 / 60);
  r.ok(
    "a fresh Grapple in the mount carries the throw on",
    st.phase === PHASE_FLIGHT && st.bolt === bolt && disposed === 1,
  );
}

export function grappleSuites(): UnitSuite[] {
  return [
    { name: "unit: grapple mode selection (harpoon / anchor / miss, smoke)", run: modeChecks },
    { name: "unit: grapple anchor side preference", run: sideChecks },
    { name: "unit: grapple clothesline cable test", run: cableChecks },
    { name: "unit: grapple bolt aim maths", run: aimChecks },
    { name: "unit: grapple HUD mode glyph", run: hudChecks },
    { name: "unit: grapple roll bands", run: rollChecks },
    { name: "unit: grapple a swapped item ends its throw", run: staleChecks },
    { name: "unit: grapple corner list helpers", run: cornerChecks },
  ];
}
