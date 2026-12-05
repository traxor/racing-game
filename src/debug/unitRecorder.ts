// Tiny recorder for the pure-logic unit suites (unitChecks*.ts): collects Checks like the scenario Recorder.
import type { Check } from "./scenarios";

const show = (v: unknown): string => {
  if (v === undefined) return "undefined";
  if (typeof v === "number") return String(v);
  try {
    return JSON.stringify(v) ?? typeof v;
  } catch {
    return typeof v;
  }
};

export class UnitRecorder {
  readonly checks: Check[] = [];
  ok(name: string, cond: boolean, value = String(cond), expect = "true"): void {
    this.checks.push({ name, ok: cond, value, expect });
  }
  /** Deep-ish equality through JSON (key order matters; fine for the small plain objects checked here). */
  eq(name: string, got: unknown, want: unknown): void {
    const g = show(got);
    const w = show(want);
    this.checks.push({ name, ok: g === w, value: g, expect: w });
  }
  /** Same object (reference) equality. */
  same(name: string, got: unknown, want: unknown): void {
    this.checks.push({ name, ok: got === want, value: show(got), expect: "same object" });
  }
  near(name: string, got: number, want: number, eps = 1e-6): void {
    this.checks.push({ name, ok: Math.abs(got - want) <= eps, value: String(got), expect: `${want} +-${eps}` });
  }
  range(name: string, got: number, min: number, max: number): void {
    this.checks.push({
      name,
      ok: Number.isFinite(got) && got >= min && got <= max,
      value: String(got),
      expect: `${min} .. ${max}`,
    });
  }
  /** fn must throw; `contains` must appear in the message. */
  throws(name: string, fn: () => unknown, contains?: string): void {
    let msg: string | null = null;
    try {
      fn();
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    const ok = msg !== null && (contains === undefined || msg.includes(contains));
    this.checks.push({
      name,
      ok,
      value: msg === null ? "did not throw" : msg.slice(0, 160),
      expect: contains ? `throws "${contains}"` : "throws",
    });
  }
}
