/// <reference types="node" />
// A real NetClient + a headless replica RaceSession with own-car prediction, driving a lap (or more) on a simulated link to the
// in-process server (v20 WP2, netsim `predictNet`): the replays, the corrections they hid and the replica's state are the
// result. The car is driven by the waypoint autopilot from the predicted car's own pose (what a player's hands would do).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../app/GraphicsConfig";
import { getMap } from "../../maps";
import { TUNING } from "../../config/tuning";
import { autopilotInput } from "../../race/Autopilot";
import { RaceSession } from "../../race/RaceSession";
import type { RaceSessionOptions } from "../../race/RaceSession";
import type { InputState } from "../../types";
import type { Car } from "../../vehicle/Car";
import { NEUTRAL_INPUT } from "../../types";
import { NetClient } from "../NetClient";
import type { LinkOpts } from "./LatentSocket";
import { LatentTransport } from "./LatentTransport";
import { sleep, until } from "./util";
import { StallProbe } from "../../debug/hostLoad";
import type { Disturbance } from "../../debug/hostLoad";

export interface PredictRunOptions {
  url: string;
  wasmBinary: ArrayBuffer;
  rttMs: number;
  jitterMs: number;
  /** Probability per message of a TCP-style stall (a lost packet's retransmit) and its length. */
  stallProb?: number;
  stallMs?: number;
  mapId?: string;
  laps?: number;
  /** Server bots to race against (the human is racer 0 or wherever the grid puts it). */
  bots?: number;
  /** Wall-clock seconds to drive (after the countdown). */
  seconds: number;
  /** Autopilot target speed, km/h (default TUNING.autopilot.targetSpeedKmh). */
  speedKmh?: number;
  predict?: boolean;
  /** TUNING.net.prediction.near.mode for this run (restored afterwards). */
  nearMode?: "continuous" | "forwardSim" | "deadReckon";
  seed?: number;
  sessionOptions?: Partial<RaceSessionOptions>;
  /** Replaces the autopilot's input each tick (a driver that steers into other cars ...): own car, session, the autopilot's input. */
  inputOverride?: (car: Car, session: RaceSession, base: InputState) => InputState;
  /** Client stalls (a hidden or throttled tab, a very long frame): from `atS` seconds after the car first moved no frame runs
   *  (no net.update, no session update) for `ms`; the link keeps delivering. v20 WP5 (netsim `predictStall`). */
  stalls?: { atS: number; ms: number }[];
  /** Ends the run early when it returns true (checked every frame). */
  stopWhen?: () => boolean;
  /** Called every frame with the session (tests read the drawn pose, the replica state ...). */
  onFrame?: (session: RaceSession, net: NetClient, frame: number, dt: number) => void;
  /** Runs after the lobby is set up and just before the host starts the race (a second client joins here: v23 netsim). */
  beforeStart?: () => Promise<void> | void;
  log?: (msg: string) => void;
}

export interface PredictRunResult {
  /** Seconds driven after the car first moved. */
  seconds: number;
  frames: number;
  predicted: boolean;
  matches: number;
  replays: number;
  hardReplays: number;
  replayTicks: number;
  replayMs: number;
  /** Sizes (m) of the jumps the replays hid, in order. */
  corrections: number[];
  maxCorrection: number;
  p95Correction: number;
  /** The whole drawn-vs-physics offset after each blended replay (m): what a player sees (`corrections` counts what each replay itself moved). */
  offsets: number[];
  maxOffset: number;
  p95Offset: number;
  /** Seconds after the car first moved at which each entry of `corrections` was hidden (the frame the replay ran in). */
  correctionAtS: number[];
  /** Seconds after the car first moved at which a replay for a mismatch ran (every replay but the near tier's own "near" and
   *  "enter" re-runs), one entry per replay. */
  mismatchAtS: number[];
  /** Seconds at which the server counted another late input of ours (the replays that follow ran on a repeated input: not the
   *  prediction's fault). */
  lateAtS: number[];
  /** Host stalls (the process was not run: debug/hostLoad.ts StallProbe), seconds after the car first moved. */
  hostStalls: Disturbance[];
  /** How much of the driven time the host stalled the process, ms of ms (the lobby and the build before the start are not counted). */
  stalledMs: number;
  watchedMs: number;
  /** Corrections over 5 cm. */
  bigCorrections: number;
  reasons: Record<string, number>;
  /** The first few mismatches with both values (debugging). */
  samples: readonly string[];
  /** Distance the own car drove, m, and the laps it completed by the end (the replica's race state). */
  distance: number;
  lap: number;
  /** Any NaN seen in the own car's pose. */
  nan: boolean;
  /** The farthest the drawn own car was from the newest server state of it extrapolated to the same tick, m (sanity). */
  maxDrawnVsServer: number;
  stats: ReturnType<NetClient["stats"]>;
  lateInputs: number;
  /** The session's near-tier counters (v20 WP3). */
  near: ReturnType<RaceSession["nearStats"]> | null;
  /** One report per stall of `stalls` (v20 WP5). */
  stallReports: StallReport[];
  /** v21 WP1: how evenly the own car is drawn (see PacingReport). */
  pacing: PacingReport;
}

/**
 * v21 WP1: the pacing of the drawn own car. Per rendered frame above PACING_MIN_MS m/s the error is
 * `| drawn step length - speed * dt |` (the car's drawn position against what its speed says it moved in the frame's dt: a car
 * drawn from a different clock than the camera's shows up as the error). `jumpFrames` counts frames in which the number of
 * predicted ticks stepped differs from dt * 60 by more than 1 (the lead changing in whole ticks: 0 or 3+ ticks in a frame).
 */
export interface PacingReport {
  frames: number;
  p50Mm: number;
  p95Mm: number;
  maxMm: number;
  jumpFrames: number;
}
const PACING_MIN_MS = 20;

export interface StallReport {
  atS: number;
  ms: number;
  /** The corrections (m) the replays after the stall hid, up to 2 s after it. */
  corrections: number[];
  maxCorrection: number;
  /** Hard (snapping) replays within 2 s after the stall. */
  hard: number;
  /** "Ahead" jumps snapped instead of blended within 2 s after the stall. */
  aheadSnaps: number;
  /** Replays by reason within 2 s after the stall. */
  reasons: Record<string, number>;
  /** Wall ms from the first frame after the stall until the predicted tick was ahead of the server's again (the input lead less 1), -1 never. */
  backAheadMs: number;
  /** Frames after the stall until then. */
  backAheadFrames: number;
  /** The input lead (ticks) in use at the end. */
  lead: number;
}

const FRAME_MS = 1000 / 60;

const pct = (xs: readonly number[], p: number): number => {
  if (xs.length === 0) return 0;
  const v = [...xs].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.floor(p * v.length))]!;
};

export async function runPredictedDrive(o: PredictRunOptions): Promise<PredictRunResult> {
  const link: LinkOpts = {
    oneWayMs: o.rttMs / 2,
    jitterMs: o.jitterMs,
    stallProb: o.stallProb ?? 0,
    stallMs: o.stallMs ?? 0,
  };
  const now = (): number => performance.now();
  // The client's clocks as the browser has them: the App's dt is snapped to the display's vsync (FrameClock, a whole number of
  // 1/60 s frames), while the net clock (Date.now) reads whole ms at wherever in the frame the callback ran (0-2 ms late, never
  // backward). Handing the net client the clean dt but this clock is what makes the old 'frame fraction of the network clock'
  // pacing visible headless.
  let clockJitter = 0;
  let clockLast = 0;
  let rngState = ((o.seed ?? 7) * 2654435761) >>> 0 || 1;
  const nextJitter = (): number => {
    rngState ^= rngState << 13;
    rngState >>>= 0;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    rngState >>>= 0;
    return (rngState / 4294967296) * 2;
  };
  const netNow = (): number => {
    clockLast = Math.max(clockLast, Math.floor(performance.now() + clockJitter));
    return clockLast;
  };
  const predict = o.predict ?? true;
  let session: RaceSession | null = null;
  let me = -1;
  const near = TUNING.net.prediction.near;
  const savedMode = near.mode;
  // a stall of this process (the host did not run it: debug/hostLoad.ts) delays the client's frames and the server's ticks
  // alike; the corrections and replays it causes are told apart from the prediction's own
  const probe = new StallProbe().start();
  const correctionAtS: number[] = [];
  const mismatchAtS: number[] = [];
  const lateAtS: number[] = [];
  let seenCorr = 0;
  let seenMism = 0;
  let seenLate = 0;
  if (o.nearMode) near.mode = o.nearMode;
  const speed = o.speedKmh ?? TUNING.autopilot.targetSpeedKmh;
  const net = new NetClient({
    createTransport: (url) => new LatentTransport(url, link, o.seed ?? 7),
    inputSource: (): InputState => {
      const car = session && me >= 0 ? session.racers[me] : null;
      if (!car) return { ...NEUTRAL_INPUT };
      const base = autopilotInput(car, session!.track, speed);
      return o.inputOverride ? o.inputOverride(car, session!, base) : base;
    },
    now: netNow,
    ...(predict ? { predict: true } : {}),
  });
  try {
    await net.connect(o.url, "Driver");
    const mapId = o.mapId ?? "test-oval";
    net.setLobby(mapId, o.laps ?? 3);
    await until(() => net.lobby?.mapId === mapId, 5000, "lobby map");
    if (o.bots) {
      net.setBots(o.bots, "medium");
      await until(() => (net.lobby?.players.length ?? 0) >= 1 + o.bots!, 5000, "bots joined");
    }
    let started = false;
    net.on("raceStart", () => (started = true));
    await o.beforeStart?.();
    net.start();
    await until(() => started, 20000, "raceStart");
    session = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap(mapId)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: o.wasmBinary,
      replica: net,
      ...(predict ? { predict: true } : {}),
      ...o.sessionOptions,
    });
    me = net.myIndex;
    net.ready();
    const car = session.racers[me]!;
    let frames = 0;
    let lastVs = now(); // the last vsync: advances by whole frames, so the frame clock never drifts from the wall clock
    let nan = false;
    const stepErrM: number[] = [];
    let jumpFrames = 0;
    let prevDrawn: [number, number, number] | null = null;
    let prevKey = -1;
    let distance = 0;
    let prev: [number, number, number] | null = null;
    let tMove = -1;
    let maxDrawn = 0;
    const tEnd = now() + 60000 + o.seconds * 1000; // the countdown is part of the wall time: bounded below
    let driveEnd = Infinity;
    const stalls = (o.stalls ?? []).map((st) => ({ ...st, done: false, resumed: false }));
    const stallReports: StallReport[] = [];
    interface Watch {
      rep: StallReport;
      c0: number;
      reasons0: Record<string, number>;
      hard0: number;
      snaps0: number;
      tResume: number;
      frame0: number;
      until: number;
    }
    const watching: Watch[] = [];
    while (now() < Math.min(tEnd, driveEnd) && !o.stopWhen?.()) {
      const stall = tMove > 0 ? stalls.find((x) => !x.done && now() >= tMove + x.atS * 1000) : undefined;
      if (stall) {
        // a hidden tab: the link keeps delivering, nothing of the client runs
        const reasons0 = { ...session.predictionStats().reasons };
        const c0 = session.predictionStats().corrections.length;
        await sleep(stall.ms);
        stall.done = true;
        const rep: StallReport = {
          atS: stall.atS,
          ms: stall.ms,
          corrections: [],
          maxCorrection: 0,
          hard: 0,
          aheadSnaps: 0,
          reasons: {},
          backAheadMs: -1,
          backAheadFrames: -1,
          lead: 0,
        };
        stallReports.push(rep);
        watching.push({
          rep,
          c0,
          reasons0,
          hard0: session.predictionStats().hardReplays,
          snaps0: session.predictionStats().aheadSnaps,
          tResume: now(),
          frame0: frames,
          until: now() + 2000,
        });
        continue; // `lastVs` stays: the first frame after it sees the long gap (dt is clamped as in the app)
      }
      await sleep(Math.max(0, lastVs + FRAME_MS - now()));
      const t = now();
      const vsyncs = Math.max(1, Math.round((t - lastVs) / FRAME_MS));
      lastVs += vsyncs * FRAME_MS;
      const dt = Math.min(0.1, (vsyncs * FRAME_MS) / 1000);
      clockJitter = nextJitter();
      net.update(dt);
      session.updateReplica(dt);
      frames++;
      if (tMove > 0) {
        // when each replay ran, and when the server counted a late input of ours (it ran that tick on the repeated last input)
        const ps = session.predictionStats();
        for (; seenCorr < ps.corrections.length; seenCorr++) correctionAtS.push((t - tMove) / 1000);
        const mism = ps.replays - (ps.reasons.near ?? 0) - (ps.reasons.enter ?? 0);
        for (; seenMism < mism; seenMism++) mismatchAtS.push((t - tMove) / 1000);
        const late = net.stats().late;
        if (late > seenLate) lateAtS.push((t - tMove) / 1000);
        seenLate = late;
      }
      const p = car.renderPosition;
      {
        const key = session.predictionStats().nextKey;
        const speed = car.renderSpeedKmh / 3.6;
        if (prevDrawn && prevKey >= 0 && tMove > 0 && speed > PACING_MIN_MS && dt <= 0.05) {
          stepErrM.push(Math.abs(Math.hypot(p.x - prevDrawn[0], p.y - prevDrawn[1], p.z - prevDrawn[2]) - speed * dt));
          if (Math.abs(key - prevKey - dt * 60) > 1) jumpFrames++;
        }
        prevDrawn = [p.x, p.y, p.z];
        prevKey = key;
      }
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) nan = true;
      if (prev) distance += Math.hypot(p.x - prev[0], p.z - prev[2]);
      prev = [p.x, p.y, p.z];
      if (tMove < 0 && car.speedKmh > 5) {
        tMove = t;
        driveEnd = t + o.seconds * 1000;
        o.log?.(`moving after ${frames} frames`);
      }
      // the drawn car against the newest server state of it, carried forward to the same tick (a loose sanity bound)
      const snaps = net.snapshots();
      const newest = snaps[snaps.length - 1];
      const nc = newest?.cars[me];
      if (nc && tMove > 0) {
        const age = Math.max(0, net.serverTick() - newest!.tick) / 60;
        const ex = nc.p[0] + nc.v[0] * age;
        const ez = nc.p[2] + nc.v[2] * age;
        // the prediction runs ahead of the server by about lead ticks: allow for it
        const lead = net.stats().lead / 60;
        const fx = ex + nc.v[0] * lead;
        const fz = ez + nc.v[2] * lead;
        maxDrawn = Math.max(maxDrawn, Math.hypot(p.x - fx, p.z - fz));
      }
      for (let i = watching.length - 1; i >= 0; i--) {
        const w = watching[i]!;
        const ps = session.predictionStats();
        if (w.rep.backAheadMs < 0 && ps.nextKey >= net.serverTick() + net.stats().lead - 1) {
          w.rep.backAheadMs = now() - w.tResume;
          w.rep.backAheadFrames = frames - w.frame0;
        }
        if (now() >= w.until) {
          w.rep.corrections = ps.corrections.slice(w.c0);
          w.rep.maxCorrection = w.rep.corrections.length ? Math.max(...w.rep.corrections) : 0;
          w.rep.hard = ps.hardReplays - w.hard0;
          w.rep.aheadSnaps = ps.aheadSnaps - w.snaps0;
          for (const [k, v] of Object.entries(ps.reasons)) {
            const d = v - (w.reasons0[k] ?? 0);
            if (d > 0) w.rep.reasons[k] = d;
          }
          w.rep.lead = net.stats().lead;
          watching.splice(i, 1);
        }
      }
      o.onFrame?.(session, net, frames, dt);
    }
    const st = session.predictionStats();
    const lastSnap = net.snapshots()[net.snapshots().length - 1];
    const rep = probe.stop();
    return {
      seconds: tMove > 0 ? (now() - tMove) / 1000 : 0,
      frames,
      predicted: st.on,
      matches: st.matches,
      replays: st.replays,
      hardReplays: st.hardReplays,
      replayTicks: st.replayTicks,
      replayMs: st.replayMs,
      corrections: [...st.corrections],
      maxCorrection: st.corrections.length ? Math.max(...st.corrections) : 0,
      p95Correction: pct(st.corrections, 0.95),
      offsets: [...st.offsets],
      maxOffset: st.offsets.length ? Math.max(...st.offsets) : 0,
      p95Offset: pct(st.offsets, 0.95),
      correctionAtS,
      mismatchAtS,
      lateAtS,
      hostStalls: rep.stalls.map((x) => ({ fromS: (x.from - tMove) / 1000, toS: (x.to - tMove) / 1000 })),
      stalledMs: rep.stalls.reduce((a, x) => a + Math.max(0, x.to - Math.max(x.from, tMove)), 0),
      watchedMs: tMove > 0 ? now() - tMove : 0,
      bigCorrections: st.corrections.filter((c) => c > 0.05).length,
      reasons: { ...st.reasons },
      samples: st.samples,
      distance,
      lap: lastSnap?.racers[me]?.lap ?? 0,
      nan,
      maxDrawnVsServer: maxDrawn,
      stats: net.stats(),
      lateInputs: net.stats().late,
      near: session.nearStats(),
      stallReports,
      pacing: {
        frames: stepErrM.length,
        p50Mm: pct(stepErrM, 0.5) * 1000,
        p95Mm: pct(stepErrM, 0.95) * 1000,
        maxMm: stepErrM.length ? Math.max(...stepErrM) * 1000 : 0,
        jumpFrames,
      },
    };
  } finally {
    probe.stop();
    near.mode = savedMode;
    session?.dispose();
    net.leave();
  }
}
