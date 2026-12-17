// Unit suites for the kill feed (race/killFeed.ts): what wrecked a car and who is credited, the wire code of a cause and the
// `kill` event check, the feed's list (newest first, capped, fades, the local player's lines stay longer).
import { isNetKillEvent } from "../net/protocol";
import {
  ENV_KILL_CAUSES,
  KillFeedModel,
  killCauseCode,
  killCauseFromCode,
  resolveKill,
  worldHitCause,
} from "../race/killFeed";
import type { KillCause, WreckFacts } from "../race/killFeed";
import { ITEM_IDS } from "../types";
import type { DamageEvent } from "../vehicle/Damage";
import type { MapDefinition } from "../maps/types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const NONE: WreckFacts = { wreckCause: null, sunkBy: -1, worldCause: null };
const ev = (p: Partial<DamageEvent>): DamageEvent => ({
  source: -1,
  lost: 30,
  absorbed: 0,
  kind: "crash",
  wrecked: true,
  ...p,
});

function resolve(r: UnitRecorder): void {
  r.eq(
    "a Seeker KO: the shooter and the item",
    resolveKill(2, ev({ source: 0, kind: "missile", item: "missile" }), NONE),
    {
      victim: 2,
      killer: 0,
      cause: "missile",
    },
  );
  r.eq("a crash nobody caused: no killer", resolveKill(1, ev({}), NONE), { victim: 1, killer: -1, cause: "crash" });
  r.eq(
    "a knocked car's credited roof landing shows the weapon",
    resolveKill(1, ev({ source: 3, kind: "crash", item: "skyhammer" }), NONE),
    { victim: 1, killer: 3, cause: "skyhammer" },
  );
  r.eq(
    "an own mine credits nobody, still shows the mine",
    resolveKill(4, ev({ source: 4, kind: "missile", item: "mine" }), NONE),
    { victim: 4, killer: -1, cause: "mine" },
  );
  r.eq("deep water", resolveKill(0, ev({ kind: "water" }), NONE).cause, "water");
  r.eq("a jump's gap (the fall event)", resolveKill(0, ev({ kind: "fall" }), NONE).cause, "fall");
  r.eq("a jump's gap (the car's wreck cause)", resolveKill(0, null, { ...NONE, wreckCause: "fell" }).cause, "fall");
  r.eq("sank through someone's ice hole", resolveKill(0, null, { ...NONE, wreckCause: "drowned", sunkBy: 5 }), {
    victim: 0,
    killer: 5,
    cause: "ice",
  });
  r.eq(
    "sank through its own hole: nobody",
    resolveKill(5, null, { ...NONE, wreckCause: "drowned", sunkBy: 5 }).killer,
    -1,
  );
  r.eq("a train", resolveKill(1, ev({ kind: "world" }), { ...NONE, worldCause: "train" }), {
    victim: 1,
    killer: -1,
    cause: "train",
  });
  r.eq(
    "a blast-triggered boulder credits the shooter",
    resolveKill(1, ev({ kind: "world", source: 2 }), { ...NONE, worldCause: "rockfall" }),
    { victim: 1, killer: 2, cause: "rockfall" },
  );
  r.eq("a world hit of unknown kind", resolveKill(1, ev({ kind: "world" }), NONE).cause, "world");
  r.eq("no event, nothing known", resolveKill(1, null, NONE).cause, "wreck");
  r.eq("spikes without an item id", resolveKill(1, ev({ kind: "spikes", source: 0 }), NONE), {
    victim: 1,
    killer: 0,
    cause: "spikes",
  });
}

function world(r: UnitRecorder): void {
  const map = {
    events: [{ kind: "train" }, { kind: "aircraft" }, { kind: "bascule" }, { kind: "crane" }],
  } as unknown as Pick<MapDefinition, "events">;
  r.eq(
    "event kinds",
    [0, 1, 2, 3, 9].map((i) => worldHitCause(map, 0, i)),
    ["train", "aircraft", "bridge", "container", "world"],
  );
  r.eq("a boulder", worldHitCause(map, 1, 0), "rockfall");
  r.eq("a map without events", worldHitCause({}, 0, 0), "world");
}

function wire(r: UnitRecorder): void {
  const all: KillCause[] = [...ITEM_IDS, ...ENV_KILL_CAUSES];
  r.eq(
    "every cause round-trips its code",
    all.every((c) => killCauseFromCode(killCauseCode(c)) === c),
    true,
  );
  r.eq("codes are distinct", new Set(all.map(killCauseCode)).size, all.length);
  r.eq("item ids keep their ITEM_IDS index", killCauseCode("missile"), ITEM_IDS.indexOf("missile"));
  r.eq("out of range codes", [-1, all.length, 1.5, "3", null].map(killCauseFromCode), [null, null, null, null, null]);
  const good = { type: "kill", tick: 9, car: 1, by: -1, c: killCauseCode("train") };
  r.eq("a good kill event passes", isNetKillEvent(good), true);
  r.eq(
    "bad kill events fail",
    [
      { ...good, c: 999 },
      { ...good, car: -1 },
      { ...good, by: -2 },
      { ...good, tick: "x" },
      { ...good, car: 1.5 },
    ].map(isNetKillEvent),
    [false, false, false, false, false],
  );
  r.eq("other event types are not judged here", isNetKillEvent({ type: "explosion" }), true);
}

function feed(r: UnitRecorder): void {
  const m = new KillFeedModel({ maxLines: 3, lifeS: 4, mineLifeS: 8, fadeS: 1 });
  for (let i = 1; i <= 4; i++) m.push({ victim: i, killer: -1, cause: "crash" }, 0);
  r.eq(
    "newest first, capped",
    m.lines.map((l) => l.victim),
    [4, 3, 2],
  );
  m.push({ victim: 0, killer: 2, cause: "missile" }, 0);
  r.eq("the local victim's line is mine", m.lines[0]!.mine, true);
  m.push({ victim: 3, killer: 0, cause: "oil" }, 0);
  r.eq("the local killer's line is mine", m.lines[0]!.mine, true);
  r.eq("someone else's line is not", m.lines[2]!.mine, false);
  m.update(3.5);
  r.near("fading in the last second", m.alpha(m.lines[2]!), 0.5);
  r.eq("full while the rest of the life is longer than the fade", m.alpha(m.lines[0]!), 1);
  r.eq("an expiring line leaves", m.update(1), true);
  r.eq(
    "only the local player's lines are left",
    m.lines.map((l) => l.mine),
    [true, true],
  );
  m.update(4);
  r.eq("they leave later", m.lines.length, 0);
  m.push({ victim: 1, killer: -1, cause: "train" }, -1);
  r.eq("a spectator (no local racer) has no line of its own", m.lines[0]!.mine, false);
  m.clear();
  r.eq("clear", m.lines.length, 0);
}

export function killFeedSuites(): UnitSuite[] {
  return [
    { name: "unit: kill feed cause and credit", run: resolve },
    { name: "unit: kill feed world hazards", run: world },
    { name: "unit: kill feed wire code and event check", run: wire },
    { name: "unit: kill feed list (newest first, cap, fade, own lines)", run: feed },
  ];
}
