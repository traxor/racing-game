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
  nearMode?: "forwardSim" | "deadReckon";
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
  onFrame?: (session: RaceSession, net: NetClient, frame: number) => void;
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
}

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
  const predict = o.predict ?? true;
  let session: RaceSession | null = null;
  let me = -1;
  const near = TUNING.net.prediction.near;
  const savedMode = near.mode;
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
    now,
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
    let last = now();
    let nan = false;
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
        continue; // `last` stays: the first frame after it sees the long gap (dt is clamped as in the app)
      }
      await sleep(Math.max(0, FRAME_MS - (now() - last)));
      const t = now();
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      net.update();
      session.updateReplica(dt);
      frames++;
      const p = car.renderPosition;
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
      o.onFrame?.(session, net, frames);
    }
    const st = session.predictionStats();
    const lastSnap = net.snapshots()[net.snapshots().length - 1];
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
    };
  } finally {
    near.mode = savedMode;
    session?.dispose();
    net.leave();
  }
}
