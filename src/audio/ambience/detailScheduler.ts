// Pure scheduler for the sparse random "details" of an ambience bed (birds, a hawk, a horn...): a seeded Poisson-like
// process per detail with a minimum gap, so nothing repeats on a visible rhythm and nothing fires twice in a row.
import { rng } from "../dsp";
import type { DetailSpec } from "./themes";

export interface DetailEvent {
  spec: DetailSpec;
  /** Azimuth (radians) around the listener, distance and height of the sound. */
  azimuth: number;
  distance: number;
  height: number;
}

export class DetailScheduler {
  private readonly r: () => number;
  private readonly next: number[];
  private t = 0;
  private lastAny = -1e9;

  constructor(
    private readonly specs: readonly DetailSpec[],
    seed: number,
    /** Minimum seconds between any two details (they would otherwise stack up). */
    private readonly globalGap = 1.5,
  ) {
    this.r = rng(seed);
    this.next = specs.map((s) => this.draw(s, 0));
  }

  private draw(s: DetailSpec, from: number): number {
    // exponential interval with the mean, floored by the spec's minimum gap
    const u = Math.max(1e-6, this.r());
    return from + Math.max(s.minGap, -Math.log(u) * s.meanInterval);
  }

  /** Advances `dt` seconds and returns the details that fire (usually none). */
  step(dt: number): DetailEvent[] {
    this.t += dt;
    const out: DetailEvent[] = [];
    for (let i = 0; i < this.specs.length; i++) {
      if (this.t < this.next[i]!) continue;
      const s = this.specs[i]!;
      if (this.t - this.lastAny < this.globalGap) {
        this.next[i] = this.t + this.globalGap + this.r();
        continue;
      }
      this.lastAny = this.t;
      this.next[i] = this.draw(s, this.t);
      out.push({
        spec: s,
        azimuth: this.r() * Math.PI * 2,
        distance: s.dist[0] + this.r() * (s.dist[1] - s.dist[0]),
        height: s.height[0] + this.r() * (s.height[1] - s.height[0]),
      });
    }
    return out;
  }
}
