// The AI opponents of an offline race: invented names, a spread of car classes and paints, all from one seed.
// Pure and DOM-free (the menu / App picks the seed; the same seed always gives the same field).
import { botTune } from "../ai/skill";
import { isBotDifficulty } from "../ai/types";
import type { BotDifficulty } from "../ai/types";
import { mulberry32 } from "../core/rng";
import { CAR_CLASSES } from "../vehicle/CarClass";
import { isStockTune } from "../vehicle/carTune";
import { PAINT_SWATCHES, sameColor } from "../vehicle/paintSwatches";
import type { LinearColor } from "../vehicle/paintSwatches";
import { botLookRng, randomCarLook } from "../vehicle/carLook";
import type { RacerSpec } from "../types";
import { PLAYER_NAME, pickDriverName } from "./drivers";

export const MAX_RACERS = 8;
export const MAX_BOTS = MAX_RACERS - 1;
export const DEFAULT_BOT_COUNT = 5;
export const DEFAULT_BOT_DIFFICULTY: BotDifficulty = "medium";

/** A stored / typed bot count: an integer clamped to 0..MAX_BOTS, the default when it is not a finite number. */
export function sanitizeBotCount(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return DEFAULT_BOT_COUNT;
  return Math.min(MAX_BOTS, Math.max(0, Math.round(v)));
}

export function sanitizeBotDifficulty(v: unknown): BotDifficulty {
  return isBotDifficulty(v) ? v : DEFAULT_BOT_DIFFICULTY;
}

function shuffled<T>(items: readonly T[], rnd: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * `count` "ai" racers. Classes and paints are dealt from shuffled decks, so a field is varied (every class shows up
 * before one repeats, and paints repeat only after all are used); no bot wears the player's paint.
 */
export function buildBotRacers(
  count: number,
  difficulty: BotDifficulty,
  seed: number,
  playerColor?: LinearColor,
  /** Names fixed at setup (the App's bot names): bot i is `names[i]`. Without them the seeded pick below stands. */
  names?: readonly string[],
  /** Upgrades on (the race setup toggle): every bot drives its difficulty's tune (`botTune`); off = the plain / assisted car. */
  upgrades = false,
): RacerSpec[] {
  const n = sanitizeBotCount(count);
  const tune = upgrades ? botTune(sanitizeBotDifficulty(difficulty)) : null;
  const rnd = mulberry32(seed >>> 0);
  const swatches = PAINT_SWATCHES.filter((s) => !playerColor || !sameColor(s.color, playerColor));
  const taken = new Set<string>([PLAYER_NAME]);
  let classDeck: (typeof CAR_CLASSES)[number][] = [];
  let paintDeck: typeof swatches = [];
  const out: RacerSpec[] = [];
  for (let i = 0; i < n; i++) {
    if (classDeck.length === 0) classDeck = shuffled(CAR_CLASSES, rnd);
    if (paintDeck.length === 0) paintDeck = shuffled(swatches, rnd);
    const picked = pickDriverName(rnd(), taken); // always drawn: the class / paint deals keep their sequence
    const given = names?.[i];
    const name = given && !taken.has(given) ? given : picked;
    taken.add(name);
    const carClass = classDeck.pop()!;
    const color: [number, number, number] = [...paintDeck.pop()!.color];
    out.push({
      name,
      control: "ai",
      carClass,
      color,
      // v37 WP5: a seeded cosmetic look (its own rng per bot: the name / class / paint deals above keep their sequence)
      look: randomCarLook(botLookRng(seed, i), carClass, color),
      ai: { difficulty: sanitizeBotDifficulty(difficulty) },
      ...(tune && !isStockTune(tune) ? { tune } : {}),
    });
  }
  return out;
}

/**
 * The bot field of an offline setup: the setup's `dealSeed` (a Grand Prix: the same classes, paints and looks every race)
 * or else a fresh seed from `freshSeed` (app code passes Math.random based; the sim never gets here).
 */
export function dealBots(
  bots: { count: number; difficulty: BotDifficulty; names?: readonly string[]; dealSeed?: number },
  playerColor: LinearColor | undefined,
  freshSeed: () => number,
  upgrades = false,
): RacerSpec[] {
  const seed = bots.dealSeed !== undefined ? bots.dealSeed : freshSeed();
  return buildBotRacers(bots.count, bots.difficulty, seed, playerColor, bots.names, upgrades);
}
