// Keyboard remapping (v0.49): the player's own keys over the defaults in ./bindings.ts. Pure and DOM-free, plus one
// module-level active map (like sharedInputDevice / sharedResetConfirm) that Input.poll(), the App's UI keys, the HUD
// prompts, the tutorial cards and Settings > Controls read. The sim and the server never read it (they get InputState).
//
// Model: every rebindable action has up to KEY_SLOTS keys (slot 0 is the one the prompts show). The saved settings hold
// only the actions the player changed (`KeyBindingOverrides`, the full slot list of each); everything else is the default.
// A key belongs to one action: binding it takes it off any other action (the overrides win over the defaults on load
// too, so a later change of a default cannot double-bind a player's key). Left / right modifier keys and the two Enter
// keys are one key ("SHIFT" binds both Shift keys). Spectate next / previous are not rebindable: they follow the Primary
// / Secondary fire key plus the arrow keys, like the defaults (E / RIGHT, Q / LEFT).
import { KEY_BINDINGS, UI_KEY_BINDINGS } from "./bindings";
import type { Action, UiAction } from "./bindings";

/** The actions the player can rebind, in Settings > Controls order. */
export type KeyAction = Action | "scoreboard" | "endRace";

export const KEY_ACTIONS: readonly KeyAction[] = [
  "throttle",
  "brake",
  "steerLeft",
  "steerRight",
  "drift",
  "primary",
  "secondary",
  "front",
  "lookBack",
  "reset",
  "scoreboard",
  "endRace",
];

/** Keys per action: a main key and one alternative. */
export const KEY_SLOTS = 2;

/** Only the changed actions; each holds its whole slot list (an empty list = no key). */
export type KeyBindingOverrides = Partial<Record<KeyAction, string[]>>;

export type KeyMap = Record<KeyAction, readonly string[]>;

/** Keys that cannot be bound: Esc pauses / goes back, the others belong to the browser or the OS. */
export const RESERVED_KEYS: ReadonlySet<string> = new Set([
  "Escape",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
  "ContextMenu",
  "F5",
  "F11",
  "F12",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Fn",
  "FnLock",
]);

/** While capturing a key in Settings, these clear the slot instead of binding. */
export const CLEAR_KEYS: ReadonlySet<string> = new Set(["Backspace", "Delete"]);

const SIBLINGS: Readonly<Record<string, string>> = {
  ShiftLeft: "ShiftRight",
  ShiftRight: "ShiftLeft",
  ControlLeft: "ControlRight",
  ControlRight: "ControlLeft",
  AltLeft: "AltRight",
  AltRight: "AltLeft",
  Enter: "NumpadEnter",
  NumpadEnter: "Enter",
};

const CANONICAL: Readonly<Record<string, string>> = {
  ShiftRight: "ShiftLeft",
  ControlRight: "ControlLeft",
  AltRight: "AltLeft",
  NumpadEnter: "Enter",
};

/** One code per physical key family: ShiftRight -> ShiftLeft, NumpadEnter -> Enter. */
export function canonicalKey(code: string): string {
  return CANONICAL[code] ?? code;
}

/** A KeyboardEvent.code that may be bound (shape check, not reserved, not a clear key). */
export function isBindableKey(code: unknown): code is string {
  return (
    typeof code === "string" &&
    /^[A-Za-z][A-Za-z0-9]{0,23}$/.test(code) &&
    !RESERVED_KEYS.has(code) &&
    !CLEAR_KEYS.has(code) &&
    code !== "Unidentified"
  );
}

function defaultsFor(a: KeyAction): readonly string[] {
  return a === "scoreboard" || a === "endRace" ? UI_KEY_BINDINGS[a] : KEY_BINDINGS[a];
}

/** The default slots of an action: canonical, de-duplicated (Shift L / R is one slot), at most KEY_SLOTS. */
export function defaultKeys(a: KeyAction): string[] {
  const out: string[] = [];
  for (const c of defaultsFor(a)) {
    const k = canonicalKey(c);
    if (!out.includes(k) && out.length < KEY_SLOTS) out.push(k);
  }
  return out;
}

/** The full map: the overrides first (each key once, first action wins), then the defaults minus every key already taken. */
export function resolveKeyMap(overrides: KeyBindingOverrides): KeyMap {
  const taken = new Set<string>();
  const out = {} as Record<KeyAction, string[]>;
  for (const a of KEY_ACTIONS) {
    const o = overrides[a];
    if (!o) continue;
    out[a] = [];
    for (const c of o) {
      const k = canonicalKey(c);
      if (!isBindableKey(k) || taken.has(k) || out[a].length >= KEY_SLOTS) continue;
      taken.add(k);
      out[a].push(k);
    }
  }
  for (const a of KEY_ACTIONS) {
    if (out[a]) continue;
    out[a] = defaultKeys(a).filter((k) => !taken.has(k));
    for (const k of out[a]) taken.add(k);
  }
  return out;
}

/** Saved overrides from storage: unknown actions and malformed / reserved / repeated keys are dropped. */
export function sanitizeKeyBindings(raw: unknown): KeyBindingOverrides {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const out: KeyBindingOverrides = {};
  for (const a of KEY_ACTIONS) {
    const v = src[a];
    if (!Array.isArray(v)) continue;
    const keys: string[] = [];
    for (const c of v) {
      if (!isBindableKey(c)) continue;
      const k = canonicalKey(c);
      if (!keys.includes(k) && keys.length < KEY_SLOTS) keys.push(k);
    }
    out[a] = keys;
  }
  return out;
}

/** Only the actions whose slots differ from the defaults (so a player's map that equals the defaults saves as {}). */
function minimal(map: KeyMap): KeyBindingOverrides {
  const out: KeyBindingOverrides = {};
  for (const a of KEY_ACTIONS) {
    const d = defaultKeys(a);
    const m = map[a];
    if (m.length !== d.length || m.some((k, i) => k !== d[i])) out[a] = [...m];
  }
  return out;
}

export interface BindResult {
  overrides: KeyBindingOverrides;
  /** Actions the key was taken from. */
  movedFrom: KeyAction[];
}

/**
 * Binds `code` to slot `slot` of `action`: the key leaves any other action (and the other slot of this one); a slot
 * past the filled ones appends. A key that cannot be bound changes nothing.
 */
export function bindKey(overrides: KeyBindingOverrides, action: KeyAction, slot: number, code: string): BindResult {
  if (!isBindableKey(code) || slot < 0 || slot >= KEY_SLOTS) return { overrides, movedFrom: [] };
  const k = canonicalKey(code);
  const map = resolveKeyMap(overrides);
  const next = {} as Record<KeyAction, string[]>;
  const movedFrom: KeyAction[] = [];
  for (const a of KEY_ACTIONS) {
    next[a] = map[a].filter((c) => c !== k);
    if (a !== action && next[a].length !== map[a].length) movedFrom.push(a);
  }
  const own = [...map[action]];
  if (slot < own.length) own[slot] = k;
  else own.push(k);
  // the other slot held the same key: keep one
  next[action] = own.filter((c, i) => own.indexOf(c) === i).slice(0, KEY_SLOTS);
  return { overrides: minimal(next), movedFrom };
}

/** Clears slot `slot` of `action` (the alternative moves up into the main slot). */
export function clearKey(overrides: KeyBindingOverrides, action: KeyAction, slot: number): KeyBindingOverrides {
  const map = resolveKeyMap(overrides);
  const next = {} as Record<KeyAction, string[]>;
  for (const a of KEY_ACTIONS) next[a] = [...map[a]];
  next[action] = next[action].filter((_, i) => i !== slot);
  return minimal(next);
}

/** Actions with no key left (Settings > Controls flags them). */
export function unboundActions(map: KeyMap): KeyAction[] {
  return KEY_ACTIONS.filter((a) => map[a].length === 0);
}

/** Spectate keys: Primary / Secondary fire's main key plus RIGHT / LEFT, never the same key on both. */
export function spectateKeys(map: KeyMap): { next: string[]; prev: string[] } {
  const next: string[] = [];
  const prev: string[] = [];
  const add = (list: string[], other: string[], k: string | undefined): void => {
    if (k !== undefined && !list.includes(k) && !other.includes(k)) list.push(k);
  };
  add(next, prev, map.primary[0]);
  add(prev, next, map.secondary[0]);
  add(next, prev, "ArrowRight");
  add(prev, next, "ArrowLeft");
  return { next, prev };
}

/** The codes a key matches in Input: itself plus the other side of a modifier (SHIFT = both Shift keys). */
export function matchCodes(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    if (!out.includes(k)) out.push(k);
    const s = SIBLINGS[k];
    if (s !== undefined && !out.includes(s)) out.push(s);
  }
  return out;
}

// ------------------------------------------------------------------ the active map

interface Active {
  map: KeyMap;
  /** Per action / UI action: the codes that match (siblings included), built once per change. */
  match: Record<Action | UiAction, readonly string[]>;
  /** Every code any action matches (Input prevents the browser's default for these during a race). */
  all: ReadonlySet<string>;
  overrides: KeyBindingOverrides;
}

function build(overrides: KeyBindingOverrides): Active {
  const map = resolveKeyMap(overrides);
  const spec = spectateKeys(map);
  const match = {} as Record<Action | UiAction, readonly string[]>;
  for (const a of KEY_ACTIONS) match[a] = matchCodes(map[a]);
  match.spectateNext = matchCodes(spec.next);
  match.spectatePrev = matchCodes(spec.prev);
  const all = new Set<string>();
  for (const list of Object.values(match)) for (const c of list) all.add(c);
  return { map, match, all, overrides };
}

let active: Active = build({});
let revision = 0;

/** Applies the player's saved keys (main.ts at boot, Settings > Controls on every change). */
export function setKeyBindings(overrides: KeyBindingOverrides): void {
  active = build(sanitizeKeyBindings(overrides));
  revision++;
}

/** Goes up on every change of the keys: views that cache key labels (tutorial cards) add it to their cache key. */
export function keyMapRevision(): number {
  return revision;
}

/** The active map (Settings > Controls). */
export function activeKeyMap(): KeyMap {
  return active.map;
}

/** The codes that trigger a driving or UI action right now (siblings included; the first is the prompt key). */
export function keysFor(a: Action | UiAction): readonly string[] {
  return active.match[a];
}

/** The key the prompts show for an action ("" when it has none). */
export function promptKey(a: Action | UiAction): string {
  return active.match[a][0] ?? "";
}

/** True when the code is bound to any action. */
export function isGameKey(code: string): boolean {
  return active.all.has(code);
}
