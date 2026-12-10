// Spectator mode scenario ("spectate: ..." in npm run sim, v19 WP3): a 4-racer race on the test oval driven through the
// session API (RaceSession.setSpectate / spectateCycle / updateSpectate, the same calls the App and __game make). Racer
// 0 is the own seat (headless: the result is built for racer 0); the others are slower autopilots, so racer 0 finishes
// first and spectates the rest. Headless and deterministic: fixed ticks, the spectate clock is stepped by hand.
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

export const SPECTATE_SCENARIO_NAMES = [
  "spectate: finished player cycles the cars still racing, auto-advance, back to the own car, own result",
];

/** Runs the spectate scenario when `filter` matches its name. */
export async function runSpectateScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const name = SPECTATE_SCENARIO_NAMES[0]!;
  if (filter && !name.toLowerCase().includes(filter.toLowerCase())) return [];
  const checks: Check[] = [];
  const ok = (n: string, cond: boolean, value = String(cond), expect = "true"): void => {
    checks.push({ name: n, ok: cond, value, expect });
  };
  const eq = (n: string, value: unknown, expect: unknown): void => {
    const v = JSON.stringify(value);
    const e = JSON.stringify(expect);
    checks.push({ name: n, ok: v === e, value: v, expect: e });
  };
  let error: string | undefined;
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    dummies: false,
    laps: 1,
    racers: [
      { name: "Own", control: "external", carClass: "striker" },
      { name: "Ann", control: "external", carClass: "striker" },
      { name: "Bo", control: "external", carClass: "striker" },
      { name: "Cy", control: "external", carClass: "striker" },
    ],
  });
  try {
    const d = session.debug;
    const { holdS, cooldownS } = TUNING.hud.spectate;
    const STEP = 0.25;
    // racer 0 fastest: it finishes first; the others well apart
    const speeds = [170, 130, 110, 90];
    speeds.forEach((v, i) => d.setRacerAutopilot(i, true, v));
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
    const viewIdx = (): number => (session.viewCar ? session.racers.indexOf(session.viewCar) : -1);

    // offline default: off; "auto" waits for the own racer to be done
    ok("offline: spectating is off by default", !session.spectating);
    eq("auto: not before the own racer is done", session.setSpectate("auto"), false);
    tick(2);
    ok("still off while the own car races", !session.spectating && session.spectateTarget === null);

    ok(
      "the own racer finishes",
      until(() => finished(0), 240),
    );
    tick(STEP); // one spectate update after the finish
    ok("auto: the view stays on the own car while its FINISH banner shows", !session.spectating && viewIdx() <= 0);
    // (the bots finish within the hold on this short lap, so the rest of the scenario starts it by hand right away;
    // the auto start after the hold is checked at the end, on a restarted race)
    session.setSpectate(true);
    ok("spectating started", session.spectating);
    const cands0 = [...session.spectateCandidates()];
    eq("candidates: the three others, by position", [...cands0].sort(), [1, 2, 3]);
    eq(
      "candidates are ordered by position",
      cands0,
      [...cands0].sort((a, b) => session.racePosition(session.racers[a]!) - session.racePosition(session.racers[b]!)),
    );
    eq("first target: the car right behind (P2)", session.spectateTarget, cands0[0]);
    eq("the view follows the target", viewIdx(), cands0[0]);

    // cycling
    tick(Math.max(STEP, cooldownS));
    ok("next", session.spectateCycle(1) && session.spectateTarget === cands0[1] && viewIdx() === cands0[1]);
    ok("a press inside the cooldown is ignored", !session.spectateCycle(1) && session.spectateTarget === cands0[1]);
    tick(Math.max(STEP, cooldownS));
    ok(
      "previous; a second press inside the cooldown is ignored",
      session.spectateCycle(-1) && !session.spectateCycle(-1),
    );
    eq("back on the first", session.spectateTarget, cands0[0]);
    tick(Math.max(STEP, cooldownS));
    session.spectateCycle(-1);
    eq("previous from the first wraps to the last", session.spectateTarget, cands0[cands0.length - 1]);

    // the watched car leaves (retired): held, then the next car by position (wrapping to the leader of the rest)
    const gone = session.spectateTarget!;
    session.retireRacer(gone);
    tick(STEP);
    ok("a retired car is no longer a candidate", !session.spectateCandidates().includes(gone));
    eq("held on the retired car during the hold", session.spectateTarget, gone);
    tick(holdS);
    const afterRetire = session.spectateTarget;
    ok(
      "after the hold: moved to a car still racing",
      afterRetire !== null && afterRetire !== gone && session.spectateCandidates().includes(afterRetire),
    );
    eq("wraps to the leader of the cars still racing", afterRetire, session.spectateCandidates()[0]);
    eq("the view follows", viewIdx(), afterRetire);

    // the watched car finishes: after the hold the next one
    const watched = afterRetire!;
    ok(
      "the watched car finishes",
      until(() => finished(watched), 240),
    );
    tick(STEP);
    eq("held on it right after its finish", session.spectateTarget, watched);
    tick(holdS + STEP);
    const lastOne = [1, 2, 3].find((i) => i !== gone && i !== watched)!;
    eq("auto-advance to the last car still racing", session.spectateTarget, lastOne);
    eq("still racing: one", session.spectateCandidates().length, 1);

    // the last one finishes: back to the own car (headless the own car is null: viewCar null), still spectating
    ok(
      "the last car finishes",
      until(() => finished(lastOne), 240),
    );
    tick(holdS + STEP);
    ok(
      "nobody left: the view is back on the own car",
      session.spectateTarget === null && session.viewCar === session.ownCar,
      `active ${session.spectating} target ${session.spectateTarget} view ${viewIdx()}`,
    );

    // the race ends (every seat finished or retired): spectating stops, the result is the own racer's
    ok(
      "the race result arrives",
      until(() => d.raceResult() !== null, 30),
    );
    tick(STEP);
    ok("spectating ends with the race", !session.spectating && session.viewCar === session.ownCar);
    const res = d.raceResult()!;
    const mine = session.resultFor(0);
    eq("result position is the own racer's (P1)", res.position, 1);
    eq(
      "the player row is the own racer",
      res.standings.filter((s) => s.isPlayer).map((s) => s.name),
      ["Own"],
    );
    eq("result equals the own racer's result", JSON.stringify(res), JSON.stringify(mine));
    eq("stats are the own racer's", res.myStats, mine?.myStats);

    // a restart turns it off; setSpectate(false) keeps it off; true starts it at once (debug), even while racing
    d.reset({ laps: 1 });
    ok("reset: off", !session.spectating && session.viewCar === session.ownCar);
    speeds.forEach((v, i) => d.setRacerAutopilot(i, true, v));
    tick(1);
    eq("debug: true starts at once while the own car races", session.setSpectate(true), true);
    ok("watching another car", session.spectateTarget !== null && session.spectateTarget !== 0);
    eq("false stops it", session.setSpectate(false), false);
    ok("back to the own car", session.viewCar === session.ownCar && session.spectateTarget === null);
    ok("off stays off when cycling", !session.spectateCycle(1));

    // auto, with the others far behind: the own FINISH banner holds the view, then spectating starts by itself
    d.reset({ laps: 1 });
    speeds.forEach((v, i) => d.setRacerAutopilot(i, true, i === 0 ? v : 40));
    session.setSpectate("auto");
    ok(
      "auto: the own racer finishes first",
      until(() => finished(0), 240),
    );
    tick(STEP);
    ok(
      "auto: the view stays on the own car right after its finish",
      !session.spectating && session.viewCar === session.ownCar,
    );
    tick(TUNING.hud.spectate.finishHoldS);
    ok("auto: spectating starts once the finish hold has passed", session.spectating && session.spectateTarget !== 0);
  } catch (e) {
    error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
  } finally {
    session.dispose();
  }
  return [{ name, ok: !error && checks.every((c) => c.ok), checks, error }];
}
