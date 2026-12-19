// Unit suites for WP4 of the netcode plan (docs/PLAN-v20-netcode-prediction.md part D): presenting a press once, matching the own
// car's predicted shots with the server's projectiles, the handover maths, the pickup roll verdicts. Pure logic: no physics.
import { boosterDistance } from "../weapons/boosterFlight";
import { TUNING } from "../config/tuning";
import {
  PendingFx,
  PredictedShots,
  PresentOnce,
  advanceAlong,
  fadeOffset,
  isShotKind,
  launchSpec,
  grantedItem,
  launchDelays,
  resolvePickup,
  shotPosition,
} from "../net/predictedFire";
import { PROTOCOL_VERSION, TICK_RATE, decode, decodeLoadout, encodeLoadout, isNetLoadout } from "../net/protocol";
import type { NetProjectile } from "../net/protocol";
import { blendProjectiles } from "../net/Interpolator";
import type { NetSnapshot } from "../net/protocol";
import { emptyLoadout, mountItem } from "../weapons/loadout";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const proj = (id: number, k: string, o: number, x = 0): NetProjectile => ({
  id,
  k,
  o,
  p: [x, 1, 0],
  q: [0, 0, 0, 1],
});

function presentChecks(r: UnitRecorder): void {
  const p = new PresentOnce();
  r.ok("the first presentation of a (tick, slot) is allowed", p.first(100, 3));
  r.ok("a replay of the same tick presents nothing", !p.first(100, 3));
  r.ok("another item of the same tick is allowed", p.first(100, 4));
  r.ok("the same item on another tick is allowed", p.first(101, 3));
  p.prune(101);
  r.eq("pruned: an old tick is forgotten", p.size, 1);
  r.ok("... and asked again it counts as new (it is too old to be replayed)", p.first(100, 3));
  p.clear();
  r.eq("cleared", p.size, 0);

  const fx = new PendingFx();
  fx.add("flare", 10);
  fx.add("deploy:oil", 12);
  r.ok("the server's flare event is the one already played", fx.swallow("flare"));
  r.ok("... once", !fx.swallow("flare"));
  r.ok("a drop of another kind is not swallowed by it", !fx.swallow("deploy:mine"));
  fx.prune(12 + TUNING.net.prediction.fire.fxTtlTicks + 1);
  r.ok("an event that never came is forgotten after the ttl (it cannot swallow a later one)", !fx.swallow("deploy:oil"));
}

function matchChecks(r: UnitRecorder): void {
  const N = TUNING.net.prediction.fire.matchTicks;
  const me = 2;
  const s = new PredictedShots();
  const a = s.add("missile", 100);
  const b = s.add("dart", 110);
  r.eq("a server projectile of another racer is no match", s.match(102, [proj(1, "missile", 5)], me).length, 0);
  const m1 = s.match(102, [proj(2, "missile", me)], me);
  r.eq("the own missile one tick after the press matches the shot", m1.map((m) => [m.shot.id, m.serverId]), [[a.id, 2]]);
  r.eq("... the shot knows its server projectile", a.serverId, 2);
  r.eq("a projectile already looked at is not matched again", s.match(104, [proj(2, "missile", me)], me).length, 0);
  r.eq("a dart is not a missile", s.match(112, [proj(3, "missile", me)], me).length, 0);
  r.eq("the dart matches by kind", s.match(112, [proj(4, "dart", me)], me).map((m) => m.shot.id), [b.id]);

  // too early or too late: the window is [-1, matchTicks]
  const t = new PredictedShots();
  const c = t.add("missile", 200);
  r.eq("a projectile first seen long after the launch window is not ours", t.match(200 + N + 1, [proj(7, "missile", me)], me).length, 0);
  const Z = TUNING.net.prediction.fire.fizzleTicks;
  r.eq("a shot inside its fizzle window does not expire yet", t.expire(200 + Z, 200 + Z).length, 0);
  r.eq("... and then expires (fizzles) by the first snapshot past it that shows no projectile of its kind", t.expire(200 + Z + 1, 200 + Z + 1).map((x) => x.id), [c.id]);
  const d = t.add("missile", 300);
  r.eq("a projectile from before the press is not ours", t.match(298, [proj(8, "missile", me)], me).length, 0);
  r.eq("a shot inside its window does not expire yet", t.expire(300 + Z, 300 + Z).length, 0);
  r.eq("... without a snapshot it expires when too old (a stalled link)", t.expire(1, 300 + TUNING.net.prediction.fire.fizzleMaxS * 60 + 1).map((x) => x.id), [d.id]);

  // two presses quickly (darts): FIFO by launch tick
  const u = new PredictedShots();
  const d1 = u.add("dart", 400);
  const d2 = u.add("dart", 410);
  r.eq("the first dart's projectile takes the first shot", u.match(402, [proj(20, "dart", me)], me).map((m) => [m.shot.id, m.serverId]), [[d1.id, 20]]);
  r.eq("... the second dart's the second", u.match(412, [proj(21, "dart", me)], me).map((m) => [m.shot.id, m.serverId]), [[d2.id, 21]]);
  const v = new PredictedShots();
  const v1 = v.add("dart", 600);
  const v2 = v.add("dart", 602);
  r.eq("two shots in one window: the older one is matched first", v.match(603, [proj(40, "dart", me), proj(41, "dart", me)], me).map((m) => [m.shot.id, m.serverId]), [[v1.id, 40], [v2.id, 41]]);

  // the Hornet's ripple: six rockets over half a second
  const delays = launchDelays("hornet");
  r.eq("a hornet press launches its swarm over the ripple", [delays.length, delays[0], delays[delays.length - 1]! > 20], [TUNING.weapons.hornet.count, 0, true]);
  r.eq("everything else launches at once", launchDelays("missile"), [0]);
  const h = new PredictedShots();
  const hs = delays.map((dl, i) => h.add("hornet", 500 + dl, "front", i, delays.length));
  const first = h.match(502, [proj(30, "hornet", me), proj(31, "hornet", me)], me);
  r.eq("the first rocket seen takes the first launch (the second is not yet due)", first.map((m) => m.shot.id), [hs[0]!.id]);
  r.eq("the rocket launched later matches its own entry", h.match(500 + delays[1]! + 1, [proj(32, "hornet", me)], me).map((m) => m.shot.id), [hs[1]!.id]);

  // positions
  h.launch(hs[0]!, { x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 2 }, 500);
  const out = { x: 0, y: 0, z: 0 };
  shotPosition(hs[0]!, 500 + 6, out);
  r.near("a shot flies along its direction at its speed (6 ticks = 0.1 s)", out.z - 3, hs[0]!.speed * 0.1, 1e-9);
  shotPosition(hs[0]!, 500 + 90, out);
  r.near(
    "... with the booster of the server's missile (1.5 s)",
    out.z - 3,
    boosterDistance(TUNING.weapons.hornet, 1.5),
    1e-9,
  );
  r.near("... the direction is normalised", out.x, 1, 1e-12);
  shotPosition(hs[0]!, 499, out);
  r.eq("before its launch it is at the launch point", [out.x, out.y, out.z], [1, 2, 3]);
}

function handoverChecks(r: UnitRecorder): void {
  const out: [number, number, number] = [0, 0, 0];
  advanceAlong([0, 0, 0], [0, 0, 60], 100, 112, Infinity, out);
  r.eq("the server's projectile is carried to the own timeline (12 ticks = 0.2 s at 60 m/s)", out, [0, 0, 12]);
  advanceAlong([0, 0, 0], [0, 0, 60], 100, 112, 5, out);
  r.eq("... never past the distance left to its target", out, [0, 0, 5]);
  advanceAlong([0, 0, 0], [0, 0, 60], 100, 90, Infinity, out);
  r.eq("... and never backwards", out, [0, 0, 0]);
  advanceAlong([1, 2, 3], [0, 0, 0], 100, 120, Infinity, out);
  r.eq("a standing projectile stays", out, [1, 2, 3]);
  const half = TUNING.net.prediction.fire.handoverHalfLifeS;
  r.near("the handover offset halves every half-life", fadeOffset(half), 0.5, 1e-12);
  r.ok("... and is nearly gone after ~150 ms", fadeOffset(0.15) < 0.11, fadeOffset(0.15).toFixed(3), "< 0.11");

  // the interpolated projectile keeps its lock and owner (the incoming-missile warning and the own-shot handover read them)
  const snap = (tick: number, x: number): NetSnapshot => ({ tick, projectiles: [{ id: 1, k: "missile", t: 4, o: 2, p: [x, 0, 0], q: [0, 0, 0, 1] }] }) as unknown as NetSnapshot;
  const b = blendProjectiles({ a: snap(10, 0), b: snap(12, 10), t: 0.5, extrap: 0 } as unknown as Parameters<typeof blendProjectiles>[0]);
  r.eq("blended projectile: position halfway, lock and owner kept", [b[0]!.p[0], b[0]!.t, b[0]!.o], [5, 4, 2]);
}

function pickupChecks(r: UnitRecorder): void {
  const before = emptyLoadout();
  const after = emptyLoadout();
  r.eq("nothing new: no grant", grantedItem(before, after), null);
  after.roof = mountItem("missile");
  r.eq("a new item on a mount is the grant", grantedItem(before, after), "missile");
  const hasDarts = emptyLoadout();
  hasDarts.roof = mountItem("darts");
  hasDarts.roof.charges = 1;
  const topped = emptyLoadout();
  topped.roof = mountItem("darts");
  topped.roof.charges = 2;
  r.eq("more charges of the same item is a top-up grant", grantedItem(hasDarts, topped), "darts");
  const spent = emptyLoadout();
  spent.roof = mountItem("darts");
  spent.roof.charges = 0;
  r.eq("fewer charges (a press) is no grant", grantedItem(hasDarts, spent), null);
  const swapped = emptyLoadout();
  swapped.roof = mountItem("hornet");
  r.eq("another item on the mount (a swap) is a grant", grantedItem(hasDarts, swapped), "hornet");
  const shieldOld = emptyLoadout();
  shieldOld.front = mountItem("ramplate");
  shieldOld.front.ttl = 5;
  const shieldNew = emptyLoadout();
  shieldNew.front = mountItem("ramplate");
  shieldNew.front.ttl = 25;
  r.eq("a refreshed shield is a grant", grantedItem(shieldOld, shieldNew), "ramplate");
  const gOld = emptyLoadout();
  gOld.roof = mountItem("gatling");
  gOld.roof.charges = 100;
  const gNow = emptyLoadout();
  gNow.roof = mountItem("gatling");
  gNow.roof.charges = 40;
  r.eq("a gatling that fired is no grant", grantedItem(gOld, gNow), null);

  r.eq("before the server's state passes the press: wait", resolvePickup(100, 100, true, null).kind, "wait");
  r.eq("the server's loadout names an item: granted", resolvePickup(100, 102, false, "mine"), { kind: "granted", item: "mine" });
  r.eq("granted wins even when the box flag has not changed (a row neighbour was taken)", resolvePickup(100, 102, true, "mine").kind, "granted");
  r.eq("box gone, nothing granted: another car took it", resolvePickup(100, 102, false, null).kind, "lost");
  const grace = TUNING.net.prediction.fire.rollGraceTicks;
  r.eq("box still there just after the press: the server may be a tick behind: wait", resolvePickup(100, 101 + grace - 1, true, null).kind, "wait");
  r.eq("box still there after the grace: refused", resolvePickup(100, 101 + grace, true, null).kind, "refused");
}

/** Protocol v11 (v26): the Skyhammer as an item id in a loadout, as a projectile with lock / owner / aim point, and as a predicted shot. */
function skyhammerWireChecks(r: UnitRecorder): void {
  r.eq("protocol version", PROTOCOL_VERSION, 14);
  const l = emptyLoadout();
  l.roof = mountItem("skyhammer");
  const wire = encodeLoadout(l);
  r.eq("loadout: the Skyhammer rides on the roof mount", wire, ["skyhammer", 1, null, 0, null, 0]);
  r.ok("... and the wire form validates", isNetLoadout(wire));
  const back = decodeLoadout(decode(JSON.stringify({ type: "x", ld: wire }))!.ld as typeof wire, emptyLoadout());
  r.eq("... and decodes to the same item and charge", [back.roof?.id, back.roof?.charges], ["skyhammer", 1]);
  r.ok("an unknown id does not validate", !isNetLoadout(["skyhammerz", 1, null, 0, null, 0]));

  const p: NetProjectile = { id: 7, k: "skyhammer", t: 3, o: 1, a: [10.5, 0.25, -4], p: [1, 80, 2], q: [-0.7071, 0, 0, 0.7071] };
  const round = JSON.parse(JSON.stringify(p)) as NetProjectile;
  r.eq("a Skyhammer projectile survives the wire with t, o and the aim point a", round, p);
  const lost: NetProjectile = { ...p, t: -1 };
  r.eq("the lock lost is t = -1 (the warning stops)", (JSON.parse(JSON.stringify(lost)) as NetProjectile).t, -1);
  const old: NetProjectile = { id: 8, k: "missile", t: 2, o: 0, p: [0, 0, 0], q: [0, 0, 0, 1] };
  r.ok("other kinds carry no aim point", !("a" in JSON.parse(JSON.stringify(old))));

  const snap = (tick: number, y: number, ax: number): NetSnapshot => ({ tick, projectiles: [{ ...p, p: [1, y, 2], a: [ax, 0, 0] }] }) as unknown as NetSnapshot;
  const b = blendProjectiles({ a: snap(10, 10, 0), b: snap(12, 30, 8), t: 0.5, extrap: 0 } as unknown as Parameters<typeof blendProjectiles>[0]);
  r.eq("blended: the climb and the aim point move halfway, lock and owner stay", [b[0]!.p[1], b[0]!.a![0], b[0]!.t, b[0]!.o], [20, 4, 3, 1]);

  r.ok("skyhammer is a predicted shot kind", isShotKind("skyhammer"));
  const S = TUNING.weapons.skyhammer;
  const sp = launchSpec("skyhammer");
  r.near("its launch climbs the apex height in the climb time", sp.speed * S.climbS, S.apexM, 1e-9);
  r.eq("... from the roof mount straight above the car", [sp.ahead, sp.up], [0, S.launchUp]);
  const shots = new PredictedShots();
  const shot = shots.add("skyhammer", 100);
  shots.launch(shot, { x: 5, y: 1, z: 6 }, { x: 0, y: 1, z: 0 }, 100);
  const out = { x: 0, y: 0, z: 0 };
  shotPosition(shot, 100 + (S.climbS * TICK_RATE) / 2, out);
  r.near("a predicted climb is half way up after half the climb time", out.y, 1 + S.apexM / 2, 1e-6);
  shotPosition(shot, 100 + 600, out);
  r.eq("... and stops at the apex (the cruise is the server's)", [out.x, Math.round(out.y * 1000) / 1000, out.z], [5, 1 + S.apexM, 6]);
  const m = shots.match(101, [{ id: 9, k: "skyhammer", t: 2, o: 4, p: [5, 3, 6], q: [0, 0, 0, 1] }], 4);
  r.eq("the server's projectile of the same owner and kind takes it over", [m.length, m[0]?.serverId], [1, 9]);
  const other = new PredictedShots();
  other.add("skyhammer", 100);
  r.eq("another owner's Skyhammer does not", other.match(101, [{ id: 10, k: "skyhammer", t: 2, o: 3, p: [0, 0, 0], q: [0, 0, 0, 1] }], 4).length, 0);
}

export function predictedFireSuites(): UnitSuite[] {
  return [
    { name: "unit: skyhammer wire (protocol v11: loadout, projectile fields, blend, predicted climb)", run: skyhammerWireChecks },
    { name: "unit: predicted fire (present once, swallowed server events)", run: presentChecks },
    { name: "unit: predicted fire (matching with the server's projectiles, fizzle, ripple)", run: matchChecks },
    { name: "unit: predicted fire (handover maths, blended projectiles keep owner and lock)", run: handoverChecks },
    { name: "unit: predicted fire (item box roll verdicts)", run: pickupChecks },
  ];
}
