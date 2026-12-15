// Static colliders near a lap distance and lateral on iron-gorge: node scripts/run-ts.mjs scripts/probes/gorge-near.ts <arc> <lateral> [radius]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [arc = "2156", lat = "-2", rad = "14"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("iron-gorge")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: "b", control: "ai", carClass: "striker" as never, ai: { difficulty: "expert" as never } }],
  });
  const sp = s.track.spotAt(Number(arc), Number(lat), 0);
  console.log("world", sp.position.x.toFixed(1), sp.position.z.toFixed(1));
  const near = s.track.obstacles
    .map((o) => ({ o, d: Math.hypot(o.x - sp.position.x, o.z - sp.position.z) }))
    .filter((q) => q.d < Number(rad) + q.o.radius)
    .sort((a, b) => a.d - b.d);
  for (const q of near.slice(0, 12)) console.log(JSON.stringify({ kind: q.o.kind, x: q.o.x.toFixed(1), z: q.o.z.toFixed(1), r: q.o.radius, d: q.d.toFixed(1) }));
  const px = Number(process.env.PX ?? sp.position.x), pz = Number(process.env.PZ ?? sp.position.z);
  for (const m of s.scene.meshes) {
    const bb = m.getBoundingInfo().boundingBox.extendSizeWorld;
    const c = m.getBoundingInfo().boundingBox.centerWorld;
    if (Math.abs(c.x - px) < bb.x + 3 && Math.abs(c.z - pz) < bb.z + 3 && m.physicsBody) console.log("body", m.name, c.x.toFixed(1), c.y.toFixed(1), c.z.toFixed(1), "ext", bb.x.toFixed(1), bb.y.toFixed(1), bb.z.toFixed(1));
  }
  for (const p of getMap("iron-gorge")!.setPieces ?? []) {
    const q = p as unknown as { kind: string; x?: number; z?: number; line?: [number, number][] };
    if (q.x !== undefined && q.z !== undefined && Math.hypot(q.x - sp.position.x, q.z - sp.position.z) < 60) console.log("setPiece", JSON.stringify(p).slice(0, 160));
    if (q.line) for (const pt of q.line) if (Math.hypot(pt[0] - sp.position.x, pt[1] - sp.position.z) < 40) console.log("line pt", q.kind, pt[0].toFixed(0), pt[1].toFixed(0));
  }
  s.dispose();
}
