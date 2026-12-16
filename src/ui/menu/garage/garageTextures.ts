// Procedural textures of the garage: canvas drawings (floor markings, posters, signs, pegboard, telemetry) and small
// tiling maps (hazard stripes, tread plate, brushed steel, wood). Browser only (canvas); sizes follow the texture quality.
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import { mulberry32 } from "../../../core/rng";
import { COLORS, FONT_DISPLAY, FONT_UI, GAME_NAME, GAME_TAGLINE } from "../../theme";
import { FOOTPRINTS, PEGBOARD, PEG_TOOLS, ROOM } from "./garageLayout";
import type { PegTool } from "./garageLayout";

type Ctx = CanvasRenderingContext2D;
export type UvRect = readonly [number, number, number, number];

/** A canvas texture: `draw` gets a context scaled so that (w, h) are the logical size whatever the pixel size. */
export function canvasTexture(
  scene: Scene,
  name: string,
  w: number,
  h: number,
  scale: number,
  draw: (ctx: Ctx, w: number, h: number) => void,
  opts: { mips?: boolean; anisotropy?: number } = {},
): DynamicTexture {
  const tex = new DynamicTexture(
    name,
    { width: Math.round(w * scale), height: Math.round(h * scale) },
    scene,
    opts.mips ?? true,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  const ctx = tex.getContext() as Ctx;
  ctx.save();
  ctx.scale(scale, scale);
  draw(ctx, w, h);
  ctx.restore();
  tex.update(true);
  tex.anisotropicFilteringLevel = opts.anisotropy ?? 8;
  return tex;
}

/** Waits (shortly) for the faces the signs use; a missing face just falls back to the system font. */
export async function loadGarageFonts(): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  const faces = ['400 40px "Saira Stencil One"', '700 40px "Saira Condensed"', '600 40px "Saira Condensed"'];
  await Promise.race([
    Promise.all(faces.map((f) => document.fonts.load(f).catch(() => []))),
    new Promise((r) => setTimeout(r, 500)),
  ]);
}

function noiseField(w: number, h: number, seed: number, octaves: number): Float32Array {
  const rnd = mulberry32(seed);
  const out = new Float32Array(w * h);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const cells = 4 << o;
    const grid = new Float32Array(cells * cells);
    for (let i = 0; i < grid.length; i++) grid[i] = rnd();
    for (let y = 0; y < h; y++) {
      const fy = (y / h) * cells;
      const y0 = Math.floor(fy) % cells;
      const y1 = (y0 + 1) % cells;
      const ty = fy - Math.floor(fy);
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < w; x++) {
        const fx = (x / w) * cells;
        const x0 = Math.floor(fx) % cells;
        const x1 = (x0 + 1) % cells;
        const tx = fx - Math.floor(fx);
        const sx = tx * tx * (3 - 2 * tx);
        const a = grid[y0 * cells + x0]! * (1 - sx) + grid[y0 * cells + x1]! * sx;
        const b = grid[y1 * cells + x0]! * (1 - sx) + grid[y1 * cells + x1]! * sx;
        out[y * w + x]! += (a * (1 - sy) + b * sy) * amp;
      }
    }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] = out[i]! / total;
  return out;
}

/** A tangent-space normal map (OpenGL style, +y up) from a tiling height field. */
function normalFromHeight(
  scene: Scene,
  name: string,
  h: Float32Array,
  w: number,
  hh: number,
  strength: number,
): RawTexture {
  const data = new Uint8Array(w * hh * 4);
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < w; x++) {
      const l = h[y * w + ((x + w - 1) % w)]!;
      const r = h[y * w + ((x + 1) % w)]!;
      const d = h[((y + hh - 1) % hh) * w + x]!; // row above in the image = +v
      const u = h[((y + 1) % hh) * w + x]!;
      let nx = (l - r) * strength;
      let ny = (u - d) * strength;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      const i = (y * w + x) * 4;
      data[i] = Math.round((nx * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const t = RawTexture.CreateRGBATexture(data, w, hh, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
  t.name = name;
  t.wrapU = Texture.WRAP_ADDRESSMODE;
  t.wrapV = Texture.WRAP_ADDRESSMODE;
  t.anisotropicFilteringLevel = 8;
  return t;
}

/** Diamond tread plate: two lugs per cell at right angles. */
export function treadNormal(scene: Scene): RawTexture {
  const n = 128;
  const h = new Float32Array(n * n);
  const lug = (cx: number, cy: number, ang: number): void => {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        let dx = x - cx;
        let dy = y - cy;
        dx -= Math.round(dx / n) * n;
        dy -= Math.round(dy / n) * n;
        const u = (dx * ca + dy * sa) / 22;
        const v = (-dx * sa + dy * ca) / 6;
        const d = u * u + v * v;
        if (d < 1) h[y * n + x] = Math.max(h[y * n + x]!, Math.sqrt(1 - d) * 0.9);
      }
  };
  for (const [cx, cy, a] of [
    [32, 32, Math.PI / 4],
    [96, 96, Math.PI / 4],
    [96, 32, -Math.PI / 4],
    [32, 96, -Math.PI / 4],
  ] as const)
    lug(cx, cy, a);
  return normalFromHeight(scene, "garageTread", h, n, n, 2.2);
}

/** Streaks along u: brushed steel. */
export function brushedNormal(scene: Scene): RawTexture {
  const n = 256;
  const rnd = mulberry32(11);
  const rows = new Float32Array(n);
  for (let i = 0; i < n; i++) rows[i] = rnd();
  const h = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) h[y * n + x] = rows[y]! * 0.7 + rnd() * 0.3;
  return normalFromHeight(scene, "garageBrushed", h, n, n, 0.5);
}

/** Fine orange-peel grain for painted metal. */
export function peelNormal(scene: Scene): RawTexture {
  const n = 128;
  const h = noiseField(n, n, 5, 3);
  const rnd = mulberry32(6);
  for (let i = 0; i < h.length; i++) h[i] = h[i]! * 0.5 + rnd() * 0.5;
  return normalFromHeight(scene, "garagePeel", h, n, n, 0.9);
}

/** Diagonal yellow / black warning stripes that tile (period 64 px along x + y). */
export function hazardTexture(scene: Scene, scale: number): DynamicTexture {
  return canvasTexture(scene, "garageHazard", 128, 128, scale, (ctx, w, h) => {
    ctx.fillStyle = "#16171b";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#e9b11b";
    for (let k = -4; k < 6; k++) {
      ctx.beginPath();
      ctx.moveTo(k * 64, 0);
      ctx.lineTo(k * 64 + 32, 0);
      ctx.lineTo(k * 64 + 32 - h, h);
      ctx.lineTo(k * 64 - h, h);
      ctx.closePath();
      ctx.fill();
    }
    const rnd = mulberry32(3);
    for (let i = 0; i < 260; i++) {
      ctx.fillStyle = `rgba(${rnd() < 0.5 ? "0,0,0" : "255,255,255"},${0.05 + rnd() * 0.1})`;
      ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 2);
    }
  });
}

/** Plank wood (albedo). */
export function woodTexture(scene: Scene, scale: number): DynamicTexture {
  return canvasTexture(scene, "garageWood", 256, 256, scale, (ctx, w, h) => {
    const rnd = mulberry32(21);
    const planks = 4;
    for (let p = 0; p < planks; p++) {
      const y0 = (p * h) / planks;
      const tone = 0.8 + rnd() * 0.25;
      ctx.fillStyle = `rgb(${Math.round(150 * tone)},${Math.round(108 * tone)},${Math.round(66 * tone)})`;
      ctx.fillRect(0, y0, w, h / planks);
      for (let i = 0; i < 34; i++) {
        ctx.strokeStyle = `rgba(${rnd() < 0.5 ? "60,36,16" : "190,140,90"},${0.08 + rnd() * 0.14})`;
        ctx.lineWidth = 0.6 + rnd() * 1.2;
        ctx.beginPath();
        const yy = y0 + rnd() * (h / planks);
        ctx.moveTo(0, yy);
        ctx.bezierCurveTo(w * 0.3, yy + (rnd() - 0.5) * 3, w * 0.6, yy + (rnd() - 0.5) * 3, w, yy + (rnd() - 0.5) * 2);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(20,12,6,0.7)";
      ctx.fillRect(0, y0, w, 1.5);
    }
  });
}

// ---------------------------------------------------------------- the decor atlas

export const ATLAS = { w: 2048, h: 1024 } as const;
/** Cells of the decor atlas: x, y, w, h in atlas pixels. */
export const CELLS = {
  whiteboard: [0, 0, 640, 400],
  blueprint: [660, 0, 300, 420],
  poster: [980, 0, 300, 420],
  trackMap: [1300, 0, 300, 420],
  exploded: [1620, 0, 300, 420],
  clock: [1940, 0, 100, 100],
  exit: [0, 430, 140, 140],
  fire: [150, 430, 140, 140],
  firstAid: [300, 430, 140, 140],
  warning: [450, 430, 140, 140],
  noSmoking: [600, 430, 140, 140],
  ppe: [750, 430, 140, 140],
  electric: [900, 430, 140, 140],
  hot: [1050, 430, 140, 140],
  fuse: [1200, 430, 260, 140],
  calendar: [1480, 430, 230, 290],
  drumOil: [0, 600, 256, 160],
  drumFuel: [270, 600, 256, 160],
  canLabel: [540, 600, 160, 160],
  shelfTag: [720, 600, 160, 60],
  crate: [900, 600, 200, 140],
  sticker: [1120, 600, 220, 100],
  hazardLabel: [1360, 600, 200, 60],
  tyreLabel: [1580, 600, 200, 100],
} as const satisfies Record<string, readonly [number, number, number, number]>;
export type CellName = keyof typeof CELLS;

export function cellUv(name: CellName): UvRect {
  const [x, y, w, h] = CELLS[name];
  return [x / ATLAS.w, 1 - (y + h) / ATLAS.h, (x + w) / ATLAS.w, 1 - y / ATLAS.h];
}

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function speckle(ctx: Ctx, x: number, y: number, w: number, h: number, rnd: () => number, n: number, a: number): void {
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = `rgba(${rnd() < 0.5 ? "0,0,0" : "255,255,255"},${rnd() * a})`;
    ctx.fillRect(x + rnd() * w, y + rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2);
  }
}

function safetySign(ctx: Ctx, cell: CellName, kind: string): void {
  const [x, y, w, h] = CELLS[cell];
  const green = kind === "exit" || kind === "firstAid";
  const red = kind === "fire" || kind === "noSmoking";
  ctx.fillStyle = green ? "#0f7a45" : red ? "#c2251f" : "#e8b21c";
  rr(ctx, x + 4, y + 4, w - 8, h - 8, 12);
  ctx.fill();
  ctx.strokeStyle = green || red ? "#f3f3ee" : "#16171b";
  ctx.lineWidth = 4;
  rr(ctx, x + 10, y + 10, w - 20, h - 20, 8);
  ctx.stroke();
  ctx.fillStyle = green || red ? "#f3f3ee" : "#16171b";
  ctx.font = `700 ${kind === "exit" ? 38 : 26}px ${FONT_UI}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const text: Record<string, string> = {
    exit: "EXIT",
    fire: "FIRE",
    firstAid: "+",
    warning: "!",
    noSmoking: "NO",
    ppe: "PPE",
    electric: "HV",
    hot: "HOT",
  };
  ctx.font = `700 ${kind === "firstAid" || kind === "warning" ? 80 : 40}px ${FONT_UI}`;
  ctx.fillText(text[kind] ?? "", x + w / 2, y + h / 2 - 4);
  if (kind !== "exit") {
    ctx.font = `600 15px ${FONT_UI}`;
    const sub: Record<string, string> = {
      fire: "EXTINGUISHER",
      firstAid: "FIRST AID",
      warning: "CAUTION",
      noSmoking: "SMOKING",
      ppe: "EYE + EAR",
      electric: "LIVE",
      hot: "SURFACE",
    };
    ctx.fillText(sub[kind] ?? "", x + w / 2, y + h - 24);
  }
}

function drawAtlas(ctx: Ctx, w: number, h: number): void {
  const rnd = mulberry32(77);
  ctx.fillStyle = "#101114";
  ctx.fillRect(0, 0, w, h);

  // lap-time whiteboard
  {
    const [x, y, cw, ch] = CELLS.whiteboard;
    ctx.fillStyle = "#e9ece8";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "rgba(120,130,140,0.12)";
    for (let i = 0; i < 40; i++) ctx.fillRect(x + rnd() * cw, y + rnd() * ch, 30 + rnd() * 80, 2 + rnd() * 6);
    ctx.fillStyle = "#1b2530";
    ctx.font = `800 54px ${FONT_UI}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("LAP TIMES", x + 30, y + 74);
    ctx.fillStyle = "#c2251f";
    ctx.font = `600 26px ${FONT_UI}`;
    ctx.fillText("TEAM LANE WAR  /  PIT BAY 01", x + 30, y + 108);
    ctx.strokeStyle = "#1b2530";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + 24, y + 124);
    ctx.lineTo(x + cw - 24, y + 124);
    ctx.stroke();
    const rows = [
      ["PINEWOOD", "1:12.480"],
      ["CANYON", "1:41.206"],
      ["CANAL", "0:58.931"],
      ["SKYLINE", "1:33.770"],
      ["FROSTLINE", "2:02.114"],
      ["THAMES", "1:34.082"],
    ];
    ctx.font = `700 34px ${FONT_UI}`;
    rows.forEach(([a, b], i) => {
      const yy = y + 166 + i * 38;
      ctx.fillStyle = "#1b2530";
      ctx.fillText(a!, x + 36, yy);
      ctx.fillStyle = i === 2 ? "#0f7a45" : "#1b2530";
      ctx.fillText(b!, x + 300, yy);
      ctx.fillStyle = "#c2251f";
      ctx.fillText(i % 3 === 0 ? "-0.4" : i % 3 === 1 ? "+0.2" : "BEST", x + 500, yy);
    });
    ctx.strokeStyle = "#2a64d8";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x + cw - 70, y + 60, 24, 0.3, 5.9);
    ctx.stroke();
    speckle(ctx, x, y, cw, ch, rnd, 400, 0.05);
  }

  // blueprint
  {
    const [x, y, cw, ch] = CELLS.blueprint;
    ctx.fillStyle = "#0e3b66";
    ctx.fillRect(x, y, cw, ch);
    ctx.strokeStyle = "rgba(190,225,255,0.18)";
    ctx.lineWidth = 1;
    for (let i = 0; i < cw; i += 15) {
      ctx.beginPath();
      ctx.moveTo(x + i, y);
      ctx.lineTo(x + i, y + ch);
      ctx.stroke();
    }
    for (let i = 0; i < ch; i += 15) {
      ctx.beginPath();
      ctx.moveTo(x, y + i);
      ctx.lineTo(x + cw, y + i);
      ctx.stroke();
    }
    ctx.strokeStyle = "#d9eeff";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x + 30, y + 250);
    ctx.bezierCurveTo(x + 50, y + 200, x + 110, y + 170, x + 150, y + 168);
    ctx.bezierCurveTo(x + 200, y + 166, x + 250, y + 210, x + 272, y + 250);
    ctx.lineTo(x + 30, y + 250);
    ctx.stroke();
    for (const wx of [80, 224]) {
      ctx.beginPath();
      ctx.arc(x + wx, y + 252, 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x + wx, y + 252, 12, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(x + 24, y + 300);
    ctx.lineTo(x + 276, y + 300);
    ctx.moveTo(x + 24, y + 292);
    ctx.lineTo(x + 24, y + 308);
    ctx.moveTo(x + 276, y + 292);
    ctx.lineTo(x + 276, y + 308);
    ctx.stroke();
    ctx.fillStyle = "#d9eeff";
    ctx.font = `600 18px ${FONT_UI}`;
    ctx.textAlign = "center";
    ctx.fillText("4520", x + 150, y + 326);
    ctx.textAlign = "left";
    ctx.font = `700 22px ${FONT_UI}`;
    ctx.fillText("STRIKER  /  CHASSIS 04", x + 22, y + 44);
    ctx.font = `500 15px ${FONT_UI}`;
    ctx.fillText("SCALE 1:20   REV C   DRAWN K.O.", x + 22, y + 70);
    ctx.strokeRect(x + 14, y + 14, cw - 28, ch - 28);
  }

  // movie-style poster
  {
    const [x, y, cw, ch] = CELLS.poster;
    const g = ctx.createLinearGradient(x, y, x, y + ch);
    g.addColorStop(0, "#1b0f12");
    g.addColorStop(0.6, "#7a1d12");
    g.addColorStop(1, "#ff6b2b");
    ctx.fillStyle = g;
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.beginPath();
    ctx.moveTo(x, y + 330);
    ctx.lineTo(x + 90, y + 290);
    ctx.lineTo(x + 170, y + 300);
    ctx.lineTo(x + 240, y + 262);
    ctx.lineTo(x + cw, y + 276);
    ctx.lineTo(x + cw, y + ch);
    ctx.lineTo(x, y + ch);
    ctx.fill();
    ctx.fillStyle = "#ffd9a0";
    ctx.beginPath();
    ctx.ellipse(x + 150, y + 300, 90, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f6efe2";
    ctx.textAlign = "center";
    ctx.font = `400 62px ${FONT_DISPLAY}`;
    ctx.fillText(GAME_NAME.toUpperCase(), x + cw / 2, y + 90);
    ctx.font = `400 33px ${FONT_DISPLAY}`;
    ctx.fillStyle = COLORS.accent2;
    ctx.fillText(GAME_TAGLINE.toUpperCase(), x + cw / 2, y + 134);
    ctx.fillStyle = "rgba(246,239,226,0.85)";
    ctx.font = `600 16px ${FONT_UI}`;
    ctx.fillText("EVERY LANE IS A BATTLEFIELD", x + cw / 2, y + ch - 24);
  }

  // track map
  {
    const [x, y, cw, ch] = CELLS.trackMap;
    ctx.fillStyle = "#e5dcc5";
    ctx.fillRect(x, y, cw, ch);
    ctx.strokeStyle = "rgba(90,70,40,0.25)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 12; i++) {
      ctx.beginPath();
      ctx.ellipse(x + 150, y + 220, 40 + i * 11, 30 + i * 13, 0.4, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = "#1c2430";
    ctx.lineWidth = 9;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(x + 60, y + 330);
    ctx.bezierCurveTo(x + 40, y + 200, x + 110, y + 90, x + 190, y + 130);
    ctx.bezierCurveTo(x + 280, y + 170, x + 190, y + 260, x + 240, y + 320);
    ctx.bezierCurveTo(x + 200, y + 360, x + 100, y + 370, x + 60, y + 330);
    ctx.stroke();
    ctx.strokeStyle = "#e5dcc5";
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 8]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#c2251f";
    ctx.beginPath();
    ctx.arc(x + 60, y + 330, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1c2430";
    ctx.textAlign = "left";
    ctx.font = `800 26px ${FONT_UI}`;
    ctx.fillText("PINEWOOD RIDGE", x + 18, y + 40);
    ctx.font = `500 15px ${FONT_UI}`;
    ctx.fillText("3 LAPS  /  HAIRPIN T4  /  KICKER T9", x + 18, y + 62);
  }

  // exploded engine diagram
  {
    const [x, y, cw, ch] = CELLS.exploded;
    ctx.fillStyle = "#f0efe9";
    ctx.fillRect(x, y, cw, ch);
    ctx.strokeStyle = "#222";
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      rr(ctx, x + 70, y + 60 + i * 80, 160, 46, 8);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + 150, y + 106 + i * 80);
      ctx.lineTo(x + 150, y + 140 + i * 80);
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      for (let b = 0; b < 4; b++) {
        ctx.beginPath();
        ctx.arc(x + 92 + b * 38, y + 83 + i * 80, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.fillStyle = "#c2251f";
    ctx.textAlign = "left";
    ctx.font = `800 24px ${FONT_UI}`;
    ctx.fillText("V8 TOP END", x + 18, y + 36);
  }

  // clock
  {
    const [x, y, cw, ch] = CELLS.clock;
    ctx.fillStyle = "#f4f1e6";
    ctx.beginPath();
    ctx.arc(x + cw / 2, y + ch / 2, cw / 2 - 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#16171b";
    ctx.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(x + cw / 2 + Math.sin(a) * (cw / 2 - 6), y + ch / 2 - Math.cos(a) * (cw / 2 - 6));
      ctx.lineTo(x + cw / 2 + Math.sin(a) * (cw / 2 - 14), y + ch / 2 - Math.cos(a) * (cw / 2 - 14));
      ctx.stroke();
    }
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x + cw / 2, y + ch / 2);
    ctx.lineTo(x + cw / 2 - 12, y + ch / 2 - 18);
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + cw / 2, y + ch / 2);
    ctx.lineTo(x + cw / 2 + 28, y + ch / 2 + 6);
    ctx.stroke();
    ctx.strokeStyle = "#c2251f";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + cw / 2, y + ch / 2);
    ctx.lineTo(x + cw / 2 + 6, y + ch / 2 + 38);
    ctx.stroke();
  }

  for (const [cell, kind] of [
    ["exit", "exit"],
    ["fire", "fire"],
    ["firstAid", "firstAid"],
    ["warning", "warning"],
    ["noSmoking", "noSmoking"],
    ["ppe", "ppe"],
    ["electric", "electric"],
    ["hot", "hot"],
  ] as const)
    safetySign(ctx, cell, kind);

  // fuse box label
  {
    const [x, y, cw, ch] = CELLS.fuse;
    ctx.fillStyle = "#d8d6cf";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "#16171b";
    ctx.font = `800 22px ${FONT_UI}`;
    ctx.textAlign = "left";
    ctx.fillText("DB-2  MAIN  BOARD", x + 12, y + 30);
    ctx.font = `500 15px ${FONT_UI}`;
    const names = ["LIGHTS", "COMPRESSOR", "BENCH", "SHUTTER", "CHARGER", "TURNTABLE", "HVAC", "SPARE"];
    names.forEach((n, i) => ctx.fillText(`${i + 1}  ${n}`, x + 12 + (i % 2) * 128, y + 58 + Math.floor(i / 2) * 20));
  }

  // calendar
  {
    const [x, y, cw, ch] = CELLS.calendar;
    ctx.fillStyle = "#f4efe3";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = COLORS.accent;
    ctx.fillRect(x, y, cw, 70);
    ctx.fillStyle = "#fff";
    ctx.font = `800 36px ${FONT_UI}`;
    ctx.textAlign = "center";
    ctx.fillText("NOVEMBER", x + cw / 2, y + 48);
    ctx.fillStyle = "#222";
    ctx.font = `600 20px ${FONT_UI}`;
    for (let i = 0; i < 30; i++) {
      const cx = x + 22 + (i % 7) * 31;
      const cy = y + 106 + Math.floor(i / 7) * 34;
      ctx.fillStyle = i === 14 ? "#c2251f" : "#222";
      ctx.fillText(String(i + 1), cx, cy);
    }
    ctx.strokeStyle = "#c2251f";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x + 22 + 0 * 31, y + 106 + 2 * 34 - 7, 15, 0, Math.PI * 2);
    ctx.stroke();
  }

  // drum / can labels
  for (const [cell, a, b, col] of [
    ["drumOil", "MOTOR OIL", "5W-40  /  205 L", "#d6a000"],
    ["drumFuel", "RACE FUEL", "FLAMMABLE", "#c2251f"],
  ] as const) {
    const [x, y, cw, ch] = CELLS[cell];
    ctx.fillStyle = col;
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "#101114";
    ctx.textAlign = "center";
    ctx.font = `800 44px ${FONT_UI}`;
    ctx.fillText(a, x + cw / 2, y + 74);
    ctx.font = `700 24px ${FONT_UI}`;
    ctx.fillText(b, x + cw / 2, y + 112);
    ctx.fillRect(x + 20, y + 130, cw - 40, 4);
  }
  {
    const [x, y, cw, ch] = CELLS.canLabel;
    ctx.fillStyle = "#e8e4d6";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "#c2251f";
    ctx.fillRect(x, y, cw, 44);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.font = `800 30px ${FONT_UI}`;
    ctx.fillText("FUEL", x + cw / 2, y + 34);
    ctx.fillStyle = "#16171b";
    ctx.font = `800 70px ${FONT_UI}`;
    ctx.fillText("20L", x + cw / 2, y + 120);
  }
  {
    const [x, y, cw, ch] = CELLS.shelfTag;
    ctx.fillStyle = "#f2f0e6";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "#16171b";
    ctx.textAlign = "left";
    ctx.font = `800 26px ${FONT_UI}`;
    ctx.fillText("RACK A-3", x + 10, y + 28);
    ctx.font = `500 16px ${FONT_UI}`;
    ctx.fillText("SEEKER  x4   TAG 0412", x + 10, y + 50);
  }
  {
    const [x, y, cw, ch] = CELLS.crate;
    ctx.fillStyle = "#7a8a5a";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "#e9e4cf";
    ctx.textAlign = "center";
    ctx.font = `800 30px ${FONT_UI}`;
    ctx.fillText("ORDNANCE", x + cw / 2, y + 56);
    ctx.font = `600 18px ${FONT_UI}`;
    ctx.fillText("DARTS x3  /  LOT 77-B", x + cw / 2, y + 86);
    ctx.fillStyle = "#e8b21c";
    ctx.fillRect(x + 16, y + 100, cw - 32, 8);
  }
  {
    const [x, y, cw, ch] = CELLS.sticker;
    ctx.fillStyle = COLORS.accent;
    rr(ctx, x, y, cw, ch, 14);
    ctx.fill();
    ctx.fillStyle = "#16171b";
    ctx.textAlign = "center";
    ctx.font = `400 34px ${FONT_DISPLAY}`;
    ctx.fillText("LANE WAR", x + cw / 2, y + 48);
    ctx.font = `700 18px ${FONT_UI}`;
    ctx.fillText("PIT CREW", x + cw / 2, y + 78);
  }
  {
    const [x, y, cw, ch] = CELLS.hazardLabel;
    ctx.fillStyle = "#e8b21c";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "#16171b";
    ctx.textAlign = "center";
    ctx.font = `800 30px ${FONT_UI}`;
    ctx.fillText("KEEP CLEAR", x + cw / 2, y + 40);
  }
  {
    const [x, y, cw, ch] = CELLS.tyreLabel;
    ctx.fillStyle = "#16171b";
    ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = "#e8b21c";
    ctx.textAlign = "center";
    ctx.font = `800 36px ${FONT_UI}`;
    ctx.fillText("SLICK  R2", x + cw / 2, y + 44);
    ctx.fillStyle = "#e9e4cf";
    ctx.font = `600 20px ${FONT_UI}`;
    ctx.fillText("245 / 40 ZR18", x + cw / 2, y + 76);
  }
}

export function decorAtlas(scene: Scene, scale: number): DynamicTexture {
  return canvasTexture(scene, "garageDecor", ATLAS.w, ATLAS.h, scale, drawAtlas);
}

// ---------------------------------------------------------------- pegboard

function toolSilhouette(ctx: Ctx, t: PegTool, k: number): void {
  const L = t.len * k;
  ctx.save();
  ctx.translate(t.x * k, (PEGBOARD.h - t.y) * k);
  ctx.rotate(-t.rot);
  const w = 3.1 * k;
  switch (t.kind) {
    case "spanner": {
      ctx.beginPath();
      ctx.rect(-w / 2, -L / 2, w, L);
      ctx.moveTo(w * 1.6, -L / 2);
      ctx.arc(0, -L / 2, w * 1.7, 0, Math.PI * 2);
      ctx.moveTo(w * 1.6, L / 2);
      ctx.arc(0, L / 2, w * 1.7, 0, Math.PI * 2);
      break;
    }
    case "hammer":
    case "mallet": {
      ctx.rect(-w * 0.45, -L / 2, w * 0.9, L);
      ctx.rect(-w * 2.2, -L / 2, w * 4.4, w * 2.4);
      break;
    }
    case "screwdriver": {
      ctx.rect(-w * 0.2, -L / 2, w * 0.4, L * 0.5);
      ctx.rect(-w * 0.8, -L / 2 + L * 0.5, w * 1.6, L * 0.5);
      break;
    }
    case "ratchet": {
      ctx.rect(-w * 0.5, -L / 2, w, L);
      ctx.moveTo(w * 1.6, L / 2);
      ctx.arc(0, L / 2, w * 1.6, 0, Math.PI * 2);
      break;
    }
    case "pliers": {
      ctx.rect(-w * 1.2, -L / 2, w * 0.9, L);
      ctx.rect(w * 0.3, -L / 2, w * 0.9, L);
      break;
    }
    case "saw": {
      ctx.rect(-L / 2, -w * 1.5, L, w * 3);
      break;
    }
    case "tape": {
      ctx.moveTo(L / 2, 0);
      ctx.arc(0, 0, L / 2, 0, Math.PI * 2);
      break;
    }
  }
  ctx.restore();
}

export function pegboardTexture(scene: Scene, scale: number): DynamicTexture {
  const k = 5; // px per cm in the logical canvas
  const w = PEGBOARD.w * k;
  const h = PEGBOARD.h * k;
  return canvasTexture(scene, "garagePegboard", w, h, scale * 0.9, (ctx) => {
    ctx.fillStyle = "#2e353d";
    ctx.fillRect(0, 0, w, h);
    const rnd = mulberry32(31);
    for (let i = 0; i < 1500; i++) {
      ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.04})`;
      ctx.fillRect(rnd() * w, rnd() * h, 2 + rnd() * 14, 1 + rnd() * 2);
    }
    for (let y = 2.5 * k; y < h; y += 2.5 * k) {
      for (let x = 2.5 * k; x < w; x += 2.5 * k) {
        ctx.fillStyle = "#0b0e11";
        ctx.beginPath();
        ctx.arc(x, y, 0.55 * k, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.1)";
        ctx.beginPath();
        ctx.arc(x + 0.12 * k, y + 0.16 * k, 0.55 * k, Math.PI * 0.1, Math.PI * 0.9);
        ctx.fill();
      }
    }
    // painted outlines
    ctx.lineWidth = 0.55 * k;
    ctx.strokeStyle = "rgba(236,238,230,0.78)";
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    for (const t of PEG_TOOLS) {
      ctx.beginPath();
      toolSilhouette(ctx, t, k);
      ctx.fill("nonzero");
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(236,238,230,0.7)";
    ctx.font = `700 ${3.4 * k}px ${FONT_UI}`;
    ctx.textAlign = "left";
    ctx.fillText("SPANNERS", 5 * k, 7 * k);
    ctx.fillText("DRIVERS", 5 * k, 65 * k);
  });
}

// ---------------------------------------------------------------- signs and screens

/** The main neon sign and its tagline, as a glow-on-black emissive map. */
export function neonSignTexture(scene: Scene, scale: number): DynamicTexture {
  return canvasTexture(scene, "garageNeon", 1024, 320, scale, (ctx, w, h) => {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tube = (text: string, y: number, size: number, glow: string, core: string, family: string): void => {
      ctx.font = `400 ${size}px ${family}`;
      ctx.lineJoin = "round";
      // a tight halo, a thin coloured tube edge, then a near-white core: crisp letters, little bloom
      ctx.shadowColor = glow;
      ctx.shadowBlur = 16;
      ctx.lineWidth = 6;
      ctx.strokeStyle = glow;
      ctx.strokeText(text, w / 2, y);
      ctx.shadowBlur = 0;
      ctx.lineWidth = 3;
      ctx.strokeStyle = core;
      ctx.strokeText(text, w / 2, y);
      ctx.fillStyle = "rgba(255,250,240,0.92)";
      ctx.fillText(text, w / 2, y);
    };
    tube(GAME_NAME.toUpperCase(), 112, 170, "#ff6a2a", "#ffb070", FONT_DISPLAY);
    tube(GAME_TAGLINE.toUpperCase(), 258, 84, "#33d4ff", "#aeeaff", FONT_DISPLAY);
  });
}

/** One draw of the diagnostic screen (a small canvas, redrawn a few times a second). */
export class TelemetryScreen {
  readonly texture: DynamicTexture;
  private readonly ctx: Ctx;
  private readonly speed = new Float32Array(48);
  private readonly rpm = new Float32Array(48);
  private head = 0;
  private acc = 0;
  private phase = 0;
  constructor(scene: Scene, scale: number) {
    this.texture = new DynamicTexture(
      "garageTelemetry",
      { width: Math.round(256 * scale), height: Math.round(160 * scale) },
      scene,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
    );
    this.ctx = this.texture.getContext() as Ctx;
    this.ctx.scale(scale, scale);
    this.draw(0);
    this.texture.update(true);
  }
  /** Advances by `dt` seconds; redraws about eight times a second. */
  update(dt: number, t: number): void {
    this.acc += dt;
    if (this.acc < 0.125) return;
    this.acc = 0;
    this.phase = t;
    this.head = (this.head + 1) % this.speed.length;
    this.speed[this.head] = 0.5 + 0.35 * Math.sin(t * 0.9) + 0.1 * Math.sin(t * 3.1);
    this.rpm[this.head] = 0.55 + 0.3 * Math.sin(t * 1.3 + 1) + 0.12 * Math.sin(t * 4.7);
    this.draw(t);
    this.texture.update(true);
  }
  private draw(t: number): void {
    const c = this.ctx;
    c.fillStyle = "#03120f";
    c.fillRect(0, 0, 256, 160);
    c.strokeStyle = "rgba(60,255,200,0.12)";
    c.lineWidth = 1;
    for (let x = 0; x <= 256; x += 32) {
      c.beginPath();
      c.moveTo(x, 20);
      c.lineTo(x, 160);
      c.stroke();
    }
    for (let y = 20; y <= 160; y += 28) {
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(256, y);
      c.stroke();
    }
    c.fillStyle = "#37ffc8";
    c.font = `700 13px ${FONT_UI}`;
    c.textAlign = "left";
    c.fillText("TELEMETRY  /  CHASSIS 04", 8, 14);
    c.fillStyle = COLORS.accent2;
    c.fillText(`${(t % 99).toFixed(1).padStart(5, "0")} s`, 200, 14);
    for (const [arr, col] of [
      [this.speed, "#37ffc8"],
      [this.rpm, "#ffb224"],
    ] as const) {
      c.strokeStyle = col;
      c.lineWidth = 2;
      c.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const v = arr[(this.head + 1 + i) % arr.length]!;
        const x = (i / (arr.length - 1)) * 256;
        const y = 150 - Math.max(0, Math.min(1, v)) * 112;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.stroke();
    }
    c.fillStyle = "#37ffc8";
    c.fillRect(0, 154, 256 * (0.4 + 0.2 * Math.sin(this.phase)), 6);
  }
  dispose(): void {
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------- the floor decals

/** The floor area the decal texture covers, metres. */
export const FLOOR_DECAL = { x0: -8.2, x1: 8.2, z0: -7.2, z1: 9.2 } as const;

export function floorDecalTexture(scene: Scene, scale: number): DynamicTexture {
  const W = 1280;
  const px = W / (FLOOR_DECAL.x1 - FLOOR_DECAL.x0); // pixels per metre
  const H = Math.round((FLOOR_DECAL.z1 - FLOOR_DECAL.z0) * px);
  const X = (x: number): number => (x - FLOOR_DECAL.x0) * px;
  const Z = (z: number): number => (z - FLOOR_DECAL.z0) * px;
  return canvasTexture(
    scene,
    "garageFloorDecal",
    W,
    H,
    scale,
    (ctx) => {
      const rnd = mulberry32(404);
      ctx.clearRect(0, 0, W, H);
      // expansion joints
      ctx.lineWidth = 0.025 * px;
      for (let x = -8; x <= 8.01; x += 4) {
        ctx.strokeStyle = "rgba(0,0,0,0.55)";
        ctx.beginPath();
        ctx.moveTo(X(x), 0);
        ctx.lineTo(X(x), H);
        ctx.stroke();
        ctx.strokeStyle = "rgba(255,255,255,0.07)";
        ctx.beginPath();
        ctx.moveTo(X(x) + 0.03 * px, 0);
        ctx.lineTo(X(x) + 0.03 * px, H);
        ctx.stroke();
      }
      for (let z = -6; z <= 9; z += 4) {
        ctx.strokeStyle = "rgba(0,0,0,0.55)";
        ctx.beginPath();
        ctx.moveTo(0, Z(z));
        ctx.lineTo(W, Z(z));
        ctx.stroke();
        ctx.strokeStyle = "rgba(255,255,255,0.07)";
        ctx.beginPath();
        ctx.moveTo(0, Z(z) + 0.03 * px);
        ctx.lineTo(W, Z(z) + 0.03 * px);
        ctx.stroke();
      }
      // oil and coolant stains
      const stain = (x: number, z: number, r: number, a: number): void => {
        for (let i = 0; i < 6; i++) {
          const ox = (rnd() - 0.5) * r * 0.9;
          const oz = (rnd() - 0.5) * r * 0.9;
          const rr2 = r * (0.35 + rnd() * 0.5);
          const g = ctx.createRadialGradient(X(x + ox), Z(z + oz), 0, X(x + ox), Z(z + oz), rr2 * px);
          g.addColorStop(0, `rgba(8,8,10,${a})`);
          g.addColorStop(0.7, `rgba(8,8,10,${a * 0.5})`);
          g.addColorStop(1, "rgba(8,8,10,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(X(x + ox), Z(z + oz), rr2 * px, 0, Math.PI * 2);
          ctx.fill();
        }
      };
      stain(5.2, -1.1, 0.6, 0.06);
      stain(-5.3, -2.0, 0.5, 0.06);
      stain(-3.6, 5.4, 0.4, 0.06);
      stain(1.1, -4.0, 0.35, 0.06);
      stain(6.0, -4.4, 0.4, 0.06);
      // contact shadows under every prop that stands on the floor
      for (const f of FOOTPRINTS) {
        for (let k = 0; k < 6; k++) {
          const grow = (6 - k) * 0.07;
          ctx.fillStyle = `rgba(4,4,6,${f.ao * 0.22})`;
          ctx.fillRect(X(f.x0 - grow), Z(f.z0 - grow), (f.x1 - f.x0 + 2 * grow) * px, (f.z1 - f.z0 + 2 * grow) * px);
        }
      }
      // tyre marks coming in from the shutter (left wall) and turning onto the stage
      ctx.lineCap = "round";
      for (const off of [-0.9, 0.9]) {
        for (let pass = 0; pass < 3; pass++) {
          ctx.strokeStyle = `rgba(6,6,8,${0.1 + pass * 0.05})`;
          ctx.lineWidth = (0.2 - pass * 0.04) * px;
          ctx.setLineDash([(0.7 + rnd()) * px, 0.05 * px, (0.3 + rnd()) * px, 0.1 * px]);
          ctx.beginPath();
          ctx.moveTo(X(-8.2), Z(-2.6 + off));
          ctx.bezierCurveTo(X(-6.4), Z(-2.4 + off), X(-4.8), Z(-0.4 + off * 0.8), X(-3.4), Z(1.6 + off * 0.5));
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      // painted boundary round the stage
      const paint = (x0: number, z0: number, x1: number, z1: number, w: number, col: string): void => {
        ctx.strokeStyle = col;
        ctx.lineWidth = w * px;
        ctx.lineCap = "butt";
        ctx.beginPath();
        ctx.moveTo(X(x0), Z(z0));
        ctx.lineTo(X(x1), Z(z1));
        ctx.stroke();
      };
      const yellow = "rgba(216,164,22,0.92)";
      paint(-5.6, -4.9, 5.6, -4.9, 0.12, yellow);
      paint(-5.6, -4.9, -5.6, 7.6, 0.12, yellow);
      paint(5.6, -4.9, 5.6, 7.6, 0.12, yellow);
      paint(-5.6, 7.6, 5.6, 7.6, 0.12, yellow);
      // aisle dashes
      for (let z = -6.4; z < 8.6; z += 0.9) {
        paint(-6.9, z, -6.9, z + 0.5, 0.09, "rgba(236,236,226,0.7)");
        paint(6.9, z, 6.9, z + 0.5, 0.09, "rgba(236,236,226,0.7)");
      }
      // hatched no-park zone by the bench and a keep-clear box by the shutter
      const hatch = (x0: number, z0: number, x1: number, z1: number): void => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(X(x0), Z(z0), (x1 - x0) * px, (z1 - z0) * px);
        ctx.clip();
        ctx.strokeStyle = "rgba(216,164,22,0.85)";
        ctx.lineWidth = 0.14 * px;
        for (let k = -80; k < 90; k++) {
          ctx.beginPath();
          ctx.moveTo(X(x0) + k * 0.42 * px, Z(z0));
          ctx.lineTo(X(x0) + k * 0.42 * px + 0.8 * px, Z(z1));
          ctx.stroke();
        }
        ctx.restore();
        ctx.strokeStyle = yellow;
        ctx.lineWidth = 0.1 * px;
        ctx.strokeRect(X(x0), Z(z0), (x1 - x0) * px, (z1 - z0) * px);
      };
      hatch(-7.7, -5.2, -6.5, -0.2);
      hatch(6.7, 4.4, 7.7, 7.2);
      // stencilled text
      ctx.save();
      ctx.fillStyle = "rgba(236,236,226,0.8)";
      ctx.font = `400 ${0.8 * px}px ${FONT_DISPLAY}`;
      ctx.textAlign = "center";
      ctx.translate(X(-4.2), Z(6.8));
      ctx.scale(-1, 1); // the camera looks down -z in a left-handed scene: world +x runs to the left of the screen
      ctx.fillText("BAY 01", 0, 0);
      ctx.restore();
      ctx.save();
      ctx.fillStyle = "rgba(216,164,22,0.8)";
      ctx.font = `400 ${0.6 * px}px ${FONT_DISPLAY}`;
      ctx.textAlign = "center";
      ctx.translate(X(4.4), Z(-4.3));
      ctx.scale(-1, 1);
      ctx.fillText("PIT  LANE", 0, 0);
      ctx.restore();
      // arrows
      ctx.fillStyle = "rgba(236,236,226,0.75)";
      for (const [ax, az] of [
        [-6.2, 3.2],
        [-6.2, 5.6],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(X(ax), Z(az - 0.5));
        ctx.lineTo(X(ax + 0.28), Z(az));
        ctx.lineTo(X(ax + 0.1), Z(az));
        ctx.lineTo(X(ax + 0.1), Z(az + 0.5));
        ctx.lineTo(X(ax - 0.1), Z(az + 0.5));
        ctx.lineTo(X(ax - 0.1), Z(az));
        ctx.lineTo(X(ax - 0.28), Z(az));
        ctx.closePath();
        ctx.fill();
      }
      // drain
      ctx.fillStyle = "#0a0b0d";
      ctx.fillRect(X(-5.15), Z(1.2), 0.5 * px, 1.6 * px);
      ctx.strokeStyle = "rgba(160,165,170,0.7)";
      ctx.lineWidth = 0.03 * px;
      ctx.strokeRect(X(-5.15), Z(1.2), 0.5 * px, 1.6 * px);
      for (let i = 0; i < 10; i++) {
        ctx.beginPath();
        ctx.moveTo(X(-5.1), Z(1.28 + i * 0.15));
        ctx.lineTo(X(-4.7), Z(1.28 + i * 0.15));
        ctx.stroke();
      }
      // scuffs and chips
      for (let i = 0; i < 260; i++) {
        const x = FLOOR_DECAL.x0 + rnd() * (FLOOR_DECAL.x1 - FLOOR_DECAL.x0);
        const z = FLOOR_DECAL.z0 + rnd() * (FLOOR_DECAL.z1 - FLOOR_DECAL.z0);
        const a = rnd() * Math.PI;
        ctx.strokeStyle = rnd() < 0.5 ? `rgba(0,0,0,${0.1 + rnd() * 0.2})` : `rgba(255,255,255,${0.04 + rnd() * 0.08})`;
        ctx.lineWidth = (0.01 + rnd() * 0.03) * px;
        ctx.beginPath();
        ctx.moveTo(X(x), Z(z));
        ctx.lineTo(X(x + Math.cos(a) * (0.05 + rnd() * 0.3)), Z(z + Math.sin(a) * (0.05 + rnd() * 0.3)));
        ctx.stroke();
      }
      // warm spill of the bench lamp and the cool leak under the shutter
      const spill = (x: number, z: number, r: number, col: string): void => {
        const g = ctx.createRadialGradient(X(x), Z(z), 0, X(x), Z(z), r * px);
        g.addColorStop(0, col);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(X(x - r), Z(z - r), 2 * r * px, 2 * r * px);
      };
      spill(6.6, -3.6, 2.4, "rgba(255,190,110,0.16)");
      spill(-7.2, -2.5, 2.0, "rgba(90,170,255,0.14)");
      void ROOM;
    },
    { anisotropy: 8 },
  );
}
