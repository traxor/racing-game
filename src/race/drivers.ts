// Display names of the non-player cars (invented; the player is "You").
export const PLAYER_NAME = "You";

const DRIVER_NAMES = ["Kasper Voss", "Mara Okonkwo", "Dex Harlan", "Juno Ferreira", "Rio Castellan", "Tess Nakamura"];

/** Name of the i-th non-player car (0-based); unique for i < 6, then numbered. */
export function driverName(i: number): string {
  return DRIVER_NAMES[i] ?? `Driver ${i + 1}`;
}
