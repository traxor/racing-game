// Display names of the non-player cars (invented; the player is "You").
export const PLAYER_NAME = "You";

export const DRIVER_NAMES = [
  "Kasper Voss",
  "Mara Okonkwo",
  "Dex Harlan",
  "Juno Ferreira",
  "Rio Castellan",
  "Tess Nakamura",
  "Odin Brandt",
  "Sable Quinn",
];

/** Name of the i-th non-player car (0-based); unique for i < 8, then numbered. */
export function driverName(i: number): string {
  return DRIVER_NAMES[i] ?? `Driver ${i + 1}`;
}

/** A seeded pick of a driver name not in `taken` (`rnd` in [0, 1)); numbered once the list is used up. */
export function pickDriverName(rnd: number, taken: ReadonlySet<string>): string {
  const free = DRIVER_NAMES.filter((n) => !taken.has(n));
  if (free.length > 0) return free[Math.min(free.length - 1, Math.floor(rnd * free.length))]!;
  for (let n = taken.size + 1; ; n++) if (!taken.has(`Driver ${n}`)) return `Driver ${n}`;
}
