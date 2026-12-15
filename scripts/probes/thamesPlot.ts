// SVG plan of a window of Thames Reach (footprints, landmarks, the lap centreline, optional extra polylines):
//   node scripts/run-ts.mjs scripts/probes/thamesPlot.ts xmin zmin xmax zmax out.svg [extra.json]
// extra.json: { "lines": { "name": [[x,z], ...] } } drawn in red. z grows up the page (north).
import fs from "node:fs";
import { THAMES_REACH, THAMES_ROAD_SPEC } from "../../src/maps/thamesReach";
import { roadLength, roadPoseAt } from "../../src/maps/roadDsl";

export default async function ({ args }: { args: string[] }): Promise<void> {
  const [x0, z0, x1, z1] = args.slice(0, 4).map(Number) as [number, number, number, number];
  const out = args[4]!;
  const extra = args[5] ? (JSON.parse(fs.readFileSync(args[5], "utf8")) as { lines: Record<string, [number, number][]> }) : { lines: {} };
  const scale = 800 / (x1 - x0);
  const W = 800;
  const H = Math.round((z1 - z0) * scale);
  const X = (x: number): number => (x - x0) * scale;
  const Z = (z: number): number => H - (z - z0) * scale;
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#f4f1ea"/>`];
  const city = THAMES_REACH.city!;
  for (const f of city.footprints ?? []) {
    if (f.x < x0 - 60 || f.x > x1 + 60 || f.z < z0 - 60 || f.z > z1 + 60) continue;
    const c = Math.cos(f.heading);
    const s = Math.sin(f.heading);
    const pts = [
      [-f.halfWidth, -f.halfDepth],
      [f.halfWidth, -f.halfDepth],
      [f.halfWidth, f.halfDepth],
      [-f.halfWidth, f.halfDepth],
    ].map(([u, v]) => `${X(f.x + u! * c + v! * s).toFixed(1)},${Z(f.z - u! * s + v! * c).toFixed(1)}`);
    parts.push(`<polygon points="${pts.join(" ")}" fill="#bbb" stroke="#888" stroke-width="0.5"/>`);
  }
  for (const l of city.landmarks ?? []) {
    if (l.x < x0 - 100 || l.x > x1 + 100 || l.z < z0 - 100 || l.z > z1 + 100) continue;
    const c = Math.cos(l.heading);
    const s = Math.sin(l.heading);
    const pts = [
      [-l.halfWidth, -l.halfDepth],
      [l.halfWidth, -l.halfDepth],
      [l.halfWidth, l.halfDepth],
      [-l.halfWidth, l.halfDepth],
    ].map(([u, v]) => `${X(l.x + u! * c + v! * s).toFixed(1)},${Z(l.z - u! * s + v! * c).toFixed(1)}`);
    parts.push(`<polygon points="${pts.join(" ")}" fill="#9c9" stroke="#363" stroke-width="1"/><text x="${X(l.x)}" y="${Z(l.z)}" font-size="14" fill="#030">${l.kind}</text>`);
  }
  const L = roadLength(THAMES_ROAD_SPEC.segments);
  const lineP: string[] = [];
  for (let d = 0; d < L; d += 4) {
    const p = roadPoseAt(THAMES_ROAD_SPEC, d);
    lineP.push(`${X(p.x).toFixed(1)},${Z(p.z).toFixed(1)}`);
  }
  parts.push(`<polyline points="${lineP.join(" ")}" fill="none" stroke="#23c" stroke-width="2"/>`);
  for (const [name, pts] of Object.entries(extra.lines)) {
    parts.push(`<polyline points="${pts.map(([x, z]) => `${X(x!).toFixed(1)},${Z(z!).toFixed(1)}`).join(" ")}" fill="none" stroke="#d22" stroke-width="2"/>`);
    parts.push(`<text x="${X(pts[0]![0]!)}" y="${Z(pts[0]![1]!) - 6}" font-size="14" fill="#d22">${name}</text>`);
  }
  for (let gx = Math.ceil(x0 / 100) * 100; gx <= x1; gx += 100) parts.push(`<line x1="${X(gx)}" y1="0" x2="${X(gx)}" y2="${H}" stroke="#0002"/><text x="${X(gx) + 2}" y="12" font-size="12">${gx}</text>`);
  for (let gz = Math.ceil(z0 / 100) * 100; gz <= z1; gz += 100) parts.push(`<line x1="0" y1="${Z(gz)}" x2="${W}" y2="${Z(gz)}" stroke="#0002"/><text x="2" y="${Z(gz) - 2}" font-size="12">${gz}</text>`);
  parts.push("</svg>");
  fs.writeFileSync(out, parts.join("\n"));
}
