// The ?netstats readout's prediction part (v20 WP5): pure, so the numbers and the wording are unit-tested. The overlay
// (main.ts) samples the session's counters every 250 ms and this turns two samples into rates and text.

/** The counters the readout needs from `RaceSession.predictionStats()` / `nearStats()` / `NetClient.stats()`. */
export interface NetStatsSample {
  /** performance.now() of the sample, ms. */
  atMs: number;
  replays: number;
  hardReplays: number;
  correctionCount: number;
  lastCorrection: number;
  replayMs: number;
  lastReplayMs: number;
  aheadSnaps: number;
  /** Near cars simulated / selected right now. */
  nearSim: number;
  nearSelected: number;
  /** Cumulative late inputs the server reported, and keys stepped on the repeated input after a stall. */
  late: number;
  repeated: number;
}

/** What happened per second between two samples (0 when no time passed). */
export function netStatsRates(
  prev: NetStatsSample | null,
  cur: NetStatsSample,
): { corrPerS: number; replaysPerS: number } {
  if (!prev || cur.atMs <= prev.atMs) return { corrPerS: 0, replaysPerS: 0 };
  const dt = (cur.atMs - prev.atMs) / 1000;
  return {
    corrPerS: Math.max(0, cur.correctionCount - prev.correctionCount) / dt,
    replaysPerS: Math.max(0, cur.replays - prev.replays) / dt,
  };
}

/** Two short lines: the prediction numbers and the late-input numbers. */
export function netStatsPredictionText(prev: NetStatsSample | null, cur: NetStatsSample): string {
  const r = netStatsRates(prev, cur);
  const avg = cur.replays > 0 ? cur.replayMs / cur.replays : 0;
  const cm = (m: number): string => (m * 100).toFixed(m >= 0.1 ? 0 : 1);
  return (
    `predicted  corr ${r.corrPerS.toFixed(1)}/s (last ${cm(cur.lastCorrection)} cm)  ` +
    `replays ${cur.replays} (${r.replaysPerS.toFixed(1)}/s, hard ${cur.hardReplays}, ahead snaps ${cur.aheadSnaps})  ` +
    `replay ${cur.lastReplayMs.toFixed(1)} ms (avg ${avg.toFixed(1)})  near ${cur.nearSim}/${cur.nearSelected}  ` +
    `late ${cur.late} (repeated ${cur.repeated})`
  );
}

/** v23: the live tethers, smoke volumes and lying chains the client holds ("" when there are none, so the line stays out of the way). */
export function netStatsWorldText(tethers: number, smoke: number, chains: number): string {
  if (tethers + smoke + chains <= 0) return "";
  return `v23  tethers ${tethers}  smoke ${smoke}  chains ${chains}`;
}
