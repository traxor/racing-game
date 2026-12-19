// Unit suites: the Tab scoreboard rows, the server ping bookkeeping, the UI-action bindings and the spong message. Pure logic.
import { Input } from "../input/Input";
import { ACTIONS, KEY_BINDINGS, PAD_BINDINGS, UI_ACTIONS, UI_KEY_BINDINGS, UI_PAD_BINDINGS } from "../input/bindings";
import { parseClientMessage } from "../server/validate";
import { BOGUS_LIMIT, LAT_UNKNOWN, MAX_PINGS_IN_FLIGHT, PING_STALE_MS, PingTracker } from "../server/pingTracker";
import { avatarForName } from "../race/avatars";
import { buildScoreboardRows, lapText, pingBars, pingLabel, pingTier } from "../ui/hud/scoreboardModel";
import type { ScoreboardInput, ScoreboardStanding } from "../ui/hud/scoreboardModel";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const st = (name: string, position: number, over: Partial<ScoreboardStanding> = {}): ScoreboardStanding => ({
  name,
  position,
  finished: false,
  totalTime: null,
  bestLap: null,
  lapsCompleted: 0,
  ...over,
});

function input(over: Partial<ScoreboardInput> = {}): ScoreboardInput {
  return {
    standings: [
      st("Mara", 1, { lapsCompleted: 1, bestLap: 62.418 }),
      st("You", 2, { lapsCompleted: 1, bestLap: 63.05 }),
      st("Dex", 3),
    ],
    order: [2, 0, 1],
    totalLaps: 3,
    damage: (r) => ({ dealt: r === 2 ? 212.4 : r === 0 ? 140 : 0, wrecks: r === 2 ? 1 : 0 }),
    latency: (r) => (r === 2 ? 38 : r === 0 ? 74 : -1),
    youRacer: 0,
    viewRacer: 0,
    colors: ["#ff0000", "#00ff00", "#0000ff"],
    ...over,
  };
}

function tierChecks(r: UnitRecorder): void {
  r.eq("59 ms is 4 bars", pingTier(59), 4);
  r.eq("60 ms is 3 bars", pingTier(60), 3);
  r.eq("119 ms is 3 bars", pingTier(119), 3);
  r.eq("120 ms is 2 bars", pingTier(120), 2);
  r.eq("199 ms is 2 bars", pingTier(199), 2);
  r.eq("200 ms is 1 bar", pingTier(200), 1);
  r.eq("0 ms is 4 bars", pingTier(0), 4);
  r.eq("900 ms is 1 bar", pingTier(900), 1);
  r.eq("-1 is a bot", pingTier(-1), "bot");
  r.eq("-2 is left", pingTier(-2), "left");
  r.eq("-3 is unknown", pingTier(-3), "unknown");
  r.eq("NaN is unknown", pingTier(Number.NaN), "unknown");
  r.eq("custom thresholds", pingTier(30, { good: 20, ok: 40, poor: 80 }), 3);
  r.eq("labels", [pingLabel(38), pingLabel(-1), pingLabel(-2), pingLabel(-3)], ["38 ms", "BOT", "LEFT", "?"]);
  r.eq("bars", [pingBars(4), pingBars(1), pingBars("bot"), pingBars("left"), pingBars("unknown")], [4, 1, 0, 0, 0]);
}

function rowChecks(r: UnitRecorder): void {
  const rows = buildScoreboardRows(input());
  r.eq(
    "avatar: absent = the name's avatar",
    rows.map((x) => x.avatar),
    ["Mara", "You", "Dex"].map(avatarForName),
  );
  const withAv = buildScoreboardRows(
    input({ standings: [st("Mara", 1, { avatar: "p19" }), st("You", 2, { avatar: "zz" }), st("Dex", 3)] }),
  );
  r.eq(
    "avatar: a known id is used, an unknown one falls back",
    withAv.map((x) => x.avatar),
    ["p19", avatarForName("You"), avatarForName("Dex")],
  );
  r.eq(
    "sorted by position",
    rows.map((x) => x.name),
    ["Mara", "You", "Dex"],
  );
  r.eq(
    "keys are the racer indices",
    rows.map((x) => x.key),
    ["2", "0", "1"],
  );
  r.eq(
    "lap text",
    rows.map((x) => x.lap),
    ["2/3", "2/3", "1/3"],
  );
  r.eq(
    "best lap formatting and the dash",
    rows.map((x) => x.best),
    ["1:02.418", "1:03.050", "—"],
  );
  r.eq(
    "damage rounds, KOs",
    rows.map((x) => [x.dealt, x.ko]),
    [
      [212, 1],
      [140, 0],
      [0, 0],
    ],
  );
  r.eq(
    "paint swatches by racer",
    rows.map((x) => x.color),
    ["#0000ff", "#ff0000", "#00ff00"],
  );
  r.eq(
    "your row is flagged",
    rows.map((x) => x.you),
    [false, true, false],
  );
  r.eq(
    "the view row equals yours: not flagged twice",
    rows.map((x) => x.view),
    [false, false, false],
  );
  const spec = buildScoreboardRows(input({ viewRacer: 2 }));
  r.eq(
    "spectating: your row and the viewed row",
    spec.map((x) => [x.you, x.view]),
    [
      [false, true],
      [true, false],
      [false, false],
    ],
  );
  r.eq(
    "ping tiers and labels",
    rows.map((x) => [x.ping?.tier, x.ping?.label]),
    [
      [4, "38 ms"],
      [3, "74 ms"],
      ["bot", "BOT"],
    ],
  );
  r.eq(
    "bars",
    rows.map((x) => x.ping?.bars),
    [4, 3, 0],
  );
  // unsorted input comes out sorted
  const shuffled = buildScoreboardRows(input({ standings: [st("C", 3), st("A", 1), st("B", 2)], order: [2, 0, 1] }));
  r.eq(
    "unsorted standings are sorted",
    shuffled.map((x) => x.name),
    ["A", "B", "C"],
  );
  // finished, left, unknown, wrecked
  const mixed = buildScoreboardRows(
    input({
      standings: [
        st("Fin", 1, { finished: true, totalTime: 192.45, bestLap: 62.1, lapsCompleted: 3 }),
        st("Gone", 2, { lapsCompleted: 2 }),
        st("Lag", 3),
        st("Wreck", 4),
      ],
      order: [0, 1, 2, 3],
      latency: (x) => [12, -2, -3, 250][x]!,
      wrecked: (x) => x === 3,
      colors: ["#1", "#2", "#3", "#4"],
    }),
  );
  r.eq("a finished racer shows the flag and the time", mixed[0]!.lap, "⚑ 3:12.450");
  r.eq(
    "a finished row is flagged finished",
    mixed.map((x) => x.finished),
    [true, false, false, false],
  );
  r.eq(
    "a player who left keeps their row with LEFT",
    [mixed[1]!.name, mixed[1]!.lap, mixed[1]!.ping?.label, mixed[1]!.ping?.tier],
    ["Gone", "3/3", "LEFT", "left"],
  );
  r.eq("no fresh measurement shows ?", [mixed[2]!.ping?.label, mixed[2]!.ping?.bars], ["?", 0]);
  r.eq("200+ ms is one red bar", [mixed[3]!.ping?.tier, mixed[3]!.ping?.bars], [1, 1]);
  r.eq(
    "wrecked flag",
    mixed.map((x) => x.wrecked),
    [false, false, false, true],
  );
  // offline: no ping column
  const offline = buildScoreboardRows(input({ latency: null }));
  r.ok(
    "offline: no ping on any row",
    offline.every((x) => x.ping === null),
  );
  r.eq("lap text never exceeds the lap count", lapText(false, null, 5, 3), "3/3");
  r.eq("lap text counts the lap in progress", [lapText(false, null, 0, 3), lapText(false, null, 2, 3)], ["1/3", "3/3"]);
  // nothing that gives hit points away
  const keys = Object.keys(rows[0]!).join(",").toLowerCase();
  r.ok("the row type has no hp / health / damage-taken field", !/hp|health|taken|hit/.test(keys), keys);
}

function trackerChecks(r: UnitRecorder): void {
  const p = new PingTracker();
  r.eq("no sample: unknown", p.latency(0), LAT_UNKNOWN);
  r.eq("first ping is issued with t = now", p.issue(1000), 1000);
  r.eq("its echo gives the round trip", p.accept(1000, 1040), 40);
  r.eq("nothing in flight afterwards", p.inFlight, 0);
  r.eq("the latency is the filtered rtt, rounded", p.latency(1040), 40);
  r.eq("a repeated echo is rejected", p.accept(1000, 1050), null);
  // an echo of a ping never sent
  r.eq("an unknown echo is rejected", p.accept(777, 1060), null);
  r.ok("two stray echoes are not yet flagged", !p.flagged() || BOGUS_LIMIT <= 2);
  const q = new PingTracker();
  q.issue(0);
  q.accept(5, 10);
  q.accept(6, 11);
  r.ok("under the limit: ignored", !q.flagged());
  q.accept(7, 12);
  r.ok("repeated bogus echoes are flagged", q.flagged());
  // at most 4 in flight
  const f = new PingTracker();
  const issued = [0, 1000, 2000, 3000, 4000].map((t) => f.issue(t));
  r.eq("a fifth ping waits", issued, [0, 1000, 2000, 3000, null]);
  r.eq("in flight is capped", f.inFlight, MAX_PINGS_IN_FLIGHT);
  r.eq("after the oldest goes stale a new one is sent", f.issue(PING_STALE_MS), PING_STALE_MS);
  r.eq("a stale ping's late echo is rejected", f.accept(0, PING_STALE_MS + 1), null);
  r.eq("a ping still in flight is accepted", f.accept(1000, PING_STALE_MS + 20), PING_STALE_MS + 20 - 1000);
  // freshness
  const s = new PingTracker();
  s.issue(0);
  s.accept(0, 30);
  r.eq("fresh within the stale window", s.latency(PING_STALE_MS), 30);
  r.eq("no fresh sample for 5 s: unknown", s.latency(30 + PING_STALE_MS + 1), LAT_UNKNOWN);
  s.issue(6000);
  s.accept(6000, 6025);
  r.ok("a new sample revives it", s.latency(6030) >= 0);
  // the filter takes the minimum, so a one-off spike does not show
  const m = new PingTracker();
  m.issue(0);
  m.accept(0, 40);
  m.issue(1000);
  m.accept(1000, 1400);
  r.ok("a single delayed echo does not raise the estimate at once", m.latency(1400) <= 40);
  r.eq(
    "duplicate t is not issued twice",
    (() => {
      const d = new PingTracker();
      d.issue(5);
      return d.issue(5);
    })(),
    null,
  );
}

function bindingChecks(r: UnitRecorder): void {
  r.ok("a scoreboard UI action exists", UI_ACTIONS.includes("scoreboard"));
  r.eq("keyboard Tab", UI_KEY_BINDINGS.scoreboard, ["Tab"]);
  r.eq("pad button 8 (View / Back)", UI_PAD_BINDINGS.scoreboard, [{ button: 8 }]);
  r.ok("it is not a driving action", !(ACTIONS as readonly string[]).includes("scoreboard"));
  const polled = Object.keys(new Input().poll());
  r.ok("it is not an InputState key", !polled.includes("scoreboard"), polled.join(","));
  r.ok(
    "no driving action uses Tab",
    Object.values(KEY_BINDINGS).every((codes) => !codes.includes("Tab")),
  );
  r.ok(
    "no driving action uses pad button 8",
    Object.values(PAD_BINDINGS).every((inputs) =>
      inputs.every((i) => !("button" in i && i.button === 8) && !("trigger" in i && i.trigger === 8)),
    ),
  );
}

function spongChecks(r: UnitRecorder): void {
  r.eq("spong parses", parseClientMessage('{"type":"spong","t":12.5}'), { type: "spong", t: 12.5 });
  r.eq("spong needs a number t", parseClientMessage('{"type":"spong","t":"x"}'), null);
  r.eq("spong without t is invalid", parseClientMessage('{"type":"spong"}'), null);
  r.eq("a client cannot send sping", parseClientMessage('{"type":"sping","t":1}'), null);
}

export function scoreboardSuites(): UnitSuite[] {
  return [
    { name: "unit: scoreboard ping tiers", run: tierChecks },
    { name: "unit: scoreboard rows", run: rowChecks },
    { name: "unit: server ping tracker", run: trackerChecks },
    { name: "unit: scoreboard bindings", run: bindingChecks },
    { name: "unit: spong message", run: spongChecks },
  ];
}
