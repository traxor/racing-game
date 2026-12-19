// Panel lines of the painted shell (nominal frame, like body.ts): the outlines of the pieces that can come off. Side
// lines follow the shell's own outline columns (see CarProfile.panels), so most of them cost no extra triangles: a panel
// is a set of whole triangles. Only the lines across the shell (bumper, hood and boot ends, doors) are cut. Pure (no
// Babylon).
import type { BodyCtx } from "./body";
import { bodySection } from "./body";

/** Shell outline columns (body.ts `Section.shell`): S5 at 0.6 w and S6 at 0.3 w are the hood's sides. */
const WIDE_K = 0.6;
const NARROW_K = 0.3;
/** Slack when comparing a triangle's centre with a column (the centre of a triangle between two columns is far from both). */
const COLUMN_SLACK = 0.01;
/** The bed's end wall is a loft step of `BED_STEP` (body.ts): the tailgate starts a hair before the bed ends, so its triangles are inside. */
const TAILGATE_SLACK = 0.0005;
/** The tailgate ends this far inside the tail lights. */
const TAILGATE_LIGHT_GAP = 0.02;

/** A hood-like outline over the shell's top: wide over the bay, narrow between the headlights / tail lights. */
export interface Outline {
  /** the end of the wide part (hood: the windscreen base; boot lid: the end of the cabin) */
  zWideEnd: number;
  /** where the outline narrows */
  zNotch: number;
  /** the far end of the narrow part */
  zNarrowEnd: number;
}

export interface PanelLines {
  noseZ: number;
  tailZ: number;
  /** nose bumper: shell with z >= z and y <= y */
  bumperF: { z: number; y: number };
  /** tail bumper: shell with z <= z and y <= y */
  bumperR: { z: number; y: number };
  hood: Outline;
  bootLid: Outline | null;
  /** door: rear and front edge; it spans the flank between the shell's columns S1 and S3 */
  door: { z0: number; z1: number };
  /**
   * an open bed's tailgate: the shell behind z (the bed's end wall and what lies behind it), above the tail bumper's line and
   * between the tail lights (|x| <= x), so the lights stay on the body when it is gone
   */
  tailgate: { z: number; x: number } | null;
  /** a van's twin rear doors: the shell behind z, above the tail bumper's line, |x| <= x, split at x = 0 */
  rearDoors: { z: number; x: number } | null;
}

export function panelLines(c: BodyCtx): PanelLines {
  const p = c.p;
  const pn = p.panels;
  const noseZ = p.body[0]![0]!;
  const tailZ = p.body[p.body.length - 1]![0]!;
  const hl = p.headlight;
  const hlRear = Math.min(hl.zIn - hl.depthIn / 2, hl.zOut - hl.depthOut / 2);
  return {
    noseZ,
    tailZ,
    bumperF: pn.bumperF,
    bumperR: pn.bumperR,
    hood: { zWideEnd: p.cabin[0]![0]!, zNotch: hlRear - 0.03, zNarrowEnd: noseZ + 0.01 },
    bootLid: pn.bootLid
      ? { zWideEnd: p.cabin[p.cabin.length - 1]![0]!, zNotch: tailZ + 0.12, zNarrowEnd: tailZ - 0.01 }
      : null,
    door: pn.door,
    rearDoors: pn.rearDoors ? { z: pn.rearDoors.z, x: p.taillight.xInner - TAILGATE_LIGHT_GAP } : null,
    tailgate: p.bed ? { z: p.bed.z1 - TAILGATE_SLACK, x: p.taillight.xInner - TAILGATE_LIGHT_GAP } : null,
  };
}

/** Half width of an outline at z: its column at the shell there (0 outside the outline's z range). */
export function outlineHalfWidth(c: BodyCtx, o: Outline, z: number): number {
  const lo = Math.min(o.zWideEnd, o.zNarrowEnd);
  const hi = Math.max(o.zWideEnd, o.zNarrowEnd);
  if (z < lo || z > hi) return 0;
  const wide = o.zWideEnd < o.zNarrowEnd ? z <= o.zNotch : z >= o.zNotch;
  return (wide ? WIDE_K : NARROW_K) * bodySection(c, z).w;
}

/** The right-half outline as a polyline of (x, z): along the wide side, across the notch, along the narrow side. */
export function outlinePath(c: BodyCtx, o: Outline, step = 0.2): [number, number][] {
  const out: [number, number][] = [];
  const run = (z0: number, z1: number, k: number): void => {
    const n = Math.max(1, Math.ceil(Math.abs(z1 - z0) / step));
    for (let i = 0; i <= n; i++) {
      const z = z0 + ((z1 - z0) * i) / n;
      out.push([k * bodySection(c, z).w, z]);
    }
  };
  run(o.zWideEnd, o.zNotch, WIDE_K);
  run(o.zNotch, o.zNarrowEnd, NARROW_K);
  return out;
}

/** Widest half width an outline reaches (the tray under it has this). */
export function outlineMaxHalfWidth(c: BodyCtx, o: Outline): number {
  let m = 0;
  for (const [x] of outlinePath(c, o, 0.1)) m = Math.max(m, x);
  return m;
}

/**
 * The part of a shell triangle from its centre (nominal frame). The lines are the shell's own: bumpers by z and y, the
 * door between the flank columns S1 and S3, the hood and boot lid between the top columns S5 / S6 (whose sides are
 * therefore waisted with the body), everything else a fender of its side.
 */
export function shellPart(c: BodyCtx, pl: PanelLines, x: number, y: number, z: number): string {
  if (z >= pl.bumperF.z && y <= pl.bumperF.y) return "bumperF";
  if (z <= pl.bumperR.z && y <= pl.bumperR.y) return "bumperR";
  const sec = bodySection(c, z);
  const ax = Math.abs(x);
  if (pl.rearDoors && z <= pl.rearDoors.z && ax <= pl.rearDoors.x && y > pl.bumperR.y)
    return x < 0 ? "rearDoorL" : "rearDoorR";
  if (pl.tailgate && z <= pl.tailgate.z && ax <= pl.tailgate.x) return "tailgate";
  const d = pl.door;
  if (z >= d.z0 && z <= d.z1 && ax > 0.8 * sec.w && y > sec.shell[1]![1] && y < sec.shell[3]![1])
    return x < 0 ? "doorL" : "doorR";
  if (ax <= outlineHalfWidth(c, pl.hood, z) + COLUMN_SLACK) return "hood";
  if (pl.bootLid && ax <= outlineHalfWidth(c, pl.bootLid, z) + COLUMN_SLACK) return "bootLid";
  return x < 0 ? "fenderL" : "fenderR";
}
