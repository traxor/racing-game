// A small pool of spatial EngineVoices for the cars around the view car (browser only).
//
// Creating an EngineVoice builds an AudioWorkletNode (structured-clone of the profile) and a node chain, which used to
// happen on the main thread whenever a car entered the nearest three. The pool builds the voices up front (RaceAudio.prepare)
// and re-profiles them through the worklet's "profile" message instead: `acquire` hands out a silent voice for a car's class,
// `release` parks it again once its fade-out is over (taken off the graph: no processing). Two voices per slot let a
// swapped car crossfade (the old voice fades out while the new one fades in) with nothing created.
import type { EngineVoice } from "./EngineVoice";
import type { EngineProfile } from "./profiles";

export class EnginePool {
  private readonly free: EngineVoice[] = [];
  private readonly all: EngineVoice[] = [];
  private disposed = false;

  constructor(
    private readonly make: (profile: EngineProfile) => EngineVoice,
    /** Called with +1 / -1 as voices are created / disposed (the live engine-voice counter). */
    private readonly onCount: (delta: number) => void,
  ) {}

  get size(): number {
    return this.all.length;
  }
  get idle(): number {
    return this.free.length;
  }
  /** Voices created after the warm-up (a pool that was too small); should stay 0. */
  grown = 0;

  private create(profile: EngineProfile): EngineVoice {
    const v = this.make(profile);
    v.setGain(0);
    v.park();
    this.all.push(v);
    this.onCount(1);
    return v;
  }

  /** Builds `n` parked voices now. */
  warm(n: number, profile: EngineProfile): void {
    while (!this.disposed && this.all.length < n) this.free.push(this.create(profile));
  }

  /** A silent voice playing `profile`'s engine (created only when every pooled voice is in use). */
  acquire(profile: EngineProfile): EngineVoice {
    let v = this.free.pop();
    if (!v) {
      v = this.create(profile);
      this.grown++;
    }
    v.reassign(profile);
    return v;
  }

  /** Returns a voice whose gain has faded to zero. */
  release(v: EngineVoice): void {
    if (this.disposed) return;
    v.park();
    this.free.push(v);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const v of this.all) {
      v.dispose();
      this.onCount(-1);
    }
    this.all.length = 0;
    this.free.length = 0;
  }
}
