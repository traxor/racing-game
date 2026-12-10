/// <reference types="node" />
// Input-to-display latency probe (v20 WP0, netsim `inputLatency`). One real NetClient + a headless replica RaceSession
// on a simulated link to the in-process server, driven frame by frame in real time (the server runs real time). The
// input source holds a steady throttle and, at known local times, steps the steering; a StepDetector times when the
// DRAWN own car's heading reacts (what updateReplica / the session placed). WP2 reuses it with prediction on: pass
// `sessionOptions` (prediction flags) and `drawnHeading` (the predicted car's drawn heading if it differs), then assert
// a tight bound on `medianMs`.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../app/GraphicsConfig";
import { getMap } from "../../maps";
import { RaceSession } from "../../race/RaceSession";
import type { RaceSessionOptions } from "../../race/RaceSession";
import type { InputState } from "../../types";
import { NEUTRAL_INPUT } from "../../types";
import { StepDetector, wrapAngle } from "../inputLatency";
import { NetClient } from "../NetClient";
import { LatentTransport } from "./LatentTransport";
import type { LinkOpts } from "./LatentSocket";
import { sleep, until } from "./util";

export interface LatencyProbeOptions {
  url: string;
  wasmBinary: ArrayBuffer;
  /** Round trip time to simulate, ms (split evenly over both directions). */
  rttMs: number;
  /** Extra uniform 0..jitterMs per message and direction. */
  jitterMs: number;
  mapId?: string;
  /** Steering steps to time (alternating sign; the car is reset to the road after each). Default 3. */
  trials?: number;
  throttle?: number;
  /** Extra / overriding RaceSession options (WP2: the prediction switch). */
  sessionOptions?: Partial<RaceSessionOptions>;
  /** The drawn heading (rad) of the own car; default `session.racers[myIndex].heading`. */
  drawnHeading?: (session: RaceSession, myIndex: number) => number;
  seed?: number;
  log?: (msg: string) => void;
}

export interface LatencyProbeResult {
  /** One latency per trial, ms (NaN: the car never responded). */
  samplesMs: number[];
  medianMs: number;
  minMs: number;
  maxMs: number;
  /** NetClient.stats() at the end (rtt, lead, interp delay, estimate). */
  stats: ReturnType<NetClient["stats"]>;
  frames: number;
}

const FRAME_MS = 1000 / 60;
const BASELINE_S = 1.0;
const RESPONSE_S = 1.0;
const RECOVER_S = 1.0;
/** The step is injected at this speed or more (m/s). */
const MIN_SPEED = 18;
const STEER_STEP = 1;
/** The heading counts as steady below this yaw rate (rad/s) before a step is injected. */
const SETTLED_RAD_S = 0.02;

export function median(xs: readonly number[]): number {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

export async function measureInputLatency(o: LatencyProbeOptions): Promise<LatencyProbeResult> {
  const trials = o.trials ?? 3;
  const link: LinkOpts = { oneWayMs: o.rttMs / 2, jitterMs: o.jitterMs, stallProb: 0, stallMs: 0 };
  const now = (): number => performance.now();
  let steer = 0;
  let reset = false;
  const net = new NetClient({
    createTransport: (url) => new LatentTransport(url, link, o.seed ?? 7),
    inputSource: (): InputState => ({ ...NEUTRAL_INPUT, throttle: o.throttle ?? 0.45, steer, reset }),
    now,
  });
  let session: RaceSession | null = null;
  try {
    await net.connect(o.url, "Probe");
    const mapId = o.mapId ?? "test-oval";
    net.setLobby(mapId, 1);
    await until(() => net.lobby?.mapId === mapId, 5000, "lobby map");
    let started = false;
    net.on("raceStart", () => (started = true));
    net.start();
    await until(() => started, 15000, "raceStart");
    session = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap(mapId)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: o.wasmBinary,
      replica: net,
      ...o.sessionOptions,
    });
    net.ready();
    const me = net.myIndex;
    const heading = (): number => (o.drawnHeading ? o.drawnHeading(session!, me) : session!.racers[me]!.heading);

    let frames = 0;
    let last = now();
    const frame = async (): Promise<void> => {
      await sleep(Math.max(0, FRAME_MS - (now() - last)));
      const t = now();
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      net.update();
      session!.updateReplica(dt);
      frames++;
    };
    const runFor = async (ms: number, each: () => void): Promise<void> => {
      const end = now() + ms;
      while (now() < end) {
        await frame();
        each();
      }
    };

    // countdown + get up to speed on a straight
    const upToSpeed = async (): Promise<void> => {
      const t0 = now();
      while (session!.racers[me]!.forwardSpeed < MIN_SPEED) {
        if (now() - t0 > 30000) throw new Error("timeout (30 s) waiting for own car moving");
        await frame();
      }
    };
    await upToSpeed();
    await runFor(500, () => {});

    const samplesMs: number[] = [];
    for (let k = 0; k < trials; k++) {
      const sign = k % 2 === 0 ? 1 : -1;
      const det = new StepDetector();
      steer = 0;
      // baseline: at least BASELINE_S, then until the heading has settled (the previous step's turn has died out)
      const hist: { t: number; h: number }[] = [];
      const tBase = now();
      const settled = (): boolean => {
        const a = hist.find((x) => hist[hist.length - 1]!.t - x.t <= 300);
        const b = hist[hist.length - 1];
        if (!a || !b || b.t - a.t < 200) return false;
        return Math.abs(wrapAngle(b.h - a.h)) / ((b.t - a.t) / 1000) < SETTLED_RAD_S;
      };
      while (now() - tBase < BASELINE_S * 1000 || (!settled() && now() - tBase < 5000)) {
        await frame();
        hist.push({ t: now(), h: heading() });
        det.sample(now(), heading());
      }
      steer = sign * STEER_STEP;
      det.mark(now(), sign); // the instant the (local) input changes
      // follow the response until it is measured (plus a little), then let go of the steering: a short turn keeps the
      // car off the walls
      const tMark = now();
      let tDone = Infinity;
      while (now() - tMark < RESPONSE_S * 1000 && now() < tDone) {
        await frame();
        det.sample(now(), heading());
        if (Number.isFinite(det.latencyMs) && tDone === Infinity) tDone = now() + 100;
      }
      samplesMs.push(det.latencyMs);
      o.log?.(
        `rtt ${o.rttMs} trial ${k + 1}: ${Number.isFinite(det.latencyMs) ? det.latencyMs.toFixed(0) : "no response"} ms`,
      );
      // back to the road: the reset button (to the last gate, along the road, standing), then up to speed again
      steer = 0;
      reset = true;
      await runFor(150, () => {});
      reset = false;
      await runFor(RECOVER_S * 1000, () => {});
      await upToSpeed();
      await runFor(500, () => {});
    }
    const finite = samplesMs.filter(Number.isFinite);
    return {
      samplesMs,
      medianMs: median(samplesMs),
      minMs: finite.length ? Math.min(...finite) : NaN,
      maxMs: finite.length ? Math.max(...finite) : NaN,
      stats: net.stats(),
      frames,
    };
  } finally {
    session?.dispose();
    net.leave();
  }
}
