// Drift press probe (online, own-car prediction): how long after a DRIFT press the predicted own car slides, and whether the
// slide holds while the button is held. A real NetClient + a headless predicted replica on a simulated link to an in-process
// server, driven in real time at a chosen frame rate (60 fps desktop, 30 fps phone cap).
//   node scripts/run-ts.mjs scripts/probes/driftNetProbe.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { NetClient } from "../../src/net/NetClient";
import { CAR_FLAG_DRIFTING } from "../../src/net/protocol";
import { LatentTransport } from "../../src/net/testing/LatentTransport";
import type { LinkOpts } from "../../src/net/testing/LatentSocket";
import { sleep, until } from "../../src/net/testing/util";
import { RaceSession } from "../../src/race/RaceSession";
import { startServer } from "../../src/server/main";
import type { InputState } from "../../src/types";
import { NEUTRAL_INPUT } from "../../src/types";

interface Variant {
  label: string;
  frameMs: number;
  rttMs: number;
  jitterMs: number;
  stallProb?: number;
  stallMs?: number;
  steer: number;
  /** ms between the steer and the drift press (0: together). */
  gapMs: number;
  /** Extra hitch: every this many frames one frame takes hitchMs (0: none). */
  hitchEvery?: number;
  hitchMs?: number;
}

const f = (x: number): string => (Number.isFinite(x) ? x.toFixed(0) : "-");

async function run(wasmBinary: ArrayBuffer, v: Variant): Promise<void> {
  const server = await startServer({ wasmBinary, port: 0, host: "127.0.0.1", log: () => {}, devMaps: true });
  const link: LinkOpts = {
    oneWayMs: v.rttMs / 2,
    jitterMs: v.jitterMs,
    stallProb: v.stallProb ?? 0,
    stallMs: v.stallMs ?? 0,
  };
  const now = (): number => performance.now();
  const inp: InputState = { ...NEUTRAL_INPUT, throttle: 1 };
  const net = new NetClient({
    createTransport: (url) => new LatentTransport(url, link, 7),
    inputSource: (): InputState => ({ ...inp }),
    now,
    predict: true,
  });
  let session: RaceSession | null = null;
  try {
    await net.connect(`ws://127.0.0.1:${server.port}`, "Probe");
    net.setLobby("test-oval", 1);
    await until(() => net.lobby?.mapId === "test-oval", 5000, "lobby map");
    let started = false;
    net.on("raceStart", () => (started = true));
    net.start();
    await until(() => started, 15000, "raceStart");
    session = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      replica: net,
      predict: true,
    });
    net.ready();
    const me = net.myIndex;
    const car = session.racers[me]!;
    let last = now();
    let frames = 0;
    const frame = async (): Promise<void> => {
      frames++;
      const want = v.hitchEvery && frames % v.hitchEvery === 0 ? (v.hitchMs ?? v.frameMs) : v.frameMs;
      await sleep(Math.max(0, want - (now() - last)));
      const t = now();
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      net.update();
      session!.updateReplica(dt);
    };
    const runFor = async (ms: number): Promise<void> => {
      const end = now() + ms;
      while (now() < end) await frame();
    };
    const upToSpeed = async (): Promise<void> => {
      const t0 = now();
      while (car.forwardSpeed < 20) {
        if (now() - t0 > 30000) throw new Error("timeout waiting for speed");
        await frame();
      }
    };
    const serverDrift = (): boolean => {
      const s = net.snapshots();
      const c = s[s.length - 1]?.cars[me];
      return !!c && (c.f & CAR_FLAG_DRIFTING) !== 0;
    };
    const tOn: number[] = [];
    const tSlip: number[] = [];
    const tSrv: number[] = [];
    let drops = 0;
    let heldFrames = 0;
    let driftFrames = 0;
    for (let k = 0; k < 6; k++) {
      await upToSpeed();
      await runFor(600);
      const sign = k % 2 === 0 ? 1 : -1;
      inp.steer = sign * v.steer;
      if (v.gapMs > 0) await runFor(v.gapMs);
      inp.drift = true;
      const t0 = now();
      let on = NaN;
      let slip = NaN;
      let srv = NaN;
      let was = false;
      while (now() - t0 < 900) {
        await frame();
        const d = car.drifting;
        if (d && !Number.isFinite(on)) on = now() - t0;
        if (Number.isFinite(on)) {
          heldFrames++;
          if (d) driftFrames++;
          if (was && !d) drops++;
        }
        was = d;
        if (!Number.isFinite(slip) && Math.abs(car.slipAngle) > (10 * Math.PI) / 180) slip = now() - t0;
        if (!Number.isFinite(srv) && serverDrift()) srv = now() - t0;
      }
      tOn.push(on);
      tSlip.push(slip);
      tSrv.push(srv);
      inp.drift = false;
      inp.steer = 0;
      inp.reset = true;
      await runFor(150);
      inp.reset = false;
      await runFor(1000);
    }
    const st = net.stats();
    const ps = session.predictionStats();
    console.log(
      `${v.label}\n  press -> predicted car drifting (ms): ${tOn.map(f).join(", ")}\n` +
        `  press -> slip > 10 deg (ms):         ${tSlip.map(f).join(", ")}\n` +
        `  press -> newest snapshot drifting:   ${tSrv.map(f).join(", ")}\n` +
        `  held: drifting ${driftFrames}/${heldFrames} frames, ${drops} drop-outs while held\n` +
        `  rtt ${f(st.rttMs)} lead ${st.lead} (+${st.leadBonus}) late ${st.late} repeated ${st.repeated}; replays ${ps.replays} (hard ${ps.hardReplays}), matches ${ps.matches}\n` +
        `  reasons ${JSON.stringify(ps.reasons)}`,
    );
  } finally {
    session?.dispose();
    net.leave();
    await server.close();
  }
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const all: Variant[] = [
    { label: "A desktop 60 fps, rtt 60 +-5, steer 1", frameMs: 1000 / 60, rttMs: 60, jitterMs: 5, steer: 1, gapMs: 0 },
    { label: "B phone 30 fps, rtt 60 +-5, steer 1", frameMs: 1000 / 30, rttMs: 60, jitterMs: 5, steer: 1, gapMs: 0 },
    { label: "C phone 30 fps, rtt 120 +-40 (mobile data), steer 1", frameMs: 1000 / 30, rttMs: 120, jitterMs: 40, steer: 1, gapMs: 0 },
    { label: "D phone 30 fps, rtt 120 +-40, stalls 3% x 150 ms, steer 1", frameMs: 1000 / 30, rttMs: 120, jitterMs: 40, stallProb: 0.03, stallMs: 150, steer: 1, gapMs: 0 },
    { label: "E phone 30 fps with 80 ms hitches, rtt 60 +-5, steer 1", frameMs: 1000 / 30, rttMs: 60, jitterMs: 5, steer: 1, gapMs: 0, hitchEvery: 9, hitchMs: 80 },
    { label: "F phone 30 fps, rtt 60 +-5, steer 0.2 (thumb 42% out)", frameMs: 1000 / 30, rttMs: 60, jitterMs: 5, steer: 0.2, gapMs: 0 },
    { label: "G phone 30 fps, rtt 60 +-5, steer 0.35", frameMs: 1000 / 30, rttMs: 60, jitterMs: 5, steer: 0.35, gapMs: 0 },
  ];
  const pick = args[0];
  for (const v of all) {
    if (pick && !v.label.startsWith(pick)) continue;
    await run(wasmBinary, v);
  }
}
