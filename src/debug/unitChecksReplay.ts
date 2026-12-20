// Unit suites for the kill cam core (src/replay/, docs/PLAN-v38-kill-cam.md): the frame ring, clips, sampling, the playback
// time warp, moment scores, the shot planner, the state machine and the recorder (on stand-in cars).
import { replayTiming } from "../replay/replayTiming";
import { TUNING } from "../config/tuning";
import { cutClip } from "../replay/clip";
import { newCarPose, sampleCar, sourceAt, warpedLength, projectileTrack, segmentAt } from "../replay/clipMath";
import { CAR_FLOATS, CF, EventRing, FLAG_OWN, FLAG_WRECKED, FrameRing, PF, PROJ_FLOATS } from "../replay/frameRing";
import { CHASE_END_S, SHOT, inChase, planShot, pushOut, shotKindFor } from "../replay/killCamShot";
import type { ShotBlocker, ShotCamera } from "../replay/killCamShot";
import { keepTop, momentTitle, scoreMoment } from "../replay/momentScore";
import type { MomentInput } from "../replay/momentScore";
import { REPLAY_IDLE, replayReduce } from "../replay/replayState";
import type { ReplayEvt, ReplayState } from "../replay/replayState";
import { ReplayRecorder } from "../replay/ReplayRecorder";
import { resolvedWreckItem, resolvedWreckLost } from "../race/wreckHook";
import type { Car } from "../vehicle/Car";
import { pickClipCars } from "../replay/clipCars";
import { killCamEnabled } from "../replay/killCamSetting";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { parseSettings, sanitizeKillCam } from "../app/Settings";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function writeCar(ring: FrameRing, id: number, x: number, z: number, qy = 0, qw = 1): void {
  const o = ring.carOffset();
  const d = ring.cars;
  d.fill(0, o, o + CAR_FLOATS);
  d[o + CF.px] = x;
  d[o + CF.pz] = z;
  d[o + CF.qy] = qy;
  d[o + CF.qw] = qw;
  d[o + CF.car] = id;
}

function ringSuite(r: UnitRecorder): void {
  const ring = new FrameRing(8, 3, 4);
  r.eq("empty", [ring.size, Number.isNaN(ring.oldestT)], [0, true]);
  for (let i = 0; i < 20; i++) {
    ring.begin(i * 0.1);
    writeCar(ring, 0, i, 0);
    writeCar(ring, 1, -i, 0);
  }
  r.eq("wraps at its length", ring.size, 8);
  r.near("oldest frame is the 13th", ring.oldestT, 1.2, 1e-9);
  r.near("newest frame is the 20th", ring.newestT, 1.9, 1e-9);
  r.eq("order position of a time", ring.orderAtOrBefore(1.55), 3);
  r.eq("before the oldest is -1", ring.orderAtOrBefore(0.5), -1);
  r.eq("after the newest is the last", ring.orderAtOrBefore(99), 7);
  const f = ring.indexOf(0);
  r.eq("frame 0 holds its cars", [ring.carCount[f], ring.cars[f * 3 * CAR_FLOATS + CF.px]], [2, 12]);
  // slots cap, no allocation: the typed arrays are the same objects after a lot of frames
  const arrays = [ring.times, ring.cars, ring.projs, ring.carCount];
  for (let i = 0; i < 5000; i++) {
    ring.begin(i);
    for (let k = 0; k < 6; k++) ring.carOffset();
  }
  r.eq("a frame holds at most carSlots cars", ring.carCount[ring.indexOf(7)], 3);
  r.ok(
    "the arrays are never replaced",
    arrays[0] === ring.times && arrays[1] === ring.cars && arrays[2] === ring.projs && arrays[3] === ring.carCount,
  );
  ring.reset();
  r.eq("reset empties it", ring.size, 0);
  const ev = new EventRing(3);
  for (let i = 0; i < 5; i++) ev.push(i, "hit", i, 0, 0, 10, 1, 2);
  r.eq(
    "event ring keeps the newest",
    ev.slice(0, 99).map((e) => e.t),
    [2, 3, 4],
  );
  r.eq(
    "event slice by time",
    ev.slice(3, 3.5).map((e) => e.kind),
    ["hit"],
  );
}

/** A ring with a car 0 driving along +x at 10 m/s (30 Hz), car 1 still, and a projectile racing ahead along +x. */
function drivingRing(): FrameRing {
  const ring = new FrameRing(240, 4, 8);
  for (let i = 0; i < 120; i++) {
    const t = i / 30;
    ring.begin(t);
    writeCar(ring, 0, t * 10, 0);
    writeCar(ring, 1, 50, 5);
    const po = ring.projOffset();
    ring.projs[po + PF.kind] = 0;
    ring.projs[po + PF.px] = t * 40;
    ring.projs[po + PF.py] = 1;
    ring.projs[po + PF.pz] = 0;
  }
  return ring;
}

function clipSuite(r: UnitRecorder): void {
  const ring = drivingRing();
  const ev = new EventRing(8);
  ev.push(1.0, "hit", 0, 0, 0, 45, 1, 0);
  ev.push(3.5, "hit", 0, 0, 0, 5, 1, 0);
  const clip = cutClip(ring, ev, 1.0, 2.0, { victim: 1, killer: 0, cause: "missile", tImpact: 1.8 }, [1, 0])!;
  r.ok("a clip is cut", clip !== null);
  r.eq("its frames are those of the window", clip.frames, 31);
  r.near("it starts at the window start", clip.times[0]!, 1.0, 1e-9);
  r.near("it is as long as the window", clip.duration, 1.0, 1e-9);
  r.eq("only the events inside", clip.events.length, 1);
  r.eq(
    "keeps the asked cars in order",
    clip.cars.map((c) => c.car),
    [1, 0],
  );
  r.eq("a car's data is copied", clip.cars[1]!.data[CF.px], 10);
  r.eq("projectiles are copied", [clip.projCount[0], clip.projs[PF.px]], [1, 40]);
  r.eq(
    "a window outside the ring is null",
    cutClip(ring, ev, 50, 60, { victim: 1, killer: 0, cause: "x", tImpact: 55 }, [0]),
    null,
  );
  const early = cutClip(ring, ev, -5, 0.2, { victim: 1, killer: 0, cause: "x", tImpact: 0 }, [0])!;
  r.near("a window before the buffer starts at the oldest frame", early.times[0]!, 0, 1e-9);
  // the clip does not alias the ring
  ring.cars.fill(0);
  r.eq("a clip survives its ring", clip.cars[1]!.data[CF.px], 10);
}

function sampleSuite(r: UnitRecorder): void {
  const ring = drivingRing();
  const clip = cutClip(ring, new EventRing(4), 0, 3, { victim: 0, killer: -1, cause: "crash", tImpact: 3 }, [0, 1])!;
  const out = newCarPose();
  sampleCar(clip, clip.cars[0]!, 1.0 + 1 / 60, out);
  r.near("a position between two frames", out.x, 10 + 10 / 60, 1e-3);
  sampleCar(clip, clip.cars[0]!, 1.0, out);
  r.near("exactly on a frame", out.x, 10, 1e-4);
  sampleCar(clip, clip.cars[1]!, 2.0, out);
  r.eq("a still car stays", [out.x, out.z], [50, 5]);
  r.ok("the pose is present", out.present);
  // rotation: slerp between two orientations about y
  const rg = new FrameRing(4, 2, 1);
  rg.begin(0);
  writeCar(rg, 0, 0, 0, 0, 1);
  rg.begin(1);
  writeCar(rg, 0, 0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)); // 90 degrees about y
  const c2 = cutClip(rg, new EventRing(1), 0, 1, { victim: 0, killer: -1, cause: "x", tImpact: 1 }, [0])!;
  sampleCar(c2, c2.cars[0]!, 0.5, out);
  r.near("slerp halfway is 45 degrees", Math.atan2(out.qy, out.qw) * 2, Math.PI / 4, 1e-4);
  r.near("the quaternion stays unit", Math.hypot(out.qx, out.qy, out.qz, out.qw), 1, 1e-6);
  // teleport: never blended
  const tg = new FrameRing(4, 2, 1);
  tg.begin(0);
  writeCar(tg, 0, 0, 0);
  tg.begin(1);
  writeCar(tg, 0, 100, 0);
  const c3 = cutClip(tg, new EventRing(1), 0, 1, { victim: 0, killer: -1, cause: "x", tImpact: 1 }, [0])!;
  sampleCar(c3, c3.cars[0]!, 0.4, out);
  r.eq("a 100 m jump is not blended (early)", out.x, 0);
  sampleCar(c3, c3.cars[0]!, 0.6, out);
  r.eq("a 100 m jump is not blended (late)", out.x, 100);
  // a car absent from the clip
  const ag = new FrameRing(4, 2, 1);
  ag.begin(0);
  writeCar(ag, 0, 0, 0);
  ag.begin(1);
  writeCar(ag, 0, 1, 0);
  const c4 = cutClip(ag, new EventRing(1), 0, 1, { victim: 0, killer: -1, cause: "x", tImpact: 1 }, [0, 7])!;
  sampleCar(c4, c4.cars[1]!, 0.5, out);
  r.eq("a car not in the ring is not present", out.present, false);
  r.eq("segment index is clamped", [segmentAt(clip, -1), segmentAt(clip, 99)], [0, clip.frames - 2]);
  // projectile track: walks back from the end
  const track = new Float32Array(clip.frames * 3);
  const found = projectileTrack(clip, 120, 1, 0, 3, track);
  r.eq("the projectile's path is followed back", found, clip.frames);
  r.near("... to its first frame", track[0]!, 0, 1e-3);
  const lost = projectileTrack(clip, 500, 1, 0, 3, track);
  r.eq("a far point finds nothing", lost, 0);
}

function warpSuite(r: UnitRecorder): void {
  const R = TUNING.replay;
  const tm = replayTiming();
  const dur = tm.duration;
  const lead = tm.lead;
  const total = warpedLength(dur, lead, R.slowSpanS, R.slowSpeed);
  r.near("playback is as long as the wreck wait", total, TUNING.damage.wreckSeconds, 1e-9);
  r.near("the shot plan's length is the wreck wait", tm.total, TUNING.damage.wreckSeconds, 1e-9);
  for (const w of [1.5, 2, 2.5, 3, 4]) {
    const t = replayTiming(w);
    r.near(
      `a ${w} s wait: the warped clip fills it`,
      warpedLength(t.duration, t.lead, R.slowSpanS, R.slowSpeed),
      w,
      1e-9,
    );
    r.ok(`a ${w} s wait: lead-up and tail are positive`, t.lead >= 0.6 - 1e-9 && t.tail >= R.slowSpanS);
  }
  const slowStart = lead - R.slowSpanS;
  const impactAt = slowStart + R.slowSpanS / R.slowSpeed;
  let prev = -1;
  let mono = true;
  for (let p = 0; p <= total; p += 0.01) {
    const s = sourceAt(p, dur, lead, R.slowSpanS, R.slowSpeed);
    if (s < prev) mono = false;
    prev = s;
  }
  r.ok("the warp is monotonic", mono);
  r.near("it starts at the clip start", sourceAt(0, dur, lead, R.slowSpanS, R.slowSpeed), 0, 1e-9);
  r.near("it ends at the clip end", sourceAt(total, dur, lead, R.slowSpanS, R.slowSpeed), dur, 1e-9);
  r.near("1.0x before the slow part", sourceAt(0.5, dur, lead, R.slowSpanS, R.slowSpeed), 0.5, 1e-9);
  const a = sourceAt(slowStart + 0.1, dur, lead, R.slowSpanS, R.slowSpeed);
  const b = sourceAt(slowStart + 0.2, dur, lead, R.slowSpanS, R.slowSpeed);
  r.near("half speed round the impact", (b - a) / 0.1, R.slowSpeed, 1e-9);
  r.near("the impact is reached mid slow-motion", sourceAt(impactAt, dur, lead, R.slowSpanS, R.slowSpeed), lead, 1e-9);
}

const M = (p: Partial<MomentInput>): MomentInput => ({
  t: 10,
  victim: 1,
  killer: 0,
  cause: "missile",
  hp: 45,
  victimWasLeader: false,
  localInvolved: false,
  ...p,
});

function momentSuite(r: UnitRecorder): void {
  const base = scoreMoment(M({}), []);
  r.ok("a Seeker kill scores", base > 0);
  r.ok("a Skyhammer outscores a Seeker", scoreMoment(M({ cause: "skyhammer" }), []) > base);
  r.ok("a bigger hit scores more", scoreMoment(M({ hp: 60 }), []) > base);
  r.ok("a multi-kill scores more", scoreMoment(M({ t: 12, victim: 2 }), [M({ t: 10 })]) > base);
  r.ok("... not outside the window", scoreMoment(M({ t: 30, victim: 2 }), [M({ t: 10 })]) === base);
  r.ok("... not another killer's", scoreMoment(M({ t: 12, victim: 2 }), [M({ t: 10, killer: 3 })]) === base);
  r.ok("the leader down scores more", scoreMoment(M({ victimWasLeader: true }), []) > base);
  r.ok("the local player's moment scores more", scoreMoment(M({ localInvolved: true }), []) > base);
  r.eq("a self crash scores 0", scoreMoment(M({ killer: -1, cause: "crash" }), []), 0);
  r.ok("a world kill still counts", scoreMoment(M({ killer: -1, cause: "train" }), []) > 0);
  r.eq("title: double kill", momentTitle(M({ t: 12 }), [M({ t: 10 })]), "DOUBLE KILL");
  r.eq("title: skyhammer", momentTitle(M({ cause: "skyhammer" }), []), "SKYHAMMER");
  r.eq("title: best hit", momentTitle(M({}), []), "BEST HIT 45 HP");
  // top 3 with a minimum gap
  const list: { score: number; t: number; id: string }[] = [];
  keepTop(list, { score: 50, t: 0, id: "a" });
  keepTop(list, { score: 40, t: 10, id: "b" });
  keepTop(list, { score: 30, t: 20, id: "c" });
  r.eq(
    "three kept, best first",
    list.map((e) => e.id),
    ["a", "b", "c"],
  );
  const drop = keepTop(list, { score: 20, t: 30, id: "d" });
  r.eq("a lower fourth is dropped", [drop?.id, list.length], ["d", 3]);
  const evict = keepTop(list, { score: 60, t: 40, id: "e" });
  r.eq("a better fourth evicts the lowest", [evict?.id, list.map((e) => e.id)], ["c", ["e", "a", "b"]]);
  keepTop(list, { score: 70, t: 41, id: "f" });
  r.eq(
    "a better one inside the gap replaces its neighbour",
    list.map((e) => e.id),
    ["f", "a", "b"],
  );
  r.eq("a worse one inside the gap is dropped", keepTop(list, { score: 5, t: 41.5, id: "g" })?.id, "g");
  r.eq("a score of 0 is never kept", keepTop([], { score: 0, t: 0 })?.score, 0);
}

function shotSuite(r: UnitRecorder): void {
  r.eq(
    "missile causes chase",
    ["missile", "darts", "hornet", "tailgunner", "skyhammer"].map((c) => shotKindFor(c, true)),
    Array(5).fill("missile"),
  );
  r.eq("a gatling kill is the shoulder shot", shotKindFor("gatling", true), "shoulder");
  r.eq("... but not without a killer", shotKindFor("gatling", false), "orbit");
  r.eq(
    "the world is an orbit",
    ["crash", "water", "train", "fall"].map((c) => shotKindFor(c, false)),
    Array(4).fill("orbit"),
  );
  const flat = (): number => 0;
  const hill = (x: number): number => 20 + x * 0.1;
  const out: ShotCamera = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, fov: 0 };
  const victim = { x: 0, y: 0.5, z: 0 };
  for (const kind of ["missile", "shoulder", "orbit"] as const) {
    for (const rel of [-1.2, -0.5, -0.1, 0, 0.3]) {
      planShot(
        {
          kind,
          rel,
          victim,
          killer: { x: -30, y: 0.5, z: 0 },
          proj: { x: -12, y: 1.5, z: 0 },
          heightAt: hill,
          blockers: [],
        },
        out,
      );
      r.ok(
        `${kind} at ${rel}: never under the terrain`,
        out.py >= hill(out.px) + SHOT.minAboveGroundM - 1e-9,
        String(out.py),
        `>= ${hill(out.px) + SHOT.minAboveGroundM}`,
      );
    }
  }
  // inside a box: pushed out
  const box: ShotBlocker = { x: 0, z: 14, radius: 5, y: 0, height: 30 };
  planShot({ kind: "orbit", rel: Math.asin(1) / SHOT.orbitRadPerS, victim, heightAt: flat, blockers: [box] }, out);
  r.ok(
    "the camera is pushed out of a blocker",
    Math.hypot(out.px - box.x, out.pz - box.z) >= box.radius,
    "d=" + Math.hypot(out.px - box.x, out.pz - box.z).toFixed(2),
  );
  const p = { x: 1, y: 1, z: 14 };
  r.eq("pushOut counts pushes", pushOut(p, [box]), 1);
  const high = { x: 1, y: 100, z: 14 };
  r.eq("a camera above a low box is left", pushOut(high, [{ ...box, height: 3 }]), 0);
  planShot(
    {
      kind: "missile",
      rel: -0.8,
      victim,
      proj: { x: -20, y: 2, z: 0 },
      projDir: { x: 1, y: 0, z: 0 },
      heightAt: flat,
      blockers: [],
    },
    out,
  );
  r.ok(
    "the chase camera is behind the missile and looks ahead of it",
    out.px < -20 && out.tx > -20,
    `${out.px} / ${out.tx}`,
  );
  planShot(
    { kind: "shoulder", rel: -0.5, victim, killer: { x: -30, y: 0.5, z: 0 }, heightAt: flat, blockers: [] },
    out,
  );
  r.ok("the shoulder camera is behind the killer, aimed at the victim", out.px < -30 && out.tx === victim.x);
}

function stateSuite(r: UnitRecorder): void {
  const wreck = (p: Partial<Extract<ReplayEvt, { type: "wreck" }>> = {}): ReplayEvt => ({
    type: "wreck",
    enabled: true,
    spectating: false,
    raceActive: true,
    sinceLastS: 99,
    ...p,
  });
  const run = (s: ReplayState, ...e: ReplayEvt[]): ReplayState => e.reduce(replayReduce, s);
  const armed = run(REPLAY_IDLE, wreck());
  const playing = run(armed, { type: "clipReady" });
  r.eq("idle + wreck = armed", armed.phase, "armed");
  r.eq("armed + clip = playing", playing.phase, "playing");
  r.eq("a wreck while off stays idle", run(REPLAY_IDLE, wreck({ enabled: false })).phase, "idle");
  r.eq("... while spectating", run(REPLAY_IDLE, wreck({ spectating: true })).phase, "idle");
  r.eq("... when the race is over", run(REPLAY_IDLE, wreck({ raceActive: false })).phase, "idle");
  r.eq("... within the 5 s cap", run(REPLAY_IDLE, wreck({ sinceLastS: 4.9 })).phase, "idle");
  r.eq("a clip with nothing armed is ignored", run(REPLAY_IDLE, { type: "clipReady" }).phase, "idle");
  r.eq("a wreck while playing is ignored", run(playing, wreck()).phase, "playing");

  r.eq("the clip ending goes to ending", run(playing, { type: "clipEnded" }).phase, "ending");
  r.eq("clipEnded is ignored when not playing", run(armed, { type: "clipEnded" }).phase, "armed");
  for (const phase of ["idle", "armed", "playing", "ending"] as const) {
    const s: ReplayState = { phase, t: 0.1, sinceLastS: 1 };
    for (const e of ["respawned", "raceEnded", "spectateStarted", "disabled"] as const) {
      const n = replayReduce(s, { type: e });
      r.eq(`${e} from ${phase}`, n.phase, phase === "idle" ? "idle" : "ending");
    }
  }
  const ending = run(playing, { type: "respawned" });
  r.eq("the respawn is never held: ending at once", ending.phase, "ending");
  r.eq("ending is a short cut", run(ending, { type: "tick", dt: 0.05 }).phase, "ending");
  r.eq("... then idle", run(ending, { type: "tick", dt: TUNING.replay.endCutS + 0.01 }).phase, "idle");
  r.ok("the cap restarts from the clip", run(armed, { type: "clipReady" }).sinceLastS === 0);
  r.ok("time since the last clip counts up", run(playing, { type: "tick", dt: 2 }).sinceLastS === 2);
}

/** A stand-in for the parts of a Car the recorder reads. */
function fakeCar(i: number): Car {
  return {
    hasDrawnPose: true,
    drawnPos: [i, 1, 2 * i],
    drawnRot: [0, Math.sin(0.1 * i), 0, Math.cos(0.1 * i)],
    renderSpeedKmh: 10 * i,
    vehicle: { wheels: [{ steerAngle: 0.1 * i, spin: i }] },
    wrecked: i === 2,
    isProtected: false,
  } as unknown as Car;
}

function recorderSuite(r: UnitRecorder): void {
  const rec = new ReplayRecorder();
  const cars = [fakeCar(0), fakeCar(1), fakeCar(2)];
  const projs = [{ kind: "missile", position: { x: 5, y: 6, z: 7 } }];
  const each = (cb: (p: (typeof projs)[number]) => void): void => projs.forEach(cb);
  for (let i = 0; i < 60; i++) rec.sample(1 / 60, cars, 1, each);
  r.eq("30 Hz from 60 fps frames", rec.written, 30);
  const ring = rec.ring;
  const f = ring.indexOf(ring.size - 1);
  const o = f * ring.carSlots * CAR_FLOATS;
  r.eq("three cars written", ring.carCount[f], 3);
  r.eq(
    "a car's drawn position",
    [ring.cars[o + CAR_FLOATS + CF.px], ring.cars[o + CAR_FLOATS + CF.py], ring.cars[o + CAR_FLOATS + CF.pz]],
    [1, 1, 2],
  );
  r.near(
    "its steer and speed",
    ring.cars[o + CAR_FLOATS + CF.steer]! + ring.cars[o + CAR_FLOATS + CF.speed]!,
    10.1,
    1e-5,
  );
  r.eq("the own car is flagged", ring.cars[o + CAR_FLOATS + CF.flags]! & FLAG_OWN, FLAG_OWN);
  r.eq("a wrecked car is flagged", ring.cars[o + 2 * CAR_FLOATS + CF.flags]! & FLAG_WRECKED, FLAG_WRECKED);
  r.eq("the projectile is copied", [ring.projCount[f], ring.projs[f * ring.projSlots * PROJ_FLOATS + PF.px]], [1, 5]);
  const cut = rec.noteWreck({ victim: 2, killer: 1, cause: "missile", item: "missile", hp: 45 }, 2, 1, 4);
  r.ok("a wreck is booked at the recorder time", Math.abs(cut.t - rec.now) < 1e-9);
  const clip = rec.cut(cut, [2, 1, 0]);
  r.ok(
    "a clip can be cut from the recorder",
    clip !== null && clip.frames > 10 && clip.events.some((e) => e.kind === "wreck"),
  );
  rec.reset();
  r.eq("reset empties it", [rec.ring.size, rec.now, rec.wrecks.length], [0, 0, 0]);
  const hidden = { ...fakeCar(0), hasDrawnPose: false } as unknown as Car;
  for (let i = 0; i < 4; i++) rec.sample(1 / 30, [hidden], 0, () => {});
  r.eq("a car with no drawn pose is skipped", rec.ring.carCount[rec.ring.indexOf(0)], 0);
}

function reviewSuite(r: UnitRecorder): void {
  // the wrecking event can come a tick before the car counts as wrecked: its item and HP are read from the held event
  r.eq("a held wrecking event names the item", resolvedWreckItem({ item: "seeker" }, undefined), "seeker");
  r.eq("this tick's item is used when nothing is held", resolvedWreckItem(undefined, "mine"), "mine");
  r.eq("the held item wins over a later event's", resolvedWreckItem({ item: "seeker" }, "mine"), "seeker");
  r.eq("no item at all stays none", resolvedWreckItem(undefined, undefined), undefined);
  r.eq("a wreck with no held event cost 0 HP (no stale value)", resolvedWreckLost(undefined), 0);
  r.eq("a held event's HP is used", resolvedWreckLost({ lost: 45 }), 45);

  // eight bots shooting gatlings for 2 s must not flush the wreck (or a big hit) out of the event ring
  const rec = new ReplayRecorder();
  const cars = [fakeCar(0), fakeCar(1), fakeCar(2)];
  const each = (): void => {};
  for (let i = 0; i < 60; i++) rec.sample(1 / 30, cars, 0, each);
  rec.noteHit(1, 1, 1, 45, 2, 1); // a Seeker
  for (let i = 0; i < 8 * 20 * 2; i++) rec.noteHit(1, 1, 1, 3, 2, 1); // 8 bots x 20 rounds/s x 2 s
  r.eq("small hits are not recorded", rec.events.size, 1);
  const w = rec.noteWreck({ victim: 2, killer: 1, cause: "gatling", hp: 3 }, 1, 1, 1);
  const clip = rec.cut(w, [2, 1, 0]);
  r.ok(
    "the wreck and the big hit are in the clip",
    !!clip && clip.events.some((e) => e.kind === "wreck") && clip.events.some((e) => e.kind === "hit"),
  );

  // 30 Hz must survive float drift in the frame time
  const drift = new ReplayRecorder();
  for (let i = 0; i < 300; i++) drift.sample((1 / 30) * 0.9999999, cars, 0, each);
  r.ok(
    "a frame time a hair under 1/30 s still records every frame",
    drift.written >= 295,
    String(drift.written),
    ">= 295",
  );

  // the clip carries the projectile kind table
  const rk = new ReplayRecorder();
  const projs = [{ kind: "darts", position: { x: 1, y: 1, z: 1 } }];
  for (let i = 0; i < 40; i++) rk.sample(1 / 30, cars, 0, (cb) => projs.forEach(cb));
  const wk = rk.noteWreck({ victim: 2, killer: 1, cause: "darts", hp: 40 }, 1, 1, 1);
  r.ok("the clip keeps the projectile kinds", rk.cut(wk, [2, 1])?.kinds?.includes("darts") === true);

  // the missile chase lasts SHOT.chaseS, ending CHASE_END_S before the impact
  r.ok("no chase before its window", !inChase("missile", true, -(SHOT.chaseS + CHASE_END_S) - 0.01));
  r.ok("chase at the start of its window", inChase("missile", true, -(SHOT.chaseS + CHASE_END_S) + 0.01));
  r.ok("no chase right at the impact", !inChase("missile", true, -CHASE_END_S + 0.01));
  r.ok(
    "no chase without a projectile or for another shot",
    !inChase("missile", false, -0.5) && !inChase("orbit", true, -0.5),
  );
}

function settingSuite(r: UnitRecorder): void {
  r.eq(
    "killCam sanitizer",
    [
      sanitizeKillCam("on"),
      sanitizeKillCam("off"),
      sanitizeKillCam("auto"),
      sanitizeKillCam(5),
      sanitizeKillCam(undefined),
    ],
    ["on", "off", "auto", "auto", "auto"],
  );
  r.eq(
    "auto: on for desktop and tablet, off on a phone",
    [killCamEnabled("auto", "desktop"), killCamEnabled("auto", "tablet"), killCamEnabled("auto", "phone")],
    [true, true, false],
  );
  r.eq("on / off are absolute", [killCamEnabled("on", "phone"), killCamEnabled("off", "desktop")], [true, false]);
  r.eq("?off=killCam wins", killCamEnabled("on", "desktop", true), false);
  r.eq("saved settings keep it", parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, killCam: "off" })).killCam, "off");
  r.eq("a settings file without it reads auto", parseSettings("{}").killCam, "auto");
}

function clipCarsSuite(r: UnitRecorder): void {
  const ring = new FrameRing(4, 6, 1);
  ring.begin(0);
  const at = [0, 10, 3, 50, 7, 90];
  at.forEach((x, id) => writeCar(ring, id, x, 0));
  r.eq("victim, killer, then the nearest others", pickClipCars(ring, 1, 5, 6, 4), [1, 5, 4, 2]);
  r.eq("no killer", pickClipCars(ring, 1, -1, 4, 3), [1, 2, 0]);
  r.eq("only racers (index < racers)", pickClipCars(ring, 0, -1, 2, 4), [0, 1]);
  r.eq("a killer that is the victim is not twice", pickClipCars(ring, 2, 2, 6, 2), [2, 0]);
  r.eq("an empty ring still names the victim", pickClipCars(new FrameRing(2, 2, 1), 3, 1, 4, 4), [3, 1]);
}

export function replaySuites(): UnitSuite[] {
  return [
    { name: "unit: replay settings", run: settingSuite },
    { name: "unit: replay clip cars", run: clipCarsSuite },
    { name: "unit: replay frame ring and event ring", run: ringSuite },
    { name: "unit: replay clip slice", run: clipSuite },
    { name: "unit: replay sampling (spline, slerp, teleport)", run: sampleSuite },
    { name: "unit: replay time warp", run: warpSuite },
    { name: "unit: replay moment score and top three", run: momentSuite },
    { name: "unit: replay shot planner", run: shotSuite },
    { name: "unit: replay state machine", run: stateSuite },
    { name: "unit: replay recorder", run: recorderSuite },
    { name: "unit: replay review fixes (held wreck item, event flush, clock drift, chase window)", run: reviewSuite },
  ];
}
