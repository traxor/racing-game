// SandboxController: the debug sandbox of one race (App.sandbox). Owns the scenario being built and played (ScenarioDef),
// its ScenarioTarget + ScenarioRunner, playback (offline: play/pause/speed/restart), the recorder (panel actions become
// timed steps), the selected car with its camera modes, and Save/Load. The sandbox panel (src/ui/sandbox) is its DOM view;
// this class has no DOM beyond the canvas pointer events used for picking and the free camera.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { TUNING } from "../config/tuning";
import { RacingLineOverlay } from "../ui/sandbox/RacingLineOverlay";
import type { CarCamera } from "../vehicle/CarCamera";
import type { Car } from "../vehicle/Car";
import type { RaceSession } from "../race/RaceSession";
import type { BrowserOnlineTarget } from "../sandbox/BrowserOnlineTarget";
import type { OfflineTarget } from "../sandbox/OfflineTarget";
import { ScenarioRunner } from "../sandbox/ScenarioRunner";
import { isScenarioName, validateScenario } from "../sandbox/scenario";
import type {
  ScenarioCheck,
  ScenarioDef,
  ScenarioProbe,
  ScenarioStep,
  ScenarioTarget,
  StepAction,
} from "../sandbox/scenario";
import type { App } from "./App";
import type { SandboxSetup } from "./AppState";
import { devLog } from "./devLog";

/** Scenarios saved from this page (the library module does not hot-update while a sandbox is open): file -> scenario. */
export const savedThisSession = new Map<string, ScenarioDef>();

export type CameraMode = "chase" | "follow" | "free";

export interface SandboxControllerOptions {
  app: App;
  session: RaceSession;
  setup: SandboxSetup;
  canvas: HTMLCanvasElement;
  /** Offline scenarios: the target wrapping the session's DebugApi. */
  offlineTarget?: OfflineTarget;
  /** Online scenarios: the target connected to the `--debug` server (App creates it before the race starts). */
  online?: BrowserOnlineTarget;
}

export interface CarInfo {
  index: number;
  name: string;
  kind: "racer" | "dummy";
}

/** The default scenario of a fresh sandbox. */
export function newScenario(mode: "offline" | "online", map: string): ScenarioDef {
  return {
    format: 1,
    name: "sandbox",
    mode,
    map,
    // online: the server ends the race once every racer finished, so give a sandbox session room (the server's max)
    laps: mode === "online" ? 5 : 1,
    countdown: false,
    dummies: mode === "offline",
    racers:
      mode === "offline"
        ? [{ name: "You", driver: "viewer" }]
        : [
            { name: "You", driver: "viewer" },
            { name: "Bot 2", driver: "autopilot", speedKmh: 120 },
          ],
    duration: 120,
    steps: [],
    checks: [],
  };
}

/**
 * Online sandboxes: the browser is always racer 0 (the first client in the lobby; the server grids racers in join
 * order, so scenario indices only match when the viewer comes first). A scenario without a viewer gets one: racer 0.
 */
export function normalizeScenario(def: ScenarioDef): ScenarioDef {
  if (def.mode !== "online") return def;
  const v = def.racers.findIndex((r) => r.driver === "viewer");
  if (v > 0) throw new Error("An online sandbox needs the viewer as its first racer (the browser always joins first).");
  if (v < 0) return { ...def, racers: def.racers.map((r, i) => (i === 0 ? { ...r, driver: "viewer" as const } : r)) };
  return def;
}

/** The part of a scenario that needs a new session when it changes. */
function sessionKey(def: ScenarioDef): string {
  return JSON.stringify([
    def.mode,
    def.map,
    def.laps ?? 1,
    def.dummies ?? false,
    def.countdown ?? false,
    def.seed ?? null,
    def.gridSeed ?? null,
    def.racers,
  ]);
}

export function describeStep(s: ScenarioStep): string {
  const t = `${s.at.toFixed(2)}s`;
  switch (s.do) {
    case "teleport": {
      const to =
        "checkpoint" in s.to
          ? `gate ${s.to.checkpoint}${s.to.offset ? ` +${s.to.offset}m` : ""}`
          : `(${s.to.x.toFixed(0)}, ${s.to.z.toFixed(0)})`;
      return `${t}  car ${s.car} teleport ${to}`;
    }
    case "health":
      return `${t}  car ${s.car} ${s.hp <= 0 ? "wreck" : `hp ${s.hp}`}`;
    case "damage":
      return `${t}  car ${s.car} damage ${s.part} ${s.value}%`;
    case "impact":
      return `${t}  car ${s.car} impact ${s.angle}\u00b0 ${s.hp} hp`;
    case "item":
      return `${t}  car ${s.car} item ${s.item ?? "none"}`;
    case "useItem":
      return `${t}  car ${s.car} ${s.button === "secondary" ? "use secondary" : s.button === "front" ? "use front" : "use item"}`;
    case "input":
      return `${t}  car ${s.car} hold ${JSON.stringify(s.input)} ${s.seconds}s`;
    case "autopilot":
      return `${t}  car ${s.car} autopilot ${s.on ? `on${s.speedKmh ? ` ${s.speedKmh} km/h` : ""}` : "off"}`;
    case "link":
      return `${t}  racer ${s.racer} link ${s.link.lagMs}+${s.link.jitterMs} ms${s.link.stallProb ? ` stall ${s.link.stallProb}` : ""}`;
    case "silence":
    case "stall":
      return `${t}  racer ${s.racer} ${s.do} ${s.seconds}s`;
    case "disconnect":
      return `${t}  racer ${s.racer} disconnect`;
    case "mark":
      return `${t}  mark "${s.label}"`;
  }
}

const NEUTRAL_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ShiftLeft", "ShiftRight"]);

export class SandboxController {
  readonly def: ScenarioDef;
  readonly serverUrl: string;
  readonly mode: "offline" | "online";
  readonly session: RaceSession;
  runner!: ScenarioRunner;
  recording = false;
  playing = true;
  speed = 1;
  selected = 0;
  camera: CameraMode = "chase";
  /** Teleport pick armed for this car (the next canvas click/drag places it). */
  picking: number | null = null;
  /** Last messages (online debug errors, save results, ...), newest last. */
  readonly log: string[] = [];

  private readonly app: App;
  private readonly canvas: HTMLCanvasElement;
  private readonly offline: OfflineTarget | null;
  private readonly online: BrowserOnlineTarget | null = null;
  private target!: ScenarioTarget;
  private builtKey: string;
  private readonly listeners = new Set<() => void>();
  private readonly releases = new Map<number, number>();
  private acc = 0;
  private disposed = false;

  // camera / selection
  /** The session's chase camera (RaceSession.chaseCamera). The post-processing chain (SSAO, bloom, ...) is bound to its
   *  camera, so another Babylon camera would render without it, or not at all: follow and free mode drive this one. */
  private readonly chase: CarCamera | null;
  private readonly keys = new Set<string>();
  private freeSpeed = 20;
  private dragging = false;
  private marker: Mesh | null = null;
  private lineOverlay: RacingLineOverlay | null = null;
  private pickStart: { x: number; z: number; px: number; py: number } | null = null;
  private viewerHeld = false;

  constructor(o: SandboxControllerOptions) {
    this.app = o.app;
    this.session = o.session;
    this.canvas = o.canvas;
    this.def = o.setup.def;
    this.serverUrl = o.setup.serverUrl;
    this.mode = this.def.mode;
    this.online = o.online ?? null;
    this.offline = o.offlineTarget ?? null;
    this.builtKey = sessionKey(this.def);
    this.chase = o.session.chaseCamera;
    this.selected = Math.max(
      0,
      this.def.racers.findIndex((r) => r.driver === "viewer"),
    );
    this.online?.setLogger((m) => this.say(m));
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    o.canvas.addEventListener("pointerdown", this.onPointerDown, true);
    window.addEventListener("pointerup", this.onPointerUp, true);
    window.addEventListener("pointermove", this.onPointerMove);
    const scene = this.session.scene;
    const marker = MeshBuilder.CreateCylinder(
      "sandboxMarker",
      { diameterTop: 1, diameterBottom: 0, height: 1.3, tessellation: 4 },
      scene,
    );
    const mat = new StandardMaterial("sandboxMarkerMat", scene);
    mat.disableLighting = true;
    mat.emissiveColor = new Color3(1, 0.55, 0.1);
    marker.material = mat;
    marker.isPickable = false;
    marker.setEnabled(false);
    this.marker = marker;
  }

  /** Builds the target and runner and runs the first update. Offline: after the session exists. */
  start(): void {
    if (this.online) {
      this.target = this.online;
      this.runner = new ScenarioRunner(this.def, this.target);
      return;
    }
    if (!this.offline) throw new Error("offline sandbox without a target");
    this.target = this.offline;
    this.resetOffline();
  }

  private resetOffline(): void {
    this.session.debug.setRealtime(false); // the controller ticks the sim itself (advance) to feed inputs per tick
    this.offline!.start();
    this.runner = new ScenarioRunner(this.def, this.target);
    this.releases.clear();
    this.acc = 0;
    this.playing = true;
    this.runner.update();
  }

  get ready(): boolean {
    return !!this.runner;
  }
  get probe(): ScenarioProbe | null {
    return this.runner?.probe ?? null;
  }
  now(): number {
    return this.runner ? this.target.now() : 0;
  }
  get isOnline(): boolean {
    return this.mode === "online";
  }
  get netTarget(): BrowserOnlineTarget | null {
    return this.online;
  }
  /** Session-defining fields were edited since the session was built: Restart builds a new session. */
  get needsNewSession(): boolean {
    return sessionKey(this.def) !== this.builtKey;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  /** Structure changed (steps, checks, selection, mode...): the panel rebuilds. */
  emit(): void {
    for (const cb of [...this.listeners]) cb();
  }
  /** Online: the server ended the race (every racer finished). The run stops here; Restart starts a new race. */
  serverRaceOver(): void {
    if (this.disposed) return;
    this.runner?.stop();
    this.say("The server ended the race (every racer finished). Press Restart for a new run.");
  }

  say(msg: string): void {
    devLog("[sandbox]", msg);
    this.log.push(msg);
    if (this.log.length > 50) this.log.shift();
    this.emit();
  }

  cars(): CarInfo[] {
    const nRacers = this.session.racers.length;
    return this.session.cars.map((c, i) => ({
      index: i,
      name: i < nRacers ? (this.def.racers[i]?.name ?? c.name) : c.name,
      kind: i < nRacers ? "racer" : "dummy",
    }));
  }

  // ------------------------------------------------------------------ per frame

  /** Before the session renders: offline, runs the due sim ticks (inputs re-pushed per tick) and updates cameras. */
  beforeFrame(dt: number, active: boolean): void {
    if (this.disposed || !this.runner) return;
    if (this.offline) {
      if (active && this.playing) {
        this.acc += Math.min(dt, 0.1) * this.speed;
        const step = TUNING.sim.fixedDt;
        let n = Math.floor(this.acc / step);
        this.acc -= n * step;
        if (n > 8) n = 8;
        for (let i = 0; i < n; i++) {
          this.offline.beforeTick();
          this.session.debug.advance(step);
          this.tickReleases();
          this.runner.update();
        }
      }
    }
    this.updateCameras(dt);
    this.updateMarker();
    this.lineOverlay?.update();
  }

  /** After the session rendered: online, takes the frame's network state (steps and checks run on replicated time). */
  afterFrame(): void {
    if (this.disposed || !this.runner || !this.online) return;
    this.online.frame();
    this.tickReleases();
    this.runner.update();
  }

  private tickReleases(): void {
    const now = this.target.now();
    for (const [car, until] of [...this.releases]) {
      if (now >= until) {
        this.releases.delete(car);
        this.target.apply({ do: "release", car });
      }
    }
  }

  /** Debug overlay: the AI racing line plus each ai racer's target point (browser only). */
  get racingLineShown(): boolean {
    return this.lineOverlay !== null;
  }
  setRacingLine(on: boolean): void {
    if (on === this.racingLineShown) return;
    if (on) this.lineOverlay = new RacingLineOverlay(this.session);
    else {
      this.lineOverlay?.dispose();
      this.lineOverlay = null;
    }
    this.emit();
  }

  // ------------------------------------------------------------------ playback

  setPlaying(on: boolean): void {
    if (this.offline) this.playing = on;
    this.emit();
  }
  setSpeed(x: number): void {
    this.speed = x;
    this.emit();
  }

  /** Restarts the run: the same session (offline, fast) or a fresh one when the session settings changed / online. */
  async restart(): Promise<void> {
    if (this.offline && !this.needsNewSession) {
      this.resetOffline();
      this.emit();
      return;
    }
    await this.reload(this.def);
  }

  /** Starts another scenario (a copy) in a fresh session. */
  async load(def: ScenarioDef): Promise<void> {
    await this.reload(structuredClone(def));
  }

  /** The panel's buttons don't wait: a failed load (the App is back on the menu, with its message) ends here. */
  private async reload(def: ScenarioDef): Promise<void> {
    try {
      await this.app.startRace({
        mapId: def.map,
        laps: def.laps ?? 1,
        mode: "sandbox",
        sandbox: { def, serverUrl: this.serverUrl },
      });
    } catch (e) {
      console.error("[sandbox] could not load the scenario", e);
    }
  }

  // ------------------------------------------------------------------ actions and recording

  /** Applies an action now and, while recording, stores it as a step at the current race time. */
  act(action: StepAction): void {
    if (!this.runner) return;
    const now = this.target.now();
    try {
      this.target.apply(action);
    } catch (e) {
      this.say(e instanceof Error ? e.message : String(e));
      return;
    }
    if (action.do === "input") this.releases.set(action.car, now + action.seconds);
    if (this.recording) this.record(action, now);
    this.emit();
  }

  private record(action: StepAction, now: number): void {
    const at = Math.max(0, Math.round(now * 100) / 100);
    const step = { at, ...action } as ScenarioStep;
    const steps = this.def.steps;
    let idx = steps.findIndex((s) => s.at > at);
    if (idx < 0) idx = steps.length;
    steps.splice(idx, 0, step);
    if (idx <= this.runner.nextStep) this.runner.nextStep++; // already applied: the runner must not run it again
    this.runner.applied.push({ step, time: now });
  }

  removeStep(i: number): void {
    const step = this.def.steps[i];
    if (!step) return;
    this.def.steps.splice(i, 1);
    if (i < this.runner.nextStep) this.runner.nextStep--;
    const k = this.runner.applied.findIndex((a) => a.step === step);
    if (k >= 0) this.runner.applied.splice(k, 1);
    this.emit();
  }

  /** Steps the runner has applied (for highlighting). */
  appliedSteps(): Set<ScenarioStep> {
    return new Set(this.runner?.applied.map((a) => a.step));
  }

  addCheck(check: ScenarioCheck): void {
    // The runner shares this.def and updates def.checks itself.
    if (this.runner) this.runner.addCheck(check);
    else this.def.checks.push(check);
    this.emit();
  }

  removeCheck(i: number): void {
    if (this.runner) this.runner.removeCheck(i);
    else this.def.checks.splice(i, 1);
    this.emit();
  }

  // ------------------------------------------------------------------ selection / cameras

  select(car: number): void {
    this.selected = car;
    if (this.camera === "follow") this.setCamera("follow");
    this.emit();
  }

  /** What "chase" mode follows: the session's view car (the camera subject; RaceSession.setViewCar can move it). Follow
   *  mode points the camera at another car without changing it. */
  private get chaseTarget(): Car | undefined {
    return this.session.viewCar ?? undefined;
  }

  private carAt(i: number) {
    return this.session.cars[i];
  }

  private updateMarker(): void {
    const car = this.carAt(this.selected);
    if (!this.marker || !car) return;
    this.marker.setEnabled(this.camera !== "follow" && !(this.camera === "chase" && car === this.session.viewCar));
    this.marker.position.set(car.position.x, car.position.y + 2.7, car.position.z);
    this.marker.rotation.y += 0.04;
  }

  setCamera(mode: CameraMode): void {
    const chase = this.chase;
    if (!chase || !this.chaseTarget) return;
    const car = this.carAt(this.selected);
    chase.frozen = false;
    if (mode !== "free") this.releaseViewer();
    if (mode === "follow" && car) {
      chase.target = car;
      this.camera = car === this.chaseTarget ? "chase" : "follow";
    } else if (mode === "free") {
      chase.target = this.chaseTarget;
      chase.frozen = true; // the free-fly controls move the camera
      this.camera = "free";
      this.holdViewer();
    } else {
      chase.target = this.chaseTarget;
      this.camera = "chase";
    }
    this.chase.snap();
    if (mode === "free") {
      const cam = this.chase.camera;
      cam.position.y += 8;
      if (car) cam.setTarget(car.position);
    }
    this.emit();
  }

  /** Free camera: WASD drives the camera, so the viewer car must not react to the same keys. */
  private holdViewer(): void {
    if (this.viewerHeld || this.mode !== "offline") return;
    if (this.session.debug.snapshot().racers[0]?.control !== "local") return;
    this.session.debug.setInput({});
    this.viewerHeld = true;
  }
  private releaseViewer(): void {
    if (!this.viewerHeld) return;
    this.session.debug.setInput(null);
    this.viewerHeld = false;
  }

  private updateCameras(dt: number): void {
    const cam = this.chase?.camera;
    if (!cam || this.camera !== "free") return;
    const fast = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 4 : 1;
    const v = this.freeSpeed * fast * Math.min(dt, 0.1);
    const fwd = cam.getDirection(Vector3.Forward());
    const right = cam.getDirection(Vector3.Right());
    const move = new Vector3();
    if (this.keys.has("KeyW")) move.addInPlace(fwd);
    if (this.keys.has("KeyS")) move.subtractInPlace(fwd);
    if (this.keys.has("KeyD")) move.addInPlace(right);
    if (this.keys.has("KeyA")) move.subtractInPlace(right);
    if (this.keys.has("KeyE")) move.y += 1;
    if (this.keys.has("KeyQ")) move.y -= 1;
    cam.position.addInPlace(move.scale(v));
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.camera !== "free" || isTyping(e.target)) return;
    if (NEUTRAL_KEYS.has(e.code)) this.keys.add(e.code);
  };
  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };
  private readonly onBlur = (): void => {
    this.keys.clear();
    this.dragging = false;
  };

  // ------------------------------------------------------------------ pointer: teleport pick, free-camera look

  armTeleport(car: number): void {
    this.picking = car;
    this.pickStart = null;
    this.canvas.style.cursor = "crosshair";
    this.emit();
  }
  cancelPick(): void {
    this.picking = null;
    this.pickStart = null;
    this.canvas.style.cursor = "";
    this.emit();
  }

  /** The ground point under a screen position: the camera ray marched against the track's height function (the
   *  terrain and road meshes are not pickable and the visual terrain is not the physics surface). */
  private groundAt(clientX: number, clientY: number): { x: number; z: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const scene = this.session.scene;
    const cam = scene.activeCamera;
    if (!cam) return null;
    const ray = scene.createPickingRay(clientX - rect.left, clientY - rect.top, null, cam);
    const track = this.session.track;
    const below = (t: number): boolean => {
      const x = ray.origin.x + ray.direction.x * t;
      const y = ray.origin.y + ray.direction.y * t;
      const z = ray.origin.z + ray.direction.z * t;
      return y <= track.heightAt(x, z, y);
    };
    let prev = 0;
    for (let t = 2; t <= 3000; t += t < 200 ? 2 : 10) {
      if (below(t)) {
        let lo = prev;
        let hi = t;
        for (let i = 0; i < 24; i++) {
          const mid = (lo + hi) / 2;
          if (below(mid)) hi = mid;
          else lo = mid;
        }
        return { x: ray.origin.x + ray.direction.x * hi, z: ray.origin.z + ray.direction.z * hi };
      }
      prev = t;
    }
    return null;
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.picking !== null && e.button === 0) {
      const g = this.groundAt(e.clientX, e.clientY);
      if (g) this.pickStart = { ...g, px: e.clientX, py: e.clientY };
      e.stopPropagation();
      return;
    }
    if (this.picking !== null && e.button === 2) {
      this.cancelPick();
      return;
    }
    if (this.camera === "free") this.dragging = true;
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    this.dragging = false;
    const car = this.picking;
    const start = this.pickStart;
    if (car === null || !start || e.button !== 0) return;
    this.pickStart = null;
    let heading = this.carAt(car)?.heading ?? 0;
    if (Math.hypot(e.clientX - start.px, e.clientY - start.py) > 10) {
      const end = this.groundAt(e.clientX, e.clientY);
      if (end && Math.hypot(end.x - start.x, end.z - start.z) > 0.5)
        heading = Math.atan2(end.x - start.x, end.z - start.z);
    }
    this.picking = null;
    this.canvas.style.cursor = "";
    this.act({ do: "teleport", car, to: { x: round(start.x, 2), z: round(start.z, 2), heading: round(heading, 3) } });
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const cam = this.chase?.camera;
    if (!this.dragging || !cam || this.camera !== "free") return;
    cam.rotation.y += e.movementX * 0.003;
    cam.rotation.x = Math.max(-1.55, Math.min(1.55, cam.rotation.x + e.movementY * 0.003));
  };

  // ------------------------------------------------------------------ save / load

  /** Validates and saves the scenario as scenarios/<mode>/<name>.json (dev server) or downloads it (production). */
  async save(name: string): Promise<string> {
    if (!isScenarioName(name)) throw new Error("Name: lowercase letters, digits and dashes (max 64).");
    this.def.name = name;
    const def = validateScenario(JSON.parse(JSON.stringify(this.def)));
    if (import.meta.env.DEV) {
      const res = await fetch("/__sandbox/scenario", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scenario: def }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; file?: string; error?: string };
      if (!res.ok || !body.ok) throw new Error(body.error ?? `save failed (${res.status})`);
      savedThisSession.set(body.file ?? `scenarios/${def.mode}/${name}.json`, structuredClone(def));
      return `Saved ${body.file ?? name}`;
    }
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(def, null, 2)}\n`], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.json`;
    a.click();
    URL.revokeObjectURL(url);
    return `Downloaded ${name}.json (copy it to scenarios/${def.mode}/)`;
  }

  // ------------------------------------------------------------------ teardown

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseViewer();
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.canvas.removeEventListener("pointerdown", this.onPointerDown, true);
    window.removeEventListener("pointerup", this.onPointerUp, true);
    window.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.style.cursor = "";
    this.lineOverlay?.dispose();
    this.lineOverlay = null;
    // the cameras and the marker belong to the scene, which the session disposes
    this.listeners.clear();
  }
}

function round(x: number, d: number): number {
  const m = 10 ** d;
  return Math.round(x * m) / m;
}

export function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
}
