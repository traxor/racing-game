// ChainWeights: the Chain shot in flight (v23, weapons/chainshot.ts has the maths), and LyingChain, the chain on the road.
// ChainWeights is a Projectile: kinematic, unguided, along the nose (backward with Look back) at a constant speed with a little
// gravity drop, skimming `clearanceM` above the ground. The span between its two weights is swept against every car each tick;
// scenery or the end of the range drops it as a LyingChain that wraps the first car over it. Pooled visual (MissileVisual's
// "chainshot" kind: two weights and a chain under a spinner node).
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { LyingChainNet } from "../net/chainNet";
import { CollisionGroup } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { segmentHitsWorld } from "./blast";
import { collectSpanHits, resolveChainHit } from "./chainshot";
import type { MountedItem } from "./loadout";
import { acquireMissileMeshes, releaseMissileMeshes } from "./MissileVisual";
import type { MissileMeshes } from "./MissileVisual";
import { Projectile } from "./Projectile";
import type { Weapon } from "./Weapon";

const PUFF_AT = new Vector3();

// scratch of update() (it never re-enters)
const FROM = new Vector3();
const HITS: Car[] = [];

export class ChainWeights extends Projectile {
  readonly kind = "chainshot";
  private readonly hx: number;
  private readonly hz: number;
  private vy = 0;
  private travelled = 0;
  private readonly spinner: MissileMeshes["spinner"];

  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    aim: "front" | "back" = "front",
  ) {
    super();
    const T = TUNING.weapons.chainshot;
    const f = new Vector3(owner.forward.x, 0, owner.forward.z);
    if (f.lengthSquared() < 1e-6) f.set(0, 0, 1);
    f.normalize();
    if (aim === "back") f.scaleInPlace(-1);
    this.hx = f.x;
    this.hz = f.z;
    this.dir.copyFrom(f);
    this.pos.copyFrom(owner.position).addInPlace(f.scale(T.spawnAhead));
    this.pos.y = owner.position.y + T.spawnUp;
    const built = acquireMissileMeshes(ctx.scene, this.kind);
    this.spinner = built.spinner;
    this.attachVisual(ctx.scene, built);
    this.prevPos.copyFrom(this.pos);
    this.prevDir.copyFrom(this.dir);
    this.syncNode();
    ctx.particles?.deployPuff(PUFF_AT.set(this.pos.x, this.pos.y - 0.3, this.pos.z), [0.55, 0.5, 0.45]); // the launch dust
  }

  get ownerCar(): Car {
    return this.owner;
  }

  update(dt: number): void {
    if (this.done) return;
    const T = TUNING.weapons.chainshot;
    this.beginStep(dt);
    const from = FROM.copyFrom(this.pos);
    this.vy -= T.gravity * dt;
    const step = T.speed * dt;
    this.pos.x += this.hx * step;
    this.pos.z += this.hz * step;
    this.pos.y += this.vy * dt;
    this.travelled += step;
    // skim the ground (a hill does not eat the chain; the drop only matters over flat road)
    const floor = this.ctx.track.heightAt(this.pos.x, this.pos.z, this.pos.y) + T.clearanceM;
    if (this.pos.y < floor) {
      this.pos.y = floor;
      if (this.vy < 0) this.vy = 0;
    }
    this.dir.set(this.hx * T.speed, this.vy, this.hz * T.speed).normalize();
    if (this.spinner) this.spinner.rotation.y = this.age * T.spinRate;
    this.syncNode();

    const n = collectSpanHits(this.ctx.cars, this.owner, from, this.pos, HITS);
    if (n > 0) {
      resolveChainHit(this.ctx, this.owner, HITS, this.hx, this.hz, this.pos);
      this.finish();
      return;
    }
    if (this.age >= T.armTime && segmentHitsWorld(this.ctx, from, this.pos, CollisionGroup.WALL)) {
      this.lie(from.x, from.z); // the chain wraps the post / tree where it struck and stays
      return;
    }
    if (this.travelled >= T.rangeM) this.lie(this.pos.x, this.pos.z);
  }

  /** The chain drops on the road at (x, z). */
  private lie(x: number, z: number): void {
    dropChain(this.ctx, this.owner, x, z, Math.atan2(this.hx, this.hz));
    this.finish();
  }

  private finish(): void {
    this.done = true;
    this.hide();
  }
}

/** The chain lying on the road for `lying.ttlS`: the first car whose centre comes within `radiusM` is wrapped lightly, and it is gone. */
export class LyingChain implements Weapon {
  readonly kind = "chainlie";
  done = false;
  private age = 0;
  private mesh: MissileMeshes | null;

  constructor(
    private readonly ctx: GameContext,
    private readonly owner: Car,
    readonly x: number,
    readonly y: number,
    readonly z: number,
    readonly yaw: number,
  ) {
    this.mesh = acquireMissileMeshes(ctx.scene, "chainshot");
    this.mesh.node.position.set(x, y + 0.17, z);
    this.mesh.node.rotation.y = yaw + Math.PI / 2; // lies across the road (its span is the node's x axis)
    if (this.mesh.spinner) this.mesh.spinner.rotation.y = 0;
  }

  get ownerCar(): Car {
    return this.owner;
  }

  update(dt: number): void {
    if (this.done) return;
    const L = TUNING.weapons.chainshot.lying;
    this.age += dt;
    if (this.age >= L.ttlS) {
      this.end();
      return;
    }
    const src = this.ctx.cars.indexOf(this.owner);
    for (const car of this.ctx.cars) {
      if (car.wrecked) continue;
      if (car === this.owner && this.age < L.ownerGraceS) continue;
      if (Math.abs(car.position.y - this.y) > L.heightWindowM) continue;
      const dx = car.position.x - this.x;
      const dz = car.position.z - this.z;
      if (dx * dx + dz * dz > L.radiusM * L.radiusM) continue;
      // from below: a chain under the wheels is no sector for a bumper shield
      if (car.applyWrap(L.wrap, L.hp, 0, 0, src, "chainshot", true)) {
        this.ctx.chainWrapAt(car, car.position);
        this.end();
        return;
      }
    }
  }

  /** Online (snapshot `chains`): this chain's numbers, `id` = the session's weapon id. */
  net(id: number): LyingChainNet {
    return {
      id,
      owner: this.ctx.cars.indexOf(this.owner),
      x: this.x,
      y: this.y,
      z: this.z,
      yaw: this.yaw,
      age: this.age,
      ttl: TUNING.weapons.chainshot.lying.ttlS,
    };
  }

  /** Ends it early (the cap of lying chains removes the oldest). */
  expire(): void {
    this.end();
  }

  private end(): void {
    this.done = true;
    if (this.mesh) this.mesh.node.setEnabled(false);
  }

  dispose(): void {
    this.done = true;
    if (this.mesh) {
      releaseMissileMeshes(this.ctx.scene, this.mesh);
      this.mesh = null;
    }
  }
}

/** Puts a chain on the road at (x, z) (ground height from the track), removing the oldest lying chain beyond the cap. */
export function dropChain(ctx: GameContext, owner: Car, x: number, z: number, yaw: number): void {
  const L = TUNING.weapons.chainshot.lying;
  let live = 0;
  let oldest: LyingChain | null = null;
  for (const w of ctx.liveWeapons) {
    if (w instanceof LyingChain && !w.done) {
      live++;
      oldest ??= w;
    }
  }
  if (live >= L.cap) oldest?.expire();
  const y = ctx.track.heightAt(x, z, owner.position.y);
  ctx.spawnWeapon(new LyingChain(ctx, owner, x, y, z, yaw));
}

/** The Primary press: one chain along the nose (backward with Look back), a cooldown between the two shots. The router uses a charge. */
export function pressChainshot(ctx: GameContext, owner: Car, item: MountedItem, aim: "front" | "back"): boolean {
  ctx.spawnWeapon(new ChainWeights(ctx, owner, aim));
  item.cooldown = TUNING.weapons.chainshot.cooldown;
  return true;
}
