// The kill cam (v38 WP3, browser only, offline): when the local player's car is wrecked, a short replay of the kill plays from a
// good camera on ghost cars inside the 2 s wreck window. It NEVER delays or moves the respawn: the sim keeps running under it,
// the reducer (replayState.ts) ends the replay the moment the car is back, and nothing here writes sim state.
// Presentation only: the live cars of the clip are hidden, the camera is held, effects come from the recorded events.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { acquireMissileMeshes, releaseMissileMeshes } from "../weapons/MissileVisual";
import type { MissileMeshes } from "../weapons/MissileVisual";
import type { Car } from "../vehicle/Car";
import type { CarCamera } from "../vehicle/CarCamera";
import type { ReplayOverlay } from "../ui/hud/ReplayOverlay";
import type { ReplayClip } from "./clip";
import { CAR_FLOATS } from "./frameRing";
import { pickClipCars } from "./clipCars";
import { newCarPose, projectileTrack, sampleCar, sourceAt } from "./clipMath";
import type { GhostCars } from "./GhostCars";
import { inChase, planShot, shotKindFor } from "./killCamShot";
import type { ShotBlocker, ShotCamera, ShotInput } from "./killCamShot";
import type { RecorderWreck, ReplayRecorder } from "./ReplayRecorder";
import { REPLAY_IDLE, replayReduce } from "./replayState";
import type { ReplayEvt, ReplayPhase, ReplayState } from "./replayState";
import { ReplayCamera } from "./ReplayCamera";
import { replayTiming } from "./replayTiming";

/** Seconds past the wreck wait after which a replay that has not met its respawn ends by itself. */
const END_GRACE_S = 0.25;

export interface KillCamHost {
  scene: Scene;
  recorder: ReplayRecorder;
  chase: CarCamera;
  ghosts: GhostCars;
  overlay: ReplayOverlay;
  cars: readonly Car[];
  racerCount: number;
  /** Index of the local racer, -1 none. */
  ownIndex(): number;
  /** The camera follows the own car (not spectating). */
  viewingOwn(): boolean;
  /** The race is on and the own car has not finished. */
  raceActive(): boolean;
  paused(): boolean;
  heightAt(x: number, z: number, nearY?: number): number;
  /** Solid obstacles round (x, z) within `r` metres, as camera blockers. */
  blockersNear(x: number, z: number, r: number): ShotBlocker[];
  /** The recorded wreck blast, played again at the impact (effects only: never a rumble or sim path). */
  blast(x: number, y: number, z: number, scale: number): void;
}

/** The projectile the ghost shows, posed from the recorded track. */
interface GhostProjectile {
  mesh: MissileMeshes;
  kind: string;
}

export class KillCam {
  private state: ReplayState = REPLAY_IDLE;
  private readonly cam: ReplayCamera;
  private wreck: RecorderWreck | null = null;
  private clip: ReplayClip | null = null;
  private keep: number[] = [];
  private track = new Float32Array(0);
  private blockers: ShotBlocker[] = [];
  private projectile: GhostProjectile | null = null;
  private p = 0; // playback seconds
  private total = 0;
  private recut = false;
  private lastSrc = 0;
  private ownWasWrecked = false;
  private readonly hidden: Car[] = [];
  private readonly pose = newCarPose();
  private readonly pose2 = newCarPose();
  private readonly shot: ShotCamera = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, fov: 0 };
  private readonly input: ShotInput;
  private readonly dir = new Vector3();
  private enabled = true;

  constructor(private readonly host: KillCamHost) {
    this.cam = new ReplayCamera(host.chase);
    this.input = {
      kind: "orbit",
      rel: 0,
      victim: { x: 0, y: 0, z: 0 },
      heightAt: (x, z) => host.heightAt(x, z),
      blockers: this.blockers,
    };
  }

  get phase(): ReplayPhase {
    return this.state.phase;
  }
  /** The replay is on screen (the App mutes rumble). */
  get playing(): boolean {
    return this.state.phase === "playing";
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) this.dispatch({ type: "disabled" });
  }

  /** The own car was wrecked (RaceSession.onWreckResolved, after the recorder booked it). */
  onWreck(victim: number, killer: number): void {
    const h = this.host;
    if (victim !== h.ownIndex() || victim < 0) return;
    const rec = h.recorder.wrecks[h.recorder.wrecks.length - 1];
    if (!rec || rec.victim !== victim) return;
    this.dispatch({
      type: "wreck",
      enabled: this.enabled,
      spectating: !h.viewingOwn(),
      raceActive: h.raceActive(),
      sinceLastS: this.state.sinceLastS,
    });
    if (this.state.phase !== "armed") return;
    this.keep = pickClipCars(h.recorder.ring, victim, killer, h.racerCount, TUNING.replay.ghosts);
    this.keep = this.keep.filter((i) => h.ghosts.has(i));
    const clip = h.recorder.cut(rec, this.keep);
    if (!clip || clip.frames < 6 || this.keep.length === 0) {
      this.dispatch({ type: "respawned" }); // nothing to show: back to idle without a replay
      return;
    }
    this.wreck = rec;
    this.setClip(clip);
    this.p = 0;
    this.recut = false;
    this.lastSrc = clip.times[0]! - 1;
    this.dispatch({ type: "clipReady" });
    this.begin();
  }

  private setClip(clip: ReplayClip): void {
    this.clip = clip;
    this.total = replayTiming().total;
    // the projectile that did it: the track of the one nearest the victim at the impact frame
    const h = this.host;
    const vi = clip.cars.findIndex((c) => c.car === clip.victim);
    this.track = new Float32Array(clip.frames * 3).fill(NaN);
    const impactK = Math.min(clip.frames - 1, Math.max(0, this.frameAt(clip, clip.tImpact)));
    if (vi >= 0) {
      const base = impactK * CAR_FLOATS;
      const d = clip.cars[vi]!.data;
      projectileTrack(clip, d[base]!, d[base + 1]!, d[base + 2]!, 6, this.track, impactK);
      // the first step may be farther (the hit point is a little in front of the car's centre)
      if (Number.isNaN(this.track[impactK * 3]!))
        projectileTrack(clip, d[base]!, d[base + 1]!, d[base + 2]!, 12, this.track, impactK);
    }
    this.blockers = h.blockersNear(clip.cars[vi]?.data[0] ?? 0, clip.cars[vi]?.data[2] ?? 0, 60);
    this.input.blockers = this.blockers;
  }

  private frameAt(clip: ReplayClip, t: number): number {
    let k = 0;
    while (k < clip.frames - 1 && clip.times[k + 1]! <= t) k++;
    return k;
  }

  private begin(): void {
    const h = this.host;
    this.cam.begin();
    this.hidden.length = 0;
    for (const i of this.keep) {
      const live = h.cars[i];
      if (live && live.isShown) {
        live.setShown(false);
        this.hidden.push(live);
      }
      h.ghosts.show(i, true);
    }
    h.overlay.show();
    this.ownWasWrecked = true;
  }

  private cleanup(): void {
    const h = this.host;
    for (const c of this.hidden) c.setShown(true);
    this.hidden.length = 0;
    h.ghosts.hideAll();
    this.releaseProjectile();
    h.overlay.hide();
    if (this.cam) this.cam.end();
    this.clip = null;
    this.wreck = null;
  }

  private dispatch(e: ReplayEvt): void {
    const before = this.state.phase;
    this.state = replayReduce(this.state, e);
    if (before !== "ending" && before !== "idle" && this.state.phase === "ending") this.cleanup();
  }

  private releaseProjectile(): void {
    if (!this.projectile) return;
    releaseMissileMeshes(this.host.scene, this.projectile.mesh);
    this.projectile = null;
  }

  /** Once per rendered frame, after the sim / render poses and before the chase camera's own update. */
  update(dt: number): void {
    const h = this.host;
    this.dispatch({ type: "tick", dt });
    if (this.state.phase !== "playing") return;
    const own = h.cars[h.ownIndex()];
    if (h.paused() || !own || !h.raceActive() || !h.viewingOwn()) {
      this.dispatch({ type: "respawned" });
      return;
    }
    if (own.wrecked) this.ownWasWrecked = true;
    else if (this.ownWasWrecked) {
      this.dispatch({ type: "respawned" }); // back on the road: the replay ends on the respawn's own tick, never later
      return;
    }
    const clip = this.clip;
    if (!clip) return;
    this.p += dt;
    if (!this.recut && this.p >= replayTiming().tail + 0.1 && this.wreck) {
      // the frames after the impact have been recorded by now: cut the whole window once more
      const full = h.recorder.cut(this.wreck, this.keep);
      if (full && full.frames >= clip.frames) this.setClip(full);
      this.recut = true;
    }
    // the last frame holds until the respawn ends it (the cut back is the respawn's own tick); a respawn that never comes
    // (it always does) would end the replay a quarter second late
    if (this.p >= this.total + END_GRACE_S) {
      this.dispatch({ type: "clipEnded" });
      return;
    }
    this.draw(this.clip!, dt);
  }

  private draw(clip: ReplayClip, dt: number): void {
    const h = this.host;
    const R = TUNING.replay;
    const tm = replayTiming();
    const rel0 = sourceAt(Math.min(this.p, tm.total), tm.duration, tm.lead, R.slowSpanS, R.slowSpeed);
    const src = Math.max(clip.times[0]!, clip.tImpact - tm.lead + rel0);
    for (const c of clip.cars) {
      const pose = sampleCar(clip, c, src, this.pose);
      if (pose.present) h.ghosts.pose(c.car, pose);
    }
    // events between the last frame and this one
    for (const e of clip.events) {
      if (e.kind === "blast" && e.t > this.lastSrc && e.t <= src) h.blast(e.x, e.y, e.z, e.scale);
    }
    this.lastSrc = src;
    // the camera
    const vc = clip.cars.find((c) => c.car === clip.victim);
    if (vc) {
      const v = sampleCar(clip, vc, src, this.pose);
      this.input.victim.x = v.x;
      this.input.victim.y = v.y;
      this.input.victim.z = v.z;
    }
    const kc = clip.killer >= 0 ? clip.cars.find((c) => c.car === clip.killer) : undefined;
    this.input.killer = kc ? sampleCar(clip, kc, src, this.pose2) : undefined;
    const kind = shotKindFor(clip.cause, !!this.input.killer);
    this.input.kind = kind;
    this.input.rel = src - clip.tImpact;
    this.updateProjectile(clip, src);
    planShot(this.input, this.shot);
    const phase = inChase(kind, !!this.input.proj, this.input.rel) ? "chase" : "main";
    this.cam.apply(this.shot, `${kind}:${phase}`, dt);
    h.overlay.setFlash(Math.max(0, 1 - this.p / R.flashS) * 0.9);
  }

  private pos: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  private projDir: { x: number; y: number; z: number } = { x: 0, y: 0, z: 1 };

  /** Poses the ghost projectile on the recorded track (hidden once it has hit) and feeds the shot planner. */
  private updateProjectile(clip: ReplayClip, src: number): void {
    const k = this.frameAt(clip, src);
    const k2 = Math.min(clip.frames - 1, k + 1);
    const a = k * 3;
    const b = k2 * 3;
    const t = this.track;
    const ok = !Number.isNaN(t[a]!) && !Number.isNaN(t[b]!) && src < clip.tImpact;
    if (!ok) {
      this.input.proj = undefined;
      this.input.projDir = undefined;
      this.releaseProjectile();
      return;
    }
    const span = clip.times[k2]! - clip.times[k]!;
    const u = span > 1e-9 ? Math.min(1, Math.max(0, (src - clip.times[k]!) / span)) : 0;
    this.pos.x = t[a]! + (t[b]! - t[a]!) * u;
    this.pos.y = t[a + 1]! + (t[b + 1]! - t[a + 1]!) * u;
    this.pos.z = t[a + 2]! + (t[b + 2]! - t[a + 2]!) * u;
    this.dir.set(t[b]! - t[a]!, t[b + 1]! - t[a + 1]!, t[b + 2]! - t[a + 2]!);
    const len = this.dir.length();
    if (len > 1e-4) {
      this.projDir.x = this.dir.x / len;
      this.projDir.y = this.dir.y / len;
      this.projDir.z = this.dir.z / len;
    }
    this.input.proj = this.pos;
    this.input.projDir = this.projDir;
    if (!this.projectile) {
      const kindName = this.host.recorder.kindOf(this.kindAt(clip, k));
      this.projectile = { mesh: acquireMissileMeshes(this.host.scene, kindName), kind: kindName };
    }
    const n = this.projectile.mesh.node;
    n.position.set(this.pos.x, this.pos.y, this.pos.z);
    n.rotation.y = Math.atan2(this.projDir.x, this.projDir.z);
    n.rotation.x = -Math.asin(Math.max(-1, Math.min(1, this.projDir.y)));
  }

  private kindAt(clip: ReplayClip, k: number): number {
    // kind of the projectile nearest the tracked point in that frame
    const pc = clip.projCount[k] ?? 0;
    let best = 0;
    let bd = Infinity;
    for (let s = 0; s < pc; s++) {
      const o = (k * clip.projSlots + s) * 8;
      const d =
        (clip.projs[o + 1]! - this.track[k * 3]!) ** 2 +
        (clip.projs[o + 2]! - this.track[k * 3 + 1]!) ** 2 +
        (clip.projs[o + 3]! - this.track[k * 3 + 2]!) ** 2;
      if (d < bd) {
        bd = d;
        best = clip.projs[o]!;
      }
    }
    return best;
  }

  /** New race / dispose: back to idle with everything restored. */
  reset(): void {
    if (this.state.phase !== "idle") this.cleanup();
    this.state = REPLAY_IDLE;
  }

  dispose(): void {
    this.reset();
  }
}
