// unit: checks for breakable ice (docs/PLAN-v8-snow.md WP2b): the hole lifecycle maths (radius, phases, freeze time, cap
// fast-forward), the shader packing, the sink rule, the hazards a hole removes and the wire tuple validation. The drive
// tests live in `ice: hole` (src/debug/iceHoleScenarios.ts) and `weapons:`.
import { TUNING } from "../config/tuning";
import { HazardAwareness, hash01 } from "../ai/HazardAwareness";
import type { BotSkill } from "../ai/types";
import { isNetHole } from "../net/protocol";
import {
  freezeSeconds,
  holeAge,
  holeEndAge,
  holeLive,
  holeLook,
  holePhase,
  holeRadius,
  holeRadiusOf,
  ICE_HOLE_SLOTS,
  ICE_HOLE_STRIDE,
  IceHoles,
  packIceHoles,
  stepIceSink,
} from "../race/IceHoles";
import type { HoleLook, IceHole } from "../race/IceHoles";
import { GroundHazards } from "../race/GroundHazards";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const HZ = (): number => 1 / TUNING.sim.fixedDt;
const tickAt = (born: number, s: number): number => born + Math.round(s * HZ());

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function lifecycle(r: UnitRecorder): void {
  const H = TUNING.ice.holes;
  r.eq(
    "radius table: missile / mine / dart / hornet",
    [holeRadiusOf("missile"), holeRadiusOf("mine"), holeRadiusOf("rocket"), holeRadiusOf("hornet")],
    [3.5, 3, 1.6, 0],
  );
  const rng = seeded(7);
  const holes = new IceHoles(rng);
  const m = holes.spawn(10.123, -5.678, "missile", 2, 100);
  r.eq("spawn rounds to 2 decimals (wire parity)", [m.x, m.z], [10.12, -5.68]);
  r.eq(
    "phase: crack, then open, then freezing, then closed",
    [
      holePhase(m, 100),
      holePhase(m, tickAt(100, H.crackS) - 2),
      holePhase(m, tickAt(100, H.crackS + 0.05)),
      holePhase(m, tickAt(100, H.crackS + m.freezeS * 0.7)),
      holePhase(m, tickAt(100, H.crackS + m.freezeS + 0.1)),
    ],
    ["crack", "crack", "open", "freezing", "closed"],
  );
  r.near("radius during the crack is 0 (the ice still holds)", holeRadius(m, tickAt(100, H.crackS * 0.9)), 0);
  r.near("radius while open is r0", holeRadius(m, tickAt(100, H.crackS + 0.1)), m.r0, 1e-6);
  let mono = true;
  let prev = Infinity;
  for (let t = tickAt(100, H.crackS); t <= tickAt(100, H.crackS + m.freezeS + 1); t++) {
    const rad = holeRadius(m, t);
    if (rad > prev + 1e-9) mono = false;
    prev = rad;
  }
  r.ok("radius never grows after the opening", mono);
  r.near("radius is 0 at the end", holeRadius(m, tickAt(100, H.crackS + m.freezeS + 0.5)), 0);
  r.ok(
    "live while open, not once closed",
    holeLive(m, tickAt(100, H.crackS + 1)) && !holeLive(m, tickAt(100, H.crackS + m.freezeS + 1)),
  );
  r.near("end age = crack + freeze", holeEndAge(m), H.crackS + m.freezeS, 1e-9);
  r.near("age in seconds", holeAge(m, tickAt(100, 2)), 2, 1e-6);

  // freeze times: every blast kind closes within [freezeMinS, freezeMaxS]
  let inRange = true;
  for (const kind of ["missile", "mine", "rocket"] as const) {
    for (let i = 0; i <= 20; i++) {
      const s = freezeSeconds(holeRadiusOf(kind), i / 20);
      if (s < H.freezeMinS - 1e-9 || s > H.freezeMaxS + 1e-9) inRange = false;
    }
  }
  r.ok(`freeze time stays in [${H.freezeMinS}, ${H.freezeMaxS}] s for every kind and jitter`, inRange);
  r.ok("jitter changes the freeze time (missile)", freezeSeconds(3.5, 0) < freezeSeconds(3.5, 1));

  // determinism: the same rng sequence gives the same holes
  const a = new IceHoles(seeded(99));
  const b = new IceHoles(seeded(99));
  const ha = a.spawn(1, 2, "missile", 0, 5);
  const hb = b.spawn(1, 2, "missile", 0, 5);
  r.eq("same seed, same hole", ha, hb);

  // the hornet is a decal only
  const hornet = holes.spawn(0, 0, "hornet", 1, 200);
  r.ok(
    "hornet: no radius, never live, no open water",
    hornet.r0 === 0 && !holeLive(hornet, 210) && !holes.inOpenHole(0, 0, 210) && holeRadius(hornet, 210) === 0,
  );
  r.eq(
    "hornet: crack phase then closed (scar)",
    [holePhase(hornet, 201), holePhase(hornet, tickAt(200, 1))],
    ["crack", "closed"],
  );

  // inside tests
  const t = tickAt(100, H.crackS + 0.2);
  r.ok(
    "inOpenHole: centre in, far out, not while cracking",
    holes.inOpenHole(10.12, -5.68, t) && !holes.inOpenHole(30, 30, t) && !holes.inOpenHole(10.12, -5.68, 101),
  );
  r.ok(
    "holeAt returns the hole, null outside",
    holes.holeAt(11, -5.68, t)?.id === m.id && holes.holeAt(30, 30, t) === null,
  );
  r.ok(
    "holeAt pad widens the test",
    holes.holeAt(10.12 + m.r0 + 0.5, -5.68, t) === null && holes.holeAt(10.12 + m.r0 + 0.5, -5.68, t, 1) !== null,
  );
  const live: IceHole[] = [];
  holes.live(t, live);
  r.eq(
    "live() lists only the live holes",
    live.map((h) => h.id),
    [m.id],
  );
}

function capAndPrune(r: UnitRecorder): void {
  const H = TUNING.ice.holes;
  const holes = new IceHoles(seeded(3));
  const first = holes.spawn(0, 0, "missile", 0, 0);
  const tick = tickAt(0, 1);
  for (let i = 0; i < H.maxHoles; i++) holes.spawn(10 + i * 10, 0, "missile", 0, tick);
  const out: IceHole[] = [];
  const t2 = tick + Math.round((H.fastCloseS + 0.2) * HZ());
  holes.live(t2, out);
  r.ok(
    `beyond ${H.maxHoles} live holes the oldest is fast-forwarded to closed`,
    first.ff >= 0 && !out.includes(first) && out.length <= H.maxHoles,
    `ff=${first.ff} live=${out.length}`,
  );
  r.ok(
    "the fast-forwarded hole shrinks (monotonic) and closes within fastCloseS",
    holeRadius(first, first.ff + Math.round((H.fastCloseS + 0.1) * HZ())) === 0,
  );
  r.ok("the cap fast-forward does not grow the radius", holeRadius(first, first.ff + 5) <= first.r0);
  // far in the future everything is pruned
  holes.prune(tickAt(0, 300));
  r.eq("prune drops everything long over", holes.list.length, 0);
  // the list is bounded
  const many = new IceHoles(seeded(4));
  for (let i = 0; i < 60; i++) many.spawn(i, 0, "rocket", 0, i * 120);
  r.ok("list bounded by maxHoles + scarSlots", many.list.length <= H.maxHoles + H.scarSlots, String(many.list.length));
  // setAll copies and keeps the id counter ahead
  const rep = new IceHoles();
  rep.setAll(many.list);
  const nh = rep.spawn(0, 0, "mine", 0, 1000);
  r.ok(
    "setAll copies and continues the ids",
    rep.list.length === many.list.length + 1 && nh.id > Math.max(...many.list.map((h) => h.id)),
  );
  r.ok("setAll copies (no aliasing)", rep.list[0] !== many.list[0]);
}

function packing(r: UnitRecorder): void {
  const H = TUNING.ice.holes;
  const holes = new IceHoles(seeded(11));
  holes.spawn(1, 2, "missile", 0, 0);
  holes.spawn(5, 6, "hornet", 0, 0);
  const out = new Float32Array(ICE_HOLE_SLOTS * ICE_HOLE_STRIDE);
  const t = tickAt(0, H.crackS + 0.5);
  const n = packIceHoles(holes.list, t, out);
  r.eq("pack: live hole and the decal (scar) = 2 slots", n, 2);
  r.eq("pack: live hole first, x z radius", [out[0], out[1], out[2]], [1, 2, Math.fround(holes.list[0]!.r0)]);
  r.near("pack: open phase value 1", out[3]!, 1, 1e-6);
  r.ok(
    "pack: the hornet decal has the decal radius and a scar phase >= 2",
    out[ICE_HOLE_STRIDE + 2]! > 0 &&
      out[ICE_HOLE_STRIDE + 3]! >= 2 &&
      Math.abs(out[ICE_HOLE_STRIDE + 2]! - H.decalRadius) < 1e-5,
  );
  r.ok("pack: unused slots are zero radius", out[2 * ICE_HOLE_STRIDE + 2] === 0);
  const crack = packIceHoles(holes.list, 5, out);
  r.ok("pack: a cracking hole has phase in (0,1)", crack >= 1 && out[3]! > 0 && out[3]! < 1);
  // never more than the slots
  const many = new IceHoles(seeded(5));
  for (let i = 0; i < 40; i++) many.spawn(i, 0, i % 3 === 0 ? "hornet" : "rocket", 0, 0);
  r.ok("pack: never beyond the slot count", packIceHoles(many.list, 30, out) <= ICE_HOLE_SLOTS);
  // look phases
  const look: HoleLook = { x: 0, z: 0, radius: 0, phase: 0 };
  const h = holes.list[0]!;
  holeLook(h, tickAt(0, H.crackS + h.freezeS * 0.8), look);
  r.ok(
    "look: freezing phase in (1,2) with a shrunk radius",
    look.phase > 1 && look.phase < 2 && look.radius < h.r0 && look.radius > 0,
  );
  holeLook(h, tickAt(0, H.crackS + h.freezeS + H.scarS * 0.5), look);
  r.ok(
    "look: scar phase in (2,3) at the full patch size",
    look.phase > 2 && look.phase < 3 && Math.abs(look.radius - h.r0) < 1e-9,
  );
}

function sinkRule(r: UnitRecorder): void {
  const D = TUNING.ice.holes.sunkDropM;
  r.eq("sink: outside stays none", stepIceSink("none", false, 0, 0), "none");
  r.eq("sink: inside starts falling", stepIceSink("none", true, 0, 0), "falling");
  r.eq(
    "sink: falling, not dropped yet, still inside stays falling",
    stepIceSink("falling", true, -D * 0.5, 0),
    "falling",
  );
  r.eq("sink: falling and left the hole (a skim) restores", stepIceSink("falling", false, -D * 0.5, 0), "none");
  r.eq("sink: dropped far enough is sunk, even outside", stepIceSink("falling", false, -D * 1.1, 0), "sunk");
  r.eq("sink: sunk is final", stepIceSink("sunk", false, 5, 0), "sunk");
}

function hazardsInHole(r: UnitRecorder): void {
  const g = new GroundHazards();
  g.spawn({ kind: "oil", owner: 0, x: 0, y: 0, z: 0, yaw: 0 });
  g.spawn({ kind: "mine", owner: 1, x: 2, y: 0, z: 0, yaw: 0 });
  g.spawn({ kind: "spikes", owner: 1, x: 20, y: 0, z: 0, yaw: 0 });
  const removed = g.removeInDisc(0, 0, 3.5);
  r.eq(
    "hazards in a new hole are removed (oil, mine), others stay",
    [removed, g.list.map((h) => h.kind)],
    [2, ["spikes"]],
  );
  r.eq("nothing in the disc, nothing removed", g.removeInDisc(100, 100, 3), 0);
}

function awareness(r: UnitRecorder): void {
  const H = TUNING.ai.hazards;
  const dt = TUNING.sim.fixedDt;
  const easy = { aggression: 0 } as BotSkill;
  // find a hazard id an easy bot would miss, then check a conspicuous hole with that id is seen
  let missed = -1;
  for (let id = 1; id < 200 && missed < 0; id++) if (hash01(id, 3) < H.missChance[0]!) missed = id;
  r.ok("found an id the easy bot misses", missed > 0);
  const a = new HazardAwareness(3);
  a.knows(missed, -1, 30, 0, easy, 10, dt);
  r.ok("an ordinary missed hazard is not seen at 30 m", !a.knows(missed, -1, 30, 5000, easy, 10, dt));
  const b = new HazardAwareness(3);
  b.knows(missed, -1, 30, 0, easy, 10, dt, true);
  r.ok("a conspicuous one (a hole) is seen after the reaction time", b.knows(missed, -1, 30, 5000, easy, 10, dt, true));
}

function wire(r: UnitRecorder): void {
  const ok = [1, 10, -5, 3.5, 120, 9, 2, -1];
  r.ok("NetHole: a well-formed tuple passes", isNetHole(ok));
  r.ok(
    "NetHole: a decal (r0 0, freeze 0) and a fast-forwarded one pass",
    isNetHole([2, 0, 0, 0, 5, 0, -1, -1]) && isNetHole([3, 0, 0, 3.5, 5, 9, 0, 300]),
  );
  r.ok(
    "NetHole: wrong length, non-array, NaN, huge radius, fractional id, bad owner are refused",
    !isNetHole([1, 2, 3]) &&
      !isNetHole("x") &&
      !isNetHole(null) &&
      !isNetHole([1, NaN, 0, 3, 0, 5, 0, -1]) &&
      !isNetHole([1, 0, 0, 99, 0, 5, 0, -1]) &&
      !isNetHole([1.5, 0, 0, 3, 0, 5, 0, -1]) &&
      !isNetHole([1, 0, 0, 3, 0, 5, -2, -1]) &&
      !isNetHole([1, 0, 0, 3, 0, 500, 0, -1]),
  );
}

export function iceHoleSuites(): UnitSuite[] {
  return [
    { name: "unit: ice hole lifecycle (radius, phases, freeze time)", run: lifecycle },
    { name: "unit: ice hole cap, prune and replica list", run: capAndPrune },
    { name: "unit: ice hole shader packing and looks", run: packing },
    { name: "unit: ice sink rule", run: sinkRule },
    { name: "unit: ice hole removes hazards", run: hazardsInHole },
    { name: "unit: ice hole awareness (bots see an open hole)", run: awareness },
    { name: "unit: ice hole wire tuple", run: wire },
  ];
}
