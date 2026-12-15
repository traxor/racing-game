// Sector times on grand maps (plan v31 WP7): the lap is cut into equal-length sectors; crossing a sector line shows the sector
// time and its delta against the best time of that sector (this race, then the stored best). Pure: the Hud feeds it the
// lap progress each frame and draws `view()`.
import { TUNING } from "../../config/tuning";

export interface SectorView {
  /** Sector just completed (1-based), 0 when none has been shown yet. */
  sector: number;
  /** Its time (s). */
  time: number;
  /** Time minus the best of that sector (s); null when there was no best yet. */
  delta: number | null;
  /** True while the readout is on screen. */
  visible: boolean;
}

export class SectorTimer {
  private readonly bests: number[];
  private lastIndex = 0;
  private lastTime = 0;
  private shownAt = -Infinity;
  private shown: SectorView = { sector: 0, time: 0, delta: null, visible: false };
  private lap = 0;

  constructor(
    readonly count: number,
    storedBests?: readonly number[],
    /** Lap fractions where sectors 2..count start (ascending; a map's regions). Omitted: equal sectors. */
    private readonly bounds?: readonly number[],
  ) {
    this.bests = Array.from({ length: count }, (_, i) => storedBests?.[i] ?? Infinity);
  }

  /** The sector a lap fraction (0..1) lies in, 0-based. */
  sectorOf(fraction: number): number {
    if (this.bounds) {
      let k = 0;
      while (k < this.bounds.length && fraction >= this.bounds[k]!) k++;
      return Math.min(this.count - 1, k);
    }
    return Math.min(this.count - 1, Math.max(0, Math.floor(fraction * this.count)));
  }

  /** Feed the current lap number, lap fraction and race time (s). Returns true when a sector line was crossed. */
  update(lap: number, fraction: number, raceTime: number): boolean {
    if (lap !== this.lap) {
      // a new lap: the last sector of the old lap closes at the line
      const closing = this.lap > 0 && this.lastIndex === this.count - 1;
      this.lap = lap;
      if (closing) this.close(this.count - 1, raceTime);
      this.lastIndex = 0;
      this.lastTime = raceTime;
      return closing;
    }
    const idx = this.sectorOf(fraction);
    if (idx === this.lastIndex + 1) {
      this.close(this.lastIndex, raceTime);
      this.lastIndex = idx;
      return true;
    }
    return false;
  }

  private close(index: number, raceTime: number): void {
    const time = raceTime - this.lastTime;
    this.lastTime = raceTime;
    const best = this.bests[index]!;
    this.shown = { sector: index + 1, time, delta: Number.isFinite(best) ? time - best : null, visible: true };
    this.shownAt = raceTime;
    if (time < best) this.bests[index] = time;
  }

  /** The readout for `raceTime`: hidden `sectorShowS` seconds after the line. */
  view(raceTime: number): SectorView {
    const visible = this.shown.sector > 0 && raceTime - this.shownAt <= TUNING.longMap.hud.sectorShowS;
    return visible === this.shown.visible ? this.shown : { ...this.shown, visible };
  }

  bestOf(index: number): number {
    return this.bests[index]!;
  }
}

/** "S3 46.12 -0.40" style text. */
export function sectorText(v: SectorView): string {
  if (v.sector === 0) return "";
  const t = v.time.toFixed(2);
  if (v.delta === null) return `S${v.sector}  ${t}`;
  return `S${v.sector}  ${t}  ${v.delta <= 0 ? "-" : "+"}${Math.abs(v.delta).toFixed(2)}`;
}
