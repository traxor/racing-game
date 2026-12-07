// AudioWorkletProcessor wrapping EngineModel (runs on the audio thread). Loaded by EngineVoice through
// `import url from "./engineWorklet.ts?worker&url"`, which Vite bundles with its imports (EngineModel, dsp) into one file.
// Continuous parameters are k-rate AudioParams; the rest (profile, ignition cut, limiter, damage, running, one-shot
// events) arrive as port messages. Output: 1 channel (spatial voices) or 2 (the player's own car, banks panned).
import { EngineModel } from "./EngineModel";
import type { EngineProfile } from "./profiles";
import { ENGINE_WORKLET_NAME } from "./workletProtocol";
import type { EngineWorkletMessage } from "./workletProtocol";

// The AudioWorklet global scope is not in lib.dom: the few names used here.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(name: string, ctor: new (options: never) => AudioWorkletProcessor): void;
declare const sampleRate: number;

interface Options {
  processorOptions: { profile: EngineProfile; seed: number };
}

class EngineProcessor extends AudioWorkletProcessor {
  private model: EngineModel;
  private alive = true;

  static get parameterDescriptors(): unknown[] {
    return [
      { name: "rpm", defaultValue: 900, minValue: 0, maxValue: 20000, automationRate: "k-rate" },
      { name: "load", defaultValue: 0.3, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      { name: "throttle", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      { name: "timeScale", defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: "k-rate" },
    ];
  }

  constructor(options: Options) {
    super();
    const o = options.processorOptions;
    this.model = new EngineModel(o.profile, sampleRate, o.seed);
    this.port.onmessage = (e: MessageEvent<EngineWorkletMessage>): void => {
      const m = e.data;
      if (m.t === "profile") this.model = new EngineModel(m.profile, sampleRate, m.seed);
      else if (m.t === "state") this.model.setParams(m);
      else if (m.t === "event") this.model.trigger(m.kind, m.intensity);
      else if (m.t === "dispose") this.alive = false;
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][], p: Record<string, Float32Array>): boolean {
    const out = outputs[0]!;
    const l = out[0]!;
    const n = l.length;
    this.model.setParams({
      rpm: p.rpm![0]!,
      load: p.load![0]!,
      throttle: p.throttle![0]!,
      timeScale: p.timeScale![0]!,
    });
    const r = out[1];
    if (r) this.model.renderStereo(l, r, 0, n);
    else this.model.render(l, 0, n);
    return this.alive;
  }
}

registerProcessor(ENGINE_WORKLET_NAME, EngineProcessor as never);
