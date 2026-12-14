// TetherFx: the cables of the tether system (weapons/tether.ts, race/Tethers.ts), browser only (the headless session never
// builds it). One thin-instance mesh of cable segments (a sagging parabola of `segments` straight pieces per tether,
// straight when taut) and one of hooks (a short block at each end), both unlit StandardMaterials like GunFx (the WebGPU
// varying budget: no extra varyings, no lights). Both pools are sized for the tether cap and filled once before the race
// (`warm`): nothing is created while racing. A broken cable whips: both halves recoil to their ends with a fading wave.
// Ends of car hooks use the cars' render pose (interpolated between ticks, like the cars themselves).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { Car } from "../vehicle/Car";
import { sagDepth } from "../weapons/tether";
import type { Tether, TetherEnd } from "../weapons/tether";
import { Pool } from "./GunFx";

const HOOK_LEN = 0.38; // m along the cable
const NIGHT_BOOST = 1.6;

/** A Grapple bolt in flight (v27): the cable runs from the launcher's front to the bolt's drawn node while it flies ("shot on a line"). */
export interface FlightCable {
  node: TransformNode;
  /** Racer index of the launcher (-1 = unknown: no cable). */
  owner: number;
}

/** Bolts in flight (browser only: registered by GrappleBolt and the replicas' MissileVisual, removed when the bolt ends). */
const FLIGHTS = new Set<FlightCable>();
const FLIGHT_MAX = 6; // cable instances reserved for flights
const FLIGHT_MUZZLE_Y = 0.55; // m above the car's origin
export function addFlightCable(f: FlightCable): void {
  FLIGHTS.add(f);
}
export function removeFlightCable(f: FlightCable): void {
  FLIGHTS.delete(f);
}

export class TetherFx {
  private readonly cable: Pool;
  private readonly hooks: Pool;
  private readonly mats: StandardMaterial[] = [];
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly p = new Vector3();
  private readonly q = new Vector3();
  /** Render-time age of each slot's whip. */
  private readonly whipAge = new Float32Array(TUNING.weapons.tether.cap);

  constructor(scene: Scene, night = false) {
    const T = TUNING.weapons.tether;
    const mk = (name: string, c: Color3): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.disableLighting = true;
      m.emissiveColor = c.scale(night ? NIGHT_BOOST : 1);
      m.diffuseColor = Color3.Black();
      m.specularColor = Color3.Black();
      this.mats.push(m);
      return m;
    };
    const r = T.cableRadiusM * 2;
    this.cable = new Pool(
      scene,
      "tetherCable",
      T.cap * T.segments + FLIGHT_MAX,
      { w: r, h: r, d: 1 },
      mk("tetherCableMat", new Color3(0.2, 0.2, 0.22)),
    );
    const h = T.hookSizeM;
    this.hooks = new Pool(
      scene,
      "tetherHooks",
      T.cap * 2,
      { w: h, h: h, d: 1 },
      mk("tetherHookMat", new Color3(0.42, 0.4, 0.36)),
    );
  }

  /** Warm-up: one instance of each pool parked at `at` (the thin-instance shader variants compile with a count above 0). */
  warm(at: Vector3): void {
    this.cable.warm(at);
    this.hooks.warm(at);
  }

  /** Warm-up over: both pools empty and hidden again. */
  endWarm(): void {
    for (const p of [this.cable, this.hooks]) {
      p.begin();
      p.end();
    }
  }

  /** World position of an end at the current render pose into `out`. */
  private endPos(
    e: TetherEnd,
    cars: readonly Car[],
    fallback: { x: number; y: number; z: number },
    out: Vector3,
  ): void {
    if (e.car < 0) {
      out.set(e.x, e.y, e.z);
      return;
    }
    const car = cars[e.car];
    if (!car) {
      out.set(fallback.x, fallback.y, fallback.z);
      return;
    }
    const m: Matrix = car.root.getWorldMatrix();
    Vector3.TransformCoordinatesFromFloatsToRef(e.x, e.y, e.z, m, out);
  }

  /** One frame: rewrites both pools from the tether list (`dt` = render seconds, ages the whips). */
  sync(slots: readonly Tether[], cars: readonly Car[], dt: number): void {
    const T = TUNING.weapons.tether;
    this.cable.begin();
    this.hooks.begin();
    for (let si = 0; si < slots.length; si++) {
      const t = slots[si]!;
      if (t.state !== "broken") this.whipAge[si] = 0;
      if (t.state === "free") continue;
      if (t.state === "live") {
        this.endPos(t.a, cars, t.wa, this.a);
        this.endPos(t.b, cars, t.wb, this.b);
        const len = Vector3.Distance(this.a, this.b);
        const sag = sagDepth(len, t.rest, T.sagMaxM);
        this.drawCurve(this.a, this.b, T.segments, sag, 0, 0);
        this.hook(this.a, this.b);
        this.hook(this.b, this.a);
      } else {
        // the whip: the last known ends, each half recoiling toward its own end while a wave dies out
        // aged in render time: the sim does not tick while paused, so a sim-side age would leave the whip hanging
        const age = (this.whipAge[si] = (this.whipAge[si] ?? 0) + dt);
        const w = Math.min(1, age / T.whipS);
        // a reset / respawn teleports the car: the stale ends would draw a whip where nothing is any more
        if (w >= 1 || t.cause === "reset") continue;
        this.a.set(t.wa.x, t.wa.y, t.wa.z);
        this.b.set(t.wb.x, t.wb.y, t.wb.z);
        const half = Math.max(1, T.segments >> 1);
        const reach = 0.5 * (1 - w);
        const amp = (1 - w) * Math.min(1.2, Vector3.Distance(this.a, this.b) * 0.08);
        const phase = age * 38;
        this.p.set(
          this.a.x + (this.b.x - this.a.x) * reach,
          this.a.y + (this.b.y - this.a.y) * reach,
          this.a.z + (this.b.z - this.a.z) * reach,
        );
        this.drawCurve(this.a, this.p, half, 0, amp, phase);
        this.q.set(
          this.b.x + (this.a.x - this.b.x) * reach,
          this.b.y + (this.a.y - this.b.y) * reach,
          this.b.z + (this.a.z - this.b.z) * reach,
        );
        this.drawCurve(this.b, this.q, half, 0, amp, phase + 2);
        this.hook(this.a, this.p);
        this.hook(this.b, this.q);
      }
    }
    let drawn = 0;
    for (const f of FLIGHTS) {
      const car = cars[f.owner];
      if (!car || !f.node.isEnabled() || drawn >= FLIGHT_MAX) continue;
      const m: Matrix = car.root.getWorldMatrix();
      Vector3.TransformCoordinatesFromFloatsToRef(0, FLIGHT_MUZZLE_Y, car.spec.length / 2, m, this.a);
      const bp = f.node.position;
      const dx = bp.x - this.a.x;
      const dy = bp.y - this.a.y;
      const dz = bp.z - this.a.z;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (l < 0.3) continue;
      this.cable.pushStreak(
        (bp.x + this.a.x) / 2,
        (bp.y + this.a.y) / 2,
        (bp.z + this.a.z) / 2,
        dx / l,
        dy / l,
        dz / l,
        l,
      );
      drawn++;
    }
    this.cable.end();
    this.hooks.end();
  }

  /** `n` segments from `from` to `to`: a parabolic sag (straight down, `sag` m in the middle) plus a vertical whip wave of
   *  amplitude `amp` (sin of the position along the cable and `phase`). */
  private drawCurve(from: Vector3, to: Vector3, n: number, sag: number, amp: number, phase: number): void {
    let px = from.x;
    let py = from.y;
    let pz = from.z;
    for (let i = 1; i <= n; i++) {
      const u = i / n;
      const s = sag > 0 ? 4 * sag * u * (1 - u) : 0;
      const wv = amp > 0 ? amp * Math.sin(u * 9 + phase) * Math.sin(u * Math.PI) : 0;
      const x = from.x + (to.x - from.x) * u;
      const y = from.y + (to.y - from.y) * u - s + wv;
      const z = from.z + (to.z - from.z) * u;
      const dx = x - px;
      const dy = y - py;
      const dz = z - pz;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (l > 1e-4) this.cable.pushStreak((x + px) / 2, (y + py) / 2, (z + pz) / 2, dx / l, dy / l, dz / l, l);
      px = x;
      py = y;
      pz = z;
    }
  }

  /** A hook block at `at`, laid along the cable toward `toward`. */
  private hook(at: Vector3, toward: Vector3): void {
    const dx = toward.x - at.x;
    const dy = toward.y - at.y;
    const dz = toward.z - at.z;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l < 1e-4) return;
    const k = HOOK_LEN / 2 / l;
    this.hooks.pushStreak(at.x + dx * k, at.y + dy * k, at.z + dz * k, dx / l, dy / l, dz / l, HOOK_LEN);
  }

  dispose(): void {
    this.cable.mesh.dispose();
    this.hooks.mesh.dispose();
    for (const m of this.mats) m.dispose();
    this.mats.length = 0;
  }
}
