// Lists the lap polyline's corners (turn angle, radius, shortest leg) in a window: node scripts/run-ts.mjs scripts/probes/thamesCorners.ts [x z r]
import { THAMES_LAP_POLYLINE as P } from "../../src/maps/thamesReach";

export default async function ({ args }: { args: string[] }): Promise<void> {
  const [x0, z0, r] = args.map(Number);
  const n = P.length;
  for (let i = 0; i < n; i++) {
    const a = P[(i - 1 + n) % n]!,
      b = P[i]!,
      c = P[(i + 1) % n]!;
    if (r !== undefined && Math.hypot(b[0] - x0!, b[1] - z0!) > r) continue;
    const t = Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1]);
    const deg = (((t * 180) / Math.PI + 540) % 360) - 180;
    console.log(`#${i} ${b[0]},${b[1]} turn ${deg.toFixed(0)} legs ${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(0)} / ${Math.hypot(c[0] - b[0], c[1] - b[1]).toFixed(0)}`);
  }
}
