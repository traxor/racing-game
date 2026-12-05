// Small async helpers of the test networking code (Node only).
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls `cond` every 10 ms; rejects after `timeoutMs`. */
export async function until(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > timeoutMs)
      throw new Error(`timeout (${Math.round(timeoutMs / 1000)} s) waiting for ${what}`);
    await sleep(10);
  }
}
