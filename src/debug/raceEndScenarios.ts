// Race end with bots ("race end: ..." in npm run sim, v0.48, src/race/raceEnd.ts): a race with `waitForBots` does not end
// when the last human finishes, the finished player spectates, endRace() ends it once only bots are left, and a bot that
// never finishes is not waited for longer than TUNING.race.botWaitS. Test oval, 1 lap, racer 0 the own seat (external,
// driven by the debug autopilot), the others autopilot bots. Headless and deterministic.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { Check, ScenarioResult } from "./scenarios";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const RACE_END_SCENARIO_NAMES = [
  "race end: waits for the bots, ends when the last one finishes",
  "race end: endRace once only bots are left places them by progress",
  "race end: a bot that never finishes is not waited for beyond botWaitS",
  "race end: leaving once the own racer is done gives the result End race gives",
];

const STEP = 0.25;

async function make(ctx: Ctx, waitForBots: boolean): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    dummies: false,
    laps: 1,
    waitForBots,
    racers: [
      { name: "Own", control: "external", carClass: "striker" },
      { name: "Ann", control: "autopilot", carClass: "striker" },
      { name: "Bo", control: "autopilot", carClass: "striker" },
      { name: "Cy", control: "autopilot", carClass: "striker" },
    ],
  });
}

/** Runs the race end scenarios whose name matches `filter`. */
export async function runRaceEndScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const out: ScenarioResult[] = [];
  for (const [n, name] of RACE_END_SCENARIO_NAMES.entries()) {
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
    const checks: Check[] = [];
    const ok = (c: string, cond: boolean, value = String(cond), expect = "true"): void => {
      checks.push({ name: c, ok: cond, value, expect });
    };
    const eq = (c: string, value: unknown, expect: unknown): void => {
      const v = JSON.stringify(value);
      const e = JSON.stringify(expect);
      checks.push({ name: c, ok: v === e, value: v, expect: e });
    };
    let error: string | undefined;
    const session = await make(ctx, true);
    const botWaitS = TUNING.race.botWaitS;
    try {
      const d = session.debug;
      session.setEndRaceRole("self");
      const finished = (i: number): boolean => d.snapshot().racers[i]!.finished;
      const tick = (seconds = STEP): void => {
        for (let t = 0; t < seconds - 1e-9; t += STEP) {
          d.advance(STEP);
          session.updateSpectate(STEP);
        }
      };
      const until = (cond: () => boolean, maxS: number): boolean => {
        for (let t = 0; t < maxS; t += STEP) {
          if (cond()) return true;
          tick();
        }
        return cond();
      };
      ok("spectating defaults to auto with waitForBots", session.setSpectate("auto") === false);
      // the own racer is far faster; the bots are slow, so they are still racing long after it finished
      const speeds = n === 2 ? [170, 40, 40, 0] : [170, 90, 60, 40];
      speeds.forEach((v, i) => d.setRacerAutopilot(i, true, v));
      tick(1);
      ok("endRace() is refused while the own racer races", !session.endRace());
      ok("nothing to keep while the own racer races", session.settle() === null && session.racePhase === "racing");
      eq("no prompt while the own racer races", session.endRacePrompt, null);
      ok(
        "the own racer finishes",
        until(() => finished(0), 240),
      );
      tick(STEP);

      if (n === 3) {
        tick(2);
        let told = 0;
        session.onFinished.add(() => void told++);
        const res = session.settle();
        ok("a result while the bots still race", res !== null && !finished(1));
        eq("the own racer is first of four", [res?.position, res?.standings.length], [1, 4]);
        ok("with its race time and lap", (res?.totalTime ?? 0) > 0 && res?.lapTimes.length === 1);
        ok("with the numbers the cash is counted from", res?.myStats !== undefined);
        ok("only once", session.settle() === null);
        tick(TUNING.race.finishDelaySeconds + 1);
        eq("and no results screen on top", told, 0);
        // the few seconds between the end of the race and its results
        session.debug.reset();
        speeds.forEach((v, i) => d.setRacerAutopilot(i, true, v));
        ok(
          "the own racer finishes again",
          until(() => finished(0), 240),
        );
        tick(STEP);
        ok("End race", session.endRace() && d.raceResult() === null);
        eq("leaving in the finish delay keeps it too", session.settle()?.position, 1);
      } else if (n === 0) {
        tick(TUNING.race.finishDelaySeconds + 1);
        ok("the race does not end while bots race", d.raceResult() === null && !finished(3));
        eq("the END RACE prompt is up", session.endRacePrompt, "end");
        session.setEndRaceRole("guest");
        eq("a guest waits", session.endRacePrompt, "wait");
        session.setEndRaceRole("self");
        ok("the finished player spectates a bot", session.spectating && session.spectateTarget !== null);
        ok(
          "the race ends when the last bot finishes",
          until(() => d.raceResult() !== null, 600),
        );
        const res = d.raceResult()!;
        ok(
          "every racer finished",
          res.standings.length === 4 && res.standings.every((s) => s.finished),
          JSON.stringify(res.standings.map((s) => s.finished)),
        );
        eq("the own racer won", res.position, 1);
        ok("no prompt after the end", session.endRacePrompt === null);
      } else if (n === 1) {
        tick(2);
        ok("bots still race", !finished(1) && !finished(2) && !finished(3));
        eq("prompt end", session.endRacePrompt, "end");
        ok("endRace() ends the race", session.endRace());
        ok("a second endRace() is refused", !session.endRace());
        tick(TUNING.race.finishDelaySeconds - STEP);
        ok("the result waits for the finish delay", d.raceResult() === null);
        ok(
          "the result arrives",
          until(() => d.raceResult() !== null, 10),
        );
        const res = d.raceResult()!;
        eq("the own racer is first", res.position, 1);
        eq("the bots are not finished", res.standings.filter((s) => !s.finished).length, 3);
        ok(
          "the bots are placed by progress, not DNF",
          res.standings.filter((s) => !s.finished).every((s) => s.gap !== "DNF" && s.lapsCompleted >= 0),
          JSON.stringify(res.standings.map((s) => s.gap)),
        );
        const behind = res.standings.filter((s) => !s.finished).map((s) => s.name);
        eq("the faster bot is ahead", behind[0], "Ann");
        eq("no prompt after the end", session.endRacePrompt, null);
      } else {
        // a bot held stopped: the race ends botWaitS after the humans were done (the cap lowered to keep it quick)
        TUNING.race.botWaitS = 10;
        ok("bots Ann and Bo finish or race on; Cy stands still", !finished(3));
        tick(8);
        ok("inside the cap the race goes on", d.raceResult() === null);
        ok(
          "the cap ends the race",
          until(() => d.raceResult() !== null, 30),
        );
        const res = d.raceResult()!;
        ok(
          "the stopped bot is not finished",
          res.standings.some((s) => s.name === "Cy" && !s.finished),
        );
      }
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    } finally {
      TUNING.race.botWaitS = botWaitS;
      session.dispose();
    }
    out.push({ name, ok: !error && checks.every((c) => c.ok), checks, error });
  }
  return out;
}
