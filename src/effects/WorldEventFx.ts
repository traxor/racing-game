// WorldEventFx: the look of the scheduled world events (docs/PLAN-v31-maps.md WP1): the train, the airliner, the bascule leaves, the
// container and the crane's gantry, plus the level crossing's warning lights and booms. Browser only. Everything is built in the
// constructor (before `raceReady`; the materials are compiled by the session's warm-up: every mesh exists and is enabled, parked far
// below the world) and `sync` only moves it: the bodies follow `evalBodies` (the very poses the colliders use), the lights and
// booms follow `crossingState`. No varyings are added to any material; plain PBR on shared materials, one mesh per body.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { WorldHazards } from "../race/WorldHazards";
import {
  bodyCount,
  crossingState,
  evalBodies,
  newBodyPose,
  newCrossingState,
} from "../race/worldEventMath";
import type { BodyPose, CrossingState, ResolvedEvent } from "../race/worldEventMath";
import type { TrackLayout } from "../track/TrackLayout";

const PARK_Y = -300;

interface BodyView {
  mesh: Mesh;
  /** Extra meshes that follow the body (a locomotive's cab, a fuselage's nose). */
  extra: Mesh[];
}

interface Signal {
  re: ResolvedEvent;
  ci: number;
  lamps: Mesh[];
  boom: Mesh[];
  /** Boom arm: 0 = up, 1 = down; smoothed. */
  arm: number;
  lampOn: boolean;
}

export class WorldEventFx {
  private readonly root: TransformNode;
  private readonly bodies: BodyView[][] = [];
  private readonly poses: BodyPose[][] = [];
  private readonly signals: Signal[] = [];
  private readonly state: CrossingState = newCrossingState();
  private readonly q = Quaternion.Identity();
  private readonly mats: Record<string, PBRMaterial> = {};
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly hazards: WorldHazards,
    private readonly track: TrackLayout,
  ) {
    this.root = new TransformNode("worldEventFx", scene);
    const m = (name: string, c: [number, number, number], metal = 0.2, rough = 0.6, emissive?: [number, number, number]): PBRMaterial => {
      const p = new PBRMaterial(`worldFx.${name}`, scene);
      p.albedoColor = new Color3(c[0], c[1], c[2]);
      p.metallic = metal;
      p.roughness = rough;
      if (emissive) p.emissiveColor = new Color3(emissive[0], emissive[1], emissive[2]);
      this.mats[name] = p;
      return p;
    };
    m("loco", [0.62, 0.1, 0.08], 0.3, 0.45);
    m("freight", [0.28, 0.2, 0.15], 0.15, 0.7);
    m("coach", [0.72, 0.74, 0.78], 0.4, 0.4);
    m("plane", [0.86, 0.88, 0.92], 0.5, 0.35);
    m("planeWing", [0.7, 0.74, 0.8], 0.5, 0.4);
    m("leaf", [0.42, 0.44, 0.47], 0.3, 0.6);
    m("container", [0.14, 0.34, 0.6], 0.2, 0.55);
    m("steel", [0.9, 0.62, 0.1], 0.35, 0.5);
    m("pole", [0.82, 0.82, 0.84], 0.4, 0.5);
    m("boom", [0.92, 0.92, 0.92], 0.1, 0.6);
    m("lampOff", [0.25, 0.04, 0.04], 0, 0.5);
    m("lampOn", [1, 0.1, 0.08], 0, 0.4, [3.2, 0.25, 0.2]);
    m("dark", [0.05, 0.05, 0.06], 0.1, 0.7);
    for (const re of hazards.events) this.buildEvent(re);
  }

  private box(name: string, w: number, h: number, d: number, mat: string): Mesh {
    const b = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, this.scene);
    b.material = this.mats[mat]!;
    b.parent = this.root;
    b.isPickable = false;
    b.position.y = PARK_Y;
    b.rotationQuaternion = Quaternion.Identity();
    return b;
  }

  private buildEvent(re: ResolvedEvent): void {
    const n = bodyCount(re);
    const poses = Array.from({ length: n }, newBodyPose);
    this.poses.push(poses);
    const views: BodyView[] = [];
    // sample the dims from the first pose where it exists; the unit meshes are scaled per frame, so build unit boxes
    for (let i = 0; i < n; i++) {
      const mat =
        re.kind === "train"
          ? re.vehicles[i]!.type === 0
            ? "loco"
            : re.vehicles[i]!.type === 2
              ? "coach"
              : "freight"
          : re.kind === "aircraft"
            ? i === 0
              ? "plane"
              : "planeWing"
            : re.kind === "bascule"
              ? "leaf"
              : "container";
      const mesh = this.box(`worldFx.${re.id}.${i}`, 1, 1, 1, mat);
      const extra: Mesh[] = [];
      if (re.kind === "train" && re.vehicles[i]!.type === 0) extra.push(this.box(`worldFx.${re.id}.${i}.cab`, 1, 1, 1, "dark"));
      if (re.kind === "aircraft" && i === 0) extra.push(this.box(`worldFx.${re.id}.tail`, 1, 1, 1, "planeWing"));
      views.push({ mesh, extra });
    }
    this.bodies.push(views);
    if (re.kind === "crane") this.buildGantry(re);
    // warning lights and booms at the hazardous crossings of trains and aircraft
    if (re.kind === "train" || re.kind === "aircraft") {
      re.crossings.forEach((c, ci) => {
        if (!c.hazardous) return;
        const hw = this.track.halfWidthAt(0);
        const lamps: Mesh[] = [];
        const boom: Mesh[] = [];
        for (const side of [-1, 1]) {
          const s = this.track.spotAt(c.distance - 4, side * (hw + 1.4));
          const pole = this.box(`worldFx.${re.id}.pole${side}`, 0.18, 3.4, 0.18, "pole");
          pole.position.set(s.position.x, s.position.y + 1.7, s.position.z);
          for (const k of [-1, 1]) {
            const lamp = this.box(`worldFx.${re.id}.lamp${side}${k}`, 0.42, 0.42, 0.3, "lampOff");
            lamp.position.set(s.position.x + k * 0.0, s.position.y + 3.1 + (k > 0 ? 0 : -0.55), s.position.z);
            lamp.rotationQuaternion = Quaternion.RotationYawPitchRoll(s.heading, 0, 0);
            lamps.push(lamp);
          }
          const arm = this.box(`worldFx.${re.id}.boom${side}`, 0.14, 0.14, hw * 0.95, "boom");
          arm.metadata = { x: s.position.x, y: s.position.y + 1.1, z: s.position.z, heading: s.heading, side, len: hw * 0.95 };
          boom.push(arm);
        }
        this.signals.push({ re, ci, lamps, boom, arm: 0, lampOn: false });
      });
    }
  }

  /** The crane's static gantry over the road between its two slots. */
  private buildGantry(re: ResolvedEvent): void {
    const cr = re.crane!;
    const hw = this.track.halfWidthAt(0);
    const mid = re.crossings[0]!.distance;
    const span = hw + 3;
    for (const side of [-1, 1]) {
      const s = this.track.spotAt(mid, side * span);
      for (const k of [-1, 1]) {
        const leg = this.box(`worldFx.${re.id}.leg${side}${k}`, 0.9, cr.carryH + 3, 0.9, "steel");
        leg.position.set(s.position.x, s.position.y + (cr.carryH + 3) / 2, s.position.z);
        void k;
      }
    }
    const a = this.track.spotAt(mid, -span);
    const b = this.track.spotAt(mid, span);
    const beam = this.box(`worldFx.${re.id}.beam`, 1.4, 1.4, Math.hypot(b.position.x - a.position.x, b.position.z - a.position.z) + 1.4, "steel");
    beam.position.set((a.position.x + b.position.x) / 2, a.position.y + cr.carryH + 3.2, (a.position.z + b.position.z) / 2);
    beam.rotationQuaternion = Quaternion.RotationYawPitchRoll(Math.atan2(b.position.x - a.position.x, b.position.z - a.position.z), 0, 0);
  }

  /** Moves everything to race time `t` (seconds), `dt` the frame time (the boom arms ease). */
  sync(t: number, dt: number): void {
    if (this.disposed) return;
    const hz = this.hazards;
    for (let e = 0; e < hz.events.length; e++) {
      const re = hz.events[e]!;
      const views = this.bodies[e]!;
      const poses = this.poses[e]!;
      const on = evalBodies(re, hz.worldSeed, t, hz.forcedStart[e] ?? null, poses);
      for (let i = 0; i < views.length; i++) {
        const v = views[i]!;
        if (!on) {
          v.mesh.position.y = PARK_Y;
          for (const x of v.extra) x.position.y = PARK_Y;
          continue;
        }
        const p = poses[i]!;
        v.mesh.position.set(p.x, p.y, p.z);
        v.mesh.scaling.set(p.hx * 2, p.hy * 2, p.hz * 2);
        Quaternion.RotationYawPitchRollToRef(p.yaw, p.pitch, 0, this.q);
        v.mesh.rotationQuaternion!.copyFrom(this.q);
        if (v.extra.length > 0) {
          const x = v.extra[0]!;
          if (re.kind === "train") {
            // a cab: a dark window band across the locomotive's front
            const fx = Math.sin(p.yaw);
            const fz = Math.cos(p.yaw);
            x.scaling.set(p.hx * 1.9, p.hy * 0.55, 0.12);
            x.position.set(p.x + fx * (p.hz - 0.05), p.y + p.hy * 0.3, p.z + fz * (p.hz - 0.05));
            x.rotationQuaternion!.copyFrom(this.q);
          } else {
            // an airliner's tail fin: a thin vertical plate at the back
            const fx = Math.sin(p.yaw);
            const fz = Math.cos(p.yaw);
            x.scaling.set(0.35, p.hy * 3.4, p.hz * 0.16);
            x.position.set(p.x - fx * (p.hz * 0.88), p.y + p.hy * 1.6, p.z - fz * (p.hz * 0.88));
            x.rotationQuaternion!.copyFrom(this.q);
          }
        }
      }
    }
    for (const s of this.signals) {
      crossingState(s.re, s.ci, hz.worldSeed, t, hz.forcedStart[s.re.index] ?? null, this.state);
      const ph = this.state.phase;
      const live = ph === "warn" || ph === "active";
      const armTarget = live && !(ph === "warn" && this.state.toOpenS > s.re.warnS - 1.5) ? 1 : 0;
      s.arm += Math.sign(armTarget - s.arm) * Math.min(Math.abs(armTarget - s.arm), dt / 1.2);
      const blink = live ? Math.floor(t * 2.5) % 2 : -1;
      for (let i = 0; i < s.lamps.length; i++) {
        const on = live && (i & 1) === (blink & 1);
        s.lamps[i]!.material = this.mats[on ? "lampOn" : "lampOff"]!;
      }
      for (const arm of s.boom) {
        const md = arm.metadata as { x: number; y: number; z: number; heading: number; side: number; len: number };
        // the arm is hinged at the roadside pole and swings across the lane: flat over it (down) or pointing at the sky (up)
        const lift = (1 - s.arm) * 1.35;
        const rx = Math.cos(md.heading);
        const rz = -Math.sin(md.heading);
        const dx = -md.side * rx * Math.cos(lift);
        const dz = -md.side * rz * Math.cos(lift);
        const dy = Math.sin(lift);
        arm.position.set(md.x + (dx * md.len) / 2, md.y + (dy * md.len) / 2, md.z + (dz * md.len) / 2);
        Quaternion.RotationYawPitchRollToRef(Math.atan2(dx, dz), -Math.asin(dy), 0, this.q);
        arm.rotationQuaternion!.copyFrom(this.q);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.dispose(false, false);
    for (const m of Object.values(this.mats)) m.dispose();
  }
}
