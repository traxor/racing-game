// Unit suites for the v23 online pieces (docs/PLAN-v23-tether-shadow.md "5. Online"): the snapshot's `tethers` and `smoke`
// lists and the three new events (encode / decode round trips, absent fields, malformed input), the client pool mirrors
// (`TetherSystem.applyReplica` / `stepReplica`, `Concealment.syncReplica` with a predicted burst adopted by the server's volume) and
// "restore rest and age from the server state, replay, match the server" for a reeling tether. Pure logic: fake cars, no Havok.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import {
  NET_GRAPPLE_MODES,
  NET_TETHER_CAUSES,
  NET_TETHER_KINDS,
  decode,
  encode,
  isNetChain,
  isNetEventV23,
  isNetSmoke,
  isNetTether,
  isNetWrap,
} from "../net/protocol";
import { decodeChains, decodeWrap, encodeChains, encodeWrap } from "../net/chainNet";
import { PredictedShots, isShotKind, launchSpec } from "../net/predictedFire";
import type { NetProjectile, NetSnapshot, NetTether } from "../net/protocol";
import { decodeSmoke, encodeSmoke } from "../net/smokeNet";
import { causeFromCode, decodeTethers, encodeTethers, tetherCauseCode, tetherKindCode } from "../net/tetherNet";
import { TetherSystem } from "../race/Tethers";
import type { Car } from "../vehicle/Car";
import { Concealment } from "../weapons/concealment";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const DT = TUNING.sim.fixedDt;

/** A car stand-in: what the tether ends read (pose axes, velocity, angular velocity, body impulses). */
function fakeCar(x: number, z: number, vz = 0): Car {
  const impulses: number[][] = [];
  const car = {
    position: new Vector3(x, 0, z),
    forward: new Vector3(0, 0, 1),
    right: new Vector3(1, 0, 0),
    up: new Vector3(0, 1, 0),
    velocity: new Vector3(0, 0, vz),
    wrecked: false,
    slipAngle: 0,
    forwardSpeed: vz,
    lateralSpeed: 0,
    spec: { centerOfMassY: 0.3 },
    impulses,
    body: {
      getAngularVelocityToRef: (v: Vector3) => v.set(0, 0, 0),
      applyImpulse: (i: Vector3) => impulses.push([i.x, i.y, i.z]),
    },
  };
  return car as unknown as Car;
}

function system(cars: Car[]): TetherSystem {
  return new TetherSystem({ scene: null as never, track: null as never, cars });
}

function wireChecks(r: UnitRecorder): void {
  const cars = [fakeCar(0, 0), fakeCar(0, -9)];
  const sys = system(cars);
  const id = sys.attachCars(0, 1, { restM: 6, reelMps: 2, minLenM: 3, owner: 0, ttlS: 4 });
  const t = encodeTethers(sys.slots);
  r.eq("encode: one live tether", [t.length, t[0]?.id, t[0]?.s], [1, id, 0]);
  r.eq("encode: ends are [car, x, y, z] in car space", [t[0]!.a[0], t[0]!.b[0], t[0]!.a[3] > 0, t[0]!.b[3] < 0], [0, 1, true, true]);
  r.eq("encode: kind and owner", [NET_TETHER_KINDS[t[0]!.k], t[0]!.o], ["harpoon", 0]);
  r.near("encode: the rest length is the reel state", t[0]!.r, 6);
  r.eq("encode: the numbers ride in p (with the clutch pull)", t[0]!.p?.length, 8);
  const wire = decode(encode({ type: "snapshot", tethers: t } as unknown as NetSnapshot)) as unknown as NetSnapshot;
  const back = decodeTethers(wire.tethers);
  r.eq("JSON round trip keeps the tether", [back.length, back[0]?.id, back[0]?.kind, back[0]?.broken], [1, id, "harpoon", false]);
  r.near("round trip: reel speed", back[0]!.reelSpeed, 2, 1e-3);
  r.near("round trip: stiffness", back[0]!.stiffness, TUNING.weapons.tether.stiffnessNpm, 0.5);
  r.near("round trip: max force", back[0]!.maxForceN, TUNING.weapons.tether.maxForceN, 0.5);
  r.eq("absent field decodes to an empty list", decodeTethers(undefined), []);
  r.eq("a non-list decodes to an empty list", decodeTethers("nope"), []);

  // a broken tether travels with its cause and no numbers
  sys.release(id, "slip");
  const b = encodeTethers(sys.slots);
  r.eq("a broken tether is listed with s 1 and its cause", [b[0]?.s, NET_TETHER_CAUSES[b[0]?.c ?? -1], b[0]?.p], [1, "slip", undefined]);
  const bb = decodeTethers(b);
  r.eq("decode of a broken tether", [bb[0]?.broken, bb[0]?.cause], [true, "slip"]);
  r.eq("kind code round trip (anchor, chain)", ["anchor", "chain"].map((k) => NET_TETHER_KINDS[tetherKindCode(k as never)]), ["anchor", "chain"]);
  r.eq("cause code round trip", NET_TETHER_CAUSES.map((c) => causeFromCode(tetherCauseCode(c))), [...NET_TETHER_CAUSES]);
  r.eq("an unknown cause code reads as manual", [causeFromCode(99), causeFromCode("x")], ["manual", "manual"]);

  // malformed entries are rejected, never crash
  const good = t[0]!;
  const bad: unknown[] = [
    null,
    42,
    "x",
    {},
    { ...good, id: 1.5 },
    { ...good, k: 9 },
    { ...good, s: 2 },
    { ...good, a: [0, 1, 2] },
    { ...good, a: [0, NaN, 0, 0] },
    { ...good, b: [0, 0, 0, 1e9] },
    { ...good, r: -1 },
    { ...good, r: "6" },
    { ...good, p: [1, 2, 3] },
    { ...good, p: undefined }, // a live tether without its numbers
    { ...good, o: 1000 },
    { ...good, s: 1, c: 99 },
  ];
  r.eq("malformed tethers are rejected", bad.map((x) => isNetTether(x)), bad.map(() => false));
  r.eq("decodeTethers drops the bad ones and keeps the good", decodeTethers([bad[4], good, bad[7]]).length, 1);

  // smoke
  const c = new Concealment();
  c.spawn(1, 10.123, 1, -4.567, 0.5, -0.25, 8, 6, false, 0.4);
  c.spawn(-1, 30, 1, 0, 0, 0, 3.6, 4, true);
  const s = encodeSmoke(c.list);
  r.eq("smoke encode: two volumes of 11 numbers", [s.length, s[0]!.length], [2, 11]);
  r.eq("smoke encode: owner / puff", [s[0]![1], s[0]![10], s[1]![1], s[1]![10]], [1, 0, -1, 1]);
  const sb = decodeSmoke(decode(encode({ type: "snapshot", smoke: s } as never))!.smoke);
  r.near("smoke round trip: centre to the cm", sb[0]!.x, 10.12, 1e-9);
  r.eq("smoke round trip: ids and puff", [sb[0]!.id, sb[1]!.id, sb[1]!.puff], [c.list[0]!.id, c.list[1]!.id, true]);
  r.eq("smoke: an inactive volume is not sent", encodeSmoke(new Concealment().list), []);
  r.eq("smoke: absent / junk decodes to an empty list", [decodeSmoke(undefined), decodeSmoke({})], [[], []]);
  const sg = s[0]!;
  const badSmoke: unknown[] = [
    [],
    [...sg.slice(0, 10)],
    [...sg.slice(0, 9), "x", 0],
    [sg[0], sg[1], NaN, ...sg.slice(3)],
    [...sg.slice(0, 7), -1, ...sg.slice(8)], // negative age
    [...sg.slice(0, 8), 0, ...sg.slice(9)], // zero lifetime
    [...sg.slice(0, 9), 1e6, 0], // an absurd radius
    [...sg.slice(0, 10), 2],
    null,
  ];
  r.eq("malformed smoke volumes are rejected", badSmoke.map((x) => isNetSmoke(x)), badSmoke.map(() => false));

  // events
  const hit = { type: "tetherHit", tick: 5, id: 1, k: 0, o: 0, a: 0, b: 1, at: [1, 2, 3] };
  const brk = { type: "tetherBreak", tick: 6, id: 1, k: 0, o: 0, a: 0, b: 1, c: 1, at: [1, 2, 3] };
  const smk = { type: "smoke", tick: 7, car: 0, at: [1, 2, 3], r: 8 };
  r.eq("good v23 events pass", [hit, brk, smk].map(isNetEventV23), [true, true, true]);
  r.eq(
    "malformed v23 events are rejected",
    [
      { ...hit, at: [1, 2] },
      { ...hit, id: "x" },
      { ...brk, c: undefined },
      { ...smk, r: NaN },
      { ...smk, at: undefined },
      { type: "tetherHit" },
      null,
    ].map(isNetEventV23),
    [false, false, false, false, false, false, false],
  );
  r.eq("events of other types are not judged here", isNetEventV23({ type: "explosion", tick: 1 }), true);

  // the clutch pull rides as the eighth number of p; an older server's seven decode to no clutch
  const clutchSys = system([fakeCar(0, 0), fakeCar(0, -9)]);
  clutchSys.attachCars(0, 1, { restM: 6, owner: 0, slipN: 7000 });
  const cw = encodeTethers(clutchSys.slots)[0]!;
  r.eq("encode: slipN is the eighth number of p", cw.p?.[7], 7000);
  const cb = decodeTethers(decode(encode({ type: "snapshot", tethers: [cw] } as unknown as NetSnapshot))!.tethers);
  r.eq("round trip: slipN", cb[0]?.slipN, 7000);
  const old = { ...cw, p: cw.p!.slice(0, 7) } as unknown as NetTether;
  r.eq("an older server's seven numbers decode to slipN 0", [isNetTether(old), decodeTethers([old])[0]?.slipN], [true, 0]);
  r.eq("nine numbers in p are rejected", isNetTether({ ...cw, p: [...cw.p!, 1] }), false);

  // chain wrap on the car (`wr`) and the chains lying on the road
  r.eq("no wrap is no field", [encodeWrap(0, 1, 1), encodeWrap(-1, 0.2, 0.5)], [undefined, undefined]);
  const wr = encodeWrap(1.234, 0.2, 0.55)!;
  r.eq("wrap field: hundredths", wr, [1.23, 0.2, 0.55]);
  const ws = decodeWrap(decode(encode({ type: "snapshot", cars: [{ wr }] } as never)) && (decode(encode({ type: "snapshot", cars: [{ wr }] } as never)) as unknown as { cars: { wr: unknown }[] }).cars[0]!.wr, { left: 0, steer: 1, grip: 1 });
  r.eq("wrap round trip", [ws.left, ws.steer, ws.grip], [1.23, 0.2, 0.55]);
  r.eq("a missing wrap decodes to none", decodeWrap(undefined, { left: 9, steer: 0, grip: 0 }), { left: 0, steer: 1, grip: 1 });
  r.eq(
    "malformed wraps are rejected",
    [[0, 0.2, 0.5], [1, 2, 0.5], [1, 0.2, 0], [1, 0.2], [NaN, 0.2, 0.5], "x", null, [1e3, 0.2, 0.5]].map(isNetWrap),
    [false, false, false, false, false, false, false, false],
  );
  const lying = [{ id: 31, owner: 1, x: 10.123, y: 2, z: -40.456, yaw: 1.2345, age: 0.5, ttl: 14 }];
  const wc = encodeChains(lying);
  r.eq("chain list: eight numbers", wc[0]!.length, 8);
  const bc = decodeChains((decode(encode({ type: "snapshot", chains: wc } as never)) as unknown as { chains: unknown }).chains);
  r.eq("chain round trip (cm, mrad)", [bc[0]?.id, bc[0]?.owner, bc[0]?.x, bc[0]?.z, bc[0]?.yaw], [31, 1, 10.12, -40.46, 1.235]);
  r.eq("absent / junk chains decode to an empty list", [decodeChains(undefined), decodeChains("x"), decodeChains([[1, 2]])], [[], [], []]);
  const g = wc[0]!;
  r.eq(
    "malformed chains are rejected",
    [[], g.slice(0, 7), [g[0], g[1], NaN, ...g.slice(3)], [...g.slice(0, 6), -1, g[7]], [...g.slice(0, 7), 0], [1.5, ...g.slice(1)], null].map(isNetChain),
    [false, false, false, false, false, false, false],
  );

  // the grapple / chain-wrap events
  const gr = { type: "grapple", tick: 9, car: 1, m: 1 };
  const cwv = { type: "chainWrap", tick: 9, car: 2, at: [1, 2, 3] };
  r.eq("grapple and chainWrap events pass", [gr, cwv].map(isNetEventV23), [true, true]);
  r.eq(
    "malformed grapple / chainWrap events are rejected",
    [
      { ...gr, m: 3 },
      { ...gr, m: -1 },
      { ...gr, car: "a" },
      { ...gr, tick: NaN },
      { ...cwv, at: [1] },
      { ...cwv, car: 1.5 },
      { type: "chainWrap", tick: 1, car: 0 },
    ].map(isNetEventV23),
    [false, false, false, false, false, false, false],
  );
  r.eq("grapple mode codes (append only)", [...NET_GRAPPLE_MODES], ["harpoon", "anchor", "miss"]);

  // projectile kinds a press launches: the bolt and the chain take part in the predicted-shot handover
  r.eq("grapple and chainshot are shot kinds", [isShotKind("grapple"), isShotKind("chainshot"), isShotKind("nope")], [true, true, false]);
  r.near("grapple launch speed follows the mode", launchSpec("grapple", "anchor").speed, TUNING.weapons.grapple.anchor.boltSpeed);
  r.near("chainshot launch speed", launchSpec("chainshot").speed, TUNING.weapons.chainshot.speed);
  const shots = new PredictedShots();
  const bolt = shots.add("grapple", 100, "front", 0, 1, "harpoon");
  const chain = shots.add("chainshot", 100);
  const proj = (id: number, k: string, o: number): NetProjectile => ({ id, k, o, p: [0, 0, 0], q: [0, 0, 0, 1] });
  const mt = shots.match(101, [proj(5, "grapple", 0), proj(6, "chainshot", 0), proj(7, "grapple", 2)], 0);
  r.eq("the server's bolt and chain take the own predicted shots over (by kind and owner)", [bolt.serverId, chain.serverId, mt.length], [5, 6, 2]);
}

function tetherPoolChecks(r: UnitRecorder): void {
  const cars = [fakeCar(0, 0), fakeCar(0, -7), fakeCar(30, 30)];
  const server = system(cars);
  const id = server.attachCars(0, 1, { restM: 10.5, reelMps: 3, minLenM: 2, owner: 0 });
  const list = decodeTethers(encodeTethers(server.slots));

  const client = system(cars);
  const touched = client.applyReplica(list, false, [0]);
  r.eq("applyReplica creates the tether (touches the watched car)", [client.liveCount, touched], [1, true]);
  const c = client.get(id)!;
  r.eq("created with the wire numbers", [c.kind, c.owner, c.a.car, c.b.car, c.reelSpeed], ["harpoon", 0, 0, 1, 3]);
  r.near("created with the server's rest length", c.rest, 10.5, 1e-3);
  r.eq("the client never breaks on its own: slip rule off", c.breakSlipDeg, 0);

  // a tether the watched car is not on does not set `touched`
  const far = system(cars);
  const id2 = server.attachCars(1, 2, { restM: 20 });
  const both = decodeTethers(encodeTethers(server.slots));
  r.eq("a cable between two other cars does not touch the own car", far.applyReplica(both.filter((x) => x.id === id2), false, [0]), false);
  server.release(id2, "manual");

  // merge keeps the predicted reel; restore puts the server's back
  for (let i = 0; i < 30; i++) client.step(DT, [cars[0]!]); // the predicted steps reel on their own
  const predicted = client.get(id)!.rest;
  r.ok("the predicted steps reeled the rest length", predicted < 10, predicted.toFixed(3), "< 10");
  const again = client.applyReplica(list, false, [0]);
  r.eq("merge: nothing changed for the watched car", again, false);
  r.near("merge keeps the predicted rest length", client.get(id)!.rest, predicted, 1e-9);
  client.applyReplica(list, true, [0]);
  r.near("restore puts the server's rest length and age back", client.get(id)!.rest, 10.5, 1e-3);

  // restore, replay, match: the server reels N ticks; the client restores the state of tick 0 and runs the same N predicted ticks
  const N = 40;
  const s0 = decodeTethers(encodeTethers(server.slots));
  for (let i = 0; i < N; i++) server.step(DT);
  const serverRest = server.get(id)!.rest;
  client.applyReplica(s0, true, [0]);
  for (let i = 0; i < N; i++) client.step(DT, [cars[0]!]);
  r.near("replay from the restored state reaches the server's rest length", client.get(id)!.rest, serverRest, 2e-3);
  r.ok("the reel really moved (the check is not vacuous)", serverRest < 10, serverRest.toFixed(3), "< 10");

  // a predicted step applies the pull to the predicted car only and never breaks / ages the tether
  const a = fakeCar(0, 0);
  const bCar = fakeCar(0, -30); // far past the rest length: a strong pull
  const pool = system([a, bCar]);
  const pid = pool.attachCars(0, 1, { restM: 6, owner: 0, breakSlipDeg: 0 });
  const lst = decodeTethers(encodeTethers(pool.slots));
  const cl = system([a, bCar]);
  cl.applyReplica(lst, true, []);
  cl.step(DT, [a]);
  const imp = (a as unknown as { impulses: number[][] }).impulses.length;
  const impB = (bCar as unknown as { impulses: number[][] }).impulses.length;
  r.eq("predicted step: impulse on the predicted car only", [imp > 0, impB], [true, 0]);
  r.eq("predicted step: never ages or breaks", [cl.get(pid)!.age, cl.get(pid)!.state], [0, "live"]);

  // the server breaks it: the list says broken, the client pool follows and the whip leaves after snapHoldS
  server.release(id, "slip");
  const brokenList = decodeTethers(encodeTethers(server.slots));
  const t2 = client.applyReplica(brokenList, false, [0]);
  r.eq("a break in the list ends the tether here (touches the watched car)", [client.get(id)?.state, client.get(id)?.cause, t2], ["broken", "slip", true]);
  r.eq("a broken tether is not pulling", client.liveCount, 0);
  client.stepReplica(TUNING.weapons.tether.snapHoldS + 0.05);
  r.eq("the snapped cable leaves the pool after snapHoldS", client.get(id), null);

  // absent in the list = ended
  const keep = system(cars);
  keep.applyReplica(list, true);
  keep.applyReplica([], true);
  r.eq("a tether missing from the list ends (manual), the whip plays", [keep.get(id)?.state, keep.get(id)?.cause], ["broken", "manual"]);

  // a locally released tether (a predicted reset) stays broken on merge, comes back on restore
  const rel = system(cars);
  rel.applyReplica(list, true, [0]);
  rel.releaseCar(0, "reset");
  rel.applyReplica(list, false, [0]);
  r.eq("merge: a predicted release is kept until the server answers", rel.get(id)?.state, "broken");
  const revived = rel.applyReplica(list, true, [0]);
  r.eq("restore: the replay starts from the server's live tether", [rel.get(id)?.state, revived], ["live", true]);

  // replica cars the pool does not have are skipped
  const sparse = system([cars[0]!]);
  sparse.applyReplica(list, true, []);
  r.eq("a tether to a car this replica lacks is skipped (no crash)", sparse.liveCount, 0);

  // stepReplica refreshes the length and the tension at the cars' poses
  const tens = system([fakeCar(0, 0), fakeCar(0, -20)]);
  tens.applyReplica(decodeTethers([{ ...encodeTethers(server.slots)[0], s: 0, p: [0, 200, 0, 16000, 1500, 24000, 48000], r: 5, id: 77 } as NetTether]), true);
  tens.stepReplica(DT);
  const tt = tens.get(77)!;
  r.ok("stepReplica: length and tension follow the poses", tt.length > 15 && tt.tension > 0, `${tt.length.toFixed(2)} m, ${tt.tension.toFixed(0)} N`, "taut");
}

/** A clutched cable (harpoon / chain): the predicted replay pays the rope out exactly like the server's step (the clutch is in `p`). */
function clutchReplayChecks(r: UnitRecorder): void {
  const mk = (): { cars: Car[]; sys: TetherSystem } => {
    const cars = [fakeCar(0, 0, 0), fakeCar(0, -9, 0)];
    return { cars, sys: system(cars) };
  };
  const S = mk();
  const id = S.sys.attachCars(0, 1, { restM: 4, maxLenM: 40, owner: 0, slipN: 3000, breakSlipDeg: 0, stiffnessNpm: 16000, dampingNs: 0 });
  // car 1 sits 9 m behind: a stretch of 5 m is 80 kN raw, far over the 3 kN clutch
  const list0 = decodeTethers(encodeTethers(S.sys.slots));
  r.eq("the replica copy keeps the clutch", list0[0]?.slipN, 3000);
  S.sys.step(DT);
  const serverRest = S.sys.get(id)!.rest;
  r.ok("the server's clutch paid rope out", serverRest > 4.5, serverRest.toFixed(3), "> 4.5");
  const C = mk();
  C.sys.applyReplica(list0, true, [0]);
  C.sys.step(DT, [C.cars[0]!]);
  r.near("a predicted step pays out the same rope", C.sys.get(id)!.rest, serverRest, 2e-3);
}

function smokePoolChecks(r: UnitRecorder): void {
  const server = new Concealment();
  server.spawn(1, 5, 1, 5, 0.4, 0, 8, 6, false);
  server.spawn(1, 9, 1, 5, 0, 0, 3.6, 4, true);
  const lst = (): ReturnType<typeof decodeSmoke> => decodeSmoke(encodeSmoke(server.list));
  const client = new Concealment();
  const n = client.syncReplica(lst());
  r.eq("sync spawns every serial the pool lacks", [n, client.count], [2, 2]);
  r.eq("same serials as the server", client.list.filter((v) => v.active).map((v) => v.id), server.list.filter((v) => v.active).map((v) => v.id));
  r.eq("syncing the same list again spawns nothing", [client.syncReplica(lst()), client.count], [0, 2]);
  r.ok("the replica answers the queries like the server", client.isHidden(5, 1, 5) === server.isHidden(5, 1, 5) && client.isHidden(5, 1, 5), "same", "same");
  for (let i = 0; i < 90; i++) {
    server.step(DT);
    client.step(DT);
  }
  r.near("the replica ages its own volumes (1.5 s)", client.list[0]!.age, server.list[0]!.age, 1e-6);
  r.ok("both clouds are full grown and hide a car in the core", client.isHidden(5.6, 1, 5) && server.isHidden(5.6, 1, 5), "hidden");
  server.list[1]!.active = false;
  server.count--;
  client.syncReplica(lst());
  r.eq("a serial that left the list is dropped", client.count, 1);
  client.list[0]!.age += 3; // far off the server's: resynced
  client.syncReplica(lst());
  r.near("an age off by seconds is put back to the server's", client.list[0]!.age, server.list[0]!.age, 1e-6);

  // a predicted burst: negative id, left alone by a sync, adopted by the server's volume (one cloud)
  const c2 = new Concealment();
  const v = c2.spawn(2, 0, 1, 0, 0, 0, 8, 6, false);
  const pid = c2.markPredicted(v);
  r.ok("a predicted burst has a negative id", pid < 0 && v.id === pid, String(pid), "< 0");
  c2.syncReplica([]);
  r.eq("a sync that lacks it leaves the predicted burst alone", c2.count, 1);
  const s = { id: 41, owner: 2, x: 0.3, y: 1, z: 0.2, vx: 0, vz: 0, age: 0.2, ttl: 6, r1: 8, puff: false };
  c2.adopt(v, s);
  r.eq("adopting gives it the server's id and state", [v.id, v.age, v.x], [41, 0.2, 0.3]);
  r.eq("the sync then spawns no second cloud for that serial", [c2.syncReplica([s], new Set([41])), c2.count], [0, 1]);
  c2.syncReplica([]);
  r.eq("once adopted, a list that drops it removes it", c2.count, 0);
  r.ok("a recycled / expired predicted volume is no longer live", !c2.predictedLive(v, pid), "gone");
}

export function netV23Suites(): UnitSuite[] {
  return [
    { name: "unit: v23 wire (tethers, smoke, events)", run: wireChecks },
    { name: "unit: v23 replica tether pool (merge, restore, replay)", run: tetherPoolChecks },
    { name: "unit: v23 replica smoke pool", run: smokePoolChecks },
    { name: "unit: v23 clutch replay (grapple / chain on the client)", run: clutchReplayChecks },
  ];
}
