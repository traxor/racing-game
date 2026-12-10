// Unit suite: touch menu logic (turntable drag + idle resume, touch loading hints). Pure logic.
import { LOAD_HINTS, TOUCH_HINTS, hintAt, hintsFor } from "../ui/menu/loadHints";
import { TURNTABLE_IDLE_RESUME_S, TurntableSpin } from "../ui/menu/turntable";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function menuTouchChecks(r: UnitRecorder): void {
  const t = new TurntableSpin();
  t.advance(1, 0.4);
  r.ok("turntable auto-spins", Math.abs(t.yaw - 0.4) < 1e-9 && !t.held);
  t.drag(0.5);
  r.ok("drag adds yaw and holds the spin", Math.abs(t.yaw - 0.9) < 1e-9 && t.held);
  t.advance(1, 0.4);
  r.ok("no auto-spin while held", Math.abs(t.yaw - 0.9) < 1e-9);
  t.advance(TURNTABLE_IDLE_RESUME_S, 0.4);
  r.ok("spin resumes once the idle time is over", t.yaw > 0.9 && !t.held);
  t.drag(0);
  t.advance(TURNTABLE_IDLE_RESUME_S - 0.1, 0.4);
  r.ok("a drag restarts the idle time", t.held);

  const keyWord = /\b(press|hold)\b[^.]*\b(E|Q|C|R|RB|pad Y)\b/;
  r.ok(
    "touch hints name no keys",
    TOUCH_HINTS.every((h) => !keyWord.test(h) && !h.includes("(RB on a pad)")),
  );
  r.ok(
    "touch hints are distinct and non-empty",
    new Set(TOUCH_HINTS).size === TOUCH_HINTS.length && TOUCH_HINTS.length >= 8,
  );
  r.eq("hintsFor picks by input style", [hintsFor(true), hintsFor(false)], [TOUCH_HINTS, LOAD_HINTS]);
  r.eq(
    "hintAt wraps in a given list",
    [hintAt(TOUCH_HINTS.length, TOUCH_HINTS), hintAt(-1, TOUCH_HINTS)],
    [TOUCH_HINTS[0], TOUCH_HINTS[TOUCH_HINTS.length - 1]],
  );
}

export function menuTouchSuites(): UnitSuite[] {
  return [{ name: "unit: touch menu (turntable drag, touch hints)", run: menuTouchChecks }];
}
