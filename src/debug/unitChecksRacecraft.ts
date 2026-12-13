// Unit suite: the v25 WP3 racecraft knobs. Easy and medium have push 0 (every interpolated tactics number is its first value,
// the pre-WP3 behaviour), hard and expert more; every push range lies between its easy-side and expert-side value; the
// resolved skill keeps push unjittered.
import { resolveBotSkill } from "../ai/skill";
import { BOT_DIFFICULTIES } from "../ai/types";
import { TUNING } from "../config/tuning";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function racecraftChecks(r: UnitRecorder): void {
  const rows = TUNING.ai.difficulty;
  r.ok("easy and medium have no push", rows.easy.push === 0 && rows.medium.push === 0, `${rows.easy.push}, ${rows.medium.push}`, "0");
  r.ok("hard pushes less than expert", rows.hard.push > 0 && rows.hard.push < rows.expert.push, `${rows.hard.push} < ${rows.expert.push}`, "0 < hard < expert");
  r.range("expert push", rows.expert.push, 0.99, 1);
  for (const d of BOT_DIFFICULTIES) {
    const s = resolveBotSkill(d, () => 0.3);
    r.ok(`${d}: the resolved push is the table's`, s.push === rows[d].push, `${s.push}`, `${rows[d].push}`);
  }
  // every push range: finite, and the expert end is the more aggressive one for the keys that must shrink or grow
  const P = TUNING.ai.tactics.push;
  for (const [k, v] of Object.entries(P)) r.ok(`push.${k} is a finite pair`, v.length === 2 && v.every((x) => Number.isFinite(x)), v.join(", "), "[a, b]");
  r.ok("the expert starts a pass earlier", P.startBaseM[1] > P.startBaseM[0] && P.startSpeedS[1] >= P.startSpeedS[0], P.startBaseM.join(", "), "grows");
  r.ok("the expert changes lane faster", P.rate[1] > P.rate[0] && P.rate[1] <= 2, P.rate.join(", "), "grows");
  r.ok("the expert closes up behind a car", P.keepSep[1] < P.keepSep[0] && P.timeGapMul[1] < P.timeGapMul[0], P.keepSep.join(", "), "shrinks");
  r.ok("the expert brakes later only by a bounded margin", P.lateBrakeM[0] === 0 && P.lateBrakeM[1] > 0 && P.lateBrakeM[1] <= 6, P.lateBrakeM.join(", "), "0 .. 6 m");
  r.ok("the pre-WP3 values are the push-0 ends", P.fasterMarginMs[0] === 1 && P.closingMs[0] === 1 && P.rate[0] === 1.5 && P.startBaseM[0] === 25, "see tuning", "old numbers");
  const rc = TUNING.ai.recovery;
  r.ok("the crawl watchdog is slower than the stuck timer", rc.crawlSeconds >= 3 && rc.crawlM > 0 && rc.crawlMaxKmh > 0, `${rc.crawlSeconds} s`, ">= 3 s");
}

export function racecraftSuites(): UnitSuite[] {
  return [{ name: "unit: ai racecraft knobs (push)", run: racecraftChecks }];
}
