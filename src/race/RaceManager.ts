// RaceManager: checkpoint-gated lap counting, lap times, finish detection and race positions.
//
// Rules (see src/track/Checkpoints.ts for the gates):
//  - Gates must be passed in order; crossing gate `next` (or a twin of it) advances it, in EITHER direction (a car that ran
//    past it can back up through it). Crossing gate 0 when next is 0 completes a lap (only if the last gate was passed
//    since the previous lap: `armed`), also backward when armed; the unarmed start line counts forward only. A backward
//    pass advances at most one gate per tick, and not after the finish.
//  - Crossing a gate further ahead forward marks the car as `missed`; nothing advances until `next` is
//    passed. Re-crossing a gate already passed this lap (respawned on it, spun round, the forward crossing after a
//    backward pass) does nothing.
//  - A backward crossing of any gate other than `next` does nothing. A teleport never counts as a crossing (resync).
//  - Progress = laps + the gate interval the car is in + its position inside that interval, clamped:
//    monotonic for a forward-driving car and immune to nearest() jumps when cutting or off-road.
//  - Positions: finished cars first, in finish order (finish time, then progress for the same tick), then the cars
//    still racing by progress. A car that finished keeps its place even if a later finisher drives past it.
//  - After the finish (cool-down laps) the race record is closed: no lap times, splits, best lap or gate events, and
//    lap() stops at totalLaps. The raw lap counter keeps counting so progress stays monotonic (the bots' traffic view).
import { TUNING } from "../config/tuning";
import { gateCrossing } from "../track/Checkpoints";
import type { Checkpoint, TrackLayout } from "../track/TrackLayout";
import type { Car } from "../vehicle/Car";

/** Below this speed (m/s) the wrong-way timer holds. */
const WRONG_WAY_MIN_SPEED = 3;
/** Dot of the velocity direction with the track direction below which the car is driving the wrong way. */
const WRONG_WAY_DOT = -0.3;
/** Gates farther than this (beyond their half span) from the car are skipped without the segment test. */
const NEAR_MARGIN = 12;

/** Last gate the car passed in order (HUD "CHECKPOINT +split" flash). `serial` increases per event. */
export interface GateEvent {
  serial: number;
  index: number;
  /** Race time at the gate, seconds. */
  time: number;
  /** Time into the lap at the gate. */
  lapTime: number;
  /** lapTime minus the same gate's lap time on the best lap so far, or null (no best lap yet). */
  delta: number | null;
}

interface RaceCarStateInternal {
  next: number;
  /** The last gate of the lap was passed (so crossing gate 0 completes a lap). */
  armed: boolean;
  missed: boolean;
  lap: number;
  /** Cached progress in laps (see progress()). */
  p: number;
  lapTimes: number[];
  lapStart: number;
  finishTime: number | null;
  finishPosition: number;
  wrongTimer: number;
  wrongWay: boolean;
  px: number;
  py: number;
  pz: number;
  /** Lap time at each gate on the current lap (index = gate). */
  splits: number[];
  bestSplits: number[] | null;
  bestLapTime: number;
  event: GateEvent | null;
  serial: number;
}

/** Per-car gate/lap state as plain JSON-safe data (getCarState / setCarState). `bestLapTime` is null for Infinity. */
export interface RaceCarState {
  next: number;
  armed: boolean;
  missed: boolean;
  lap: number;
  p: number;
  lapTimes: number[];
  lapStart: number;
  finishTime: number | null;
  finishPosition: number;
  wrongTimer: number;
  wrongWay: boolean;
  px: number;
  py: number;
  pz: number;
  /** Sparse gate indices become null. */
  splits: (number | null)[];
  bestSplits: (number | null)[] | null;
  bestLapTime: number | null;
  event: GateEvent | null;
  serial: number;
}

const denseSplits = (a: readonly (number | null)[]): number[] => {
  const out: number[] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== null && a[i] !== undefined) out[i] = a[i]!;
  return out;
};
const sparseSplits = (a: readonly number[]): (number | null)[] =>
  Array.from({ length: a.length }, (_, i) => a[i] ?? null);

export class RaceManager {
  private readonly states = new Map<Car, RaceCarStateInternal>();
  private readonly gates: readonly Checkpoint[];
  private elapsed = 0;
  /** Race position per car (index into `cars`), recomputed lazily after any progress change: position() is O(1). */
  private readonly ranks: number[];
  private readonly carIndex = new Map<Car, number>();
  private ranksDirty = true;
  /** Per car: last tick's waypoint index, the hint of the next track.nearest (-1 = none yet). */
  private readonly navHints: number[];
  /** Reused by update / crossGates (nothing is kept past a call). */
  private readonly justFinished: RaceCarStateInternal[] = [];
  private readonly prevPos = { x: 0, y: 0, z: 0 };

  /**
   * `totalLaps`: laps to complete to finish (default: never finishes). `noCourse` (battle arena, v40): no laps, no gates, no
   * wrong way, no finish and no progress: only the clock runs (every position ties; the arena rules rank the racers).
   */
  constructor(
    private readonly track: TrackLayout,
    private readonly cars: readonly Car[],
    private totalLaps = Infinity,
    private readonly noCourse = false,
  ) {
    this.gates = track.checkpoints;
    this.ranks = cars.map(() => 1);
    this.navHints = cars.map(() => -1);
    cars.forEach((c, i) => this.carIndex.set(c, i));
    this.reset();
  }

  getCarState(car: Car): RaceCarState {
    const s = this.states.get(car)!;
    return {
      next: s.next,
      armed: s.armed,
      missed: s.missed,
      lap: s.lap,
      p: s.p,
      lapTimes: s.lapTimes.slice(),
      lapStart: s.lapStart,
      finishTime: s.finishTime,
      finishPosition: s.finishPosition,
      wrongTimer: s.wrongTimer,
      wrongWay: s.wrongWay,
      px: s.px,
      py: s.py,
      pz: s.pz,
      splits: sparseSplits(s.splits),
      bestSplits: s.bestSplits ? sparseSplits(s.bestSplits) : null,
      bestLapTime: s.bestLapTime === Infinity ? null : s.bestLapTime,
      event: s.event ? { ...s.event } : null,
      serial: s.serial,
    };
  }

  /** Restores a getCarState() snapshot; no gate crossing is counted (px/py/pz come from the snapshot). */
  setCarState(car: Car, c: RaceCarState): void {
    const s = this.states.get(car);
    if (!s) return;
    s.next = c.next;
    s.armed = c.armed;
    s.missed = c.missed;
    s.lap = c.lap;
    s.p = c.p;
    this.ranksDirty = true;
    s.lapTimes = c.lapTimes.slice();
    s.lapStart = c.lapStart;
    s.finishTime = c.finishTime;
    s.finishPosition = c.finishPosition;
    s.wrongTimer = c.wrongTimer;
    s.wrongWay = c.wrongWay;
    s.px = c.px;
    s.py = c.py;
    s.pz = c.pz;
    s.splits = denseSplits(c.splits);
    s.bestSplits = c.bestSplits ? denseSplits(c.bestSplits) : null;
    s.bestLapTime = c.bestLapTime === null ? Infinity : c.bestLapTime;
    s.event = c.event ? { ...c.event } : null;
    s.serial = c.serial;
  }

  /** Replica: the per-snapshot live fields of a racer (the full state arrives with setCarState). */
  patchLive(
    car: Car,
    live: { p: number; next: number; lap: number; missed: boolean; wrongWay: boolean; finishTime: number | null },
  ): void {
    const s = this.states.get(car);
    if (!s) return;
    s.p = live.p;
    this.ranksDirty = true;
    s.next = live.next;
    s.lap = live.lap;
    s.missed = live.missed;
    s.wrongWay = live.wrongWay;
    s.finishTime = live.finishTime;
  }

  /** Changes the lap count of the race; call reset() afterwards. */
  setTotalLaps(laps: number): void {
    this.totalLaps = laps;
  }

  get checkpointCount(): number {
    return this.gates.length;
  }

  reset(): void {
    this.states.clear();
    this.elapsed = 0;
    this.ranksDirty = true;
    this.navHints.fill(-1);
    for (const car of this.cars) {
      const s: RaceCarStateInternal = {
        next: 0,
        armed: false,
        missed: false,
        lap: 0,
        p: 0,
        lapTimes: [],
        lapStart: 0,
        finishTime: null,
        finishPosition: 0,
        wrongTimer: 0,
        wrongWay: false,
        px: car.position.x,
        py: car.position.y,
        pz: car.position.z,
        splits: [],
        bestSplits: null,
        bestLapTime: Infinity,
        event: null,
        serial: 0,
      };
      this.states.set(car, s);
      this.syncNext(car, s, false);
    }
  }

  /** After a teleport/reset: next gate = first one ahead of the car, no missed flag, no crossing counted.
   *  With keepRaceState only the previous position is updated. */
  resync(car: Car, keepRaceState = false): void {
    const s = this.states.get(car);
    if (!s) return;
    s.px = car.position.x;
    s.py = car.position.y;
    s.pz = car.position.z;
    if (keepRaceState) return;
    s.missed = false;
    s.wrongTimer = 0;
    s.wrongWay = false;
    this.syncNext(car, s, true);
  }

  /** After putting the car back on the road at its last passed gate: new previous position (no crossing),
   *  the missed flag and the wrong-way timer are cleared, the next gate stays. */
  respawned(car: Car): void {
    this.resync(car, true);
    const s = this.states.get(car);
    if (!s) return;
    s.missed = false;
    s.wrongTimer = 0;
    s.wrongWay = false;
  }

  private syncNext(car: Car, s: RaceCarStateInternal, armWrap: boolean): void {
    if (this.noCourse) return;
    const L = this.track.length;
    const arc = this.track.nearest(car.position).progress * L;
    let next = 0;
    for (let i = 0; i < this.gates.length; i++) {
      if (this.gates[i]!.distance > arc + 1e-6) {
        next = i;
        break;
      }
    }
    s.next = next;
    s.armed = next === 0 && armWrap;
    s.p = this.computeProgress(s, arc);
    this.ranksDirty = true;
  }

  update(dt: number): void {
    this.elapsed += dt;
    if (this.noCourse) return;
    const justFinished = this.justFinished;
    justFinished.length = 0;
    const L = this.track.length;
    const cars = this.cars;
    for (let ci = 0; ci < cars.length; ci++) {
      const car = cars[ci]!;
      const s = this.states.get(car)!;
      const lapBefore = s.lap;
      const hint = this.navHints[ci]!;
      let n = this.track.nearest(car.position, hint < 0 ? undefined : hint);
      if (hint >= 0 && n.distance > 25) n = this.track.nearest(car.position);
      this.navHints[ci] = n.index;
      this.crossGates(car, s);
      s.px = car.position.x;
      s.py = car.position.y;
      s.pz = car.position.z;
      this.updateWrongWay(car, s, n.heading, dt);
      s.p = this.computeProgress(s, n.progress * L);
      if (s.lap > lapBefore && s.finishTime === null && s.lap >= this.totalLaps) {
        s.finishTime = this.elapsed;
        justFinished.push(s);
      }
    }
    this.ranksDirty = true;
    // Positions are taken once every car's progress is up to date for this tick.
    if (justFinished.length > 0) {
      for (const car of cars) {
        const s = this.states.get(car)!;
        if (justFinished.includes(s)) s.finishPosition = this.position(car);
      }
      justFinished.length = 0;
    }
  }

  private crossGates(car: Car, s: RaceCarStateInternal): void {
    const gates = this.gates;
    const N = gates.length;
    if (N === 0) return;
    const prev = this.prevPos;
    prev.x = s.px;
    prev.y = s.py;
    prev.z = s.pz;
    const cur = car.position;
    const win = TUNING.race.checkpoints.heightWindow;
    // gates in order starting at `next`, so a tick that crosses several resolves them in sequence
    const start = s.next;
    let passedBack = false;
    for (let j = 0; j < N; j++) {
      const idx = (start + j) % N;
      const g = gates[idx]!;
      const dir = this.crossDir(prev, cur, g, win);
      if (dir === 0) continue;
      if (dir === 1) {
        if (idx === s.next) this.passGate(s, idx);
        else if (this.isAhead(s, idx)) s.missed = true;
        // else: a gate already passed this lap (respawned on it, spun round next to it): ignored
      } else if (idx === s.next && !passedBack && s.finishTime === null && (idx !== 0 || s.armed)) {
        // backward through the gate to pass next (the unarmed start line stays forward only; one gate per tick)
        this.passGate(s, idx);
        passedBack = true;
      }
    }
  }

  /** Did the car cross gate `g` this tick (+1 forward, -1 backward, 0 no), on the gate itself or on any of its twins on the route branches (v31 WP4b)? */
  private crossDir(
    prev: { x: number; y: number; z: number },
    cur: { x: number; y: number; z: number },
    g: Checkpoint,
    win: number,
  ): -1 | 0 | 1 {
    const d = this.crossedOne(prev, cur, g, win);
    if (d !== 0) return d;
    const alts = g.alts;
    if (alts !== undefined)
      for (let a = 0; a < alts.length; a++) {
        const da = this.crossedOne(prev, cur, alts[a]!, win);
        if (da !== 0) return da;
      }
    return 0;
  }

  private crossedOne(
    prev: { x: number; y: number; z: number },
    cur: { x: number; y: number; z: number },
    g: Checkpoint,
    win: number,
  ): -1 | 0 | 1 {
    const near = g.halfSpan + NEAR_MARGIN;
    const dx = cur.x - g.x;
    const dz = cur.z - g.z;
    if (dx * dx + dz * dz > near * near) return 0;
    return gateCrossing(prev, cur, g, win);
  }

  /** A gate the car has not reached yet this lap, i.e. one that skipping `next` would get it to. */
  private isAhead(s: RaceCarStateInternal, idx: number): boolean {
    // not started yet: any gate but the line. All gates passed (armed), the line is next: a gate of the lap's first half means
    // the line itself was skipped (run wide past it); one of the second half was already passed this lap (respawned on it)
    // (not after the finish: the cool-down lap's bookkeeping may stand on the line)
    if (s.next === 0) return idx > 0 && (!s.armed || (s.finishTime === null && idx <= this.gates.length >> 1));
    if (idx === 0) return s.next > 1; // the line, with gates of this lap still missing (just passed it: next 1)
    return idx > s.next;
  }

  private passGate(s: RaceCarStateInternal, idx: number): void {
    const N = this.gates.length;
    s.missed = false;
    if (s.finishTime !== null) {
      // cool-down: only the progress bookkeeping moves on
      if (idx === 0 && s.armed) s.lap++;
      s.armed = false;
      s.next = (idx + 1) % N;
      if (s.next === 0) s.armed = true;
      return;
    }
    const lapTime = this.elapsed - s.lapStart;
    if (idx === 0) {
      const delta = s.bestLapTime < Infinity && s.armed ? lapTime - s.bestLapTime : null;
      if (s.armed) {
        s.lap++;
        s.lapTimes.push(lapTime);
        if (lapTime < s.bestLapTime) {
          s.bestLapTime = lapTime;
          s.bestSplits = s.splits.slice();
        }
        s.lapStart = this.elapsed;
        s.splits = [];
        s.armed = false;
        s.event = { serial: ++s.serial, index: 0, time: this.elapsed, lapTime, delta };
      } else {
        s.event = { serial: ++s.serial, index: 0, time: this.elapsed, lapTime: 0, delta: null };
      }
    } else {
      s.splits[idx] = lapTime;
      const best = s.bestSplits?.[idx];
      s.event = {
        serial: ++s.serial,
        index: idx,
        time: this.elapsed,
        lapTime,
        delta: best === undefined ? null : lapTime - best,
      };
    }
    s.next = (idx + 1) % N;
    if (s.next === 0) s.armed = true;
  }

  private updateWrongWay(car: Car, s: RaceCarStateInternal, trackHeading: number, dt: number): void {
    const vx = car.velocity.x;
    const vz = car.velocity.z;
    const speed = Math.hypot(vx, vz);
    if (speed > WRONG_WAY_MIN_SPEED) {
      const dot = (vx * Math.sin(trackHeading) + vz * Math.cos(trackHeading)) / speed;
      if (dot < WRONG_WAY_DOT) {
        s.wrongTimer += dt;
      } else {
        s.wrongTimer = 0;
      }
    }
    s.wrongWay = s.wrongTimer >= TUNING.race.checkpoints.wrongWaySeconds;
  }

  /** Progress in laps for the car's arc position `arc` (m), clamped into the interval between the last
   *  passed gate and `next`. */
  private computeProgress(s: RaceCarStateInternal, arc: number): number {
    const L = this.track.length;
    const N = this.gates.length;
    if (N === 0) return s.lap + arc / L;
    const last = (s.next - 1 + N) % N;
    const a0 = this.gates[last]!.distance;
    const a1 = s.next === 0 ? L : this.gates[s.next]!.distance;
    // the lap seam: pick the representation of arc closest to the interval
    const mid = (a0 + a1) / 2;
    let a = arc;
    if (a - mid > L / 2) a -= L;
    else if (mid - a > L / 2) a += L;
    a = Math.min(Math.max(a, a0), a1);
    return s.lap + a / L - (s.next === 0 && !s.armed ? 1 : 0);
  }

  /** Lap times (seconds, sim time) of the laps this car has completed so far. */
  lapTimes(car: Car): readonly number[] {
    return this.states.get(car)?.lapTimes ?? [];
  }

  /** Race time at which the car started its current lap (the last lap completion, or 0). */
  lapStart(car: Car): number {
    return this.states.get(car)?.lapStart ?? 0;
  }

  finished(car: Car): boolean {
    return (this.states.get(car)?.finishTime ?? null) !== null;
  }

  /** Total race time at the moment the car completed its last lap, or null while racing. */
  finishTime(car: Car): number | null {
    return this.states.get(car)?.finishTime ?? null;
  }

  /** 1-based position the car held when it finished (0 while racing). */
  finishPosition(car: Car): number {
    return this.states.get(car)?.finishPosition ?? 0;
  }

  /**
   * Order of two cars that both finished: negative = `a` first. By finish time, and for the same tick by `finishPosition` (who
   * was further past the line on that tick: the standings, the live positions and the results agree). 0 = no order known
   * (a replica that has no finishPosition yet); callers fall back to progress / car index.
   */
  compareFinished(a: Car, b: Car): number {
    const ta = this.finishTime(a);
    const tb = this.finishTime(b);
    if (ta === null || tb === null) return 0;
    if (ta !== tb) return ta - tb;
    const pa = this.finishPosition(a);
    const pb = this.finishPosition(b);
    return pa > 0 && pb > 0 ? pa - pb : 0;
  }

  /** Laps completed; stops at totalLaps once the car finished (cool-down laps do not count). */
  lap(car: Car): number {
    const s = this.states.get(car);
    if (!s) return 0;
    return s.finishTime !== null ? Math.min(s.lap, this.totalLaps) : s.lap;
  }

  /** Index of the gate the car must cross next. */
  nextCheckpoint(car: Car): number {
    return this.states.get(car)?.next ?? 0;
  }

  /** The car crossed a later gate while `nextCheckpoint` is still missing. */
  missed(car: Car): boolean {
    return this.states.get(car)?.missed ?? false;
  }

  wrongWay(car: Car): boolean {
    return this.states.get(car)?.wrongWay ?? false;
  }

  /** Index of the last gate passed in order, or -1 while the car has not passed one yet (still on the start grid). */
  lastPassedCheckpoint(car: Car): number {
    const s = this.states.get(car);
    if (!s || this.gates.length === 0) return -1;
    if (s.next === 0 && !s.armed) return -1;
    return (s.next - 1 + this.gates.length) % this.gates.length;
  }

  /** The most recent in-order gate pass (or null), for the HUD flash. */
  lastGateEvent(car: Car): GateEvent | null {
    return this.states.get(car)?.event ?? null;
  }

  /** Race progress in laps (completed laps + fraction). Slightly negative just behind the start line. */
  progress(car: Car): number {
    return this.states.get(car)?.p ?? 0;
  }

  /** 1-based: finished cars in finish order (same-tick finishers: who was further past the line, `finishPosition`), then by progress; ties keep the order of the cars array. */
  position(car: Car): number {
    const ci = this.carIndex.get(car);
    if (ci === undefined) return this.computePosition(car);
    if (this.ranksDirty) {
      for (let i = 0; i < this.cars.length; i++) this.ranks[i] = this.computePosition(this.cars[i]!);
      this.ranksDirty = false;
    }
    return this.ranks[ci]!;
  }

  private computePosition(car: Car): number {
    const mine = this.progress(car);
    const myFinish = this.finishTime(car);
    const cars = this.cars;
    const me = cars.indexOf(car);
    let pos = 1;
    for (let k = 0; k < cars.length; k++) {
      const other = cars[k]!;
      // parked dummies are targets, not competitors: they never take a race position
      if (other === car || other.role === "dummy") continue;
      const of = this.finishTime(other);
      if (of !== myFinish) {
        // a finished car is ahead of every car still racing, and of every car that finished later
        if (of !== null && (myFinish === null || of < myFinish)) pos++;
        continue;
      }
      if (of !== null) {
        // finished on the same tick: the order fixed on that tick stands, however far each has driven since
        const order = this.compareFinished(other, car);
        if (order !== 0) {
          if (order < 0) pos++;
          continue;
        }
      }
      const o = this.progress(other);
      if (o > mine || (o === mine && k < me)) pos++;
    }
    return pos;
  }
}
