// BrowserOnlineTarget: the ScenarioTarget of an online sandbox in the browser. The browser is racer 0 (the viewer, the
// lobby host); every other racer is a bot client the server spawns (debug "addClientBot", server started with --debug).
// Car steps and bot client steps are debug messages; the viewer's own link/silence/stall go to its LagTransport.
// Race time is the replicated clock (newest snapshot), which runs behind the server's. Steps are therefore handed over
// LEAD_SECONDS early and sent with their race time: the server applies them exactly then. probe() is the latest server
// probe (polled at 20 Hz) with the viewer's own NetProbe merged in; checks go by the probe's own race time. DOM-free.
import type { NetClient } from "../net/NetClient";
import { lookFromWire } from "../vehicle/carLook";
import type { LagTransport } from "../net/Transport";
import { emptyLoadout } from "../weapons/loadout";
import { DEFAULT_CAR_COLOR } from "../vehicle/paintSwatches";
import { probeRaceTime } from "./scenario";
import type { DebugCommand, NetProbe, ScenarioDef, ScenarioProbe, ScenarioTarget, TargetCommand } from "./scenario";

const PROBE_INTERVAL_MS = 50;
/** Steps are sent this early: covers the interpolation delay (100 ms) plus a round trip on a laggy link. */
const LEAD_SECONDS = 0.6;
const MAX_BOT_NAME = 16;

/** A probe with nothing in it: before the first server reply. */
function emptyProbe(mapId: string): ScenarioProbe {
  const car = {
    name: "",
    pos: [0, 0, 0],
    speedKmh: 0,
    forwardSpeed: 0,
    lateralSpeed: 0,
    heading: 0,
    upY: 1,
    wheelsGrounded: 0,
    boosting: false,
    drifting: false,
    heldItem: null,
    loadout: emptyLoadout(),
    hitCount: 0,
    wheelsOffRoad: 0,
    offRoad: false,
    health: 0,
    wrecked: false,
    waterDepth: 0,
  };
  return {
    mapId,
    time: 0,
    tick: 0,
    player: car,
    racers: [],
    dummies: [],
    weapons: 0,
    pickups: [],
    repairKits: [],
    boostPads: [],
    lap: 0,
    progress: 0,
    offCentre: 0,
    engine: "server",
    headless: true,
    phase: "countdown",
    countdown: 0,
    raceTime: 0,
    totalLaps: 0,
    nextCheckpoint: 0,
    checkpointCount: 0,
    missedCheckpoint: false,
    wrongWay: false,
    net: [],
    server: null,
  } as unknown as ScenarioProbe;
}

export class BrowserOnlineTarget implements ScenarioTarget {
  readonly mode = "online" as const;
  /** Index of the browser in the scenario's racers (always 0, see normalizeScenario). */
  readonly viewer = 0;
  readonly leadSeconds = LEAD_SECONDS;

  private serverProbe: ScenarioProbe | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private bots: string[] = [];
  private log: (msg: string) => void = (m) => console.warn("[online sandbox]", m);
  private disposed = false;

  // the viewer's own net metrics, measured per frame
  private lastSnapTick = -1;
  private gaps = 0;
  private explosions = 0;

  constructor(
    private readonly net: NetClient,
    private readonly lag: LagTransport | null,
    private readonly def: ScenarioDef,
  ) {}

  setLogger(fn: (msg: string) => void): void {
    this.log = fn;
  }

  /** Sets the lobby, adds a bot for every other racer and starts the race. Rejects when the server is not a debug
   *  server (or not reachable as loopback). */
  async prepare(): Promise<void> {
    const net = this.net;
    net.setLobby(this.def.map, this.def.laps ?? 1);
    // the viewer's own class goes in a `car` message (only when the scenario names one), keeping the player's paint
    const own = this.def.racers[this.viewer]?.carClass;
    if (own) {
      const me = net.lobby?.players.find((p) => p.id === net.playerId);
      net.setCar(own, lookFromWire(me?.color ?? DEFAULT_CAR_COLOR, me?.look));
    }
    for (let i = 1; i < this.def.racers.length; i++) {
      const r = this.def.racers[i]!;
      if (r.driver === "viewer") continue;
      if (r.driver === "ai") continue; // server bots: one setBots below
      const name = r.name.slice(0, MAX_BOT_NAME) || `Bot ${i + 1}`;
      const reply = await net.debug({
        do: "addClientBot",
        name,
        driver: r.driver,
        speedKmh: r.speedKmh,
        carClass: r.carClass,
        link: r.link,
      });
      if (!reply.ok)
        throw new Error(
          `The server refused a bot: ${reply.error ?? "unknown error"}. Start it with: npm run server -- --debug`,
        );
      this.bots.push(name);
    }
    // ai racers become server bots (protocol setBots, host only): their count, one shared difficulty (validateScenario)
    const ai = this.def.racers.filter((r) => r.driver === "ai");
    if (ai.length > 0) net.setBots(ai.length, ai[0]!.difficulty ?? "medium");
    net.start();
    this.pollTimer = setInterval(() => void this.poll(), PROBE_INTERVAL_MS);
  }

  private async poll(): Promise<void> {
    if (this.polling || this.disposed || !this.net.isConnected) return;
    this.polling = true;
    try {
      const reply = await this.net.debug({ do: "probe" }, 2000);
      if (reply.ok && reply.probe) this.serverProbe = reply.probe;
    } catch {
      /* a lost reply: the next poll tries again */
    } finally {
      this.polling = false;
    }
  }

  /** Removes the server-side bots (best effort, the connection must still be open) and stops polling. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.net.isConnected)
      for (const name of this.bots) void this.net.debug({ do: "removeClientBot", name }, 1000).catch(() => undefined);
    this.bots = [];
  }

  /** Once per rendered frame: counts snapshot gaps and explosions the viewer saw. */
  frame(): void {
    for (const s of this.net.snapshots()) {
      if (s.tick <= this.lastSnapTick) continue;
      if (this.lastSnapTick >= 0 && s.tick - this.lastSnapTick > 2)
        this.gaps += Math.round((s.tick - this.lastSnapTick) / 2) - 1;
      this.lastSnapTick = s.tick;
      for (const e of s.events) if (e.type === "explosion") this.explosions++;
    }
  }

  now(): number {
    const snaps = this.net.snapshots();
    const last = snaps[snaps.length - 1];
    if (!last) return -999;
    return last.clock.phase === "countdown" ? -last.clock.countdown : last.clock.raceTime;
  }

  probeTime(p: ScenarioProbe): number {
    return probeRaceTime(p);
  }

  apply(cmd: TargetCommand, at?: number): void {
    const viewer = "racer" in cmd && cmd.racer === this.viewer;
    if (viewer && this.lag) {
      // the viewer's own link: local, so wait until its time on the server clock (≈ the replicated clock + lead)
      const delayMs = at === undefined ? 0 : Math.max(0, (at - this.now()) * 1000 - 100);
      if (delayMs > 0) {
        setTimeout(() => {
          if (!this.disposed) this.apply(cmd);
        }, delayMs);
        return;
      }
    }
    if (viewer && this.lag) {
      switch (cmd.do) {
        case "link":
          this.lag.setLink({
            lagMs: cmd.link.lagMs,
            jitterMs: cmd.link.jitterMs,
            lossPercent: (cmd.link.stallProb ?? 0) * 100,
          });
          return;
        case "silence":
          this.lag.silence(cmd.seconds * 1000);
          return;
        case "stall":
          this.lag.stall(cmd.seconds * 1000);
          return;
        case "disconnect":
          this.lag.close();
          return;
      }
    }
    this.send(cmd, at);
  }

  private send(cmd: DebugCommand, at?: number): void {
    this.net
      .debug(cmd, 5000, at)
      .then((r) => {
        if (!r.ok) this.log(`${cmd.do}: ${r.error ?? "refused"}`);
      })
      .catch((e: unknown) => this.log(`${cmd.do}: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** The viewer's own live link (for the panel's sliders). */
  get viewerLink(): { lagMs: number; jitterMs: number; lossPercent: number } {
    const l = this.lag?.link;
    return { lagMs: l?.lagMs ?? 0, jitterMs: l?.jitterMs ?? 0, lossPercent: l?.lossPercent ?? 0 };
  }

  private viewerNet(): NetProbe {
    const st = this.net.stats();
    return {
      name: this.def.racers[this.viewer]?.name ?? "viewer",
      connected: this.net.isConnected,
      kicked: false,
      rttMs: st.rttMs,
      snapshotsPerSec: st.snapshotsPerSec,
      snapshotGaps: this.gaps,
      lateInputs: st.late,
      explosionsSeen: this.explosions,
      replicaErrorM: -1,
    };
  }

  probe(): ScenarioProbe {
    const base = this.serverProbe ?? emptyProbe(this.def.map);
    const net: NetProbe[] = [];
    const n = Math.max(base.net.length, this.viewer + 1);
    for (let i = 0; i < n; i++) {
      net.push(
        i === this.viewer
          ? this.viewerNet()
          : (base.net[i] ?? {
              name: "",
              connected: false,
              kicked: false,
              rttMs: 0,
              snapshotsPerSec: 0,
              snapshotGaps: 0,
              lateInputs: 0,
              explosionsSeen: 0,
              replicaErrorM: -1,
            }),
      );
    }
    return { ...base, net };
  }
}
