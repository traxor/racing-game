// Dev tool: bakes every sky HDR named by a map theme into a prefiltered Babylon env texture next to it
// (public/assets/env/<name>.ibl, written by the dev server's POST /__dev/save-env). The bytes are Babylon's .env format;
// the .ibl extension keeps secret scanners and .env ignore rules off them. Run in the browser
// console of the dev server opened with ?engine=webgl: `await window.__bakeSkies()` (on WebGPU, Babylon 9's RGBD
// encode step never resolves). No rotation is baked in: the runtime sets rotationY.
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Scene } from "@babylonjs/core/scene";
import { bakeUploadedCube, createHdrSky } from "../effects/Environment";
import { ALL_MAPS } from "../maps";

export interface BakedSky {
  name: string;
  bytes: number;
  ms: number;
}

const LOAD_TIMEOUT_MS = 30000;

export async function bakeSkies(engine: AbstractEngine): Promise<BakedSky[]> {
  const urls = [...new Set(ALL_MAPS.map((m) => m.theme.envFile).filter((f): f is string => !!f && /\.hdr$/i.test(f)))];
  const out: BakedSky[] = [];
  for (const url of urls) {
    const t0 = performance.now();
    const base = (url.split("/").pop() ?? "").replace(/\.hdr$/i, "");
    const name = `${base}.ibl`;
    const scene = new Scene(engine);
    try {
      const tex = createHdrSky(url, scene);
      await new Promise<void>((resolve, reject) => {
        tex.onLoadObservable.addOnce(() => resolve());
        setTimeout(() => reject(new Error(`timeout loading ${url}`)), LOAD_TIMEOUT_MS);
      });
      const bytes = await bakeUploadedCube(tex);
      const res = await fetch(`/__dev/save-env?name=${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: bytes,
      });
      const reply = (await res.json()) as { ok: boolean; error?: string };
      if (!res.ok || !reply.ok) throw new Error(`save ${name} failed: ${reply.error ?? res.status}`);
      const row = { name, bytes: bytes.byteLength, ms: Math.round(performance.now() - t0) };
      console.log(`[bakeSkies] ${name}: ${(row.bytes / 1024).toFixed(0)} KB in ${row.ms} ms`);
      out.push(row);
    } finally {
      scene.dispose();
    }
  }
  return out;
}
