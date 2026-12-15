// Probe: lap length and corner list of a waypoint layout (Container Port design aid).
import { filletPolyline, roadLength } from "../../src/maps/roadDsl";
export default async function ({ args }: { args: string[] }): Promise<void> {
  const pts: [number, number][] = JSON.parse(args[0]!);
  const R = Number(args[1] ?? 12);
  const f = filletPolyline(pts, R);
  console.log("length", roadLength(f.segments).toFixed(1), "closure", JSON.stringify(f.closure), f.warnings);
  const straights = f.segments.filter((s) => "straight" in s).map((s) => (s as { straight: number }).straight);
  console.log("longest straights", straights.sort((a, b) => b - a).slice(0, 5).map((v) => v.toFixed(0)).join(" "));
  console.log("corners", f.segments.filter((s) => "turn" in s).length);
}
