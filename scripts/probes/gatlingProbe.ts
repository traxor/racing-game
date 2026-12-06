// Manual probe: one gatling burst at a car 60 m ahead; prints per-0.1 s rounds, hits and the turret state.
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function (ctx: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const session = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [
      { name: "a", control: "external", carClass: "striker" },
      { name: "b", control: "external", carClass: "striker" },
    ],
  });
  const d = session.debug;
  const track = session.track;
  d.reset({ laps: 3 });
  const spot = (a: number) => track.spotAt(30 + a, 0, 0);
  for (const [i, a] of [[0, 0], [1, 60]] as const) {
    const s = spot(a);
    d.teleportCar(i, s.position.x, s.position.z, s.heading, 0);
  }
  for (let i = 2; i < session.cars.length; i++) d.teleportCar(i, 0, -400 - 30 * i, 0, 0);
  d.advance(0.5);
  d.giveItemTo(0, "gatling");
  d.setRacerInput(0, { useItem: true });
  const a = session.racers[0]!;
  {
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector");
    const { PhysicsRaycastResult } = await import("@babylonjs/core/Physics/physicsRaycastResult");
    const pe = session.scene.getPhysicsEngine() as unknown as { raycastToRef(f: unknown, t: unknown, r: unknown, q: unknown): void };
    const from = new Vector3();
    a.mountWorld("roof", from);
    const to = session.racers[1]!.position.clone();
    to.y += 0.4;
    const res = new PhysicsRaycastResult();
    res.reset(from, to);
    pe.raycastToRef(from, to, res, { collideWith: 3 });
    console.log("from", from.toString(), "to", to.toString(), "hit", res.hasHit, res.hitPointWorld.toString());
  }
  const b = session.racers[1]!;
  for (let k = 0; k < 14; k++) {
    d.advance(0.1);
    console.log(k, "charges", a.loadout.roof?.charges, "hits", b.hitCount, "yaw", a.gun.yaw.toFixed(3), "tgt", a.gun.target, "firing", a.gun.firing, "fwd", a.forward.x.toFixed(3), a.forward.z.toFixed(3), "bpos", b.position.x.toFixed(1), b.position.z.toFixed(1), "apos", a.position.x.toFixed(1), a.position.z.toFixed(1));
  }
  session.dispose();
}
