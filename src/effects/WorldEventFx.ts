// WorldEventFx: the look of the scheduled world events (docs/PLAN-v31-maps.md WP1): the freight / passenger train, the twin-engine airliner,
// the bascule leaves, the crane (gantry, trolley, spreader, cables, container) and the level crossing's flashing lights and boom arms.
// Browser only. Geometry is pure and lives in `worldModels.ts`; here every model is merged into one mesh per material group (a few draw
// calls per model), wagons of the same kind are hardware instances of one source, the airliner has a second, cheaper level of detail
// (and drops its windows / gear far away) and is the only thing that casts shadows (`shadowCasters`, registered by the session).
// Everything is built in the constructor (before `raceReady`; the materials are compiled by the session's warm-up, which walks every
// mesh of the scene incl. the invisible instance sources and disabled ones) and `sync` only moves it: the bodies follow `evalBodies`
// (the very poses the colliders use), the lights and booms follow `crossingState`. No varyings are added to any material.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { WorldHazards } from "../race/WorldHazards";
import {
  bodyCount,
  containerAt,
  crossingState,
  evalBodies,
  hashString,
  newBodyPose,
  newCrossingState,
} from "../race/worldEventMath";
import type { BodyPose, ContainerState, CrossingState, ResolvedEvent } from "../race/worldEventMath";
import { Soup } from "../scenery/CityGeometry";
import type { TrackLayout } from "../track/TrackLayout";
import {
  WORLD_MATS,
  airlinerParts,
  basculeLeafParts,
  boomParts,
  cableParts,
  carrierParts,
  coachParts,
  containerParts,
  crossingLampParts,
  crossingMastParts,
  freightParts,
  gantryParts,
  locomotiveParts,
  part,
  spreaderParts,
  trolleyParts,
} from "./worldModels";
import type { ModelParts } from "./worldModels";

/** Distance (m) beyond which the airliner uses its cheap hull, and beyond which it is not drawn at all. */
const PLANE_LOD1_M = 170;
const PLANE_CULL_M = 900;

interface Body {
  node: TransformNode;
  shown: boolean;
}

interface Signal {
  re: ResolvedEvent;
  ci: number;
  /** [A on, A off, B on, B off]. */
  lamps: Mesh[];
  pivots: { node: TransformNode; side: number; x: number; y: number; z: number; heading: number }[];
  /** Boom arm: 0 = up, 1 = down; smoothed. */
  arm: number;
}

interface CraneView {
  re: ResolvedEvent;
  trolley: TransformNode;
  spreader: TransformNode;
  cables: { node: TransformNode; scale: number }[];
  /** The gantry frame at the road: origin, heading and beam height above the road. */
  ox: number;
  oy: number;
  oz: number;
  heading: number;
  beamY: number;
  hover: number;
}

const UP = new Vector3(0, 1, 0);

export class WorldEventFx {
  /** The meshes that cast shadows (the airliner at its full level of detail). */
  readonly shadowCasters: Mesh[] = [];
  private readonly root: TransformNode;
  private readonly bodies: (Body | null)[][] = [];
  private readonly poses: BodyPose[][] = [];
  private readonly signals: Signal[] = [];
  private readonly cranes: CraneView[] = [];
  private readonly state: CrossingState = newCrossingState();
  private readonly cont: ContainerState = { x: 0, y: 0, z: 0, yaw: 0, phase: "rest", slot: 0, clearM: 0, n: -1 };
  private readonly q = Quaternion.Identity();
  private readonly mats = new Map<string, PBRMaterial>();
  /** Invisible instance sources by model key. */
  private readonly sources = new Map<string, Mesh[]>();
  private readonly owned: Mesh[] = [];
  private readonly v = new Vector3();
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly hazards: WorldHazards,
    private readonly track: TrackLayout,
  ) {
    this.root = new TransformNode("worldEventFx", scene);
    for (const re of hazards.events) this.buildEvent(re);
  }

  // ------------------------------------------------------------------------------------------ building blocks

  private mat(key: string): PBRMaterial {
    let m = this.mats.get(key);
    if (m) return m;
    const d = WORLD_MATS[key];
    if (!d) throw new Error(`WorldEventFx: no material ${key}`);
    m = new PBRMaterial(`worldFx.${key}`, this.scene);
    m.albedoColor = new Color3(d.color[0], d.color[1], d.color[2]);
    m.metallic = d.metallic;
    m.roughness = d.roughness;
    if (d.emissive) m.emissiveColor = new Color3(d.emissive[0], d.emissive[1], d.emissive[2]);
    this.mats.set(key, m);
    return m;
  }

  private mesh(name: string, soup: Soup, matKey: string): Mesh {
    const m = new Mesh(name, this.scene);
    const vd = new VertexData();
    vd.positions = soup.pos;
    vd.normals = soup.nor;
    vd.indices = soup.idx;
    vd.applyToMesh(m);
    m.material = this.mat(matKey);
    m.isPickable = false;
    m.doNotSyncBoundingInfo = false;
    this.owned.push(m);
    return m;
  }

  /** One mesh per material group of `parts`, parented to `node` (null: in world space). */
  private meshes(name: string, parts: ModelParts, node: TransformNode | null): Mesh[] {
    const out: Mesh[] = [];
    for (const key of Object.keys(parts)) {
      const s = parts[key]!;
      if (s.triangles === 0) continue;
      const m = this.mesh(`${name}.${key}`, s, key);
      if (node) m.parent = node;
      out.push(m);
    }
    return out;
  }

  /** Instances of a (built once) model under `node`: the sources are invisible and compile the instance variant. */
  private instances(key: string, build: () => ModelParts, node: TransformNode): void {
    let src = this.sources.get(key);
    if (!src) {
      src = this.meshes(`worldFx.src.${key}`, build(), null);
      for (const m of src) m.isVisible = false;
      this.sources.set(key, src);
    }
    let i = 0;
    for (const s of src) {
      const inst = s.createInstance(`${s.name}.i${i++}`);
      inst.parent = node;
      inst.isPickable = false;
    }
  }

  private newBody(name: string): Body {
    const node = new TransformNode(name, this.scene);
    node.parent = this.root;
    node.rotationQuaternion = Quaternion.Identity();
    node.setEnabled(false);
    return { node, shown: false };
  }

  private static place(b: Body, p: BodyPose, q: Quaternion): void {
    b.node.position.set(p.x, p.y, p.z);
    Quaternion.RotationYawPitchRollToRef(p.yaw, p.pitch, 0, q);
    b.node.rotationQuaternion!.copyFrom(q);
  }

  // ------------------------------------------------------------------------------------------ events

  private buildEvent(re: ResolvedEvent): void {
    const T = TUNING.world;
    const n = bodyCount(re);
    this.poses.push(Array.from({ length: n }, newBodyPose));
    const bodies: (Body | null)[] = [];
    this.bodies.push(bodies);
    if (re.kind === "train") {
      for (let i = 0; i < n; i++) {
        const v = re.vehicles[i]!;
        const b = this.newBody(`worldFx.${re.id}.${i}`);
        const w = T.train.widthM;
        const h = T.train.heightM;
        if (v.type === 3) {
          const cw = T.carrier.widthM;
          const ch = T.carrier.heightM;
          const colour = (hashString(re.id) + i) % 4;
          this.instances(`carrier${v.len}.${colour}`, () => carrierParts(v.len, cw, ch, colour), b.node);
        } else if (v.type === 0) this.instances(`loco${v.len}`, () => locomotiveParts(v.len, w, h), b.node);
        else if (v.type === 2) this.instances(`coach${v.len}`, () => coachParts(v.len, w, h), b.node);
        else {
          const variant = i % 3;
          this.instances(`wagon${variant}.${v.len}`, () => freightParts(variant, v.len, w, h), b.node);
        }
        bodies.push(b);
      }
    } else if (re.kind === "aircraft") {
      bodies.push(this.buildAircraft(re));
      for (let i = 1; i < n; i++) bodies.push(null); // the wing box is collision only
    } else if (re.kind === "bascule") {
      const g = re.bas!;
      for (let i = 0; i < n; i++) {
        const b = this.newBody(`worldFx.${re.id}.leaf${i}`);
        this.instances(`leaf${re.id}`, () => basculeLeafParts(g.widthM, g.thickM, g.leafM), b.node);
        bodies.push(b);
      }
    } else {
      const g = re.crane!;
      const b = this.newBody(`worldFx.${re.id}.box`);
      const colour = hashString(re.id) % 4;
      this.meshes(`worldFx.${re.id}.box`, containerParts(g.len, g.wid, g.hgt, colour), b.node);
      bodies.push(b);
      this.buildCrane(re);
    }
    if (re.kind === "train" || re.kind === "aircraft") this.buildSignals(re);
  }

  private buildAircraft(re: ResolvedEvent): Body {
    const A = TUNING.world.aircraft;
    const dims = { lengthM: re.acLen, spanM: re.acSpan, radiusM: A.fuselageRadiusM, wheelToCentreM: A.wheelToCentreM };
    const b = this.newBody(`worldFx.${re.id}.plane`);
    const lod0 = this.meshes(`worldFx.${re.id}.plane`, airlinerParts(dims, 0), b.node);
    const lod1 = airlinerParts(dims, 1);
    for (const m of lod0) {
      const key = m.name.slice(m.name.lastIndexOf(".") + 1);
      const low = lod1[key] && lod1[key]!.triangles > 0 ? this.mesh(`worldFx.${re.id}.planeLow.${key}`, lod1[key]!, key) : null;
      m.addLODLevel(PLANE_LOD1_M, low);
      m.addLODLevel(PLANE_CULL_M, null);
      this.shadowCasters.push(m);
    }
    return b;
  }

  private buildCrane(re: ResolvedEvent): void {
    const g = re.crane!;
    const hw = this.track.halfWidthAt(0);
    const mid = re.crossings[0]!.distance;
    // the gantry stands over the middle of the two slots with its beam along the line between them (two lanes of a canyon: a wide span)
    const sdx = g.sx[1] - g.sx[0];
    const sdz = g.sz[1] - g.sz[0];
    const span = Math.max(hw + 3, Math.hypot(sdx, sdz) / 2 + Math.max(g.wid, g.len) / 2 + 3);
    const H = g.carryH + g.hgt + 2.2;
    const road = this.track.spotAt(mid, 0);
    const at = {
      position: { x: (g.sx[0] + g.sx[1]) / 2, y: Math.min(g.sy[0], g.sy[1]) - g.hgt / 2, z: (g.sz[0] + g.sz[1]) / 2 },
      heading: Math.hypot(sdx, sdz) > 0.5 ? Math.atan2(-sdz, sdx) : road.heading,
    };
    // static gantry in world space
    const soups: ModelParts = {};
    const model = gantryParts({ span, height: H });
    for (const key of Object.keys(model)) part(soups, key).append(model[key]!, at.position.x, at.position.y, at.position.z, at.heading);
    this.meshes(`worldFx.${re.id}.gantry`, soups, null);
    const trolley = new TransformNode(`worldFx.${re.id}.trolley`, this.scene);
    trolley.parent = this.root;
    trolley.rotationQuaternion = Quaternion.RotationYawPitchRoll(at.heading, 0, 0);
    this.meshes(`worldFx.${re.id}.trolleyM`, trolleyParts(), trolley);
    const spreader = new TransformNode(`worldFx.${re.id}.spreader`, this.scene);
    spreader.parent = this.root;
    spreader.rotationQuaternion = Quaternion.Identity();
    this.meshes(`worldFx.${re.id}.spreaderM`, spreaderParts(g.len, g.wid), spreader);
    const cables: { node: TransformNode; scale: number }[] = [];
    for (let i = 0; i < 4; i++) {
      const c = new TransformNode(`worldFx.${re.id}.cable${i}`, this.scene);
      c.parent = this.root;
      c.rotationQuaternion = Quaternion.Identity();
      this.instances("cable", () => cableParts(), c);
      cables.push({ node: c, scale: 1 });
    }
    this.cranes.push({
      re,
      trolley,
      spreader,
      cables,
      ox: at.position.x,
      oy: at.position.y,
      oz: at.position.z,
      heading: at.heading,
      beamY: H + 0.35,
      hover: 3,
    });
  }

  /** Warning lights and booms at the hazardous crossings of trains and aircraft. */
  private buildSignals(re: ResolvedEvent): void {
    const mastModel = crossingMastParts();
    const hw = this.track.halfWidthAt(0);
    re.crossings.forEach((c, ci) => {
      if (!c.hazardous) return;
      const masts: ModelParts = {};
      const lampSoups: Soup[] = [new Soup(), new Soup()];
      const pivots: Signal["pivots"] = [];
      for (const side of [-1, 1]) {
        const s = this.track.spotAt(c.distance - 4, side * (hw + 1.4));
        for (const key of Object.keys(mastModel)) part(masts, key).append(mastModel[key]!, s.position.x, s.position.y, s.position.z, s.heading);
        for (let k = 0; k < 2; k++) lampSoups[k]!.append(crossingLampParts(k === 0 ? -1 : 1), s.position.x, s.position.y, s.position.z, s.heading);
        const pivot = new TransformNode(`worldFx.${re.id}.boom${side}`, this.scene);
        pivot.parent = this.root;
        pivot.rotationQuaternion = Quaternion.Identity();
        pivot.position.set(s.position.x, s.position.y + 1.1, s.position.z);
        this.meshes(`worldFx.${re.id}.boomM${side}`, boomParts(hw * 0.95), pivot);
        pivots.push({ node: pivot, side, x: s.position.x, y: s.position.y + 1.1, z: s.position.z, heading: s.heading });
      }
      this.meshes(`worldFx.${re.id}.mast${ci}`, masts, null);
      const lamps: Mesh[] = [];
      for (let k = 0; k < 2; k++) {
        lamps.push(this.mesh(`worldFx.${re.id}.lamp${ci}.${k}on`, lampSoups[k]!, "lampOn"));
        lamps.push(this.mesh(`worldFx.${re.id}.lamp${ci}.${k}off`, lampSoups[k]!, "lampOff"));
      }
      this.signals.push({ re, ci, lamps, pivots, arm: 0 });
    });
  }

  // ------------------------------------------------------------------------------------------ frame

  /** Moves everything to race time `t` (seconds), `dt` the frame time (the boom arms and the spreader ease). */
  sync(t: number, dt: number): void {
    if (this.disposed) return;
    const hz = this.hazards;
    for (let e = 0; e < hz.events.length; e++) {
      const re = hz.events[e]!;
      const bodies = this.bodies[e]!;
      const poses = this.poses[e]!;
      const on = evalBodies(re, hz.worldSeed, t, hz.forcedStart[e] ?? null, poses);
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        if (!b) continue;
        if (!on) {
          if (b.shown) {
            b.node.setEnabled(false);
            b.shown = false;
          }
          continue;
        }
        if (!b.shown) {
          b.node.setEnabled(true);
          b.shown = true;
        }
        WorldEventFx.place(b, poses[i]!, this.q);
      }
    }
    for (const c of this.cranes) this.syncCrane(c, t, dt);
    for (const s of this.signals) this.syncSignal(s, t, dt);
  }

  private syncCrane(c: CraneView, t: number, dt: number): void {
    const hz = this.hazards;
    const g = c.re.crane!;
    const cs = containerAt(c.re, hz.worldSeed, t, hz.forcedStart[c.re.index] ?? null, this.cont);
    const target = cs.phase === "rest" ? 3 : 0;
    c.hover += Math.sign(target - c.hover) * Math.min(Math.abs(target - c.hover), dt * 6);
    const topY = cs.y + g.hgt / 2 + 0.2 + c.hover;
    c.spreader.position.set(cs.x, topY, cs.z);
    Quaternion.RotationYawPitchRollToRef(cs.yaw, 0, 0, this.q);
    c.spreader.rotationQuaternion!.copyFrom(this.q);
    // the trolley rides the beam at the container's lateral position
    const ch = Math.cos(c.heading);
    const sh = Math.sin(c.heading);
    const lateral = (cs.x - c.ox) * ch + (cs.z - c.oz) * -sh;
    const ty = c.oy + c.beamY;
    c.trolley.position.set(c.ox + lateral * ch, ty, c.oz - lateral * sh);
    // four cables from the trolley's corners to the spreader's corners
    const sy = Math.sin(cs.yaw);
    const cy = Math.cos(cs.yaw);
    let k = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const lx = sx * (g.wid / 2 - 0.5);
        const lz = sz * (g.len / 2 - 1.4);
        const ex = cs.x + lx * cy + lz * sy;
        const ez = cs.z - lx * sy + lz * cy;
        const tx = c.trolley.position.x + sx * 0.7 * ch + sz * 0.9 * sh;
        const tz = c.trolley.position.z - sx * 0.7 * sh + sz * 0.9 * ch;
        const cab = c.cables[k++]!;
        const dx = ex - tx;
        const dy = topY - (ty - 0.45);
        const dz = ez - tz;
        const len = Math.hypot(dx, dy, dz) || 1;
        cab.node.position.set(tx, ty - 0.45, tz);
        cab.node.scaling.set(1, len, 1);
        // align +y with the cable direction
        const axx = dz;
        const azz = -dx;
        const al = Math.hypot(axx, azz);
        if (al < 1e-6) cab.node.rotationQuaternion!.copyFromFloats(0, 0, 0, 1);
        else {
          this.v.set(axx / al, 0, azz / al);
          Quaternion.RotationAxisToRef(this.v, Math.acos(Math.max(-1, Math.min(1, dy / len))), this.q);
          cab.node.rotationQuaternion!.copyFrom(this.q);
        }
      }
    }
    void UP;
  }

  private syncSignal(s: Signal, t: number, dt: number): void {
    const hz = this.hazards;
    crossingState(s.re, s.ci, hz.worldSeed, t, hz.forcedStart[s.re.index] ?? null, this.state);
    const ph = this.state.phase;
    const live = ph === "warn" || ph === "active";
    const armTarget = live && !(ph === "warn" && this.state.toOpenS > s.re.warnS - 1.5) ? 1 : 0;
    s.arm += Math.sign(armTarget - s.arm) * Math.min(Math.abs(armTarget - s.arm), dt / 1.2);
    const blink = live ? Math.floor(t * 2.5) & 1 : -1;
    for (let k = 0; k < 2; k++) {
      const on = live && blink === k;
      s.lamps[k * 2]!.isVisible = on;
      s.lamps[k * 2 + 1]!.isVisible = !on;
    }
    for (const p of s.pivots) {
      // the arm is hinged at the roadside post and swings across the lane: flat over it (down) or towards the sky (up)
      const lift = (1 - s.arm) * 1.35;
      const rx = Math.cos(p.heading);
      const rz = -Math.sin(p.heading);
      const dx = -p.side * rx * Math.cos(lift);
      const dz = -p.side * rz * Math.cos(lift);
      const dy = Math.sin(lift);
      Quaternion.RotationYawPitchRollToRef(Math.atan2(dx, dz), -Math.asin(dy), 0, this.q);
      p.node.rotationQuaternion!.copyFrom(this.q);
    }
  }

  /** Every mesh of the effect (for the session's checks). */
  allMeshes(): AbstractMesh[] {
    return this.owned;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.dispose(false, false);
    for (const m of this.owned) m.dispose();
    for (const m of this.mats.values()) m.dispose();
    this.owned.length = 0;
    this.shadowCasters.length = 0;
  }
}
