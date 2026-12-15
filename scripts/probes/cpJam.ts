// Container Port jam probe: where do pack cars crawl, and what is around them.   node scripts/run-ts.mjs scripts/probes/cpJam.ts [fromS] [toS] [map]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";
import { worldSpeedCap } from "../../src/ai/worldHazards";
import { containerAt } from "../../src/race/worldEventMath";
import type { BotDifficulty } from "../../src/ai/types";

const DIFFS: BotDifficulty[] = ["hard", "hard", "medium", "medium", "expert", "easy", "medium", "hard"];

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const from = Number(args[0] ?? "28");
  const to = Number(args[1] ?? "36");
  const map = args[2] ?? "container-port";
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    gridSeed: Number(process.env.AI_PACK_SEED ?? 4242),
    racers: DIFFS.slice(0, Number(process.env.N ?? 8)).map((d, i) => ({ name: `r${i}`, control: "ai" as const, carClass: CAR_CLASSES[i % 4]!, ai: { difficulty: d } })),
  });
  const d = s.debug;
  if (process.env.ITEMS === "0") for (let i = 0; i < s.racers.length; i++) s.botOf(i)!.combatOff = true;
  d.reset({ laps: 3 });
  for (const dm of d.snapshot().dummies) console.log("dummy", dm.pos[0].toFixed(1), dm.pos[2].toFixed(1));
  for (const re of s.worldHazards?.events ?? []) console.log('event', re.id, re.kind, JSON.stringify(re.crossings.map((c) => ({ d: Math.round(c.distance), x: +c.x.toFixed(1), z: +c.z.toFixed(1), p: c.piece }))), JSON.stringify((re as never as { slots?: unknown }).slots ?? null).slice(0, 300));
  {
    const wh = s.worldHazards as never as { events: import("../../src/race/worldEventMath").ResolvedEvent[]; worldSeed: number };
    const cs = { x: 0, y: 0, z: 0, yaw: 0, phase: "rest", slot: 0, clearM: 0, n: -1 } as never;
    for (const t of [0, 5, 10, 20, 30, 33, 36, 40, 50, 60, 72, 80])
      console.log("crane-c2 t", t, JSON.stringify(containerAt(wh.events[0]!, wh.worldSeed, t, null, cs)));
  }
  let sn = d.advance(from);
  if (process.env.RAYS) {
    const sc = (s as never as { scene: import("@babylonjs/core/scene").Scene }).scene;
    const eng = sc.getPhysicsEngine() as never as { raycast: (a: unknown, b: unknown, r: { hasHit: boolean; hitDistance: number; body?: { transformNode?: { name: string } } }) => void } | null;
    const [rx, rz0, rz1] = process.env.RAYS.split(",").map(Number) as [number, number, number];
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector");
    const { PhysicsRaycastResult } = await import("@babylonjs/core/Physics/physicsRaycastResult");
    for (const h of [0.3, 0.8, 1.5]) for (let z = rz0; z <= rz1; z += 1) {
      const res = new PhysicsRaycastResult();
      sc.getPhysicsEngine()!.raycastToRef(new Vector3(rx - 4, h, z), new Vector3(rx + 4, h, z), res);
      if (res.hasHit) console.log("ray h", h, "z", z, "hit", res.hitPointWorld.x.toFixed(1), res.body?.transformNode?.name);
    }
    void eng;
  }
  if (process.env.OBST) {
    const whh = s.worldHazards!;
    whh.obstacles(Math.round(from * 60), (k, id, x, y, z, yaw, hx, hz) => console.log("obst", k, id, x.toFixed(1), y.toFixed(1), z.toFixed(1), yaw.toFixed(2), hx.toFixed(1), hz.toFixed(1)));
  }
  if (process.env.BODIES) {
    const [bx, bz, br] = process.env.BODIES.split(",").map(Number) as [number, number, number];
    const sc = (s as never as { scene: import("@babylonjs/core/scene").Scene }).scene;
    for (const n of [...sc.transformNodes, ...sc.meshes]) {
      const pb = (n as never as { physicsBody?: { shape?: { constructor: { name: string } } } }).physicsBody;
      if (!pb) continue;
      const p = n.getAbsolutePosition();
      if (Math.hypot(p.x - bx, p.z - bz) < br) console.log("pbody", n.name, p.x.toFixed(1), p.y.toFixed(1), p.z.toFixed(1), pb.shape?.constructor.name);
    }
  }
  {
    const wh = s.worldHazards as never as { eventBodies: ({ node: { position: { x: number; y: number; z: number } }; parked: boolean }[] | undefined)[] };
    wh.eventBodies.forEach((bs, e) => (bs ?? []).forEach((b, i) => console.log("body", e, i, b.parked, b.node.position.x.toFixed(1), b.node.position.y.toFixed(1), b.node.position.z.toFixed(1))));
  }
  for (let t = from; t < to; t += 0.25) {
    sn = d.advance(0.25);
    const rows = sn.racers
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => (process.env.ALL ? r.speedKmh < 400 : r.speedKmh < 25) && !r.finished)
      .map(({ r, i }) => {
        const n = s.track.nearest({ x: r.pos[0], y: r.pos[1], z: r.pos[2] } as never);
        return `${i}:${r.speedKmh.toFixed(0)}@${r.pos[0].toFixed(1)},${r.pos[2].toFixed(1)} lat${n.lateral.toFixed(1)} lap${(n.progress * s.track.length).toFixed(0)} ${(r.ai?.state ?? "").slice(0, 6)} off${r.wheelsOffRoad} p${s.botOf(i)?.routePiece}`;
      });
    const wh = s.worldHazards;
    const cl = wh ? [0, 1, 2].map((p) => (wh.routeClosedAt(p, s.tickCount, 0, 0) ? 1 : 0)).join("") : "";
    if (process.env.CAP && rows.length) {
      const whh = s.worldHazards as never as { events: import("../../src/race/worldEventMath").ResolvedEvent[]; worldSeed: number };
      for (const { r, i } of sn.racers.map((r, i) => ({ r, i })).filter(({ r }) => r.speedKmh < 25 && !r.finished)) {
        const n = s.track.nearest({ x: r.pos[0], y: r.pos[1], z: r.pos[2] } as never);
        const cap = worldSpeedCap({ events: whh.events, seed: whh.worldSeed, t: sn.raceTime, forced: () => null, lapLength: s.track.length, carS: n.progress * s.track.length, carPiece: s.botOf(i)!.routePiece }, r.speedKmh / 3.6, 200, 0, 1);
        console.log("  cap", i, cap.toFixed(1), "carS", (n.progress * s.track.length).toFixed(0));
      }
    }
    if (process.env.AIDUMP && rows.length) console.log("  r0", JSON.stringify({ ...sn.racers[0]!, ai: undefined }).slice(0, 900));
    if (rows.length) console.log(`[closed ${cl}]`,`t${sn.raceTime.toFixed(2)} ${rows.join(" | ")}`);
  }
  s.dispose();
}
