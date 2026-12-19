// Unit suite: keyboard remapping (src/input/keymap.ts). Pure logic, plus the module's active map (reset to the
// defaults at the end so later suites read the default keys).
import { KEY_BINDINGS, UI_KEY_BINDINGS } from "../input/bindings";
import {
  KEY_ACTIONS,
  activeKeyMap,
  bindKey,
  canonicalKey,
  clearKey,
  defaultKeys,
  isBindableKey,
  isGameKey,
  keyMapRevision,
  keysFor,
  matchCodes,
  promptKey,
  resolveKeyMap,
  sanitizeKeyBindings,
  setKeyBindings,
  spectateKeys,
  unboundActions,
} from "../input/keymap";
import { actionPrompt, uiActionPrompt } from "../ui/hud/itemPrompt";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function defaults(r: UnitRecorder): void {
  const map = resolveKeyMap({});
  r.eq("drift: SPACE, SHIFT (one slot for both Shift keys)", map.drift, ["Space", "ShiftLeft"]);
  r.eq("primary: E, CTRL", map.primary, ["KeyE", "ControlLeft"]);
  r.eq("end race: ENTER (numpad Enter is the same key)", map.endRace, ["Enter"]);
  r.eq("scoreboard: TAB", map.scoreboard, ["Tab"]);
  r.ok("no action without a key", unboundActions(map).length === 0);
  const all = KEY_ACTIONS.flatMap((a) => map[a]);
  r.ok("every default key is used once", new Set(all).size === all.length, all.join(","));
  r.ok(
    "the defaults match the binding tables (siblings included)",
    KEY_ACTIONS.every((a) => {
      const table = a === "scoreboard" || a === "endRace" ? UI_KEY_BINDINGS[a] : KEY_BINDINGS[a];
      const m = matchCodes(defaultKeys(a));
      return table.every((c) => m.includes(c));
    }),
  );
  const spec = spectateKeys(map);
  r.eq(
    "spectate follows the fire keys",
    [spec.next, spec.prev],
    [
      ["KeyE", "ArrowRight"],
      ["KeyQ", "ArrowLeft"],
    ],
  );
}

function binding(r: UnitRecorder): void {
  const a = bindKey({}, "throttle", 0, "KeyI");
  r.eq("bind: only the changed action is saved", a.overrides, { throttle: ["KeyI", "ArrowUp"] });
  r.eq("bind: nothing moved", a.movedFrom, []);
  const b = bindKey(a.overrides, "throttle", 1, "KeyF");
  r.eq("bind a used key: it moves", b.movedFrom, ["front"]);
  r.eq("bind a used key: the other action loses it", resolveKeyMap(b.overrides).front, []);
  r.eq("bind a used key: no key for Front fire", unboundActions(resolveKeyMap(b.overrides)), ["front"]);
  const c = bindKey({}, "drift", 1, "ShiftRight");
  r.eq("right Shift is SHIFT (canonical): no change", c.overrides, {});
  const d = bindKey({}, "throttle", 0, "ArrowUp");
  r.eq("the alternative into the main slot: kept once", resolveKeyMap(d.overrides).throttle, ["ArrowUp"]);
  r.eq("reserved keys do nothing", bindKey({}, "reset", 0, "Escape").overrides, {});
  r.eq("back to the default key saves nothing", bindKey(a.overrides, "throttle", 0, "KeyW").overrides, {});
  const e = clearKey({}, "brake", 0);
  r.eq("clear the main key: the alternative moves up", resolveKeyMap(e).brake, ["ArrowDown"]);
  r.eq("clear both", resolveKeyMap(clearKey(e, "brake", 0)).brake, []);
  const swap = bindKey({}, "primary", 0, "KeyQ");
  r.eq("primary = Q: spectate next = Q", spectateKeys(resolveKeyMap(swap.overrides)).next[0], "KeyQ");
  r.eq(
    "spectate: an arrow on a fire key is used once",
    spectateKeys(resolveKeyMap(bindKey({}, "primary", 0, "ArrowLeft").overrides)),
    { next: ["ArrowLeft", "ArrowRight"], prev: ["KeyQ"] },
  );
}

function loading(r: UnitRecorder): void {
  r.eq("not an object", sanitizeKeyBindings("x"), {});
  r.eq("unknown action dropped", sanitizeKeyBindings({ fly: ["KeyZ"] }), {});
  r.eq(
    "bad / reserved / repeated keys dropped, at most 2",
    sanitizeKeyBindings({ throttle: ["KeyI", 5, "Escape", "KeyI", "ShiftRight", "KeyO"] }),
    { throttle: ["KeyI", "ShiftLeft"] },
  );
  r.eq("an empty list (no key) is kept", sanitizeKeyBindings({ reset: [] }), { reset: [] });
  // a saved key that a newer default also uses: the player's key wins, the default loses it
  const m = resolveKeyMap({ reset: ["KeyW"] });
  r.eq("override wins over a default", [m.reset, m.throttle], [["KeyW"], ["ArrowUp"]]);
  r.eq(
    "two overrides with one key: the first action keeps it",
    resolveKeyMap({ throttle: ["KeyZ"], brake: ["KeyZ"] }).brake,
    [],
  );
  r.ok("bindable: KeyA, Numpad5, Backquote", ["KeyA", "Numpad5", "Backquote"].every(isBindableKey));
  r.ok(
    "not bindable: Escape, F5, MetaLeft, Backspace, ''",
    !["Escape", "F5", "MetaLeft", "Backspace", ""].some(isBindableKey),
  );
  r.eq("canonical", ["ControlRight", "NumpadEnter", "KeyA"].map(canonicalKey), ["ControlLeft", "Enter", "KeyA"]);
}

function active(r: UnitRecorder): void {
  const rev = keyMapRevision();
  try {
    setKeyBindings({ throttle: ["KeyI"], primary: ["ShiftLeft"] });
    r.ok("active: a change moves the revision (tutorial cards redraw)", keyMapRevision() > rev);
    r.eq("active: throttle", keysFor("throttle"), ["KeyI"]);
    r.eq("active: drift lost SHIFT", activeKeyMap().drift, ["Space"]);
    r.eq("active: SHIFT matches both sides", keysFor("primary"), ["ShiftLeft", "ShiftRight"]);
    r.eq("active: spectate next = SHIFT", keysFor("spectateNext"), ["ShiftLeft", "ShiftRight", "ArrowRight"]);
    r.ok("active: game key", isGameKey("KeyI") && isGameKey("ShiftRight") && !isGameKey("KeyW"));
    r.eq("prompt: the player's key", actionPrompt("throttle", "kbm", "xbox", false, false).label, "I");
    r.eq("prompt: UI action", uiActionPrompt("spectateNext", "kbm", "xbox")?.label, "SHIFT");
    r.eq("prompt: the pad is unchanged", actionPrompt("throttle", "pad", "xbox", false, false).label, "RT");
    setKeyBindings({ reset: [] });
    r.eq("prompt: an action without a key", actionPrompt("reset", "kbm", "xbox", false, false).label, "—");
    r.eq("promptKey of an action without a key", promptKey("reset"), "");
  } finally {
    setKeyBindings({});
  }
  r.eq("reset to defaults", keysFor("primary"), ["KeyE", "ControlLeft", "ControlRight"]);
}

export function keymapSuites(): UnitSuite[] {
  return [
    { name: "unit: key remap defaults", run: defaults },
    { name: "unit: key remap binding", run: binding },
    { name: "unit: key remap loading", run: loading },
    { name: "unit: key remap active map", run: active },
  ];
}
