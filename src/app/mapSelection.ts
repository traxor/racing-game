// Which map the Single Player screen has selected: pure rules for App and MenuUi.

/** The selection after a race starts on `started`: only a listed map may become the selection (the hidden tutorial map and a
 *  sandbox's dev map must not replace the player's pick), otherwise it stays. */
export function selectionAfterStart(listed: readonly string[], current: string, started: string): string {
  return listed.includes(started) ? started : current;
}

/** The laps the setup shows for `map`: the last race's laps when it was on this map, else the map's default. */
export function lapsForMap(
  map: { id: string; defaultLaps: number } | undefined,
  lastMapId: string | undefined,
  lastLaps: number,
): number {
  return map && map.id === lastMapId ? lastLaps : (map?.defaultLaps ?? 3);
}
