// Unit suites: the binding table, input-device tracker and HUD item button prompts. Pure logic.
import { ACTIONS, KEY_BINDINGS, PAD_BINDINGS, keyLabel, padLabel } from "../input/bindings";
import { InputDeviceTracker, padStyleFromId } from "../input/InputDevice";
import type { InputDevice, PadStyle } from "../input/InputDevice";
import { aimBackPrompt, promptFor } from "../ui/hud/itemPrompt";
import { pulseStepOf, redrawDue } from "../ui/hud/redrawThrottle";
import { ringRanges } from "../effects/ringRange";
import { ITEM_IDS } from "../types";
import { itemMeta, mountItem } from "../weapons/loadout";
import { fpsVisible, setFpsForced, setShowFps, showFps } from "../ui/hud/fpsMode";
import { parseSettings, sanitizeMinimap } from "../app/Settings";
import { DEFAULT_SETTINGS } from "../app/AppState";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function bindingChecks(r: UnitRecorder): void {
  for (const a of ACTIONS) {
    r.ok(`${a} has a key binding`, KEY_BINDINGS[a].length >= 1);
    r.ok(`${a} has a pad binding`, PAD_BINDINGS[a].length >= 1);
  }
  r.eq(
    "Front fire: F and pad LB; Primary keeps E / Ctrl and X, Secondary keeps Q and B",
    [KEY_BINDINGS.front, PAD_BINDINGS.front, KEY_BINDINGS.primary, KEY_BINDINGS.secondary, PAD_BINDINGS.secondary],
    [["KeyF"], [{ button: 4 }], ["KeyE", "ControlLeft", "ControlRight"], ["KeyQ"], [{ button: 1 }]],
  );
  r.ok(
    "no key or pad button drives two driving actions",
    (() => {
      const k = ACTIONS.flatMap((a) => KEY_BINDINGS[a]);
      const p = ACTIONS.flatMap((a) => PAD_BINDINGS[a].filter((i) => "button" in i).map((i) => (i as { button: number }).button));
      return new Set(k).size === k.length && new Set(p).size === p.length;
    })(),
  );
  const labels: Record<string, string> = {
    KeyW: "W",
    KeyE: "E",
    KeyQ: "Q",
    KeyC: "C",
    KeyR: "R",
    Digit1: "1",
    ArrowUp: "UP",
    ArrowDown: "DOWN",
    ArrowLeft: "LEFT",
    ArrowRight: "RIGHT",
    Space: "SPACE",
    ShiftLeft: "SHIFT",
    ShiftRight: "SHIFT",
    ControlLeft: "CTRL",
    ControlRight: "CTRL",
  };
  for (const [code, want] of Object.entries(labels)) r.eq(`keyLabel ${code}`, keyLabel(code), want);
  const used = new Set(ACTIONS.flatMap((a) => KEY_BINDINGS[a]));
  for (const code of used)
    r.ok(`keyLabel ${code} is non-empty and short`, keyLabel(code).length > 0 && keyLabel(code).length <= 5);
  r.eq(
    "xbox labels",
    [0, 1, 2, 3, 4, 5].map((n) => padLabel({ button: n }, "xbox")),
    ["A", "B", "X", "Y", "LB", "RB"],
  );
  r.eq("xbox trigger labels", [padLabel({ trigger: 6 }, "xbox"), padLabel({ trigger: 7 }, "xbox")], ["LT", "RT"]);
  r.eq(
    "playstation labels",
    [0, 1, 2, 3, 4, 5].map((n) => padLabel({ button: n }, "playstation")),
    ["CROSS", "CIRCLE", "SQUARE", "TRIANGLE", "L1", "R1"],
  );
  r.eq(
    "playstation trigger labels",
    [padLabel({ trigger: 6 }, "playstation"), padLabel({ trigger: 7 }, "playstation")],
    ["L2", "R2"],
  );
  r.eq(
    "generic labels match xbox",
    [0, 1, 2, 3, 4, 5].map((n) => padLabel({ button: n }, "generic")),
    ["A", "B", "X", "Y", "LB", "RB"],
  );
}

function deviceChecks(r: UnitRecorder): void {
  r.eq("xbox id", padStyleFromId("Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)"), "xbox");
  r.eq(
    "dualsense id",
    padStyleFromId("DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)"),
    "playstation",
  );
  r.eq(
    "wireless controller id",
    padStyleFromId("Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)"),
    "playstation",
  );
  r.eq("dualshock id", padStyleFromId("Sony DUALSHOCK 4"), "playstation");
  r.eq("8bitdo id", padStyleFromId("8BitDo Pro 2 (STANDARD GAMEPAD Vendor: 2dc8 Product: 6003)"), "generic");

  const pad = (buttons: number[], axes: number[] = [0, 0], id = "Xbox Controller 045e") => ({ id, buttons, axes });
  const t = new InputDeviceTracker();
  r.eq("starts on kbm", t.device, "kbm");
  t.notePadSample(pad([0, 0, 0, 0], [0.2, -0.2]));
  r.eq("stick noise 0.2 stays kbm", t.device, "kbm");
  t.notePadSample(pad([0, 0, 0, 0], [0.45, 0]));
  r.eq("stick 0.45 stays kbm", t.device, "kbm");
  t.notePadSample(pad([0.4, 0, 0, 0]));
  r.eq("light button 0.4 stays kbm", t.device, "kbm");
  t.notePadSample(pad([0, 0, 1, 0]));
  r.eq("button press switches to pad", [t.device, t.padStyle], ["pad", "xbox"]);
  t.noteKey();
  r.eq("keydown switches to kbm", t.device, "kbm");
  t.notePadSample(pad([0, 0, 0, 0, 0, 0, 0.2, 0.2]));
  r.eq("trigger 0.2 stays kbm", t.device, "kbm");
  t.notePadSample(pad([0, 0, 0, 0, 0, 0, 0, 0.4], [0, 0], "DualSense 054c"));
  r.eq("trigger 0.4 switches to pad", [t.device, t.padStyle], ["pad", "playstation"]);
  t.noteKey();
  t.notePadSample(pad([], [0, 0.8]));
  r.eq("stick 0.8 switches to pad", t.device, "pad");
  t.force("kbm");
  r.eq("force kbm overrides pad", t.device, "kbm");
  t.force("pad", "generic");
  t.noteKey();
  r.eq("force pad overrides keydown", [t.device, t.padStyle], ["pad", "generic"]);
  t.force(null);
  r.eq("clearing the force returns to the tracked device", t.device, "kbm");
}

const STYLES: PadStyle[] = ["xbox", "playstation", "generic"];
const PAD_PRIMARY: Record<PadStyle, string> = { xbox: "X", playstation: "SQUARE", generic: "X" };
const PAD_SECONDARY: Record<PadStyle, string> = { xbox: "B", playstation: "CIRCLE", generic: "B" };

function promptChecks(r: UnitRecorder): void {
  const devices: InputDevice[] = ["kbm", "pad"];
  for (const id of ITEM_IDS) {
    const button = itemMeta(id).button;
    const mount = itemMeta(id).slot;
    const item = mountItem(id);
    for (const device of devices) {
      for (const style of STYLES) {
        const p = promptFor(mount, item, device, style);
        const name = `${id} ${device}/${style}`;
        if (button === "none") {
          r.eq(`${name} is passive`, p, { kind: "passive", label: "", hold: false, dim: false });
          continue;
        }
        const key = button === "primary" ? "E" : button === "front" ? "F" : "Q";
        const padL =
          button === "primary"
            ? PAD_PRIMARY[style]
            : button === "front"
              ? { xbox: "LB", playstation: "L1", generic: "LB" }[style]
              : PAD_SECONDARY[style];
        const want =
          device === "kbm"
            ? { kind: "key", label: key, hold: id === "gatling" || id === "boost", dim: false }
            : { kind: "pad", label: padL, padStyle: style, hold: id === "gatling" || id === "boost", dim: false };
        r.eq(`${name} prompt`, p, want);
      }
    }
  }
  r.eq("empty roof, kbm", promptFor("roof", null, "kbm", "xbox"), { kind: "key", label: "E", hold: false, dim: true });
  r.eq("empty rear, kbm", promptFor("rear", null, "kbm", "xbox"), { kind: "key", label: "Q", hold: false, dim: true });
  r.eq("empty roof, playstation", promptFor("roof", null, "pad", "playstation"), {
    kind: "pad",
    label: "SQUARE",
    padStyle: "playstation",
    hold: false,
    dim: true,
  });
  r.eq("empty rear, xbox", promptFor("rear", null, "pad", "xbox"), {
    kind: "pad",
    label: "B",
    padStyle: "xbox",
    hold: false,
    dim: true,
  });
  r.eq("empty front is a dimmed passive tag", promptFor("front", null, "kbm", "xbox"), {
    kind: "passive",
    label: "",
    hold: false,
    dim: true,
  });

  const tail = aimBackPrompt(mountItem("tailgunner"), "kbm", "xbox");
  r.eq("tail-gunner reads LOOK BACK", [tail.text, tail.prompt.label, tail.prompt.dim], ["LOOK BACK", "C", false]);
  const seeker = aimBackPrompt(mountItem("missile"), "pad", "playstation");
  r.eq("seeker reads AIM BACK on a PlayStation pad", [seeker.text, seeker.prompt.label], ["AIM BACK", "R1"]);
  const xb = aimBackPrompt(mountItem("gatling"), "pad", "xbox");
  r.eq("gatling aim back on xbox", [xb.text, xb.prompt.label, xb.prompt.dim], ["AIM BACK", "RB", false]);
  const empty = aimBackPrompt(null, "kbm", "xbox");
  r.eq("empty roof aim back is dimmed", [empty.text, empty.prompt.dim], ["AIM BACK", true]);
}

function ringChecks(r: UnitRecorder): void {
  const out = new Int32Array(4);
  r.eq("ring: nothing written", ringRanges(5, 0, 100, out), 0);
  r.eq("ring: one range count", ringRanges(10, 3, 100, out), 1);
  r.eq("ring: one range", [out[0], out[1]], [10, 3]);
  r.eq("ring: touching the end is one range", [ringRanges(97, 3, 100, out), out[0], out[1]], [1, 97, 3]);
  r.eq("ring: wrap gives two ranges", [ringRanges(98, 5, 100, out), out[0], out[1], out[2], out[3]], [2, 98, 2, 0, 3]);
  r.eq("ring: a full ring is one whole range", [ringRanges(40, 100, 100, out), out[0], out[1]], [1, 0, 100]);
  r.eq("ring: more than a ring is one whole range", [ringRanges(40, 250, 100, out), out[0], out[1]], [1, 0, 100]);
  // every written slot is covered exactly once
  let ok = true;
  for (let start = 0; start < 12; start++)
    for (let count = 1; count <= 12; count++) {
      const n = ringRanges(start, count, 12, out);
      const seen = new Array<number>(12).fill(0);
      for (let k = 0; k < n; k++) for (let i = 0; i < out[k * 2 + 1]!; i++) seen[out[k * 2]! + i]!++;
      for (let i = 0; i < 12; i++) {
        const written = (i - start + 12) % 12 < count ? 1 : 0;
        if (seen[i] !== written) ok = false;
      }
    }
  r.ok("ring: ranges cover exactly the written slots", ok);
}

function throttleChecks(r: UnitRecorder): void {
  r.ok("redraw: nothing pending never draws", !redrawDue(false, 1000, 0, 33));
  r.ok("redraw: pending but too soon waits", !redrawDue(true, 1010, 1000, 33));
  r.ok("redraw: pending and due draws", redrawDue(true, 1034, 1000, 33));
  r.eq(
    "pulse step at 15 Hz",
    [pulseStepOf(0, 1000 / 15), pulseStepOf(66, 1000 / 15), pulseStepOf(67, 1000 / 15)],
    [0, 0, 1],
  );
}

function fpsChecks(r: UnitRecorder): void {
  r.ok("fps: default is off", !DEFAULT_SETTINGS.showFps);
  const old = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>;
  delete old.showFps;
  r.ok("fps: an old save without showFps loads false", !parseSettings(JSON.stringify(old)).showFps);
  r.ok("fps: a junk value loads false", !parseSettings(JSON.stringify({ ...old, showFps: "yes" })).showFps);
  r.ok("fps: true round-trips", parseSettings(JSON.stringify({ ...old, showFps: true })).showFps);
  r.ok("fps: minimap sanitizer untouched", sanitizeMinimap("x") === "auto");
  setFpsForced(false);
  setShowFps(false);
  r.ok("fps: hidden by default", !fpsVisible());
  setShowFps(true);
  r.ok("fps: setting shows it", fpsVisible() && showFps());
  setShowFps(false);
  setFpsForced(true);
  r.ok("fps: debug forces it on", fpsVisible() && !showFps());
  setFpsForced(false);
}

export function hudSuites(): UnitSuite[] {
  return [
    { name: "unit: hud binding table", run: bindingChecks },
    { name: "unit: hud input device tracker", run: deviceChecks },
    { name: "unit: hud item prompts", run: promptChecks },
    { name: "unit: skid mark ring upload ranges", run: ringChecks },
    { name: "unit: hud redraw throttle", run: throttleChecks },
    { name: "unit: hud fps readout setting", run: fpsChecks },
  ];
}
