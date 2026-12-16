// Route choice of one bot on a map with route branches (v31 WP4b). The bot drives the "route view" of a piece
// (track/routeViews.ts): the main road, or the main road with one branch spliced in. Per pass at a fork it picks the
// route whose predicted lap is shorter, plus a seeded personal preference (TUNING.ai.route.prefJitterS) and a bonus for a
// route that has a repair kit when it is hurt; a closed branch (course phase) is never chosen, and a bot already on a
// branch stays on it until the merge. Pure and deterministic: its own seeded draws, no wall clock.
import { TUNING } from "../config/tuning";
import { mulberry32 } from "../core/rng";
import type { TrackLayout } from "../track/TrackLayout";
import { hasBranches, routeView } from "../track/routeViews";
import type { CarSpec } from "../vehicle/CarClass";
import { racingLine } from "./RacingLine";
import { predictedLapTime, primeProfileGrid, speedProfile } from "./SpeedProfile";

export class RouteChooser {
  /** The route piece being driven (0 = main). */
  piece = 0;
  private readonly decided: boolean[] = [];
  private readonly pref: number[] = [];
  private times: number[] | null = null;
  private timesFor: TrackLayout | null = null;

  constructor(
    seed: number,
    private readonly spec: CarSpec,
  ) {
    const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
    for (let i = 0; i < 4; i++) this.pref.push((rng() * 2 - 1) * TUNING.ai.route.prefJitterS);
  }

  reset(): void {
    this.piece = 0;
    this.decided.length = 0;
  }

  /** Predicted lap time of every route view at the cornering budget `aLat` (cached per track). */
  private lapTimes(track: TrackLayout, aLat: number): number[] {
    if (this.times && this.timesFor === track) return this.times;
    const out: number[] = [];
    for (let p = 0; p <= track.branches!.length; p++) {
      const line = racingLine(routeView(track, p));
      out.push(predictedLapTime(line, speedProfile(line, this.spec, aLat)));
    }
    this.times = out;
    this.timesFor = track;
    return out;
  }

  /**
   * Load-time priming (ai/prime.ts): the speed profiles `lapTimes` reads (every route view, this bot's class, the grid points round
   * `aLat` at fear 0) and the lap times themselves, which the first fork window would otherwise compute in three race ticks. Cache
   * filling only: the values are what that window computes, so a primed run is bit-identical to an unprimed one.
   */
  *prime(track: TrackLayout, aLat: number): Generator<undefined> {
    if (!hasBranches(track)) return;
    for (let p = 0; p <= track.branches!.length; p++) yield* primeProfileGrid(racingLine(routeView(track, p)), this.spec, aLat, aLat, 0);
    this.lapTimes(track, aLat);
  }

  /**
   * Updates `piece`, the route to drive this tick (the caller takes `routeView(track, piece)`). `lap` is the car's mapped lap distance and `physical` the piece it stands on;
   * `closed` the pieces a course phase has closed; `hurt` a damaged car (wants a repair kit route).
   */
  view(
    track: TrackLayout,
    lap: number,
    physical: number,
    aLat: number,
    closed: ReadonlySet<number> | undefined,
    hurt: boolean,
    closedAt?: (piece: number, aheadS: number, from: number, to: number) => boolean,
    speed = 0,
  ): void {
    if (!hasBranches(track)) return;
    const R = TUNING.ai.route;
    const branches = track.branches!;
    for (let k = 0; k < branches.length; k++) {
      const b = branches[k]!;
      const inWindow = lap >= b.from - R.decideM && lap < b.from;
      if (inWindow) {
        const wasDecided = this.decided[k] === true;
        if (!this.decided[k]) {
          this.decided[k] = true;
          const t = this.lapTimes(track, aLat);
          const main = t[0]!;
          let cost = t[b.piece]! - main + (this.pref[k] ?? 0);
          if (hurt && track.repairKitSpots.some((k) => b.waypoints.some((w) => Math.hypot(w.x - k.x, w.z - k.z) < 20))) cost -= R.hurtS;
          this.piece = cost < 0 && !closed?.has(b.piece) ? b.piece : 0;
        } else if (this.piece === b.piece && closed?.has(b.piece)) this.piece = 0;
        // a crane's container blocks a lane: the route that is open when the bot gets there wins (the map keeps one lane open). Asked again
        // every tick up to `lateM` before the fork (the lane change is still drivable then: the speed profile of the other route brakes for
        // its entry), with the speed the bot has now, so a queue that slows it moves it to the lane that is open by then. v32 WP4: the
        // closure also overrides the first decision of a bot put down inside the old commit window, and the window runs to `lateM`.
        if (closedAt && (b.from - lap > R.lateM || !wasDecided)) {
          const aheadS = Math.max(0, b.from + R.entryAheadM - lap) / Math.max(speed, R.arriveSpeedMs);
          // 2 = the container is in the lane when the bot arrives, 1 = it comes into it a little later (a slower arrival), 0 = open
          const rank = (p: number): number =>
            closedAt(p, aheadS, b.from, b.to) ? 2 : closedAt(p, aheadS + R.arriveSlackS, b.from, b.to) || closedAt(p, aheadS + 2 * R.arriveSlackS, b.from, b.to) ? 1 : 0;
          const other = this.piece === 0 ? b.piece : 0;
          if (rank(other) < rank(this.piece)) this.piece = other;
        }
      } else if (lap < b.from - R.decideM || lap >= b.to) {
        this.decided[k] = false;
      }
    }
    // between the fork and the merge: the road the car stands on decides (near the mouths both roads lie side by side, so
    // there the choice made stands); on the other branch's range, or past a merge, it is the main road
    const onAny = branches.find((b) => lap >= b.from && lap < b.to);
    if (onAny) {
      const J = 2 * R.mouthM;
      if (lap > onAny.from + J && lap < onAny.to - J) this.piece = physical === onAny.piece ? onAny.piece : 0;
      else if (this.piece !== onAny.piece && this.piece !== 0) this.piece = 0;
    } else if (!branches.some((b) => lap >= b.from - R.decideM && lap < b.from)) this.piece = 0;
  }
}
