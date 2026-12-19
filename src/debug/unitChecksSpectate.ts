// Unit suites: spectator mode (race/spectate.ts, v19 WP3): candidates, first target, cycling, auto-advance, the switch
// cooldown and the spectate UI actions / prompts. Pure logic.
import { ACTIONS, KEY_BINDINGS, PAD_BINDINGS, UI_ACTIONS, UI_KEY_BINDINGS, UI_PAD_BINDINGS } from "../input/bindings";
import { Input } from "../input/Input";
import { Spectator, cycleTarget, firstTarget, shouldSpectate, spectateCandidates } from "../race/spectate";
import type { SpectateRacer } from "../race/spectate";
import { uiActionPrompt } from "../ui/hud/itemPrompt";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const R = (position: number, finished = false, retired = false): SpectateRacer => ({ position, finished, retired });

function candidateChecks(r: UnitRecorder): void {
  // racer index: 0 own (P1, finished), 1 P3, 2 P2 finished, 3 P5, 4 P4 retired, 5 P6
  const racers = [R(1, true), R(3), R(2, true), R(5), R(4, false, true), R(6)];
  r.eq("candidates: racing only, own excluded, by position", spectateCandidates(racers, 0), [1, 3, 5]);
  const out = [9, 9, 9, 9, 9, 9, 9];
  r.same("fills the given array", spectateCandidates(racers, 0, out), out);
  r.eq("the reused array is trimmed", out, [1, 3, 5]);
  r.eq("ties by index", spectateCandidates([R(1, true), R(2), R(2)], 0), [1, 2]);
  r.eq("the own car is never a candidate, even racing", spectateCandidates([R(1), R(2)], 0), [1]);
  r.ok("finished own car + someone racing: spectate", shouldSpectate(racers, 0));
  r.ok("retired own car: spectate", shouldSpectate([R(3, false, true), R(1)], 0));
  r.ok("own car still racing: no", !shouldSpectate([R(1), R(2)], 0));
  r.ok("everybody done: no", !shouldSpectate([R(1, true), R(2, true), R(3, false, true)], 0));
  r.ok("unknown own index: no", !shouldSpectate(racers, 9));
}

function targetChecks(r: UnitRecorder): void {
  // own retired at P3: P2 (racer 2) is still racing and just ahead
  const racers = [R(3, false, true), R(1), R(2), R(4)];
  const c = spectateCandidates(racers, 0);
  r.eq("first: the car just ahead of the own position", firstTarget(c, racers, 3), 2);
  // own finished P1: nobody ahead races, the leader of the rest (the car right behind)
  const fin = [R(1, true), R(3), R(2)];
  r.eq("first: else the leader of the cars still racing", firstTarget(spectateCandidates(fin, 0), fin, 1), 2);
  r.eq("first: nobody left", firstTarget([], fin, 1), null);
  r.eq("next wraps", cycleTarget([1, 3, 5], racers, 5, 1), 1);
  r.eq("prev wraps", cycleTarget([1, 3, 5], racers, 1, -1), 5);
  r.eq("next", cycleTarget([1, 3, 5], racers, 1, 1), 3);
  r.eq("prev", cycleTarget([1, 3, 5], racers, 3, -1), 1);
  r.eq("single candidate: itself", cycleTarget([4], racers, 4, 1), 4);
  r.eq("empty: null", cycleTarget([], racers, 1, 1), null);
  // gone target: by its last position
  const pos = [R(1, true), R(2, true), R(3), R(4), R(5)];
  r.eq("gone: next = the first car at or behind its last spot", cycleTarget([2, 3, 4], pos, 1, 1, 2), 2);
  r.eq("gone: next wraps to the leader", cycleTarget([2, 3], pos, 4, 1, 5), 2);
  r.eq("gone: prev = the last car ahead of its spot", cycleTarget([2, 3, 4], pos, 9, -1, 4.5), 3);
  r.eq("gone: prev wraps to the last", cycleTarget([2, 3, 4], pos, 9, -1, 1), 4);
}

function machineChecks(r: UnitRecorder): void {
  const timing = { holdS: 1.5, cooldownS: 0.25 };
  const s = new Spectator(timing);
  // own 0 finished P1; 1 P2, 2 P3, 3 P4 racing
  const racers = [R(1, true), R(2), R(3), R(4)];
  r.ok("starts", s.start(racers, 0) && s.active);
  r.eq("first target: the car right behind", s.target, 1);
  r.ok("a press inside the cooldown is ignored", !s.cycle(1, racers, 0) && s.target === 1);
  s.step(0.3, racers, 0);
  r.ok("next after the cooldown", s.cycle(1, racers, 0) && s.target === 2);
  s.step(0.3, racers, 0);
  r.ok("prev", s.cycle(-1, racers, 0) && s.target === 1);
  s.step(0.3, racers, 0);
  r.ok("prev wraps to the last", s.cycle(-1, racers, 0) && s.target === 3);
  s.step(0.3, racers, 0);
  s.cycle(1, racers, 0); // -> 1
  // racer 1 finishes: held for 1.5 s, then the next car by position
  racers[1] = R(2, true);
  r.ok("held while the hold runs", !s.step(1.0, racers, 0) && s.target === 1);
  r.ok("moves on after the hold", s.step(0.6, racers, 0) && s.target === 2);
  // racer 2 retires (DNF: drops to last place): the next car behind its last spot (P3) is racer 3
  racers[2] = R(4, false, true);
  racers[3] = R(3);
  s.step(1.6, racers, 0);
  r.eq("retired: moves to the car behind its last position", s.target, 3);
  // the last one finishes: back to the own car, still active (until the result)
  racers[3] = R(3, true);
  s.step(1.6, racers, 0);
  r.ok("nobody left: back to the own car", s.active && s.target === null);
  r.ok("no further change", !s.step(5, racers, 0) && s.target === null);
  r.ok("cycling with nobody left does nothing", !s.cycle(1, racers, 0));
  s.stop();
  r.ok("stop: off, own car", !s.active && s.target === null);
  r.ok("cannot start with nobody racing", !s.start(racers, 0) && !s.active);
  r.ok("cycle while off does nothing", !s.cycle(1, [R(1, true), R(2)], 0));
  // a car that leaves during the hold and a press in the hold
  const t = new Spectator(timing);
  const rs = [R(1, true), R(2), R(3), R(4)];
  t.start(rs, 0);
  rs[1] = R(4, false, true); // left
  rs[2] = R(2);
  rs[3] = R(3);
  t.step(0.5, rs, 0);
  r.ok("a press during the hold moves on at once", t.cycle(1, rs, 0) && t.target === 2);
}

function bindingChecks(r: UnitRecorder): void {
  r.eq("UI actions", UI_ACTIONS, ["scoreboard", "spectateNext", "spectatePrev", "endRace"]);
  r.eq(
    "keyboard: E / Right next, Q / Left previous",
    [UI_KEY_BINDINGS.spectateNext, UI_KEY_BINDINGS.spectatePrev],
    [
      ["KeyE", "ArrowRight"],
      ["KeyQ", "ArrowLeft"],
    ],
  );
  r.eq(
    "pad: RB next, LB previous",
    [UI_PAD_BINDINGS.spectateNext, UI_PAD_BINDINGS.spectatePrev],
    [[{ button: 5 }], [{ button: 4 }]],
  );
  r.ok("not driving actions", !(ACTIONS as readonly string[]).some((a) => a.startsWith("spectate")));
  const polled = Object.keys(new Input().poll());
  r.ok("not InputState keys", !polled.some((k) => k.startsWith("spectate")), polled.join(","));
  // the overlap with the fire / steer keys is deliberate: they only act while spectating (input is neutral then)
  r.ok("E is the primary fire key too (deliberate)", KEY_BINDINGS.primary.includes("KeyE"));
  r.ok(
    "LB is the Front fire button too (deliberate)",
    PAD_BINDINGS.front.some((i) => "button" in i && i.button === 4),
  );
  r.eq("keycap prompt", uiActionPrompt("spectateNext", "kbm", "xbox"), {
    kind: "key",
    label: "E",
    hold: false,
    dim: false,
  });
  r.eq("pad prompt", uiActionPrompt("spectatePrev", "pad", "playstation"), {
    kind: "pad",
    label: "L1",
    padStyle: "playstation",
    hold: false,
    dim: false,
  });
  r.eq("touch: no prompt (the overlay arrows are the prompts)", uiActionPrompt("spectateNext", "touch", "xbox"), null);
}

/** A pure spectator (online late joiner, no own racer: own index -1, holdLast). */
function pureChecks(r: UnitRecorder): void {
  const s = new Spectator({ holdS: 1.5, cooldownS: 0.25 });
  s.holdLast = true;
  // 0 P3, 1 P1, 2 P2: all racing
  const racers = [R(3), R(1), R(2)];
  r.eq("own -1: every racing car is a candidate, by position", spectateCandidates(racers, -1), [1, 2, 0]);
  r.ok("own -1: shouldSpectate is false (the session forces it on)", !shouldSpectate(racers, -1));
  r.ok("starts on the leader", s.start(racers, -1) && s.target === 1);
  s.step(0.3, racers, -1);
  r.ok("cycles through all of them", s.cycle(1, racers, -1) && s.target === 2);
  // everybody finishes: the last car stays watched (no own car to return to)
  racers[0] = R(3, true);
  racers[1] = R(1, true);
  racers[2] = R(2, true);
  s.step(1.0, racers, -1);
  r.ok("nobody left: holds the last car", !s.step(1.0, racers, -1) && s.active && s.target === 2);
  r.ok("and keeps holding it", !s.step(10, racers, -1) && s.target === 2);
  r.ok("cycling with nobody left does nothing", !s.cycle(1, racers, -1) && s.target === 2);
  const t = new Spectator({ holdS: 1.5, cooldownS: 0.25 });
  t.holdLast = true;
  r.ok("cannot start with nobody racing (the view stays where it is)", !t.start(racers, -1) && !t.active);
  // with another car still racing, the hold still moves on as usual
  const u = new Spectator({ holdS: 1.5, cooldownS: 0.25 });
  u.holdLast = true;
  const rs = [R(1), R(2)];
  u.start(rs, -1);
  rs[0] = R(1, true);
  u.step(1.6, rs, -1);
  r.eq("a finished target still moves on to a car racing", u.target, 1);
}

export function spectateSuites(): UnitSuite[] {
  return [
    { name: "unit: spectate candidates", run: candidateChecks },
    { name: "unit: spectate targets and cycling", run: targetChecks },
    { name: "unit: spectate state machine (auto-advance, cooldown)", run: machineChecks },
    { name: "unit: spectate with no own racer (late joiner)", run: pureChecks },
    { name: "unit: spectate bindings and prompts", run: bindingChecks },
  ];
}
