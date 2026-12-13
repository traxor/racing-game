/// <reference types="node" />
// OnlineTarget (headless): an in-process debug server plus one BotClient per racer, played by a ScenarioRunner.
// Car actions go to the server through ServerRace.applyDebug (the code path of the debug channel); client actions
// (link/silence/stall/disconnect) and held inputs go to the bots. Node only. `runOnlineScenario` drives it in real time
// (the server runs at 60 Hz) for `npm run netsim`.
import type { ScenarioResult } from "../debug/scenarios";
import { MAX_PLAYERS } from "../net/protocol";
import { BotClient } from "../net/testing/BotClient";
import { linkOptsFrom } from "../net/testing/LatentSocket";
import { sleep, until } from "../net/testing/util";
import { startServer } from "../server/main";
import type { RunningServer } from "../server/main";
import type { ServerRace } from "../server/ServerRace";
import { ScenarioRunner } from "./ScenarioRunner";
import type { ScenarioDef, ScenarioProbe, ScenarioTarget, TargetCommand } from "./scenario";
import { getMap } from "../maps";

export interface OnlineEnv {
  wasmBinary: ArrayBuffer;
  verbose?: boolean;
  /** GameServerOptions.seed: the same set-up every run (netsim). */
  seed?: number;
}

export class OnlineTarget implements ScenarioTarget {
  readonly mode = "online" as const;

  /** Starts a debug server on a free loopback port, connects the bots in grid order, runs lobby + start, and returns
   *  once the race exists (in its countdown). Rejects with a readable error when something does not come up. */
  static async create(def: ScenarioDef, env: OnlineEnv): Promise<OnlineTarget> {
    if (!getMap(def.map)) throw new Error(`unknown map "${def.map}"`);
    if (def.racers.length > MAX_PLAYERS) throw new Error(`at most ${MAX_PLAYERS} racers online`);
    // ai racers are server bots (setBots): they come last, so racer index = server racer order (clients, then bots)
    const clientRacers = def.racers.filter((r) => r.driver !== "ai");
    const aiRacers = def.racers.filter((r) => r.driver === "ai");
    if (clientRacers.length === 0 || def.racers.slice(0, clientRacers.length).some((r) => r.driver === "ai"))
      throw new Error('online "ai" racers must come after all other racers (and there must be one other racer)');
    const difficulty = aiRacers[0]?.difficulty ?? "medium";
    if (aiRacers.some((r) => (r.difficulty ?? "medium") !== difficulty))
      throw new Error('online "ai" racers share one difficulty');
    const names = new Set(clientRacers.map((r) => r.name));
    if (names.size !== clientRacers.length) throw new Error("online racer names must be unique");
    const server = await startServer({
      wasmBinary: env.wasmBinary,
      port: 0,
      host: "127.0.0.1",
      debug: true,
      ...(def.gridSeed === undefined ? {} : { gridSeed: def.gridSeed }),
      ...(env.seed === undefined ? {} : { seed: env.seed }),
      log: env.verbose ? (m) => console.log(`    [server] ${m}`) : () => {},
    });
    // scenarios park "idle" clients on purpose (targets, observers): the activity rule would retire them after 20 s and
    // end the race early (netsim's idleRetire / allIdle cases test the rule itself)
    server.game.idleRetire = null;
    const bots: BotClient[] = [];
    try {
      const url = `ws://127.0.0.1:${server.port}`;
      for (const r of clientRacers)
        bots.push(
          await BotClient.connect(url, r.name, linkOptsFrom(r.link), r.carClass ? { carClass: r.carClass } : {}),
        );
      const host = bots[0]!;
      host.send({ type: "lobby", mapId: def.map, laps: def.laps ?? 1 });
      if (aiRacers.length > 0) host.send({ type: "setBots", count: aiRacers.length, difficulty });
      await until(
        () =>
          bots.every(
            (b) =>
              b.lobby?.mapId === def.map &&
              b.lobby.laps === (def.laps ?? 1) &&
              b.lobby.players.filter((p) => p.bot).length === aiRacers.length,
          ),
        10000,
        "lobby settings",
      );
      host.send({ type: "start" });
      await until(() => bots.every((b) => b.raceStart), 20000, "raceStart");
      const t = new OnlineTarget(def, env, server, bots);
      t.drive();
      await until(() => !!server.game.currentRace, 5000, "race session");
      const race = server.game.currentRace!;
      def.racers.forEach((r, i) => {
        if (r.driver === "ai") {
          if (!race.racers[i]?.bot) throw new Error(`racer ${i} is not a server bot`);
        } else if (race.racers[i]?.name !== r.name)
          throw new Error(`racer ${i} is "${race.racers[i]?.name}" on the server, expected "${r.name}"`);
      });
      // replica error: the first non-viewer bot interpolates like a browser client and compares with the server
      const measure = Math.max(
        0,
        def.racers.findIndex((r) => r.driver !== "viewer"),
      );
      bots[measure]!.enableReplica((tick) => server.game.currentRace?.poseAt(tick) ?? null);
      return t;
    } catch (e) {
      for (const b of bots) b.dispose();
      await server.close();
      throw e;
    }
  }

  private constructor(
    private readonly def: ScenarioDef,
    private readonly env: OnlineEnv,
    readonly server: RunningServer,
    readonly bots: readonly BotClient[],
  ) {}

  /** viewer/idle/script bots send their held input (neutral by default); autopilot bots drive themselves. (`bots` holds
   *  the protocol clients only; ai racers are server bots and come after them.) */
  private drive(): void {
    this.def.racers.forEach((r, i) => {
      const bot = this.bots[i];
      if (!bot) return;
      if (r.driver === "autopilot") void bot.driveWithAutopilot(this.env, r.speedKmh);
      else bot.startHeldDriving();
    });
  }

  get race(): ServerRace {
    const r = this.server.game.currentRace;
    if (!r) throw new Error("the race is over");
    return r;
  }

  /** Server race time, negative during the countdown. */
  now(): number {
    const race = this.server.game.currentRace;
    if (!race) return Number.POSITIVE_INFINITY;
    const s = race.session.debug.snapshot();
    return s.phase === "countdown" ? -s.countdown : s.raceTime;
  }

  /** The protocol client of racer `i` (ai racers are server bots with no client: an error). */
  private clientBot(i: number): BotClient {
    const b = this.bots[i];
    if (!b) throw new Error(`racer ${i} is a server bot: it has no client link to change`);
    return b;
  }

  apply(cmd: TargetCommand): void {
    switch (cmd.do) {
      case "link":
        return this.clientBot(cmd.racer).setLink(cmd.link);
      case "silence":
        return this.clientBot(cmd.racer).silence(cmd.seconds);
      case "stall":
        return this.clientBot(cmd.racer).stall(cmd.seconds);
      case "disconnect":
        return this.clientBot(cmd.racer).disconnect();
      case "input":
        // a bot's held input travels through its own input stream, so silence/stall/lag act on it
        return this.bots[cmd.car]?.setHeldInput(cmd.input);
      case "release":
        return this.bots[cmd.car]?.setHeldInput(null);
      default: {
        const err = this.race.applyDebug(cmd);
        if (err) throw new Error(`step "${cmd.do}": ${err}`);
      }
    }
  }

  /** After the server ended the race (everybody finished, or nobody is left) the last probe is returned again. */
  probe(): ScenarioProbe {
    const race = this.server.game.currentRace;
    if (!race && this.lastProbe) return this.lastProbe;
    const p: ScenarioProbe = {
      ...this.race.session.debug.snapshot(),
      net: [
        ...this.bots.map((b) => b.probe()),
        // server bots: no client, so nothing measured (indices stay the racer indices)
        ...this.race.racers.slice(this.bots.length).map((r) => ({
          name: r.name,
          connected: true,
          kicked: false,
          rttMs: -1,
          snapshotsPerSec: -1,
          snapshotGaps: 0,
          lateInputs: 0,
          explosionsSeen: 0,
          replicaErrorM: -1,
        })),
      ],
      server: this.server.game.serverProbe(),
    };
    this.lastProbe = p;
    return p;
  }
  private lastProbe: ScenarioProbe | null = null;

  async dispose(): Promise<void> {
    for (const b of this.bots) b.dispose();
    await this.server.close();
  }
}

/** Runs one online scenario in real time (about 60 updates a second) until it is done or a timeout passes. */
export async function runOnlineScenario(def: ScenarioDef, env: OnlineEnv): Promise<ScenarioResult> {
  let target: OnlineTarget | null = null;
  try {
    target = await OnlineTarget.create(def, env);
    const runner = new ScenarioRunner(def, target);
    // wall-clock limit: countdown + duration with generous slack
    const deadline = performance.now() + (def.duration + 15) * 1000 + 10000;
    runner.update();
    while (!runner.done) {
      if (performance.now() > deadline) {
        runner.stop();
        return { ...runner.result(`timeout: the scenario did not end within ${def.duration + 25} s of wall time`) };
      }
      await sleep(1000 / 60);
      try {
        runner.update();
      } catch (e) {
        runner.stop();
        return runner.result(e instanceof Error ? e.message : String(e));
      }
    }
    return runner.result();
  } catch (e) {
    return { name: def.name, ok: false, checks: [], error: e instanceof Error ? e.message : String(e) };
  } finally {
    await target?.dispose();
  }
}
