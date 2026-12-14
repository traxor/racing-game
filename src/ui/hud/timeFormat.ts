// Pure helper for the running race clock in the HUD (the string itself comes from menuLogic `formatTime`).

/** The cells of a "m:ss.mmm" / "mm:ss.mmm" string: minute tens ("" below 10 min), minute ones, seconds tens / ones, the three decimals. Null if malformed. */
export function splitTimeCells(
  t: string,
): { m10: string; m1: string; s10: string; s1: string; d: [string, string, string] } | null {
  const mt = /^(\d*?)(\d):(\d)(\d)\.(\d)(\d)(\d)$/.exec(t);
  if (!mt) return null;
  return { m10: (mt[1] ?? "").slice(-1), m1: mt[2]!, s10: mt[3]!, s1: mt[4]!, d: [mt[5]!, mt[6]!, mt[7]!] };
}
