// Wall-clock limits in checks are tuned on an M-series Mac. Shared CI runners (GitHub Actions) are 2-3x slower, so
// limits scale by TIME_BUDGET_SCALE there: 3 when CI is set (GitHub sets CI=true), or RACING_TIME_SCALE when given.
// Local runs keep the strict limits. Only for timing checks: never scale a correctness threshold.

function envScale(): number {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (!env) return 1; // browser (window.__game.runScenarios)
  const explicit = Number(env.RACING_TIME_SCALE);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  return env.CI === "true" || env.CI === "1" ? 3 : 1;
}

export const TIME_BUDGET_SCALE = envScale();

/** A wall-clock limit in ms, scaled for slow CI runners. */
export function timeBudget(ms: number): number {
  return ms * TIME_BUDGET_SCALE;
}
