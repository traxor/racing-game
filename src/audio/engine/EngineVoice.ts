// Browser runtime for one car's engine sound: an AudioWorklet running EngineModel (or a ScriptProcessorNode running the
// same model on the main thread where `audioWorklet` is unavailable, e.g. insecure LAN http), plus the per-car routing:
// gain, and for other cars a PannerNode with distance air absorption and a hand-made Doppler (Web Audio panners have none).
//
// The worklet file is loaded with Vite's `?worker&url`: in the production build Vite bundles it (with EngineModel and
// dsp) into one self-contained file under assets/ and returns its URL; in the dev server it returns the URL of the
// module served by Vite, whose static imports the AudioWorklet module loader resolves itself.
import workletUrl from "./engineWorklet.ts?worker&url";
import { ENGINE_WORKLET_NAME } from "./workletProtocol";
import type { EngineWorkletMessage } from "./workletProtocol";
import { EngineModel } from "./EngineModel";
import type { EngineEvent } from "./EngineModel";
import type { EngineProfile } from "./profiles";
import { clamp } from "../dsp";
import { dopplerRatio } from "./doppler";
import type { Vec3 } from "./doppler";

export type { Vec3 };

export interface EngineVoiceUpdate {
  rpm: number;
  load: number;
  throttle: number;
  /** The gearbox is mid-shift; `shiftDir` 1 up / -1 down; `shiftSeq` counts shifts (changes at the start of each). */
  shifting: boolean;
  shiftDir: number;
  shiftSeq: number;
  onLimiter: boolean;
  /** Engine part damage 0..1. */
  damage: number;
  /** False while the car is wrecked. */
  running: boolean;
  /** World position and velocity of the car (spatial voices) and of the listener (for Doppler / absorption). */
  position?: Vec3;
  velocity?: Vec3;
  listenerPos?: Vec3;
  listenerVel?: Vec3;
}

let voiceCounter = 0;
const workletLoads = new WeakMap<BaseAudioContext, Promise<void>>();

/** Loads the worklet module into a context (once per context). Rejects where audioWorklet is missing or the load fails. */
export function loadEngineWorklet(ctx: BaseAudioContext): Promise<void> {
  let p = workletLoads.get(ctx);
  if (!p) {
    p = ctx.audioWorklet ? ctx.audioWorklet.addModule(workletUrl) : Promise.reject(new Error("no audioWorklet"));
    workletLoads.set(ctx, p);
  }
  return p;
}

interface Backend {
  node: AudioNode;
  setParam(name: "rpm" | "load" | "throttle" | "timeScale", value: number): void;
  post(msg: EngineWorkletMessage): void;
  dispose(): void;
}

function workletBackend(ctx: AudioContext, profile: EngineProfile, seed: number, spatial: boolean): Backend {
  const node = new AudioWorkletNode(ctx, ENGINE_WORKLET_NAME, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [spatial ? 1 : 2],
    processorOptions: { profile, seed },
  });
  const params = {
    rpm: node.parameters.get("rpm")!,
    load: node.parameters.get("load")!,
    throttle: node.parameters.get("throttle")!,
    timeScale: node.parameters.get("timeScale")!,
  };
  const last = { rpm: Number.NaN, load: Number.NaN, throttle: Number.NaN, timeScale: Number.NaN };
  return {
    node,
    setParam: (name, value) => {
      // a k-rate target that has not moved meaningfully needs no new automation event
      const old = last[name];
      if (Math.abs(value - old) <= 1e-3 * Math.max(Math.abs(old), 1e-3)) return;
      last[name] = value;
      params[name].setTargetAtTime(value, ctx.currentTime, 0.012);
    },
    post: (msg) => node.port.postMessage(msg),
    dispose: () => {
      node.port.postMessage({ t: "dispose" } satisfies EngineWorkletMessage);
      node.disconnect();
    },
  };
}

function scriptBackend(ctx: AudioContext, profile: EngineProfile, seed: number, spatial: boolean): Backend {
  let model = new EngineModel(profile, ctx.sampleRate, seed);
  const node = ctx.createScriptProcessor(2048, 0, spatial ? 1 : 2);
  const p = { rpm: profile.idleRpm, load: 0.3, throttle: 0, timeScale: 1 };
  node.onaudioprocess = (e): void => {
    const out = e.outputBuffer;
    model.setParams(p);
    const l = out.getChannelData(0);
    if (out.numberOfChannels > 1) model.renderStereo(l, out.getChannelData(1), 0, l.length);
    else model.render(l, 0, l.length);
  };
  return {
    node,
    setParam: (name, value) => {
      p[name] = value;
    },
    post: (msg) => {
      if (msg.t === "profile") model = new EngineModel(msg.profile, ctx.sampleRate, msg.seed);
      else if (msg.t === "state") model.setParams(msg);
      else if (msg.t === "event") model.trigger(msg.kind, msg.intensity);
    },
    dispose: () => {
      node.onaudioprocess = null;
      node.disconnect();
    },
  };
}

export class EngineVoice {
  private readonly pre: GainNode;
  private readonly out: GainNode;
  private readonly panner: PannerNode | null;
  private readonly absorb: BiquadFilterNode | null;
  private backend: Backend | null = null;
  private disposed = false;
  private seed = ++voiceCounter * 7919 + 13;
  private readonly destination: AudioNode;
  private parked = false;
  private lastGain = Number.NaN;
  private lastPos = { x: Number.NaN, y: Number.NaN, z: Number.NaN };
  private lastCut = Number.NaN;

  private lastSeq = Number.NaN;
  private cutUntil = 0;
  private prevCut = false;
  private upshiftCut = false;
  private sent = { cut: false, limiter: false, damage: -1, running: true };

  constructor(
    private readonly ctx: AudioContext,
    destination: AudioNode,
    private profile: EngineProfile,
    private readonly opts: { spatial: boolean },
  ) {
    this.pre = ctx.createGain();
    this.out = ctx.createGain();
    if (opts.spatial) {
      this.absorb = ctx.createBiquadFilter();
      this.absorb.type = "lowpass";
      this.absorb.frequency.value = 16000;
      this.absorb.Q.value = 0.5;
      this.panner = ctx.createPanner();
      this.panner.panningModel = "equalpower";
      this.panner.distanceModel = "inverse";
      this.panner.refDistance = 6;
      this.panner.rolloffFactor = 1.15;
      this.panner.maxDistance = 10000;
      this.pre.connect(this.absorb).connect(this.panner).connect(this.out);
    } else {
      this.absorb = null;
      this.panner = null;
      this.pre.connect(this.out);
    }
    this.destination = destination;
    this.out.connect(destination);
    void this.start();
  }

  private async start(): Promise<void> {
    let b: Backend;
    try {
      await loadEngineWorklet(this.ctx);
      if (this.disposed) return;
      b = workletBackend(this.ctx, this.profile, this.seed, this.opts.spatial);
    } catch (e) {
      if (this.disposed) return;
      console.warn("[audio] engine worklet unavailable, using the main-thread fallback:", e);
      b = scriptBackend(this.ctx, this.profile, this.seed, this.opts.spatial);
    }
    b.node.connect(this.pre);
    this.backend = b;
    this.sent = { cut: false, limiter: false, damage: -1, running: true }; // resend everything to the fresh backend
  }

  /** True once the audio node exists (the first updates before that are dropped; the next one catches up). */
  get ready(): boolean {
    return this.backend !== null;
  }

  setGain(g: number): void {
    const v = Math.max(0, g);
    if (Math.abs(v - this.lastGain) <= 1e-3 * Math.max(Math.abs(this.lastGain), 1e-3)) return;
    this.lastGain = v;
    this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  /**
   * Pool support: takes the voice off the graph (no processing, no output) after its fade-out. The backend and the
   * nodes stay alive, so `reassign` brings it back without creating anything.
   */
  park(): void {
    if (this.parked || this.disposed) return;
    this.parked = true;
    this.out.gain.cancelScheduledValues(this.ctx.currentTime);
    this.out.gain.setValueAtTime(0, this.ctx.currentTime);
    this.lastGain = 0;
    try {
      this.out.disconnect(this.destination);
    } catch {
      /* not connected */
    }
  }

  /** Pool support: a parked (or active) voice becomes the engine of another car class, silent until `setGain`. */
  reassign(profile: EngineProfile): void {
    if (this.disposed) return;
    if (this.parked) {
      this.out.connect(this.destination);
      this.parked = false;
    }
    // `sent` mirrors the model: it is reset only together with a new model. A voice parked while its car was wrecked gets
    // one too, as switching the old model back on would sound its starter for another car.
    if (profile !== this.profile || !this.sent.running) {
      this.profile = profile;
      this.seed = ++voiceCounter * 7919 + 13;
      this.backend?.post({ t: "profile", profile, seed: this.seed }); // not started yet: start() reads this.profile
      this.sent = { cut: false, limiter: false, damage: -1, running: true }; // the fresh model knows none of it
    }
    this.lastSeq = Number.NaN;
    this.cutUntil = 0;
    this.prevCut = false;
    this.upshiftCut = false;
    this.lastPos.x = Number.NaN;
  }

  /** One-shot engine events (the model synthesizes them): afterfire pops, a clunk, a blow-off, the starter. */
  trigger(kind: EngineEvent, intensity = 1): void {
    this.backend?.post({ t: "event", kind, intensity });
  }

  /** Call once per render frame. */
  update(p: EngineVoiceUpdate): void {
    const b = this.backend;
    if (!b || this.disposed) return;
    const now = this.ctx.currentTime;
    const prof = this.profile;

    // gearbox events: an upshift cuts the ignition for the shift (at least 70 ms) and ends in a clunk; a downshift
    // gets a lighter clunk and, off the throttle, a burst of overrun pops.
    if (p.shiftSeq !== this.lastSeq) {
      if (!Number.isNaN(this.lastSeq)) {
        if (p.shiftDir > 0) {
          this.cutUntil = now + 0.07;
          this.upshiftCut = true;
          if (prof.turbo && p.throttle > 0.3) b.post({ t: "event", kind: "blowoff", intensity: 0.5 + 0.5 * p.load });
        } else if (p.shiftDir < 0) {
          b.post({ t: "event", kind: "clunk", intensity: 0.45 });
          if (p.throttle < 0.5 && p.rpm > 2800 && prof.crackle > 0)
            b.post({ t: "event", kind: "crackle", intensity: 0.5 + 0.5 * prof.crackle });
        }
      }
      this.lastSeq = p.shiftSeq;
    }
    const cut = (p.shifting && p.shiftDir > 0) || now < this.cutUntil;
    if (this.prevCut && !cut && this.upshiftCut) {
      b.post({ t: "event", kind: "clunk", intensity: clamp(0.55 + 0.3 * p.load, 0, 1) });
      this.upshiftCut = false;
    }
    this.prevCut = cut;

    const st: { ignitionCut?: boolean; limiter?: boolean; damage?: number; running?: boolean } = {};
    let changed = false;
    if (cut !== this.sent.cut) {
      st.ignitionCut = this.sent.cut = cut;
      changed = true;
    }
    if (p.onLimiter !== this.sent.limiter) {
      st.limiter = this.sent.limiter = p.onLimiter;
      changed = true;
    }
    if (Math.abs(p.damage - this.sent.damage) > 0.01) {
      st.damage = this.sent.damage = p.damage;
      changed = true;
    }
    if (p.running !== this.sent.running) {
      st.running = this.sent.running = p.running;
      changed = true;
    }
    if (changed) b.post({ t: "state", ...st });

    let ts = 1;
    if (this.panner && p.position) {
      const pos = p.position;
      const T = 0.02;
      const lp = this.lastPos;
      if (pos.x !== lp.x || pos.y !== lp.y || pos.z !== lp.z) {
        lp.x = pos.x;
        lp.y = pos.y;
        lp.z = pos.z;
        if (this.panner.positionX) {
          this.panner.positionX.setTargetAtTime(pos.x, now, T);
          this.panner.positionY.setTargetAtTime(pos.y, now, T);
          this.panner.positionZ.setTargetAtTime(pos.z, now, T);
        } else this.panner.setPosition(pos.x, pos.y, pos.z);
      }
      if (p.listenerPos) {
        const dx = pos.x - p.listenerPos.x;
        const dy = pos.y - p.listenerPos.y;
        const dz = pos.z - p.listenerPos.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        // air absorption: highs fade with distance
        const cut = clamp(17000 / (1 + d / 45), 2200, 17000);
        if (Math.abs(cut - this.lastCut) > 1e-3 * cut || Number.isNaN(this.lastCut)) {
          this.lastCut = cut;
          this.absorb!.frequency.setTargetAtTime(cut, now, 0.05);
        }
        if (p.velocity) ts = dopplerRatio(pos, p.velocity, p.listenerPos, p.listenerVel ?? { x: 0, y: 0, z: 0 });
      }
    }
    b.setParam("timeScale", ts);
    b.setParam("rpm", p.rpm);
    b.setParam("load", p.load);
    b.setParam("throttle", p.throttle);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.backend?.dispose();
    this.backend = null;
    this.pre.disconnect();
    this.absorb?.disconnect();
    this.panner?.disconnect();
    this.out.disconnect();
  }
}
