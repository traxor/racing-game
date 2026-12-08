// Unit suites: touch device profile, stick maths, pointer assignment reducer, touch settings parsing. Pure logic.
import { DEFAULT_SETTINGS, DEFAULT_TOUCH_SETTINGS } from "../app/AppState";
import { parseSettings } from "../app/Settings";
import { detectTouchProfile, resolveTouchMode } from "../input/deviceProfile";
import type { DeviceCaps } from "../input/deviceProfile";
import { InputDeviceTracker } from "../input/InputDevice";
import {
  clearPointers,
  emptyAssignment,
  floatingOrigin,
  held,
  idleInput,
  pointerDown,
  pointerMove,
  pointerUp,
  reconcile,
  stickOwner,
  nextGear,
  stickToInput,
} from "../input/touchMath";
import type { StickConfig, StickGear } from "../input/touchMath";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IPAD_MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const ANDROID_PHONE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAC = IPAD_MAC_UA;

function profileChecks(r: UnitRecorder): void {
  const caps = (o: Partial<DeviceCaps>): DeviceCaps => ({
    coarse: false,
    hoverNone: false,
    maxTouchPoints: 0,
    ua: WINDOWS,
    minScreenSide: 1080,
    ...o,
  });
  const table: [string, DeviceCaps, { touch: boolean; formFactor: string }][] = [
    [
      "iPhone",
      caps({ coarse: true, hoverNone: true, maxTouchPoints: 5, ua: IPHONE, minScreenSide: 390 }),
      { touch: true, formFactor: "phone" },
    ],
    [
      "iPad with a Mac UA",
      caps({ coarse: true, hoverNone: true, maxTouchPoints: 5, ua: IPAD_MAC_UA, minScreenSide: 820 }),
      { touch: true, formFactor: "tablet" },
    ],
    [
      "iPad with a Mac UA, media queries off",
      caps({ maxTouchPoints: 5, ua: IPAD_MAC_UA, minScreenSide: 820 }),
      { touch: true, formFactor: "tablet" },
    ],
    [
      "Android phone",
      caps({ coarse: true, hoverNone: true, maxTouchPoints: 5, ua: ANDROID_PHONE, minScreenSide: 412 }),
      { touch: true, formFactor: "phone" },
    ],
    [
      "Android tablet",
      caps({ coarse: true, hoverNone: true, maxTouchPoints: 10, ua: ANDROID_TABLET, minScreenSide: 800 }),
      { touch: true, formFactor: "tablet" },
    ],
    [
      "touchscreen Windows laptop, fine pointer",
      caps({ coarse: false, hoverNone: false, maxTouchPoints: 10 }),
      { touch: false, formFactor: "desktop" },
    ],
    ["desktop", caps({}), { touch: false, formFactor: "desktop" }],
    ["Mac without touch points", caps({ ua: MAC, minScreenSide: 900 }), { touch: false, formFactor: "desktop" }],
    [
      "coarse pointer but no touch points",
      caps({ coarse: true, maxTouchPoints: 0 }),
      { touch: false, formFactor: "desktop" },
    ],
    [
      "600 css px is a tablet",
      caps({ coarse: true, maxTouchPoints: 2, minScreenSide: 600 }),
      { touch: true, formFactor: "tablet" },
    ],
    [
      "599 css px is a phone",
      caps({ coarse: true, maxTouchPoints: 2, minScreenSide: 599 }),
      { touch: true, formFactor: "phone" },
    ],
  ];
  for (const [name, c, want] of table) r.eq(`profile: ${name}`, detectTouchProfile(c), want);

  r.eq("mode: url 1 beats off", resolveTouchMode("off", "1", false), true);
  r.eq("mode: url 0 beats on", resolveTouchMode("on", "0", true), false);
  r.eq("mode: setting on beats detection", resolveTouchMode("on", null, false), true);
  r.eq("mode: setting off beats detection", resolveTouchMode("off", null, true), false);
  r.eq("mode: auto follows detection (touch)", resolveTouchMode("auto", null, true), true);
  r.eq("mode: auto follows detection (desktop)", resolveTouchMode("auto", null, false), false);
  r.eq("mode: junk url flag is ignored", resolveTouchMode("auto", "yes", true), true);

  const t = new InputDeviceTracker();
  t.noteTouch(1000);
  r.eq("device: touch", t.device, "touch");
  t.noteMouse(1300);
  r.eq("device: synthetic mousedown after a touch is ignored", t.device, "touch");
  t.noteMouse(2000);
  r.eq("device: a later mouse press flips to kbm", t.device, "kbm");
  t.noteTouch(3000);
  t.force("touch");
  t.noteKey();
  r.eq("device: force('touch') sticks", t.device, "touch");
}

const CFG: StickConfig = {
  radius: 70,
  deadzone: 0.08,
  steerCurve: 1.6,
  gearSelect: 0.35,
  reverseConeDeg: 50,
  gearFlip: 0.9,
  flipConeDeg: 30,
  autoAccelerate: false,
  sensitivity: 1,
};

function stickChecks(r: UnitRecorder): void {
  r.eq("stick: centre goes, no steer", stickToInput(0, 0, "pending", CFG), { steer: 0, throttle: 1, brake: 0 });
  r.eq("stick: inside the deadzone is straight", stickToInput(0.08 * 70 - 0.01, 0, "forward", CFG).steer, 0);
  r.ok("stick: just past the deadzone steers a little", stickToInput(0.09 * 70, 0, "forward", CFG).steer > 0);
  r.range("stick: just past the deadzone is small", stickToInput(0.09 * 70, 0, "forward", CFG).steer, 0, 0.01);
  const full = stickToInput(70, 0, "forward", CFG);
  r.eq("stick: full right lock still throttles", [full.steer, full.throttle, full.brake], [1, 1, 0]);
  r.eq("stick: full left lock", stickToInput(-70, 0, "forward", CFG).steer, -1);
  r.eq("stick: far past the radius is clamped", stickToInput(700, 0, "forward", CFG).steer, 1);
  r.eq("stick: forward ignores Y", stickToInput(0, 70, "forward", CFG), { steer: 0, throttle: 1, brake: 0 });
  r.eq("stick: reverse ignores Y", stickToInput(70, 0, "reverse", CFG), { steer: 1, throttle: 0, brake: 1 });
  r.eq("stick: reverse at the centre still brakes", stickToInput(0, 0, "reverse", CFG), {
    steer: 0,
    throttle: 0,
    brake: 1,
  });

  const R = 70;
  const deg = (d: number, k: number): [number, number] => [
    Math.sin((d * Math.PI) / 180) * k * R,
    Math.cos((d * Math.PI) / 180) * k * R,
  ]; // d degrees from straight down, k of the radius
  const g = (gear: StickGear, d: number, k: number): StickGear => nextGear(gear, ...deg(d, k), CFG);
  r.eq("gear: pending with jitter stays pending", nextGear("pending", 5, 5, CFG), "pending");
  r.eq("gear: pending just under gearSelect stays pending", g("pending", 0, 0.34), "pending");
  r.eq("gear: pending throttles", stickToInput(5, 5, "pending", CFG).throttle, 1);
  r.eq("gear: pending + down -> reverse", g("pending", 0, 0.5), "reverse");
  r.eq("gear: pending + up -> forward", g("pending", 180, 0.5), "forward");
  r.eq("gear: pending + sideways -> forward", g("pending", 90, 0.5), "forward");
  r.eq("gear: pending + down-diagonal 40 deg -> reverse", g("pending", 40, 0.5), "reverse");
  r.eq("gear: pending + down-diagonal 60 deg -> forward", g("pending", 60, 0.5), "forward");
  r.eq("gear: forward + full pull down -> reverse", g("forward", 0, 1), "reverse");
  r.eq("gear: forward + pull to 0.8 stays forward", g("forward", 0, 0.8), "forward");
  r.eq("gear: forward + full pull at 45 deg stays forward", g("forward", 45, 1), "forward");
  r.eq("gear: forward + full push up stays forward", g("forward", 180, 1), "forward");
  r.eq("gear: reverse + full push up -> forward", g("reverse", 180, 1), "forward");
  r.eq("gear: reverse + back to centre stays reverse", nextGear("reverse", 0, 0, CFG), "reverse");
  r.eq("gear: reverse + full pull down stays reverse", g("reverse", 0, 1), "reverse");
  r.eq("gear: reverse + up to 0.8 stays reverse", g("reverse", 180, 0.8), "reverse");
  let mono = true;
  let prev = 0;
  for (let i = 0; i <= 70; i++) {
    const s = stickToInput(i, 0, "forward", CFG).steer;
    if (s < prev - 1e-12) mono = false;
    prev = s;
  }
  r.ok("stick: steer is monotonic in x", mono);
  const half = 0.5 * 70;
  r.ok("stick: the curve is gentler than linear in the middle", stickToInput(half, 0, "forward", CFG).steer < 0.5);
  r.near(
    "stick: a curve of 1 is linear after the deadzone",
    stickToInput(half, 0, "forward", { ...CFG, steerCurve: 1 }).steer,
    (0.5 - 0.08) / 0.92,
    1e-9,
  );
  r.ok(
    "stick: sensitivity 1.5 steers more",
    stickToInput(half, 0, "forward", { ...CFG, sensitivity: 1.5 }).steer > stickToInput(half, 0, "forward", CFG).steer,
  );
  r.ok(
    "stick: sensitivity 0.5 steers less",
    stickToInput(half, 0, "forward", { ...CFG, sensitivity: 0.5 }).steer < stickToInput(half, 0, "forward", CFG).steer,
  );
  r.eq(
    "stick: sensitivity never exceeds full lock",
    stickToInput(70, 0, "forward", { ...CFG, sensitivity: 1.5 }).steer,
    1,
  );
  r.eq("idle: no thumb coasts", idleInput(false), { steer: 0, throttle: 0, brake: 0 });
  r.eq("idle: auto-accelerate keeps the throttle on", idleInput(true), { steer: 0, throttle: 1, brake: 0 });

  r.eq("origin: thumb inside the range keeps it", floatingOrigin({ x: 100, y: 100 }, { x: 130, y: 100 }, 70), {
    x: 100,
    y: 100,
  });
  r.eq("origin: dragged along x", floatingOrigin({ x: 100, y: 100 }, { x: 270, y: 100 }, 70), { x: 200, y: 100 });
  const o = floatingOrigin({ x: 0, y: 0 }, { x: 300, y: 400 }, 100);
  r.near("origin: diagonal drag leaves the thumb exactly maxDist away", Math.hypot(300 - o.x, 400 - o.y), 100, 1e-9);
  r.eq("origin: thumb on the origin", floatingOrigin({ x: 5, y: 5 }, { x: 5, y: 5 }, 70), { x: 5, y: 5 });
}

function reconcileChecks(r: UnitRecorder): void {
  let s = pointerDown(emptyAssignment(), 1, "stickZone");
  s = pointerDown(s, 2, "drift");
  const pos = new Map([
    [1, { x: 100, y: 300 }],
    [2, { x: 700, y: 300 }],
  ]);
  r.eq("reconcile: no active touches -> empty", reconcile(s, pos, [], 120).size, 0);
  r.same(
    "reconcile: same count -> unchanged",
    reconcile(
      s,
      pos,
      [
        { x: 900, y: 10 },
        { x: 5, y: 5 },
      ],
      120,
    ),
    s,
  );
  const far = reconcile(s, pos, [{ x: 705, y: 310 }], 120);
  r.ok("reconcile: far pointer dropped, near one kept", !far.has(1) && far.get(2) === "drift");
  const near = reconcile(s, pos, [{ x: 110, y: 290 }], 120);
  r.ok("reconcile: stick pointer near its touch kept", near.get(1) === "stick" && !near.has(2));
  const none = reconcile(s, pos, [{ x: 400, y: 100 }], 120);
  r.eq("reconcile: nothing near -> all dropped", none.size, 0);
  const twin = pointerDown(pointerDown(emptyAssignment(), 1, "drift"), 2, "rear");
  const tpos = new Map([
    [1, { x: 100, y: 100 }],
    [2, { x: 110, y: 100 }],
  ]);
  r.eq("reconcile: a touch matches one pointer only", reconcile(twin, tpos, [{ x: 105, y: 100 }], 120).size, 1);
  r.ok("reconcile: never adds", reconcile(emptyAssignment(), pos, [{ x: 1, y: 1 }], 120).size === 0);
}

function reducerChecks(r: UnitRecorder): void {
  let s = emptyAssignment();
  s = pointerDown(s, 1, "stickZone");
  s = pointerDown(s, 2, "drift");
  r.ok("two thumbs: stick and drift held", held(s, "stick") && held(s, "drift"));
  r.eq("two thumbs: stick owner", stickOwner(s), 1);
  const s2 = pointerDown(s, 3, "stickZone");
  r.eq("stale stick takeover: new pointer owns the stick", stickOwner(s2), 3);
  r.ok(
    "stale stick takeover: old owner dropped, drift untouched",
    !s2.has(1) && s2.get(2) === "drift" && s2.size === 2,
  );
  r.same("down on nothing is ignored", pointerDown(s, 4, null), s);
  const s3 = pointerDown(s, 2, "roof");
  r.ok(
    "id reuse replaces the old entry",
    s3.get(2) === "roof" && !held(s3, "drift") && held(s3, "stick") && s3.size === 2,
  );
  const s4 = pointerDown(s, 1, "stick");
  r.ok("same id back on the stick keeps one stick entry", stickOwner(s4) === 1 && s4.size === 2);
  const s5 = pointerDown(s, 5, "drift");
  r.ok("button takeover: new pointer holds it, old dropped", s5.get(5) === "drift" && !s5.has(2) && held(s5, "stick"));

  s = pointerMove(s, 2, "rear");
  r.ok("slide drift -> rear", held(s, "rear") && !held(s, "drift"));
  s = pointerMove(s, 2, null);
  r.ok("sliding onto empty space keeps the button", held(s, "rear"));
  s = pointerMove(s, 2, "drift");
  r.ok("slide rear -> drift", held(s, "drift") && !held(s, "rear"));
  s = pointerMove(s, 2, "roof");
  r.ok("slide drift -> roof", held(s, "roof") && !held(s, "drift"));
  s = pointerMove(s, 2, "lookBack");
  r.ok("no slide onto look back", held(s, "roof") && !held(s, "lookBack"));
  s = pointerMove(s, 2, "pause");
  r.ok("no slide onto pause", held(s, "roof"));
  r.same("the stick pointer never slides", pointerMove(s, 1, "drift"), s);
  s = pointerUp(s, 2);
  r.ok("up releases the button", !held(s, "roof") && held(s, "stick"));
  r.same("up of an unknown pointer is a no-op", pointerUp(s, 99), s);

  s = pointerDown(s, 5, "lookBack");
  s = pointerDown(s, 6, "rear");
  s = pointerUp(s, 1);
  r.ok("cancel of the stick pointer frees the stick", !held(s, "stick") && held(s, "lookBack") && held(s, "rear"));
  s = pointerDown(s, 7, "stick");
  r.eq("the stick can be taken again", stickOwner(s), 7);
  s = clearPointers();
  r.ok("clear releases everything", !held(s, "stick") && !held(s, "rear") && !held(s, "lookBack"));
  r.eq("a pointer can hold reset", held(pointerDown(emptyAssignment(), 1, "reset"), "reset"), true);
  r.eq("the reducer never mutates its input", [...pointerDown(emptyAssignment(), 1, "drift").keys()], [1]);
}

function settingsChecks(r: UnitRecorder): void {
  const D = DEFAULT_SETTINGS;
  const parse = (o: Record<string, unknown>) => parseSettings(JSON.stringify({ ...D, ...o }));
  r.eq("defaults: touch", D.touch, {
    mode: "auto",
    autoAccelerate: false,
    sensitivity: 1,
    joystick: "floating",
    buttonSize: "m",
    opacity: 0.8,
    leftHanded: false,
    haptics: true,
    coachSeen: false,
  });
  r.eq("defaults: frameCap", D.frameCap, 0);
  const old: Record<string, unknown> = { ...D };
  delete old.touch;
  delete old.frameCap;
  r.eq(
    "old settings without touch / frameCap keep everything else",
    parse({ ...old, touch: undefined, frameCap: undefined, graphicsPreset: "low" }).graphicsPreset,
    "low",
  );
  r.eq("old settings: touch defaults", parse({ touch: undefined }).touch, DEFAULT_TOUCH_SETTINGS);
  r.eq("old settings: frameCap defaults", parse({ frameCap: undefined }).frameCap, 0);
  r.eq(
    "valid touch settings are kept",
    parse({
      touch: {
        ...D.touch,
        mode: "on",
        leftHanded: true,
        buttonSize: "l",
        opacity: 0.5,
        sensitivity: 1.2,
        joystick: "fixed",
        autoAccelerate: true,
        haptics: false,
        coachSeen: true,
      },
    }).touch,
    {
      mode: "on",
      autoAccelerate: true,
      sensitivity: 1.2,
      joystick: "fixed",
      buttonSize: "l",
      opacity: 0.5,
      leftHanded: true,
      haptics: false,
      coachSeen: true,
    },
  );
  const bad = parse({
    touch: {
      mode: "maybe",
      autoAccelerate: "yes",
      sensitivity: "x",
      joystick: 3,
      buttonSize: "xl",
      opacity: null,
      leftHanded: true,
      haptics: 1,
      coachSeen: true,
    },
  }).touch;
  r.eq("invalid fields default individually, valid ones stay", bad, {
    ...DEFAULT_TOUCH_SETTINGS,
    leftHanded: true,
    coachSeen: true,
  });
  r.eq(
    "sensitivity is clamped",
    [parse({ touch: { sensitivity: 9 } }).touch.sensitivity, parse({ touch: { sensitivity: 0 } }).touch.sensitivity],
    [1.5, 0.5],
  );
  r.eq(
    "opacity is clamped",
    [parse({ touch: { opacity: 5 } }).touch.opacity, parse({ touch: { opacity: -1 } }).touch.opacity],
    [1, 0.3],
  );
  r.eq("non-finite numbers default", parse({ touch: { sensitivity: null } }).touch.sensitivity, 1);
  r.eq("touch as a non-object defaults", parse({ touch: 5 }).touch, DEFAULT_TOUCH_SETTINGS);
  r.eq("frameCap 30 / 60 kept", [parse({ frameCap: 30 }).frameCap, parse({ frameCap: 60 }).frameCap], [30, 60]);
  r.eq(
    "frameCap junk -> 0",
    [parse({ frameCap: 45 }).frameCap, parse({ frameCap: "30" }).frameCap, parse({ frameCap: null }).frameCap],
    [0, 0, 0],
  );
  r.eq("round-trip keeps the key order", JSON.stringify(parseSettings(JSON.stringify(D))), JSON.stringify(D));
}

export function touchSuites(): UnitSuite[] {
  return [
    { name: "unit: touch device profile", run: profileChecks },
    { name: "unit: touch stick maths", run: stickChecks },
    { name: "unit: touch pointer assignment", run: reducerChecks },
    { name: "unit: touch reconcile", run: reconcileChecks },
    { name: "unit: touch settings parsing", run: settingsChecks },
  ];
}
