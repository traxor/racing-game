// When a race ends and what comes next (v0.48): pure and DOM-free, shared by RaceSession (offline and the server's
// authoritative race), the server's lobby and the client's HUD / menus.
//
// A race with bots no longer ends when the last human finishes: the finished humans spectate until every racer is done
// (`raceDone` with waitForBots), with a safety cap for a bot that never gets there (TUNING.race.botWaitS after the last
// human). Once only bots are left racing, the player (offline) or the host (online) may end it at once (`onlyBotsLeft`).
// After the results the next race starts by itself on the next map (`nextMapId`, online with the lobby's votes:
// `votedNextMap`).

/** What the race end needs of one racer. */
export interface EndRacer {
  /** Has a finish time. */
  finished: boolean;
  /** Retired or left the race (DNF): never waited for. */
  retired: boolean;
  /** An AI / autopilot bot (not a human, not a dummy). */
  bot: boolean;
}

const racing = (r: EndRacer): boolean => !r.finished && !r.retired;

/** Every human is done (finished or retired / left) and at least one bot is still racing. */
export function onlyBotsLeft(racers: readonly EndRacer[]): boolean {
  let bots = false;
  for (const r of racers) {
    if (!racing(r)) continue;
    if (!r.bot) return false;
    bots = true;
  }
  return bots;
}

/** Every human is done (finished or retired / left); true too when there are no humans at all. */
export function humansDone(racers: readonly EndRacer[]): boolean {
  return racers.every((r) => r.bot || !racing(r));
}

/**
 * The race is over: with `waitForBots` when nobody is racing any more; without (the old rule, sim scenarios and the
 * sandbox) when every human is done, or, with no human in the race, when every racer is.
 */
export function raceDone(racers: readonly EndRacer[], waitForBots: boolean): boolean {
  const anyHuman = racers.some((r) => !r.bot);
  if (waitForBots || !anyHuman) return racers.every((r) => !racing(r));
  return humansDone(racers);
}

/** The map after `current` in `order`, wrapping; the first map when `current` is not in the list (a dev map). */
export function nextMapId(order: readonly string[], current: string): string {
  if (order.length === 0) return current;
  const i = order.indexOf(current);
  return order[(i + 1) % order.length]!;
}

/**
 * The map the next race starts on: the one with the most votes (null = no vote; votes for maps not in `order` are
 * ignored), ties going to the one that comes first after `current` in `order`; with no vote, `nextMapId`.
 */
export function votedNextMap(order: readonly string[], current: string, votes: readonly (string | null)[]): string {
  const counts = new Map<string, number>();
  for (const v of votes) if (v !== null && order.includes(v)) counts.set(v, (counts.get(v) ?? 0) + 1);
  if (counts.size === 0) return nextMapId(order, current);
  const start = order.indexOf(current) + 1;
  let best: string | null = null;
  let bestN = 0;
  for (let k = 0; k < order.length; k++) {
    const id = order[(start + k) % order.length]!;
    const n = counts.get(id) ?? 0;
    if (n > bestN) {
      best = id;
      bestN = n;
    }
  }
  return best ?? nextMapId(order, current);
}
