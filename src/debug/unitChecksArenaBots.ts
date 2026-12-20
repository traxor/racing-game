// unit: arena bots (src/ai/arena/, docs/PLAN-v40-battle-arena.md WP3): the grid the bots plan on and the state decisions.
import { Scene } from "@babylonjs/core/scene";
import { arenaGraph, hotspotFields, type PathPoint } from "../ai/arena/ArenaGraph";
import { decide, NO_CHOICE, pickTarget, type ArenaChoice, type ArenaSense } from "../ai/arena/arenaDecide";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { CarHealth } from "../vehicle/Damage";
import { ITEM_IDS } from "../types";
import { SCRAPYARD } from "../maps/scrapyardArena";
import { Track } from "../track/Track";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

async function graph(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const tr = new Track(scene, SCRAPYARD, { lite: true });
    const g = arenaGraph(tr);
    r.ok("the graph is cached per track", arenaGraph(tr) === g);
    r.eq("2 m cells over the 160 m floor", [g.cols, g.rows], [80, 80]);
    r.ok("the middle of the open floor is free", !g.blockedAt(0, 20));
    r.ok("a container is blocked", g.blockedAt(-32, 26));
    r.ok("the wall side is blocked", g.blockedAt(79, 0) && g.blockedAt(0, -79) && g.blockedAt(-79.5, 30));
    r.ok("outside the floor is blocked", g.blockedAt(200, 0));
    r.ok("the table ramp is blocked for the bots", g.blockedAt(-6, 0) && g.blockedAt(5, 0));
    // the 5 m gap between two barriers of the chicane is open
    r.ok("the gap between two barriers is open", !g.blockedAt(0, 46) || !g.blockedAt(0, 45));
    // every item box, repair kit and spawn can be reached from every spawn
    const spawns = SCRAPYARD.arena!.spawns;
    hotspotFields(g, tr);
    const spots = [...tr.pickupSpots, ...tr.repairKitSpots];
    r.eq("a cost field per hotspot", g.fieldCount, spots.length);
    let worst = 0;
    let unreachable = 0;
    for (const s of spawns) {
      const f = g.field([{ x: s.x, z: s.z }]);
      for (const p of spots) {
        const c = g.costAt(f, p.x, p.z);
        if (!(c < Infinity)) unreachable++;
        else worst = Math.max(worst, c);
      }
    }
    r.eq("every hotspot is reachable from every spawn", unreachable, 0);
    r.range("the longest path from a spawn to a hotspot (m)", worst, 20, 400);
    // a cost field is a metric: the straight way across free floor costs about the distance
    const f = g.field([{ x: 0, z: 20 }]);
    const c = g.costAt(f, 20, 20);
    r.range("cost across free floor is about the distance (m)", c, 19, 24);
    // the path steers round a container instead of through it
    const pp: PathPoint = { x: 0, z: 0, left: 0 };
    const toBehind = g.field([{ x: -40, z: 26 }]);
    g.waypoint(toBehind, -24, 26, 14, pp);
    r.ok("the waypoint round cover is on free floor", !g.blockedAt(pp.x, pp.z) && pp.left < Infinity);
    r.ok("... and the line to it is clear", g.clearLine(-24, 26, pp.x, pp.z));
    // a blocked start snaps to the nearest free cell
    const near = g.nearestFree(-32, 26);
    r.ok("a point inside cover snaps to a free cell", near >= 0 && g.blocked[near] === 0);
    r.ok("clearLine sees a container in the way", !g.clearLine(-45, 26, -20, 26));
  } finally {
    scene.dispose();
  }
}

const SKILL = TUNING.ai.arena.difficulty.hard;
const sense = (over: Partial<ArenaSense> = {}): ArenaSense => ({
  hp: 1,
  wantsBox: false,
  armed: true,
  enemies: [],
  boxes: [],
  kits: [],
  ...over,
});
const enemy = (i: number, dist: number, over: { hp?: number; protect?: boolean } = {}) => ({
  i,
  x: dist,
  z: 0,
  dist,
  hp: over.hp ?? 1,
  protect: over.protect ?? false,
});

function decisions(r: UnitRecorder): void {
  const A = TUNING.ai.arena;
  r.eq("nothing to do: roam", decide(NO_CHOICE, sense(), SKILL).state, "roam");
  r.eq("an armed bot hunts a near enemy", decide(NO_CHOICE, sense({ enemies: [enemy(3, 30)] }), SKILL), {
    state: "hunt",
    target: 3,
    kit: false,
  } satisfies ArenaChoice);
  r.eq(
    "a far enemy is hunted too (inside the range), a farther one is not",
    [
      decide(NO_CHOICE, sense({ enemies: [enemy(3, 70)] }), SKILL).state,
      decide(NO_CHOICE, sense({ enemies: [enemy(3, 200)] }), SKILL).state,
    ],
    ["hunt", "roam"],
  );
  r.eq(
    "never a car under spawn protection",
    decide(NO_CHOICE, sense({ enemies: [enemy(3, 20, { protect: true })] }), SKILL).state,
    "roam",
  );
  r.eq(
    "the hurt are preferred at a similar distance",
    pickTarget(sense({ enemies: [enemy(1, 40), enemy(2, 44, { hp: 0.2 })] }), -1, A.huntRangeM)?.i,
    2,
  );
  // hysteresis: the current target is kept a little past the range; a new one is not taken that far
  const kept = pickTarget(sense({ enemies: [enemy(1, A.huntRangeM * 1.2)] }), 1, A.huntRangeM)?.i;
  const fresh = pickTarget(sense({ enemies: [enemy(1, A.huntRangeM * 1.2)] }), -1, A.huntRangeM)?.i;
  r.eq("a hunted target is kept past the range, a new one is not taken", [kept, fresh], [1, undefined]);
  const steady = decide(
    { state: "hunt", target: 1, kit: false },
    sense({ enemies: [enemy(1, 34), enemy(2, 30)] }),
    SKILL,
  );
  r.eq("two similar enemies: the current target stays", steady.target, 1);
  // flee: below the threshold with an enemy in range, held a little above it
  const hurt = sense({ hp: A.fleeHp - 0.05, enemies: [enemy(2, 30)] });
  r.eq("low health with an enemy near: flee", decide(NO_CHOICE, hurt, SKILL).state, "flee");
  r.eq(
    "low health, nobody near: no flee",
    decide(NO_CHOICE, sense({ hp: A.fleeHp - 0.05, enemies: [enemy(2, 120)] }), SKILL).state !== "flee",
    true,
  );
  r.eq("flee goes for a kit when one is near", decide(NO_CHOICE, { ...hurt, kits: [{ i: 1, cost: 40 }] }, SKILL), {
    state: "flee",
    target: 1,
    kit: true,
  } satisfies ArenaChoice);
  const slightlyBetter = sense({ hp: A.fleeHp + A.fleeKeep * 0.5, enemies: [enemy(2, 30)] });
  r.eq(
    "once fleeing, a little recovered health keeps fleeing; a new bot there would not",
    [
      decide({ state: "flee", target: -1, kit: false }, slightlyBetter, SKILL).state,
      decide(NO_CHOICE, slightlyBetter, SKILL).state,
    ],
    ["flee", "hunt"],
  );
  // fetch
  r.eq(
    "a hurt bot with no enemy near goes for a kit",
    decide(
      NO_CHOICE,
      sense({
        hp: A.kitHp - 0.1,
        kits: [
          { i: 2, cost: 50 },
          { i: 3, cost: 30 },
        ],
      }),
      SKILL,
    ),
    { state: "fetch", target: 3, kit: true } satisfies ArenaChoice,
  );
  r.eq(
    "a kit past the trip limit is not worth it",
    decide(NO_CHOICE, sense({ hp: A.kitHp - 0.1, kits: [{ i: 2, cost: A.fetchMaxM * 2 }] }), SKILL).state,
    "roam",
  );
  r.eq(
    "a free mount sends it to the nearest box",
    decide(
      NO_CHOICE,
      sense({
        wantsBox: true,
        armed: false,
        boxes: [
          { i: 4, cost: 60 },
          { i: 5, cost: 25 },
        ],
      }),
      SKILL,
    ),
    { state: "fetch", target: 5, kit: false } satisfies ArenaChoice,
  );
  r.eq(
    "a bot keeps its box over a slightly nearer one",
    decide(
      { state: "fetch", target: 4, kit: false },
      sense({
        wantsBox: true,
        armed: false,
        boxes: [
          { i: 4, cost: 32 },
          { i: 5, cost: 30 },
        ],
      }),
      SKILL,
    ).target,
    4,
  );
  r.eq(
    "an unarmed bot does not chase a far enemy unless it rams (easy)",
    decide(NO_CHOICE, sense({ armed: false, enemies: [enemy(3, 60)] }), TUNING.ai.arena.difficulty.easy).state,
    "roam",
  );
  r.eq(
    "a near enemy beats a box for an armed bot",
    decide(NO_CHOICE, sense({ wantsBox: true, boxes: [{ i: 1, cost: 10 }], enemies: [enemy(3, 25)] }), SKILL).state,
    "hunt",
  );
  r.eq(
    "an unarmed bot fetches the box instead",
    decide(
      NO_CHOICE,
      sense({ wantsBox: true, armed: false, boxes: [{ i: 1, cost: 10 }], enemies: [enemy(3, 25)] }),
      SKILL,
    ).state,
    "fetch",
  );
}

/** v0.60.1: the arena-only numbers (item weights, damage scale) that lift the KO rate; the pinned rate is `arena: KO rate`. */
function koTuning(r: UnitRecorder): void {
  const roll = TUNING.arena.roll;
  const ids = new Set<string>(ITEM_IDS);
  r.ok(
    "every arena roll entry names an item",
    Object.keys(roll).every((k) => ids.has(k)),
  );
  r.ok(
    "every weight is positive",
    Object.values(roll).every((w) => w > 0),
  );
  const w = (id: string): number => roll[id] ?? 1;
  r.ok("the front items the bots never use are rare", w("ramplate") <= 0.3 && w("grapple") <= 0.2);
  const killers = ["missile", "darts", "hornet", "gatling"].map(w);
  r.ok(
    "the roof weapons that kill are the common ones",
    killers.every((k) => k >= 1.2),
  );
  r.ok(
    "the shields and countermeasures are below one",
    ["flares", "rearguard", "smoke"].every((k) => w(k) < 1),
  );
  const hp = new CarHealth({ maxHealth: 100, armor: 1, partResist: 1 });
  hp.scaleDamage(TUNING.arena.damageScale);
  const lost = hp.damage(20);
  r.ok(
    "a hit costs the arena damage scale times its hit points",
    Math.abs(lost - 20 * TUNING.arena.damageScale) < 1e-9,
  );
  r.ok("the scale is a lift, not a one-shot", TUNING.arena.damageScale > 1 && TUNING.arena.damageScale <= 2);
}

export function arenaBotSuites(): UnitSuite[] {
  return [
    { name: "unit: arena bots graph", run: graph },
    { name: "unit: arena bots decisions", run: decisions },
    { name: "unit: arena KO tuning", run: koTuning },
  ];
}
