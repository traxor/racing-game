// unit: what the end of an offline race does (ui/menu/resultsActions.ts, MenuUi.resultsScreen, App.bankBeforeLeaving): the results
// put the focus on the button that goes on, a key held from the race presses nothing, and leaving a race that is already
// finished keeps its record, cup points and cash.
import type { RaceResult, RaceSetup } from "../app/AppState";
import { nextRaceStamp, raceCashKey } from "../app/raceCash";
import { applyRace, newCupRun } from "../race/cup";
import type { CupRun } from "../race/cup";
import { getCup } from "../race/cups";
import { ConfirmGuard, RESULTS_GUARD_MS, resultsPrimary } from "../ui/menu/resultsActions";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const STATS = { dealt: 0, wrecks: 0, taken: 0, hits: 0, blocked: 0, selfDamage: 0, wrecked: 0, byWeapon: {} };
const RESULT = (mapId = "pinewood-ridge"): RaceResult => ({
  mapId,
  laps: 2,
  totalTime: 100,
  bestLap: 49,
  lapTimes: [51, 49],
  position: 1,
  standings: ["You", "Ann"].map((name, i) => ({
    position: i + 1,
    name,
    isPlayer: i === 0,
    finished: i === 0,
    totalTime: i === 0 ? 100 : null,
    bestLap: 49 + i,
    lapsCompleted: 2 - i,
    gap: "",
    stats: STATS,
  })),
  myStats: STATS,
});
const CUP = getCup("rookie")!;
const newRun = (): CupRun =>
  newCupRun(CUP, { runId: "r1", fieldSeed: 7, botNames: ["Ann"], difficulty: "medium", carClass: "striker" });

// ---------------------------------------------------------------------------------------------------- the results' buttons

/** Just enough of an element for the menu's `h()`: a tree with attributes. */
class FakeEl {
  className = "";
  textContent = "";
  readonly attrs: Record<string, string> = {};
  readonly children: (FakeEl | string)[] = [];
  readonly style: Record<string, unknown> = { setProperty: () => undefined };
  readonly dataset: Record<string, string> = {};
  readonly classList = {
    add: () => undefined,
    remove: () => undefined,
    toggle: () => undefined,
    contains: () => false,
  };
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }
  append(...c: (FakeEl | string)[]): void {
    this.children.push(...c);
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  replaceChildren(...c: (FakeEl | string)[]): void {
    this.children.splice(0, this.children.length, ...c);
  }
  addEventListener(): void {}
  get buttons(): FakeEl[] {
    const kids = this.children.filter((c): c is FakeEl => typeof c !== "string");
    return [...(this.tag === "button" ? [this] : []), ...kids.flatMap((c) => c.buttons)];
  }
}

async function focus(r: UnitRecorder): Promise<void> {
  const g = globalThis as { document?: unknown };
  const had = "document" in g;
  const before = g.document;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  try {
    const { MenuUi } = await import("../ui/menu/MenuUi");
    const run0 = newRun();
    const cupOf = (races: number): CupRun => {
      let run = run0;
      for (let i = 0; i < races; i++) run = applyRace(run, RESULT(CUP.mapIds[i]), i);
      return run;
    };
    const open = (o: { online?: boolean; next?: boolean; cup?: CupRun }): { focus: string; primary: string } => {
      const ui = Object.create(MenuUi.prototype) as { resultsScreen(res: RaceResult, online: boolean): unknown };
      const setup = { mapId: "pinewood-ridge", laps: 2, mode: "singlePlayer", color: [1, 0, 0] };
      Object.assign(ui, {
        app: {
          state: { kind: "results", setup },
          nextRaceSetup: () => (o.next === false ? null : setup),
          nextRaceAt: null,
          resultsToLobbyAt: null,
          debug: true,
          settings: {},
          sessionCar: { carClass: "striker" },
          sessionCarClass: "striker",
        },
      });
      const res: RaceResult = { ...RESULT(), ...(o.cup ? { cup: { run: o.cup, before: run0 } } : {}) } as RaceResult;
      const root = ui.resultsScreen(res, o.online ?? false) as FakeEl;
      const ids = (f: (b: FakeEl) => boolean): string => root.buttons.filter(f).map((b) => b.attrs["data-fid"]).join(); // prettier-ignore
      return {
        focus: ids((b) => "data-autofocus" in b.attrs),
        primary: ids((b) => b.className.includes("btn--primary")),
      };
    };
    const races = CUP.mapIds.length;
    for (const [name, o, want] of [
      ["a single race", {}, "next"],
      ["a single race with no next one", { next: false }, "restart"],
      ["a cup with races left", { cup: cupOf(1) }, "next"],
      ["a finished cup", { cup: cupOf(races) }, "play-again"],
      ["an online race", { online: true }, "lobby"],
    ] as const) {
      const got = open(o);
      r.eq(`${name}: the focus is on`, got.focus, want);
      r.eq(`${name}: ... the one primary button`, got.primary, want);
    }
  } finally {
    if (had) g.document = before;
    else delete g.document;
  }
  r.eq("primary: online first", resultsPrimary({ online: true, next: true, cupOver: true }), "lobby");
}

function heldKeys(r: UnitRecorder): void {
  const g = new ConfirmGuard();
  const t0 = 10_000;
  g.opened(t0);
  r.ok("a key held since the race repeats: no", !g.down(true, t0 + 30));
  r.ok("... however long it is held", !g.down(true, t0 + 5 * RESULTS_GUARD_MS));
  r.ok("... nor when it comes up", !g.up());
  r.ok("then a new press counts", g.down(false, t0 + 5 * RESULTS_GUARD_MS + 1) && g.up());
  g.opened(t0);
  r.ok("a press right as the results open: no", !g.down(false, t0 + RESULTS_GUARD_MS - 1));
  r.ok("... nor its repeats later", !g.down(true, t0 + RESULTS_GUARD_MS + 500) && !g.up());
  r.ok("a press after that counts", g.down(false, t0 + RESULTS_GUARD_MS + 600));
  r.ok("a key that only comes up here does nothing", g.up() && !g.up());
}

// ------------------------------------------------------------------------------------------------ leaving a finished race

async function leaving(r: UnitRecorder): Promise<void> {
  const { App } = await import("../app/App");
  const proto = App.prototype as unknown as {
    restart(): Promise<void>;
    quitToMenu(): void;
    showMenu(): void;
  };
  let stamp = 5_000_000; // each stand-in race is a new one: its own cash key
  const make = (
    kind: "race" | "paused" | "results",
    done: boolean,
    over: Partial<RaceSetup> = {},
    cup: CupRun | null = null,
  ) => {
    const log: string[] = [];
    const paid: string[] = [];
    let left = done ? RESULT(cup ? CUP.mapIds[0] : undefined) : null;
    const setup = { mapId: "pinewood-ridge", laps: 2, mode: "singlePlayer", color: [1, 0, 0], bots: { count: 1, difficulty: "medium" }, ...over }; // prettier-ignore
    stamp = nextRaceStamp(stamp, 0);
    const app = Object.assign(Object.create(App.prototype) as object, {
      _state: { kind, setup },
      _session: {
        map: { id: setup.mapId },
        settle: () => {
          const res = left;
          left = null;
          if (res) log.push("settle");
          return res;
        },
        restartInPlace: () => void log.push("restart"),
      },
      _sandbox: null,
      _cupRun: cup,
      raceToken: 0,
      raceStartedAt: stamp,
      loadProfiler: { abort: () => undefined },
      frameClock: { reset: () => undefined },
      dynRes: { reset: () => undefined },
      dispatch: (e: { type: string }) => void log.push(e.type),
      disposeSession: () => void log.push("dispose"),
      dropNet: () => undefined,
      cancelNextRace: () => undefined,
      awardCash: (key: string, lines: readonly { amount?: number }[]) => {
        paid.push(key);
        return { key, lines, total: lines.length, balance: 0 };
      },
    }) as unknown as { _cupRun: CupRun | null; raceStartedAt: number };
    return { app, log, paid, key: raceCashKey("pinewood-ridge", stamp) };
  };

  const quit = make("paused", true);
  proto.quitToMenu.call(quit.app);
  r.eq("quit after the finish: the race is paid", quit.paid, [quit.key]);
  r.eq("... before the session goes", quit.log, ["settle", "dispose", "quit"]);
  const menu = make("race", true);
  proto.showMenu.call(menu.app);
  r.eq("to the menu: the same", menu.paid, [menu.key]);
  const again = make("paused", true);
  await proto.restart.call(again.app);
  r.eq("restart after the finish: paid under the old race's key", again.paid, [again.key]);
  r.eq("... then the new race", again.log, ["settle", "restart", "restart", "raceReady"]);
  r.ok("... which has its own key", again.app.raceStartedAt > stamp);

  const early = make("paused", false);
  proto.quitToMenu.call(early.app);
  r.eq("quit while still driving: nothing", [early.paid, early.log], [[], ["dispose", "quit"]]);
  const shown = make("results", true);
  proto.quitToMenu.call(shown.app);
  r.eq("quit from the results: nothing twice", shown.paid, []);
  for (const mode of ["tutorial", "sandbox", "multiplayer"] as const) {
    const other = make("paused", true, { mode });
    proto.quitToMenu.call(other.app);
    r.eq(`${mode}: not banked here`, other.paid, []);
  }

  const run = newRun();
  const inCup = { cup: { cupId: run.cupId, raceIndex: 0 } } as unknown as Partial<RaceSetup>;
  const leave = make("paused", true, inCup, run);
  proto.quitToMenu.call(leave.app);
  r.eq("leave a cup after the finish: the race is scored", [leave.app._cupRun?.raceIndex, leave.paid.length], [1, 1]);
  const redo = make("paused", true, inCup, run);
  await proto.restart.call(redo.app);
  r.eq("restart a cup race: paid, and the new run is the one that scores", [redo.app._cupRun?.raceIndex, redo.paid.length], [0, 1]); // prettier-ignore
}

export function resultsSuites(): UnitSuite[] {
  return [
    { name: "unit: results focus the button that goes on", run: focus },
    { name: "unit: results ignore a key held from the race", run: heldKeys },
    { name: "unit: leaving a finished race keeps its rewards", run: leaving },
  ];
}
