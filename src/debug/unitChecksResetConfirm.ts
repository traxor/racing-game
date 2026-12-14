// Unit suite: the reset confirmation reducer (src/input/resetConfirm.ts). Pure logic.
import { INITIAL_RESET_CONFIRM, ResetConfirm, resetArmedLeft, stepResetConfirm } from "../input/resetConfirm";
import type { ResetConfirmOptions, ResetConfirmState } from "../input/resetConfirm";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const OPTS: ResetConfirmOptions = { enabled: true, bypass: false, cancel: false, windowS: 3 };

/** Runs a script of [time, pressed] steps; returns the fire flag of each. */
function run(
  script: readonly (readonly [number, boolean])[],
  o: Partial<ResetConfirmOptions> = {},
): { fires: boolean[]; state: ResetConfirmState } {
  let state = INITIAL_RESET_CONFIRM;
  const fires: boolean[] = [];
  for (const [t, p] of script) {
    const r = stepResetConfirm(state, p, t, { ...OPTS, ...o });
    state = r.state;
    fires.push(r.fire);
  }
  return { fires, state };
}

function checks(r: UnitRecorder): void {
  r.eq(
    "one press only arms",
    run([
      [0, true],
      [0.1, false],
    ]).fires,
    [false, false],
  );
  r.ok(
    "armed after one press",
    resetArmedLeft(
      run([
        [0, true],
        [0.1, false],
      ]).state,
      0.5,
    ) > 2,
  );
  r.eq(
    "a second fresh press at 2.9 s fires",
    run([
      [0, true],
      [0.1, false],
      [2.9, true],
    ]).fires,
    [false, false, true],
  );
  const late = run([
    [0, true],
    [0.1, false],
    [3.1, true],
    [3.2, false],
  ]);
  r.eq("a second press at 3.1 s only re-arms", late.fires, [false, false, false, false]);
  r.ok("...and is armed again", resetArmedLeft(late.state, 3.3) > 2.5);
  r.eq(
    "a held button never fires",
    run([
      [0, true],
      [1, true],
      [2, true],
      [3.5, true],
    ]).fires,
    [false, false, false, false],
  );
  r.eq(
    "two presses fire once, held through the second",
    run([
      [0, true],
      [0.1, false],
      [1, true],
      [1.1, true],
      [1.2, false],
    ]).fires,
    [false, false, true, true, false],
  );
  r.ok(
    "firing disarms",
    resetArmedLeft(
      run([
        [0, true],
        [0.1, false],
        [1, true],
      ]).state,
      1.1,
    ) === 0,
  );
  r.eq(
    "after a fire the next press arms again",
    run([
      [0, true],
      [0.1, false],
      [1, true],
      [1.1, false],
      [2, true],
    ]).fires,
    [false, false, true, false, false],
  );
  r.eq(
    "cancel disarms",
    run([
      [0, true],
      [0.1, false],
    ]).fires.length === 2 &&
      (() => {
        let s = run([
          [0, true],
          [0.1, false],
        ]).state;
        s = stepResetConfirm(s, false, 0.5, { ...OPTS, cancel: true }).state;
        return [resetArmedLeft(s, 0.6), stepResetConfirm(s, true, 1, OPTS).fire];
      })(),
    [0, false],
  );
  r.eq(
    "bypass fires on the first press",
    run(
      [
        [0, true],
        [0.1, false],
      ],
      { bypass: true },
    ).fires,
    [true, false],
  );
  r.eq(
    "setting off fires on the first press",
    run(
      [
        [0, true],
        [0.1, false],
      ],
      { enabled: false },
    ).fires,
    [true, false],
  );
  const c = new ResetConfirm();
  c.filter(true, 0);
  c.filter(false, 0.1);
  r.ok("controller: armed left", c.armedLeft(1) > 1.9 && c.armedLeft(1) < 2.1);
  r.eq("controller: second press fires", c.filter(true, 2), true);
  r.eq(
    "controller: any source (same bit) counts",
    [c.filter(false, 2.1), c.filter(true, 2.2), c.filter(false, 2.3), c.filter(true, 3)],
    [false, false, false, true],
  );
}

export function resetConfirmSuites(): UnitSuite[] {
  return [{ name: "unit: reset confirm", run: checks }];
}
