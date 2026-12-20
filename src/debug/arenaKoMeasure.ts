// The arena KO-rate measurement (v0.60.1, docs/PLAN-v40-battle-arena.md "KO rate"): one headless Scrapyard match of AI bots, with the
// numbers the probe `scripts/probes/arenaKoRate.ts` prints and the `arena:` KO-rate scenario pins. Sim only, read-only.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { BotDifficulty } from "../ai/types";

export interface KoMatch {
  seed: number;
  kos: number;
  /** Wrecks the safe zone caused (no weapon, no crash: a "world" wreck nobody is credited with). */
  zoneDeaths: number;
  firstKoS: number; // -1: none
  endS: number;
  dealtPerMin: Record<string, number>;
  otherPerMin: number; // crashes, world, hazards (taken - dealt - self)
  selfPerMin: number;
  /** Share of bot-seconds with the nearest living enemy within 30 / 60 / 100 m. */
  near30: number;
  near60: number;
  near100: number;
  armedShare: number; // share of bot-seconds with at least one item mounted
  fired: number;
  /** Share of bot-seconds each item sat mounted. */
  held: Record<string, number>;
  firedBy: Record<string, number>;
}

export async function runKoMatch(
  wasmBinary: ArrayBuffer,
  engine: NullEngine,
  o: {
    mode: "koRace" | "lastStanding";
    difficulty: BotDifficulty;
    bots: number;
    seconds: number;
    lives: number;
    seed: number;
    endReport?: boolean;
    /** Print every racer's state every 10 s from this match second (diagnosis). */
    traceFromS?: number;
  },
): Promise<KoMatch> {
  const DT = TUNING.sim.fixedDt;
  const session = await RaceSession.create({
    engine,
    map: getMap("scrapyard")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    gameMode: o.mode,
    arena: { lives: o.lives, durationS: o.seconds },
    rngSeed: 1000 + o.seed * 7919,
    gridSeed: 77 + o.seed,
    racers: Array.from({ length: o.bots }, (_, i) => ({
      name: `B${i}`,
      control: "ai" as const,
      carClass: CAR_CLASSES[(i + o.seed) % CAR_CLASSES.length]!,
      ai: { difficulty: o.difficulty },
    })),
  });
  const d = session.debug;
  d.reset();
  const rules = session.arenaMatch!.rules;
  let zoneDeaths = 0;
  session.onWreckResolved((e) => {
    if (e.cause === "world" && e.killer < 0) zoneDeaths++;
  });
  let firstKo = -1;
  let t = 0;
  let samples = 0;
  let n30 = 0;
  let n60 = 0;
  let n100 = 0;
  let armed = 0;
  const heldN: Record<string, number> = {};
  const cap = o.mode === "lastStanding" ? TUNING.arena.capS : o.seconds;
  for (; t < cap + 5; t += DT) {
    d.advance(DT);
    if (o.traceFromS !== undefined && t >= o.traceFromS && Math.round(t / DT) % 300 === 0) {
      console.log(
        `  t=${t.toFixed(0)}: ` +
          session.cars
            .slice(0, o.bots)
            .map((c, i) => {
              const r = rules.racers[i]!;
              return r.out
                ? `${i}:out`
                : `${i}:L${r.lives} ${session.botOf(i)?.arena?.state ?? "-"}/${session.botOf(i)?.arena?.drive ?? "-"} hp${Math.round((c.health / c.spec.damage.maxHealth) * 100)} (${c.position.x.toFixed(0)},${c.position.z.toFixed(0)}) v${c.speedKmh.toFixed(0)}`;
            })
            .join(" | "),
      );
    }
    const ko = rules.racers.reduce((s, r) => s + r.kos, 0);
    if (ko > 0 && firstKo < 0) firstKo = t;
    if (Math.round(t / DT) % 15 === 0 && t > 4) {
      for (let i = 0; i < o.bots; i++) {
        const c = session.cars[i]!;
        if (c.wrecked) continue;
        let best = Infinity;
        for (let j = 0; j < o.bots; j++) {
          if (j === i || session.cars[j]!.wrecked) continue;
          best = Math.min(
            best,
            Math.hypot(c.position.x - session.cars[j]!.position.x, c.position.z - session.cars[j]!.position.z),
          );
        }
        samples++;
        if (best < 30) n30++;
        if (best < 60) n60++;
        if (best < 100) n100++;
        const l = c.loadout;
        if (l.roof || l.front || l.rear) armed++;
        for (const m of [l.roof, l.front, l.rear]) if (m) heldN[m.id] = (heldN[m.id] ?? 0) + 1;
      }
    }
    if (d.snapshot().phase !== "racing" && t > 5) break;
  }
  if (o.endReport) {
    console.log(
      `  end t=${t.toFixed(0)}: ` +
        Array.from({ length: o.bots }, (_, i) => {
          const r = rules.racers[i]!;
          const c = session.cars[i]!;
          const a = session.botOf(i)?.arena;
          return `${i}:L${r.lives}${r.out ? "x" : ""} ${a?.state ?? "-"} hp${Math.round((c.health / c.spec.damage.maxHealth) * 100)} (${c.position.x.toFixed(0)},${c.position.z.toFixed(0)}) v${c.speedKmh.toFixed(0)}`;
        }).join(" | "),
    );
  }
  const mins = Math.max(t - 4, 1) / 60;
  const dealt: Record<string, number> = {};
  let taken = 0;
  let dealtSum = 0;
  let self = 0;
  let fired = 0;
  const firedBy: Record<string, number> = {};
  for (let i = 0; i < o.bots; i++) {
    const s = session.damage.stats(i);
    taken += s.taken;
    dealtSum += s.dealt;
    self += s.selfDamage;
    for (const k of Object.keys(s.byWeapon))
      dealt[k] = (dealt[k] ?? 0) + s.byWeapon[k as keyof typeof s.byWeapon]! / mins;
    fired += session.botOf(i)?.combat.counts.fired ?? 0;
    const bi = session.botOf(i)?.combat.counts.byItem ?? {};
    for (const k of Object.keys(bi)) firedBy[k] = (firedBy[k] ?? 0) + bi[k]!;
  }
  const out: KoMatch = {
    seed: o.seed,
    kos: rules.racers.reduce((s, r) => s + r.kos, 0),
    zoneDeaths,
    firstKoS: firstKo,
    endS: t,
    dealtPerMin: dealt,
    otherPerMin: Math.max(0, taken - dealtSum - self) / mins,
    selfPerMin: self / mins,
    near30: n30 / Math.max(samples, 1),
    near60: n60 / Math.max(samples, 1),
    near100: n100 / Math.max(samples, 1),
    armedShare: armed / Math.max(samples, 1),
    fired,
    held: Object.fromEntries(Object.entries(heldN).map(([k, v]) => [k, v / Math.max(samples, 1)])),
    firedBy,
  };
  session.dispose();
  return out;
}
