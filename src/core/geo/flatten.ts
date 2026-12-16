// Flattening of a GeoSet into ONE vertex-coloured buffer (pure maths, no Babylon): the weapon models of the race are a
// single mesh and a single material, so the garage's per-material writers are merged here, each material key tinted by
// a multiplier (the garage materials carry their colour in the material; one shared material carries it in the vertices).
import type { GeoSet, RGB } from "./GeoSet";
import { MeshBuf } from "./GeoSet";

/** Per material key: a colour multiplier, or `null` to drop the key's geometry. Unknown keys are kept untinted. */
export type KeyTints = Readonly<Record<string, RGB | null>>;

/** Appends every writer of `set` to `out` (colours multiplied by the key's tint); returns the number of indices added. */
export function appendSet(out: MeshBuf, set: GeoSet, tints: KeyTints = {}): number {
  const start = out.idx.length;
  for (const [key, g] of set.entries()) {
    const t = key in tints ? tints[key] : null;
    if (t === null && key in tints) continue;
    const b = g.buf;
    const base = out.vertexCount;
    for (let i = 0; i < b.pos.length; i++) out.pos.push(b.pos[i]!);
    for (let i = 0; i < b.nor.length; i++) out.nor.push(b.nor[i]!);
    for (let i = 0; i < b.uv.length; i++) out.uv.push(b.uv[i]!);
    for (let i = 0; i < b.col.length; i += 4) {
      out.col.push(b.col[i]! * (t ? t[0] : 1), b.col[i + 1]! * (t ? t[1] : 1), b.col[i + 2]! * (t ? t[2] : 1), 1);
    }
    for (let i = 0; i < b.idx.length; i++) out.idx.push(b.idx[i]! + base);
  }
  return out.idx.length - start;
}

/** A finished model piece: one buffer plus where the loaded rounds start. */
export interface ModelBuf {
  readonly buf: MeshBuf;
  /** `roundEnd[n]` = the index count that shows the static part and the first `n` rounds (length rounds + 1). */
  readonly roundEnd: readonly number[];
}

/**
 * The static part first, then each round (the rounds' own sets, in firing order: the LAST round loaded is the one
 * written last, so cutting `indexCount` removes rounds from the end).
 */
export function assemble(staticSet: GeoSet | null, rounds: readonly GeoSet[], tints: KeyTints = {}): ModelBuf {
  const buf = new MeshBuf();
  if (staticSet) appendSet(buf, staticSet, tints);
  const roundEnd: number[] = [buf.idx.length];
  for (const r of rounds) {
    appendSet(buf, r, tints);
    roundEnd.push(buf.idx.length);
  }
  return { buf, roundEnd };
}

/** Bounding box of a buffer's positions: [minX, minY, minZ, maxX, maxY, maxZ]. */
export function bounds(buf: MeshBuf): [number, number, number, number, number, number] {
  const b: [number, number, number, number, number, number] = [
    Infinity,
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
    -Infinity,
  ];
  for (let i = 0; i < buf.pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = buf.pos[i + k]!;
      if (v < b[k]!) b[k] = v;
      if (v > b[k + 3]!) b[k + 3] = v;
    }
  }
  return b;
}
