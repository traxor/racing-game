// Generated map thumbnail: the control-point loop drawn on a canvas, elevation as colour.
import type { MapDefinition } from "../../maps/types";
import { elevationColor, elevationRange, sampleLoop } from "./menuLogic";

export function drawTrackPreview(canvas: HTMLCanvasElement, map: MapDefinition): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width,
    H = canvas.height;
  const pts = sampleLoop(map.controlPoints, 10);
  if (pts.length < 2) return;
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const pad = Math.min(W, H) * 0.14;
  const scale = Math.min((W - pad * 2) / Math.max(1, maxX - minX), (H - pad * 2) / Math.max(1, maxZ - minZ));
  const ox = (W - (maxX - minX) * scale) / 2,
    oy = (H - (maxZ - minZ) * scale) / 2;
  // +z up on screen would mirror the map; keep world +z downwards (top-down, looking from +y with x right)
  const sx = (x: number): number => ox + (x - minX) * scale;
  const sy = (z: number): number => oy + (z - minZ) * scale;
  const { min, max } = elevationRange(map.controlPoints);
  const span = Math.max(1e-6, max - min);
  const flat = max - min < 0.5;

  ctx.clearRect(0, 0, W, H);
  const bg = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.7);
  bg.addColorStop(0, "#1b2638");
  bg.addColorStop(1, "#0a0f18");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const path = (): void => {
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(sx(p.x), sy(p.z)) : ctx.lineTo(sx(p.x), sy(p.z))));
    ctx.closePath();
  };
  const lw = Math.max(4, H * 0.045);
  ctx.strokeStyle = "rgba(0,0,0,0.55)";
  ctx.lineWidth = lw * 1.9;
  path();
  ctx.stroke();
  ctx.strokeStyle = "#2b3547";
  ctx.lineWidth = lw * 1.45;
  path();
  ctx.stroke();
  ctx.lineWidth = lw;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!,
      b = pts[(i + 1) % pts.length]!;
    ctx.strokeStyle = flat ? "#4fd1c5" : elevationColor(((a.y + b.y) / 2 - min) / span);
    ctx.beginPath();
    ctx.moveTo(sx(a.x), sy(a.z));
    ctx.lineTo(sx(b.x), sy(b.z));
    ctx.stroke();
  }
  // start marker with the driving direction
  const a = pts[0]!,
    b = pts[1]!;
  const ang = Math.atan2(sy(b.z) - sy(a.z), sx(b.x) - sx(a.x));
  ctx.save();
  ctx.translate(sx(a.x), sy(a.z));
  ctx.rotate(ang);
  ctx.fillStyle = "#fff";
  const r = lw * 0.9;
  ctx.fillRect(-r * 0.25, -r * 1.2, r * 0.5, r * 2.4);
  ctx.beginPath();
  ctx.moveTo(r * 1.3, 0);
  ctx.lineTo(r * 0.3, -r * 0.7);
  ctx.lineTo(r * 0.3, r * 0.7);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** A track outline for the rail: the loop as an SVG path in a 0..100 square (aspect kept, centred), plus the start point. */
export function trackOutline(map: Pick<MapDefinition, "controlPoints">): { d: string; start: [number, number] } | null {
  const pts = sampleLoop(map.controlPoints, 6);
  if (pts.length < 2) return null;
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const pad = 8;
  const scale = (100 - pad * 2) / Math.max(1, maxX - minX, maxZ - minZ);
  const ox = (100 - (maxX - minX) * scale) / 2;
  const oy = (100 - (maxZ - minZ) * scale) / 2;
  const sx = (x: number): number => ox + (x - minX) * scale;
  const sy = (z: number): number => oy + (z - minZ) * scale;
  const f = (v: number): string => v.toFixed(1);
  const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${f(sx(p.x))} ${f(sy(p.z))}`).join("") + "Z";
  return { d, start: [sx(pts[0]!.x), sy(pts[0]!.z)] };
}
