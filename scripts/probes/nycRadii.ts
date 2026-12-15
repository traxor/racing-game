// Tight corners of the Five Boroughs fillet: node scripts/run-ts.mjs scripts/probes/nycRadii.ts [maxRadius]
export default async function (ctx: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const { NYC_ROAD_SPEC, NYC_FILLET_WARNINGS } = await import("../../src/maps/fiveBoroughs");
  const { roadPoseAt } = await import("../../src/maps/roadDsl");
  const max = Number(ctx.args[0] ?? 16);
  let s = 0;
  for (const seg of NYC_ROAD_SPEC.segments) {
    const len = "straight" in seg ? seg.straight : (Math.abs(seg.turn) * Math.PI * seg.radius) / 180;
    if ("turn" in seg && seg.radius < max) {
      const p = roadPoseAt(NYC_ROAD_SPEC, s);
      console.log(`r ${seg.radius.toFixed(1)} turn ${seg.turn.toFixed(0)} at s ${s.toFixed(0)} (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`);
    }
    s += len;
  }
  console.log("warnings", NYC_FILLET_WARNINGS.length, "total", s.toFixed(0));
  console.log(NYC_FILLET_WARNINGS.slice(0, 50).join("\n"));
}
