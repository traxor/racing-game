// Unit suites: tutorial app state machine, settings, menu (WP4). Pure logic.
import type { AppState, RaceResult, RaceSetup } from "../app/AppState";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { isOnlineSetup, transition } from "../app/appStateMachine";
import type { AppEvent } from "../app/appStateMachine";
import { parseSettings } from "../app/Settings";
import { TUTORIAL_MAP_ID } from "../maps";
import { TUTORIAL_STEPS } from "../tutorial/script";
import { chapterMarks } from "../ui/menu/menuLogic";
import type { UnitSuite } from "./unitChecks";

export function tutorialAppSuites(): UnitSuite[] {
  return [
    {
      name: "unit: tutorial app state machine",
      run: (r) => {
        const tut: RaceSetup = { mapId: TUTORIAL_MAP_ID, laps: 1, mode: "tutorial", carClass: "striker" };
        const sp: RaceSetup = { mapId: "pinewood-ridge", laps: 3, mode: "singlePlayer" };
        const result = { totalTime: 1, lapTimes: [1], position: 1 } as unknown as RaceResult;
        const run = (s: AppState, ...ev: AppEvent[]): AppState => ev.reduce((st, e) => transition(st, e), s);
        const menu: AppState = { kind: "menu", screen: "main" };
        const done = ["1.1", "1.2"];

        r.eq("start -> loading", run(menu, { type: "startRace", setup: tut }), { kind: "loading", setup: tut });
        r.eq("loading -> race", run(menu, { type: "startRace", setup: tut }, { type: "raceReady" }), {
          kind: "race",
          setup: tut,
        });
        r.eq("loadFailed -> main menu", run(menu, { type: "startRace", setup: tut }, { type: "loadFailed" }), {
          kind: "menu",
          screen: "main",
        });
        const race = run(menu, { type: "startRace", setup: tut }, { type: "raceReady" });
        r.eq(
          "finish in tutorial -> tutorialDone with completed",
          run(race, { type: "finish", result, completed: done }),
          {
            kind: "tutorialDone",
            setup: tut,
            completed: done,
          },
        );
        r.eq("finish without completed -> empty list", run(race, { type: "finish", result }), {
          kind: "tutorialDone",
          setup: tut,
          completed: [],
        });
        r.eq(
          "finish in singlePlayer still -> results",
          run({ kind: "race", setup: sp }, { type: "finish", result, completed: done }),
          {
            kind: "results",
            setup: sp,
            result,
          },
        );
        const td = run(race, { type: "finish", result, completed: done });
        r.eq("restart from tutorialDone -> loading", run(td, { type: "restart" }), { kind: "loading", setup: tut });
        r.eq("restart from race -> loading", run(race, { type: "restart" }), { kind: "loading", setup: tut });
        r.eq("restart from paused -> loading", run(race, { type: "pause" }, { type: "restart" }), {
          kind: "loading",
          setup: tut,
        });
        r.eq("quit from tutorialDone -> main menu", run(td, { type: "quit" }), { kind: "menu", screen: "main" });
        r.eq("showMenu from tutorialDone", run(td, { type: "showMenu", screen: "singlePlayer" }), {
          kind: "menu",
          screen: "singlePlayer",
        });
        r.eq("pause in tutorial", run(race, { type: "pause" }), { kind: "paused", setup: tut, screen: "pause" });
        r.eq("resume in tutorial", run(race, { type: "pause" }, { type: "resume" }), race);
        r.eq(
          "pause settings round trip",
          run(race, { type: "pause" }, { type: "openPauseSettings" }, { type: "closePauseSettings" }),
          { kind: "paused", setup: tut, screen: "pause" },
        );
        r.eq("finish while paused is ignored", run(race, { type: "pause" }, { type: "finish", result }).kind, "paused");
        r.same("tutorialDone ignores finish", transition(td, { type: "finish", result }), td);
        r.same("tutorialDone ignores resume", transition(td, { type: "resume" }), td);
        r.ok("isOnlineSetup false for tutorial", !isOnlineSetup(tut));
      },
    },
    {
      name: "unit: tutorial app settings",
      run: (r) => {
        const parse = (o: Record<string, unknown>): ReturnType<typeof parseSettings> =>
          parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, ...o }));
        const noKey = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
        delete noKey.tutorialDone;
        r.ok("default is false", DEFAULT_SETTINGS.tutorialDone === false);
        r.ok("missing -> false", parseSettings(JSON.stringify(noKey)).tutorialDone === false);
        r.ok("null storage -> false", parseSettings(null).tutorialDone === false);
        r.ok("true kept", parse({ tutorialDone: true }).tutorialDone === true);
        r.ok("false kept", parse({ tutorialDone: false }).tutorialDone === false);
        for (const bad of ["yes", 1, null, [], {}])
          r.ok(`garbage ${JSON.stringify(bad)} -> false`, parse({ tutorialDone: bad }).tutorialDone === false);
      },
    },
    {
      name: "unit: tutorial app menu logic",
      run: (r) => {
        const steps = [
          { id: "a", chapter: 1 },
          { id: "b", chapter: 1 },
          { id: "c", chapter: 2 },
        ];
        r.eq(
          "all done -> ticks",
          [...chapterMarks(steps, ["a", "b", "c"])],
          [
            [1, "done"],
            [2, "done"],
          ],
        );
        r.eq(
          "one skipped -> dot",
          [...chapterMarks(steps, ["a", "c"])],
          [
            [1, "partial"],
            [2, "done"],
          ],
        );
        r.eq(
          "nothing done -> dots",
          [...chapterMarks(steps, [])],
          [
            [1, "partial"],
            [2, "partial"],
          ],
        );
        const real = chapterMarks(
          TUTORIAL_STEPS,
          TUTORIAL_STEPS.map((s) => s.id),
        );
        r.ok(
          "every script step done -> all seven chapters ticked",
          real.size === 7 && [...real.values()].every((m) => m === "done"),
        );
      },
    },
  ];
}
