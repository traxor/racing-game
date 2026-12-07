// AssetLibrary: browser-side loading and caching of GLB models and textures, shared across races.
// A race is a new Scene, so what is cached across scenes is raw bytes (ArrayBuffers); the Babylon
// objects (meshes, textures) are created per scene and disposed with it. Missing assets never throw:
// loadModel resolves null and the caller builds a procedural stand-in (a console.warn is printed once).
import "@babylonjs/loaders/glTF/glTFFileLoader"; // registers the glTF/GLB scene loader plugin
import "@babylonjs/loaders/glTF/2.0";
import { ImportMeshAsync } from "@babylonjs/core/Loading/sceneLoader";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Scene } from "@babylonjs/core/scene";

export const MODEL_DIR = "/assets/models/";

/** A model baked into world-space vertex data, ready to be cloned / used as a thin-instance source. */
export interface ModelTemplate {
  /** Disabled meshes (usually one) whose geometry is already in model space (Y up, Z handedness fixed). */
  meshes: Mesh[];
  /** Bounding box of all meshes. */
  min: Vector3;
  max: Vector3;
  /** max.y - min.y. */
  height: number;
}

export interface TextureOptions {
  /** Repeat / wrap: default wrap. */
  clamp?: boolean;
  /** Max anisotropy. Default 8. */
  anisotropy?: number;
  /** Don't generate mipmaps. */
  noMipmap?: boolean;
}

interface SceneCache {
  models: Map<string, Promise<ModelTemplate | null>>;
  textures: Map<string, Texture>;
  /** Texture keys requested since the last beginTextureEpoch. */
  touched: Set<string>;
}

export class AssetLibrary {
  private readonly buffers = new Map<string, Promise<ArrayBuffer | null>>();
  /** Settled fetchBuffer results, for synchronous use (texture creation from the bytes). */
  private readonly loaded = new Map<string, ArrayBuffer>();
  private readonly scenes = new WeakMap<Scene, SceneCache>();
  private readonly missing = new Set<string>();
  private readonly memos = new Map<string, Promise<unknown>>();
  private readonly memoGroups = new Map<string, string[]>();
  private readonly warned = new Set<string>();

  /** Fetches bytes once for the lifetime of the library. A dev server answers unknown paths with
   *  index.html, so a text/html content type counts as missing. */
  fetchBuffer(url: string): Promise<ArrayBuffer | null> {
    let p = this.buffers.get(url);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(url);
          if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) throw new Error(`HTTP ${res.status}`);
          const buf = await res.arrayBuffer();
          this.loaded.set(url, buf);
          return buf;
        } catch (e) {
          this.missing.add(url);
          this.warnOnce(url, `[AssetLibrary] missing asset ${url} (${String(e)}); using a stand-in`);
          return null;
        }
      })();
      this.buffers.set(url, p);
    }
    return p;
  }

  private warnOnce(key: string, msg: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(msg);
  }

  /** Checks that the files exist (and warms the HTTP cache). Returns the set of paths that are missing. */
  async preload(urls: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    await Promise.all(
      urls.map(async (u) => {
        if (!(await this.exists(u))) out.add(u);
      }),
    );
    return out;
  }

  /** True when the file is reachable (cached lookup, bytes are fetched once). */
  async exists(url: string): Promise<boolean> {
    return (await this.fetchBuffer(url)) !== null;
  }

  isMissing(url: string): boolean {
    return this.missing.has(url);
  }

  private cache(scene: Scene): SceneCache {
    let c = this.scenes.get(scene);
    if (!c) {
      c = { models: new Map(), textures: new Map(), touched: new Set() };
      this.scenes.set(scene, c);
      scene.onDisposeObservable.addOnce(() => this.scenes.delete(scene));
    }
    return c;
  }

  /** Per-scene texture cache keyed by path + options. Disposed with the scene. Returns null when the
   *  file is known to be missing (call preload first to know). */
  texture(scene: Scene, url: string, opts: TextureOptions = {}): Texture | null {
    if (this.missing.has(url)) return null;
    const key = `${url}|${opts.clamp ? 1 : 0}|${opts.anisotropy ?? 8}|${opts.noMipmap ? 1 : 0}`;
    const c = this.cache(scene);
    let t = c.textures.get(key);
    c.touched.add(key);
    if (!t) {
      t = this.createTexture(scene, url, opts.noMipmap);
      if (!opts.clamp) {
        t.wrapU = Texture.WRAP_ADDRESSMODE;
        t.wrapV = Texture.WRAP_ADDRESSMODE;
      } else {
        t.wrapU = Texture.CLAMP_ADDRESSMODE;
        t.wrapV = Texture.CLAMP_ADDRESSMODE;
      }
      t.anisotropicFilteringLevel = opts.anisotropy ?? 8;
      c.textures.set(key, t);
    }
    return t;
  }

  /** A new, uncached texture (the caller owns and disposes it). Bytes already fetched (preload / prefetch) feed it
   *  directly, with no second request; Babylon only reads `buffer` for a "data:" url (the rest names the file). */
  createTexture(scene: Scene, url: string, noMipmap = false): Texture {
    const bytes = this.loaded.get(url);
    if (!bytes) return new Texture(url, scene, noMipmap, true, Texture.TRILINEAR_SAMPLINGMODE);
    const t = new Texture(`data:${url}`, scene, { noMipmap, invertY: true, samplingMode: Texture.TRILINEAR_SAMPLINGMODE, buffer: bytes, deleteBuffer: false });
    t.name = url;
    return t;
  }

  /** Live graphics change: starts a texture generation. Textures requested from now on count as in use. */
  beginTextureEpoch(scene: Scene): void {
    this.scenes.get(scene)?.touched.clear();
  }

  /** Disposes the cached textures not requested since beginTextureEpoch (the old quality's variants). Call it
   *  after the materials using them are gone. */
  pruneTextures(scene: Scene): void {
    const c = this.scenes.get(scene);
    if (!c) return;
    for (const [key, t] of c.textures) {
      if (c.touched.has(key)) continue;
      (t as BaseTexture).dispose();
      c.textures.delete(key);
    }
  }

  /**
   * Loads /assets/models/<name>.glb into the scene once per scene and returns baked, disabled
   * template meshes. Resolves null (with a console.warn) if the file is missing or fails to parse.
   */
  loadModel(scene: Scene, name: string): Promise<ModelTemplate | null> {
    const c = this.cache(scene);
    let p = c.models.get(name);
    if (!p) {
      p = this.doLoadModel(scene, name);
      c.models.set(name, p);
    }
    return p;
  }

  private async doLoadModel(scene: Scene, name: string): Promise<ModelTemplate | null> {
    const buf = await this.fetchBuffer(`${MODEL_DIR}${name}.glb`);
    if (!buf || scene.isDisposed) return null;
    try {
      const result = await ImportMeshAsync(new Uint8Array(buf.slice(0)), scene, { pluginExtension: ".glb" });
      const meshes: Mesh[] = [];
      for (const m of result.meshes) {
        if (!(m instanceof Mesh) || m.getTotalVertices() === 0) continue;
        m.parent = null; // detach from __root__ (which carries the glTF handedness flip) after baking
        meshes.push(m);
      }
      // Bake the glTF handedness flip (carried by __root__) and the mesh's own transform into the vertices.
      const root = result.meshes.find((m) => m.name === "__root__");
      const flip = root ? root.computeWorldMatrix(true).clone() : Matrix.Identity();
      const min = new Vector3(Infinity, Infinity, Infinity);
      const max = new Vector3(-Infinity, -Infinity, -Infinity);
      for (const m of meshes) {
        // local transform of the mesh itself (parent was detached above, so this is just its own)
        const own = Matrix.Compose(m.scaling, m.rotationQuaternion ?? m.rotation.toQuaternion(), m.position);
        m.bakeTransformIntoVertices(own.multiply(flip));
        m.position.setAll(0);
        m.rotationQuaternion = null;
        m.rotation.setAll(0);
        m.scaling.setAll(1);
        m.refreshBoundingInfo();
        m.setEnabled(false);
        m.isPickable = false;
        const bb = m.getBoundingInfo().boundingBox;
        min.minimizeInPlace(bb.minimum);
        max.maximizeInPlace(bb.maximum);
      }
      root?.dispose();
      for (const n of result.transformNodes) n.dispose();
      if (meshes.length === 0) throw new Error("no geometry in file");
      return { meshes, min, max, height: max.y - min.y };
    } catch (e) {
      this.warnOnce(`${name}:parse`, `[AssetLibrary] failed to load model ${name}: ${String(e)}; using a stand-in`);
      return null;
    }
  }

  /** Computes something once for the lifetime of the library (e.g. decoded texture atlases as raw pixels).
   *  `group` bounds a family of keys (e.g. one scenery placement per map and density): only the `max` most
   *  recently created keys of a group are kept (the oldest is dropped; its promise stays valid for those holding it). */
  memo<T>(key: string, make: () => Promise<T>, group?: { name: string; max: number }): Promise<T> {
    let p = this.memos.get(key) as Promise<T> | undefined;
    if (!p) {
      p = make();
      this.memos.set(key, p);
      if (group) {
        const keys = this.memoGroups.get(group.name) ?? [];
        keys.push(key);
        while (keys.length > group.max) this.memos.delete(keys.shift()!);
        this.memoGroups.set(group.name, keys);
      }
    }
    return p;
  }

  /** Drops a memo entry (only if it still holds `only`): a failed or cancelled computation must not stay cached. */
  forgetMemo(key: string, only?: Promise<unknown>): void {
    if (only && this.memos.get(key) !== only) return;
    this.memos.delete(key);
  }

  /** Releases per-scene objects now (they are also released when the scene is disposed). */
  releaseScene(scene: Scene): void {
    const c = this.scenes.get(scene);
    if (!c) return;
    for (const t of c.textures.values()) (t as BaseTexture).dispose();
    c.textures.clear();
    c.models.clear();
    this.scenes.delete(scene);
  }

  /** Drops the shared byte cache (not needed per race). */
  dispose(): void {
    this.buffers.clear();
    this.memos.clear();
    this.memoGroups.clear();
    this.missing.clear();
  }
}
