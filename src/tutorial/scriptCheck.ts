// Tutorial script validation (pure): problems with a step list. Used by the unit checks.
import { ITEM_IDS } from "../types";
import { TUTORIAL_ZONE_IDS } from "./script";
import type { TutorialStep } from "./script";

export function checkScript(steps: readonly TutorialStep[]): string[] {
  const out: string[] = [];
  const zi = (id: string): number => (TUTORIAL_ZONE_IDS as readonly string[]).indexOf(id);
  const seen = new Set<string>();
  let prevAt = -1;
  for (const s of steps) {
    if (seen.has(s.id)) out.push(`duplicate step id ${s.id}`);
    seen.add(s.id);
    if (s.kind === "freeze" && !s.gate) out.push(`${s.id}: freeze step without a gate`);
    if (s.kind !== "freeze" && s.gate) out.push(`${s.id}: only freeze steps have a gate`);
    if (s.freezeOn && s.kind !== "freeze") out.push(`${s.id}: freezeOn on a non-freeze step`);
    if (s.kind === "hint" && s.objective) out.push(`${s.id}: a hint has no objective`);
    if (s.kind === "objective" && !s.objective) out.push(`${s.id}: objective step without an objective`);
    const at = s.at === null ? -1 : zi(s.at);
    if (s.at !== null && at < 0) out.push(`${s.id}: unknown zone ${s.at}`);
    if (s.at !== null && at < prevAt) out.push(`${s.id}: zone ${s.at} is before the previous step's`);
    if (s.at !== null) prevAt = at;
    const o = s.objective;
    if (o?.by !== undefined) {
      const by = zi(o.by);
      if (by < 0) out.push(`${s.id}: unknown by zone ${o.by}`);
      else if (s.at !== null && by <= at && s.at !== o.by) out.push(`${s.id}: by ${o.by} is not after at ${s.at}`);
    }
    if (s.rookieHoldFront && !s.rookieFire) out.push(`${s.id}: rookieHoldFront without rookieFire`);
    if (s.rookieRefire !== undefined && !s.rookieFire) out.push(`${s.id}: rookieRefire without rookieFire`);
    if (s.strike && !s.rookieFire) out.push(`${s.id}: strike without rookieFire`);
    if (s.gate?.kind === "press" && s.gate.only && !s.freezeOn) out.push(`${s.id}: an only gate needs freezeOn`);
    if (s.aim) {
      if (!s.give) out.push(`${s.id}: aim without give`);
      if (s.gate?.kind !== "confirm") out.push(`${s.id}: an aim step needs a confirm gate`);
    }
    // v24: a deadline zone means a stretch of road to drive again: an objective with a `by` needs a retry (unless it
    // starts right away: the first step)
    if (o?.by !== undefined && !o.retry && s.at !== null)
      out.push(`${s.id}: an objective with a by zone needs a retry`);
    if (o?.retry) {
      const rz = zi(o.retry.zone);
      if (rz < 0) out.push(`${s.id}: unknown retry zone ${o.retry.zone}`);
      else if (s.at !== null && rz > at) out.push(`${s.id}: retry zone ${o.retry.zone} is after at ${s.at}`);
      if (s.at === null) out.push(`${s.id}: a retry needs an at zone`);
      if (o.retry.max < 1 || o.retry.back <= 0) out.push(`${s.id}: bad retry numbers`);
    }
    if (
      o &&
      o.spec.type !== "finish" &&
      o.by === undefined &&
      o.timeoutS === undefined &&
      o.spec.type !== "rookieHit" &&
      o.spec.type !== "missileDecoyed" &&
      o.spec.type !== "shieldHit"
    )
      out.push(`${s.id}: objective with neither by nor timeoutS can wait forever`);
  }
  const taught = new Set<string>();
  for (const s of steps) {
    if (s.give) taught.add(s.give);
    if (s.rookieFire) taught.add(s.rookieFire);
  }
  // v26: the Skyhammer joins the tutorial in its own work package (docs/PLAN-v26-skyhammer.md WP5); until then it is exempt
  for (const id of ITEM_IDS) if (id !== "skyhammer" && !taught.has(id)) out.push(`item ${id} is not taught`);
  return out;
}
