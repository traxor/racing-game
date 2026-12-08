// Unit suites: the binding table, input-device tracker and HUD item button prompts. Pure logic.
import { ACTIONS, KEY_BINDINGS, PAD_BINDINGS, keyLabel, padLabel } from "../input/bindings";
import { InputDeviceTracker, padStyleFromId } from "../input/InputDevice";
import type { InputDevice, PadStyle } from "../input/InputDevice";
import { aimBackPrompt, promptFor } from "../ui/hud/itemPrompt";
import { ITEM_IDS } from "../types";
import { itemMeta, mountItem } from "../weapons/loadout";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function bindingChecks(r: UnitRecorder): void {
  for (const a of ACTIONS) {
    r.ok(`${a} has a key binding`, KEY_BINDINGS[a].length >= 1);
    r.ok(`${a} has a pad binding`, PAD_BINDINGS[a].length >= 1);
  }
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
        const key = button === "primary" ? "E" : "Q";
        const padL = button === "primary" ? PAD_PRIMARY[style] : PAD_SECONDARY[style];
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

export function hudSuites(): UnitSuite[] {
  return [
    { name: "unit: hud binding table", run: bindingChecks },
    { name: "unit: hud input device tracker", run: deviceChecks },
    { name: "unit: hud item prompts", run: promptChecks },
  ];
}
