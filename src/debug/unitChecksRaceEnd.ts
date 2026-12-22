// Unit suites: the race end rules (race/raceEnd.ts, v0.48): who the race waits for, the next map and the vote.
import { UI_KEY_BINDINGS, UI_PAD_BINDINGS } from "../input/bindings";
import { anyonePresent } from "../server/nextRace";
import { humansDone, nextMapId, onlyBotsLeft, raceDone, votedNextMap } from "../race/raceEnd";
import type { EndRacer } from "../race/raceEnd";
import { uiActionPrompt } from "../ui/hud/itemPrompt";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const H = (finished = false, retired = false): EndRacer => ({ finished, retired, bot: false });
const B = (finished = false, retired = false): EndRacer => ({ finished, retired, bot: true });

function doneChecks(r: UnitRecorder): void {
  r.ok("only bots left: human finished, bot racing", onlyBotsLeft([H(true), B(), B(true)]));
  r.ok("only bots left: human retired, bot racing", onlyBotsLeft([H(false, true), B()]));
  r.ok("not only bots: a human still races", !onlyBotsLeft([H(), B()]));
  r.ok("not only bots: nobody racing", !onlyBotsLeft([H(true), B(true)]));
  r.ok("not only bots: a retired bot does not count as racing", !onlyBotsLeft([H(true), B(false, true)]));
  r.ok("not only bots: empty", !onlyBotsLeft([]));
  r.ok("bots only, no human: they are the only ones left", onlyBotsLeft([B(), B(true)]));
  r.ok("humans done: finished / retired humans", humansDone([H(true), H(false, true), B()]));
  r.ok("humans done: none in the race", humansDone([B(), B()]));
  r.ok("humans done: empty", humansDone([]));
  r.ok("humans not done: one still races", !humansDone([H(true), H(), B(true)]));

  r.ok("wait: a bot racing keeps the race open", !raceDone([H(true), B()], true));
  r.ok("wait: everybody finished", raceDone([H(true), B(true), B(true)], true));
  r.ok("wait: finished or retired is done", raceDone([H(true), H(false, true), B(false, true), B(true)], true));
  r.ok("wait: a human racing keeps it open", !raceDone([H(), B(true)], true));
  r.ok("old rule: the last human ends it, bots racing", raceDone([H(true), B()], false));
  r.ok("old rule: every human retired ends it", raceDone([H(false, true), B()], false));
  r.ok("old rule: a human racing keeps it open", !raceDone([H(), B(true)], false));
  r.ok("old rule: no humans, bots racing: open", !raceDone([B(true), B()], false));
  r.ok("old rule: no humans, all finished: done", raceDone([B(true), B(true)], false));
  r.ok("no humans, wait or not: same", raceDone([B(true)], true) && !raceDone([B()], true));
}

function presentChecks(r: UnitRecorder): void {
  r.ok("present: a human who was not retired", anyonePresent([1, 2], [1], null));
  r.ok("present: nobody retired", anyonePresent([1], [], null));
  r.ok("away: the only human retired for no input", !anyonePresent([1], [1], null));
  r.ok("away: every human retired", !anyonePresent([1, 2], [2, 1], null));
  r.ok("present: joined meanwhile (not a racer)", anyonePresent([1, 3], [1], null));
  r.ok("present: retired, but pressed End race", anyonePresent([1], [1], 1));
  r.ok("away: the one who ended it has left", !anyonePresent([2], [1, 2], 1));
  r.ok("away: no human connected", !anyonePresent([], [], null));
}

const ORDER = ["a", "b", "c", "d"];

function mapChecks(r: UnitRecorder): void {
  r.eq("next map", nextMapId(ORDER, "a"), "b");
  r.eq("next map wraps", nextMapId(ORDER, "d"), "a");
  r.eq("a dev map (not in the order) starts at the first", nextMapId(ORDER, "dev-map"), "a");
  r.eq("one map: itself", nextMapId(["a"], "a"), "a");
  r.eq("no maps: the current one", nextMapId([], "x"), "x");

  r.eq("no votes: the next map", votedNextMap(ORDER, "b", []), "c");
  r.eq("only null votes: the next map", votedNextMap(ORDER, "b", [null, null]), "c");
  r.eq("the most votes wins", votedNextMap(ORDER, "a", ["c", "d", "d", null]), "d");
  r.eq("a tie goes to the map that comes first after the current", votedNextMap(ORDER, "b", ["a", "d"]), "d");
  r.eq("a tie wraps past the end", votedNextMap(ORDER, "c", ["a", "b"]), "a");
  r.eq("a tie that includes the current map counts it last", votedNextMap(ORDER, "b", ["b", "c"]), "c");
  r.eq("the current map can win outright", votedNextMap(ORDER, "b", ["b", "b", "c"]), "b");
  r.eq("votes for unknown maps are ignored", votedNextMap(ORDER, "a", ["zzz", "zzz", "c"]), "c");
  r.eq("only unknown votes: the next map", votedNextMap(ORDER, "a", ["zzz"]), "b");
  r.eq("a dev map current: the order starts at the first", votedNextMap(ORDER, "dev", ["b", "c"]), "b");
  r.eq("no maps and no votes", votedNextMap([], "x", []), "x");
}

function bindingChecks(r: UnitRecorder): void {
  r.eq("END RACE keys", UI_KEY_BINDINGS.endRace, ["Enter", "NumpadEnter"]);
  r.eq("END RACE pad button: A", UI_PAD_BINDINGS.endRace, [{ button: 0 }]);
  r.eq("END RACE keycap", uiActionPrompt("endRace", "kbm", "xbox")?.label, "ENTER");
  r.eq("END RACE has no prompt on touch (its button is the prompt)", uiActionPrompt("endRace", "touch", "xbox"), null);
  r.ok("END RACE pad glyph", uiActionPrompt("endRace", "pad", "xbox")?.kind === "pad");
}

export function raceEndSuites(): UnitSuite[] {
  return [
    { name: "unit: race end rules (onlyBotsLeft, humansDone, raceDone)", run: doneChecks },
    { name: "unit: next map and the vote", run: mapChecks },
    { name: "unit: next race only with a player at the keyboard", run: presentChecks },
    { name: "unit: end race bindings and prompts", run: bindingChecks },
  ];
}
