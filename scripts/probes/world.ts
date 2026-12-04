import { NullEngine, Scene, Vector3 } from "@babylonjs/core";
import type { PhysicsEngine } from "@babylonjs/core";
import { initPhysics, stepPhysics } from "../../src/core/Physics";
import { Track } from "../../src/track/Track";
import { TEST_OVAL } from "../../src/maps/testOval";
import { RaceManager } from "../../src/race/RaceManager";
import { Input } from "../../src/input/Input";
import { CollisionGroup } from "../../src/types";
import { TUNING } from "../../src/config/tuning";
import type { Car } from "../../src/vehicle/Car";
import { PhysicsRaycastResult } from "@babylonjs/core";

let fails = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
}

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }) {
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  check("scene.physicsEnabled false", scene.physicsEnabled === false);
  const track = new Track(scene, TEST_OVAL);
  stepPhysics(scene, TUNING.sim.fixedDt);
  const pe = scene.getPhysicsEngine() as PhysicsEngine;
  const wp = track.waypoints;
  const R = TUNING.track.turnRadius;

  // waypoints
  const n = wp.length;
  let minD = 1e9, maxD = 0;
  for (let i = 0; i < n; i++) {
    const d = Vector3.Distance(wp[i]!, wp[(i + 1) % n]!);
    minD = Math.min(minD, d); maxD = Math.max(maxD, d);
  }
  check("waypoints closed & roughly evenly spaced", maxD < 5.02 && minD > 4.6, `n=${n} chord min ${minD.toFixed(3)} max ${maxD.toFixed(3)}`);
  check("waypoints[0] at (R, spawnZ+5)", Vector3.Distance(wp[0]!, new Vector3(R, 0, TUNING.track.spawnZ + 5)) < 1e-6);
  check("length", Math.abs(track.length - (600 + 2 * Math.PI * R)) < 1e-6, track.length.toFixed(2));
  check("all waypoints y=0", wp.every((w) => w.y === 0));

  // nearest
  let q = track.nearest(new Vector3(60, 0, 0));
  check("nearest (60,0,0)", q.distance < 1e-9 && Math.abs(q.heading) < 1e-9, JSON.stringify(q));
  q = track.nearest(new Vector3(-60, 0, 0));
  check("nearest (-60,0,0) heading PI", q.distance < 1e-9 && Math.abs(q.heading - Math.PI) < 1e-9, JSON.stringify(q));
  q = track.nearest(new Vector3(52, 0, 0));
  check("nearest (52,0,0) distance 8", Math.abs(q.distance - 8) < 1e-9);
  q = track.nearest(wp[0]!);
  check("nearest(waypoints[0]) index 0 progress 0", q.index === 0 && q.progress < 1e-9 && q.distance < 1e-9, JSON.stringify(q));
  let worst = 0, badIdx = 0, badHead = 0;
  for (let i = 0; i < n; i++) {
    const r = track.nearest(wp[i]!);
    worst = Math.max(worst, r.distance);
    if (r.index !== i) badIdx++;
    const nx = wp[(i + 1) % n]!;
    const fwd = Math.atan2(nx.x - wp[i]!.x, nx.z - wp[i]!.z);
    let dh = Math.abs(r.heading - fwd); dh = Math.min(dh, 2 * Math.PI - dh);
    if (dh > 0.05) badHead++;
  }
  check("nearest on every waypoint: dist~0, index match, heading ~ tangent", worst < 1e-6 && badIdx === 0 && badHead === 0, `worst ${worst}, badIdx ${badIdx}, badHead ${badHead}`);
  // progress monotone along waypoints
  let mono = true;
  for (let i = 1; i < n; i++) if (track.nearest(wp[i]!).progress <= track.nearest(wp[i - 1]!).progress) mono = false;
  check("progress strictly increasing along waypoints", mono);
  q = track.nearest(new Vector3(0, 0, 215));
  check("nearest top apex heading -PI/2 (driving -X)", Math.abs(q.distance - 5) < 1e-9 && Math.abs(q.heading + Math.PI / 2) < 1e-9, JSON.stringify(q));
  q = track.nearest(new Vector3(0, 0, -215));
  check("nearest bottom apex heading PI/2", Math.abs(q.heading - Math.PI / 2) < 1e-9 && Math.abs(q.distance - 5) < 1e-9, JSON.stringify(q));

  // spots
  check("spawn", track.spawn.position.x === 60 && track.spawn.position.z === -140 && track.spawn.heading === 0);
  check("dummy spots", track.dummySpots.length === 3 &&
    track.dummySpots[0]!.position.x === 64.5 && track.dummySpots[0]!.position.z === 130 &&
    track.dummySpots[1]!.position.x === -64.5 && track.dummySpots[1]!.position.z === -60 &&
    track.dummySpots[2]!.position.z === -120 && track.dummySpots[2]!.heading === Math.PI);
  check("pickup / boost pad spots", track.pickupSpots[0]!.equals(new Vector3(60, 0, 60)) && track.boostPadSpots[0]!.position.equals(new Vector3(-60, 0, 50)) && track.boostPadSpots[0]!.heading === Math.PI);

  // downward rays
  const hit = new PhysicsRaycastResult();
  let groundOk = 0, groundTotal = 0, offTrackOk = 0;
  const probe = (p: Vector3, mask: number, dir: Vector3, len: number) => {
    pe.raycastToRef(p, p.add(dir.scale(len)), hit, { collideWith: mask });
    return hit.hasHit ? hit.hitDistance : -1;
  };
  for (let i = 0; i < n; i++) {
    for (const off of [-hw(track), 0, hw(track)]) {
      const nx = wp[(i + 1) % n]!;
      const hd = Math.atan2(nx.x - wp[i]!.x, nx.z - wp[i]!.z);
      const p = new Vector3(wp[i]!.x + Math.cos(hd) * off, 1, wp[i]!.z - Math.sin(hd) * off);
      groundTotal++;
      const d = probe(p, CollisionGroup.GROUND, new Vector3(0, -1, 0), 3);
      if (Math.abs(d - 1) < 1e-3 && hit.hitNormalWorld.y > 0.99) groundOk++;
    }
  }
  for (const [x, z] of [[0, 0], [200, 200], [-300, -300], [340, 340]]) {
    if (Math.abs(probe(new Vector3(x!, 1, z!), CollisionGroup.GROUND, new Vector3(0, -1, 0), 3) - 1) < 1e-3) offTrackOk++;
  }
  check("down rays hit GROUND at y=0 across track (waypoints x 3 lateral)", groundOk === groundTotal, `${groundOk}/${groundTotal}`);
  check("down rays hit GROUND infield / outside", offTrackOk === 4, `${offTrackOk}/4`);

  // wall rays: from the centreline sideways, both sides, at ~every 25 waypoints... use 2*40 places
  let wallOk = 0, wallTotal = 0, worstErr = 0;
  const places = 40;
  for (let k = 0; k < places; k++) {
    const i = Math.floor((k * n) / places);
    const w = wp[i]!;
    const nx = wp[(i + 1) % n]!;
    const hd = Math.atan2(nx.x - w.x, nx.z - w.z);
    for (const side of [1, -1]) {
      const dir = new Vector3(Math.cos(hd) * side, 0, -Math.sin(hd) * side);
      const from = new Vector3(w.x, 0.5, w.z);
      const d = probe(from, CollisionGroup.WALL, dir, 12);
      wallTotal++;
      const err = Math.abs(d - hw(track));
      worstErr = Math.max(worstErr, err);
      if (d > 0 && err < 0.05) wallOk++;
    }
  }
  check("horizontal rays hit WALL at halfWidth, 40 places x 2 sides", wallOk === wallTotal, `${wallOk}/${wallTotal}, worst err ${worstErr.toFixed(4)} m`);
  // dense: no gaps anywhere — 720 places (every 2 waypoints*..)
  let gaps = 0;
  const dense = 1000;
  for (let k = 0; k < dense; k++) {
    const i = (k * 0.195) | 0; // many indices
    const w = wp[i % n]!;
    const nx = wp[(i + 1) % n]!;
    const hd = Math.atan2(nx.x - w.x, nx.z - w.z) + (k % 7) * 0.003;
    for (const side of [1, -1]) {
      const dir = new Vector3(Math.cos(hd) * side, 0, -Math.sin(hd) * side);
      const d = probe(new Vector3(w.x, 0.5, w.z), CollisionGroup.WALL, dir, 12);
      if (d < 0 || Math.abs(d - hw(track)) > 0.3) gaps++;
    }
  }
  check("dense wall sweep (2000 rays) no gaps", gaps === 0, `gaps ${gaps}`);
  // walls are not hit by ground-only rays and vice versa
  check("wall rays ignore GROUND", probe(new Vector3(60, 0.5, 0), CollisionGroup.WALL, new Vector3(0, -1, 0), 3) < 0);

  // Input (headless): neutral
  const inp = new Input();
  const s = inp.poll();
  check("Input.poll neutral headless", s.throttle === 0 && s.brake === 0 && s.steer === 0 && !s.drift && !s.useItem && !s.reset);
  inp.dispose();

  // RaceManager with fake cars
  const mk = () => ({ position: wp[0]!.clone() }) as unknown as Car;
  const place = (c: Car, p: Vector3) => (c as unknown as { position: Vector3 }).position.copyFrom(p);
  const a = mk(), b = mk();
  place(a, track.spawn.position);
  place(b, track.dummySpots[0]!.position);
  const rm = new RaceManager(track, [a, b]);
  const idxPos = (i: number) => wp[((i % n) + n) % n]!;
  const sub = (from: Vector3, to: Vector3, steps: number, f: (p: Vector3) => void) => {
    for (let k = 1; k <= steps; k++) { f(Vector3.Lerp(from, to, k / steps)); rm.update(1 / 60); }
  };
  void sub;
  // spawn is 5 m behind the line
  check("start: lap 0, progress slightly negative", rm.lap(a) === 0 && rm.progress(a) < 0 && rm.progress(a) > -0.02, rm.progress(a).toFixed(4));
  // drive A forward a full lap along waypoints (interpolated)
  const drive = (car: Car, from: number, to: number, step = 1) => {
    // indices from..to (may be descending), 4 sub-steps per waypoint
    const dir = to >= from ? 1 : -1;
    for (let i = from; i !== to; i += dir) {
      const p0 = idxPos(i), p1 = idxPos(i + dir);
      for (let k = 1; k <= 4; k++) { place(car, Vector3.Lerp(p0, p1, k / 4)); rm.update(1 / 60); }
    }
    void step;
  };
  // spawn -> waypoint0 (forward across the start line first time)
  place(a, wp[n - 1]!); rm.update(1 / 60);
  drive(a, n - 1, n + 0); // crosses the line from n-1 to 0
  check("first crossing of the line does not count", rm.lap(a) === 0);
  drive(a, 0, n - 3);
  check("almost full lap: still 0", rm.lap(a) === 0, `progress ${rm.progress(a).toFixed(3)}`);
  drive(a, n - 3, n + 2);
  check("full forward lap counts 1", rm.lap(a) === 1, `lap ${rm.lap(a)} progress ${rm.progress(a).toFixed(3)}`);
  // reverse over the line and forward again: no extra lap
  drive(a, n + 2, n - 3);
  drive(a, n - 3, n + 2);
  check("reverse over line then forward again: still 1", rm.lap(a) === 1, `lap ${rm.lap(a)}`);
  // second lap
  drive(a, n + 2, 2 * n + 2);
  check("second lap counts 2", rm.lap(a) === 2, `lap ${rm.lap(a)}`);

  // car B: go halfway, reverse over the line: no lap
  const b0 = new RaceManager(track, [b]);
  void b0;
  const c = mk();
  place(c, idxPos(3));
  const rm2 = new RaceManager(track, [c]);
  const drive2 = (from: number, to: number) => {
    const dir = to >= from ? 1 : -1;
    for (let i = from; i !== to; i += dir) {
      const p0 = idxPos(i), p1 = idxPos(i + dir);
      for (let k = 1; k <= 4; k++) { place(c, Vector3.Lerp(p0, p1, k / 4)); rm2.update(1 / 60); }
    }
  };
  drive2(3, 0 - 0); // reverse over the start line backwards
  drive2(0, -5);
  drive2(-5, 3);
  check("reversing over the line then forward: no lap", rm2.lap(c) === 0, `lap ${rm2.lap(c)}`);
  // teleport: jump to just behind the line while in far half, then cross: no lap
  place(c, idxPos(Math.floor(n * 0.75))); rm2.update(1 / 60);
  place(c, idxPos(n - 3)); rm2.update(1 / 60);
  drive2(n - 3, n + 3);
  check("teleport near line then cross forward: no lap", rm2.lap(c) === 0, `lap ${rm2.lap(c)}`);
  // teleport across the line forward from the far half, no lap
  place(c, idxPos(Math.floor(n * 0.9))); rm2.update(1 / 60);
  place(c, idxPos(5)); rm2.update(1 / 60);
  check("teleport over the line: no lap", rm2.lap(c) === 0, `lap ${rm2.lap(c)}`);
  // legit lap after a teleport: resumes normally
  drive2(5, n + 5);
  check("legit lap after a teleport still counts", rm2.lap(c) === 1, `lap ${rm2.lap(c)}`);

  // positions
  const x = mk(), y = mk();
  place(x, idxPos(40)); place(y, idxPos(20));
  const rm3 = new RaceManager(track, [x, y]);
  check("position: ahead car is 1st", rm3.position(x) === 1 && rm3.position(y) === 2);
  place(y, idxPos(60)); rm3.update(1 / 60);
  check("position: after overtaking", rm3.position(y) === 1 && rm3.position(x) === 2);
  rm3.reset();
  check("reset clears laps", rm3.lap(x) === 0 && rm3.lap(y) === 0);

  track.dispose();
  console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
  if (fails) process.exitCode = 1;
}

function hw(t: Track): number { return t.halfWidth; }
