// Plays a ScenarioDef against a ScenarioTarget. Passive and DOM-free: the owner advances time (headless:
// target-specific advance; browser: the render loop) and calls update() after every tick or frame. Owned by the lead.
import type { Check, ScenarioResult } from "../debug/scenarios";
import { checkName, evalCheck, resolvePath } from "./scenario";
import type { ScenarioCheck, ScenarioDef, ScenarioProbe, ScenarioStep, ScenarioTarget } from "./scenario";

interface CheckState {
  check: ScenarioCheck;
  /** Settled result (once checks and failed "always" checks), or null while pending / still holding. */
  settled: Check | null;
  /** "always": the last value seen (reported if it never failed). */
  last?: unknown;
}

const show = (v: unknown): string =>
  typeof v === "number"
    ? Number.isInteger(v)
      ? String(v)
      : v.toFixed(3)
    : v === undefined
      ? "missing"
      : JSON.stringify(v);

/** A probe value that says "not measured on this target" (NetProbe.replicaErrorM = -1, e.g. in the browser): the
 *  check is skipped (reported ok, value "not measured") instead of failing. */
const notMeasured = (path: string, v: unknown): boolean => v === -1 && path.endsWith(".replicaErrorM");

function settle(c: ScenarioCheck, v: unknown): Check {
  if (notMeasured(c.path, v))
    return { name: checkName(c), ok: true, value: "not measured here (skipped)", expect: expectText(c) };
  return { name: checkName(c), ok: evalCheck(c, v), value: show(v), expect: expectText(c) };
}

function expectText(c: ScenarioCheck): string {
  return c.op === "between" && Array.isArray(c.value)
    ? `${c.value[0]} .. ${c.value[1]}`
    : `${c.op} ${JSON.stringify(c.value)}`;
}

export class ScenarioRunner {
  /** Index of the next step to apply (steps are sorted by time). */
  nextStep = 0;
  /** Steps applied so far, with the race time they actually ran at (for the timeline). */
  readonly applied: { step: ScenarioStep; time: number }[] = [];
  private readonly checks: CheckState[];
  /** car -> race time its "input" step ends. */
  private readonly releases = new Map<number, number>();
  private finished = false;
  private lastProbe: ScenarioProbe | null = null;

  constructor(
    readonly def: ScenarioDef,
    readonly target: ScenarioTarget,
  ) {
    this.checks = def.checks.map((check) => ({ check, settled: null }));
  }

  get done(): boolean {
    return this.finished;
  }

  /** The latest probe update() took (null before the first update). */
  get probe(): ScenarioProbe | null {
    return this.lastProbe;
  }

  /** Applies due steps and input releases, evaluates due checks; ends the run at `duration` or once every racer
   *  finished. No-op once done. */
  update(): void {
    if (this.finished) return;
    const now = this.target.now();
    // Steps (and input releases) are handed over leadSeconds early with their scheduled time (see ScenarioTarget).
    const horizon = now + (this.target.leadSeconds ?? 0);
    for (const [car, until] of [...this.releases]) {
      if (horizon >= until) {
        this.releases.delete(car);
        this.target.apply({ do: "release", car }, until);
      }
    }
    const steps = this.def.steps;
    while (this.nextStep < steps.length && steps[this.nextStep]!.at <= horizon) {
      const step = steps[this.nextStep++]!;
      this.target.apply(step, step.at);
      if (step.do === "input") this.releases.set(step.car, Math.max(step.at, now) + step.seconds);
      this.applied.push({ step, time: now });
    }
    const probe = this.target.probe();
    this.lastProbe = probe;
    // Checks go by the time the probe was taken (the same as now() except in the browser's online target).
    const t = this.target.probeTime ? this.target.probeTime(probe) : now;
    for (const st of this.checks) {
      if (st.settled) continue;
      const c = st.check;
      if (c.at === "always") {
        const v = resolvePath(probe, c.path);
        st.last = v;
        if (!notMeasured(c.path, v) && !evalCheck(c, v))
          st.settled = {
            name: checkName(c),
            ok: false,
            value: `${show(v)} at t=${t.toFixed(2)}`,
            expect: expectText(c),
          };
      } else if (typeof c.at === "number" && t >= c.at) {
        st.settled = settle(c, resolvePath(probe, c.path));
      }
    }
    const allFinished = probe.racers.length > 0 && probe.racers.every((r) => r.finished);
    if (t >= this.def.duration || allFinished) this.end(probe);
  }

  /** Adds a check to the running scenario (also appended to def.checks). A timed check already in the past settles on
   *  the next update; after the run ended it settles immediately against the last probe. */
  addCheck(check: ScenarioCheck): void {
    this.def.checks.push(check);
    const st: CheckState = { check, settled: null };
    this.checks.push(st);
    if (this.finished && this.lastProbe) {
      const v = resolvePath(this.lastProbe, check.path);
      st.settled = settle(check, v);
    }
  }

  /** Removes check i (index into def.checks). */
  removeCheck(i: number): void {
    if (i < 0 || i >= this.checks.length) return;
    this.checks.splice(i, 1);
    this.def.checks.splice(i, 1);
  }

  /** Ends the run now (evaluates "end" checks; timed checks not reached yet fail). Idempotent. */
  stop(): ScenarioResult {
    if (!this.finished) this.end(this.target.probe());
    return this.result();
  }

  /** Current results: settled checks, pending ones reported as pending (not ok). */
  result(error?: string): ScenarioResult {
    const checks: Check[] = this.checks.map(
      (st) =>
        st.settled ?? {
          name: checkName(st.check),
          ok: false,
          value: st.check.at === "always" ? show(st.last) : "pending",
          expect: expectText(st.check),
        },
    );
    return { name: this.def.name, ok: this.finished && !error && checks.every((c) => c.ok), checks, error };
  }

  private end(probe: ScenarioProbe): void {
    this.lastProbe = probe;
    for (const [car] of this.releases) this.target.apply({ do: "release", car });
    this.releases.clear();
    for (const st of this.checks) {
      if (st.settled) continue;
      const c = st.check;
      if (c.at === "always") {
        st.settled = notMeasured(c.path, st.last)
          ? settle(c, st.last)
          : { name: checkName(c), ok: true, value: show(st.last), expect: expectText(c) };
      } else if (c.at === "end") {
        st.settled = settle(c, resolvePath(probe, c.path));
      } else {
        st.settled = { name: checkName(c), ok: false, value: "not reached", expect: expectText(c) };
      }
    }
    this.finished = true;
  }
}
