// Unit suites: touch device profile, stick maths, pointer assignment reducer, touch settings parsing. Pure logic.
import { DEFAULT_SETTINGS, DEFAULT_TOUCH_SETTINGS } from "../app/AppState";
import { parseSettings } from "../app/Settings";
import { detectTouchProfile, resolveTouchMode } from "../input/deviceProfile";
import type { DeviceCaps } from "../input/deviceProfile";
import { InputDeviceTracker } from "../input/InputDevice";
import {
  clearPointers,
  combinePedals,
  emptyAssignment,
  held,
  idleInput,
  idlePedalsInput,
  inGrabCircle,
  inReverseCone,
  pedalAmount,
  pedalPressKind,
  pedalsStickToInput,
  pointerDown,
  pointerMove,
  pointerUp,
  reconcile,
  steerFrom,
  stickOwner,
  stickToInput,
  stickVector,
} from "../input/touchMath";
import type { StickConfig } from "../input/touchMath";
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
  reverseConeDeg: 50,
  forwardConeDeg: 100,
  pedalBlendDeg: 15,
  pedalDeadzone: 0.12,
  pedalCurve: 1.2,
  liftFull: 0.8,
  pedalMin: 0.35,
  pedalDriftSteer: 0.3,
  autoAccelerate: false,
  sensitivity: 1,
};
const R = 70;
/** Thumb offset (css px) at `d` degrees from straight down and `k` of the radius (k > 1: beyond the rim). */
const deg = (d: number, k: number): [number, number] => [
  Math.sin((d * Math.PI) / 180) * k * R,
  Math.cos((d * Math.PI) / 180) * k * R,
];

function stickVectorChecks(r: UnitRecorder): void {
  const inside = stickVector(0.3 * R, -0.4 * R, CFG);
  r.eq("vector: inside the rim is unchanged", [inside.nx, inside.ny], [0.3, -0.4]);
  r.near("vector: inside r", inside.r, 0.5, 1e-9);
  const rim = stickVector(...deg(30, 1), CFG);
  const far = stickVector(...deg(30, 5), CFG);
  r.near("vector: far out equals the rim point (x)", far.nx, rim.nx, 1e-9);
  r.near("vector: far out equals the rim point (y)", far.ny, rim.ny, 1e-9);
  r.near("vector: far out r is 1", far.r, 1, 1e-9);
  const diag = stickVector(1000, 1000, CFG);
  r.near("vector: 45 degrees far out is about 0.71 on x", diag.nx, Math.SQRT1_2, 1e-9);
  r.near("vector: 45 degrees far out is about 0.71 on y", diag.ny, Math.SQRT1_2, 1e-9);
  r.near("vector: straight down is 0 degrees", stickVector(0, 50, CFG).fromDownDeg, 0, 1e-9);
  r.near("vector: sideways is 90 degrees", stickVector(-50, 0, CFG).fromDownDeg, 90, 1e-9);
  r.near("vector: straight up is 180 degrees", stickVector(0, -50, CFG).fromDownDeg, 180, 1e-9);
  r.eq("steer: inside the deadzone is straight", steerFrom(0.08 - 0.001, CFG), 0);
  r.range("steer: just past the deadzone is small", steerFrom(0.09, CFG), 0.0001, 0.01);
  r.eq("steer: full lock", [steerFrom(1, CFG), steerFrom(-1, CFG)], [1, -1]);
  r.near(
    "steer: a curve of 1 is linear after the deadzone",
    steerFrom(0.5, { ...CFG, steerCurve: 1 }),
    (0.5 - 0.08) / 0.92,
    1e-9,
  );
  r.ok("steer: the curve is gentler than linear in the middle", steerFrom(0.5, CFG) < 0.5);
  r.ok("steer: sensitivity 1.5 steers more", steerFrom(0.5, { ...CFG, sensitivity: 1.5 }) > steerFrom(0.5, CFG));
  r.ok("steer: sensitivity 0.5 steers less", steerFrom(0.5, { ...CFG, sensitivity: 0.5 }) < steerFrom(0.5, CFG));
  r.eq("steer: sensitivity never exceeds full lock", steerFrom(1, { ...CFG, sensitivity: 1.5 }), 1);
  let mono = true;
  let prev = -1;
  for (let i = -70; i <= 70; i++) {
    const v = steerFrom(i / 70, CFG);
    if (v < prev - 1e-12) mono = false;
    prev = v;
  }
  r.ok("steer: monotonic in x", mono);
  r.ok("cone: straight down is in the reverse cone", inReverseCone(stickVector(0, 70, CFG), CFG));
  r.ok("cone: up is not", !inReverseCone(stickVector(0, -70, CFG), CFG));
  r.ok("cone: inside the pedal deadzone is not", !inReverseCone(stickVector(0, 0.05 * R, CFG), CFG));
}

function joystickChecks(r: UnitRecorder): void {
  r.eq("joystick: the centre is all zero", stickToInput(0, 0, CFG), { steer: 0, throttle: 0, brake: 0 });
  const dz = stickToInput(0, -0.1 * R, CFG);
  r.eq("joystick: inside the pedal deadzone gives no pedal", [dz.throttle, dz.brake], [0, 0]);
  let rising = true;
  let prev = -1;
  for (let k = 0; k <= 100; k++) {
    const t = stickToInput(0, (-k / 100) * R, CFG).throttle;
    if (t < prev - 1e-12 || (k > 12 && t <= prev)) rising = false;
    prev = t;
  }
  r.ok("joystick: throttle rises steadily with the distance going up", rising);
  r.near("joystick: full up is throttle 1", stickToInput(0, -R, CFG).throttle, 1, 1e-9);
  r.range("joystick: half way up is a part throttle", stickToInput(0, -0.5 * R, CFG).throttle, 0.2, 0.8);
  const side = stickToInput(R, 0, CFG);
  r.eq("joystick: full sideways lock throttles 1", [side.steer, side.throttle, side.brake], [1, 1, 0]);
  r.eq("joystick: full left lock steers -1", stickToInput(-R, 0, CFG).steer, -1);
  const down = stickToInput(0, R, CFG);
  r.eq("joystick: straight down brakes 1, throttle 0", [down.throttle, down.brake], [0, 1]);
  const half = stickToInput(0, 0.5 * R, CFG);
  r.ok("joystick: half down is a part brake", half.brake > 0.2 && half.brake < 0.8 && half.throttle === 0);
  const downRight = stickToInput(...deg(30, 1), CFG);
  r.eq("joystick: down-right 30 degrees brakes and steers", [downRight.brake, downRight.throttle], [1, 0]);
  r.ok("joystick: down-right steers right", downRight.steer > 0);
  r.eq("joystick: far past the rim is full deflection", stickToInput(0, 5000, CFG), stickToInput(0, R, CFG));
  const farDiag = stickToInput(1000, -1000, CFG);
  r.ok("joystick: a far diagonal does not steer full lock", farDiag.steer < 1 && farDiag.steer > 0.5);
  let maxStep = 0;
  let last = stickToInput(...deg(0, 1), CFG);
  let blendGas = false;
  for (let d = 1; d <= 180; d++) {
    const o = stickToInput(...deg(d, 1), CFG);
    maxStep = Math.max(maxStep, Math.abs(o.throttle - last.throttle), Math.abs(o.brake - last.brake));
    if (o.throttle > 0.01 && o.throttle < 0.99) blendGas = true;
    last = o;
  }
  r.ok("joystick: no jump across the blend bands (< 0.1 per degree at r = 1)", maxStep < 0.1, String(maxStep));
  r.ok("joystick: the blend band passes through partial pedals", blendGas);
  r.eq(
    "joystick: both pedals are never full together",
    (() => {
      let ok = true;
      for (let d = 0; d <= 180; d++) {
        const o = stickToInput(...deg(d, 1), CFG);
        if (o.throttle + o.brake > 1.0001) ok = false;
      }
      return ok;
    })(),
    true,
  );
  const auto = { ...CFG, autoAccelerate: true };
  r.eq("auto: the centre keeps the throttle on", stickToInput(0, 0, auto).throttle, 1);
  r.eq("auto: sideways throttles 1", stickToInput(R, 0, auto), { steer: 1, throttle: 1, brake: 0 });
  r.eq("auto: up throttles 1", stickToInput(0, -R, auto).throttle, 1);
  const ad = stickToInput(0, R, auto);
  r.eq("auto: straight down brakes with no throttle", [ad.throttle, ad.brake], [0, 1]);
  r.eq("auto: inside the reverse cone throttle is 0", stickToInput(...deg(40, 0.6), auto).throttle, 0);
  r.ok("auto: inside the reverse cone brake follows the distance", stickToInput(...deg(0, 0.6), auto).brake < 1);
  r.eq("idle: no thumb coasts", idleInput(false), { steer: 0, throttle: 0, brake: 0 });
  r.eq("idle: auto-accelerate keeps the throttle on", idleInput(true), { steer: 0, throttle: 1, brake: 0 });
}

function pedalsChecks(r: UnitRecorder): void {
  r.eq("pedals: no thumb on the stick is full auto gas", idlePedalsInput(), { steer: 0, throttle: 1, brake: 0 });
  r.eq("pedals: the centre is full gas", pedalsStickToInput(0, 0, CFG), { steer: 0, throttle: 1, brake: 0 });
  r.eq("pedals: pulling down inside the deadzone does not lift", pedalsStickToInput(0, 0.1 * R, CFG).throttle, 1);
  r.near("pedals: lift is 0 at liftFull", pedalsStickToInput(0, 0.8 * R, CFG).throttle, 0, 1e-9);
  r.near("pedals: lift is linear (half way)", pedalsStickToInput(0, ((0.12 + 0.8) / 2) * R, CFG).throttle, 0.5, 1e-9);
  r.eq("pedals: full pull down is throttle 0", pedalsStickToInput(0, R, CFG).throttle, 0);
  r.eq("pedals: stick up does nothing", pedalsStickToInput(0, -R, CFG).throttle, 1);
  r.eq("pedals: sideways does not lift", pedalsStickToInput(R, 0, CFG), { steer: 1, throttle: 1, brake: 0 });
  r.eq("pedals: the stick never brakes", pedalsStickToInput(0, R, CFG).brake, 0);
  let mono = true;
  let prev = 2;
  for (let k = 0; k <= 100; k++) {
    const t = pedalsStickToInput(0, (k / 100) * R, CFG).throttle;
    if (t > prev + 1e-12) mono = false;
    prev = t;
  }
  r.ok("pedals: throttle falls monotonically with the pull", mono);

  r.near("pedal amount: the bottom is pedalMin", pedalAmount(300, 100, 300, CFG), 0.35, 1e-9);
  r.near("pedal amount: the top is 1", pedalAmount(100, 100, 300, CFG), 1, 1e-9);
  r.near("pedal amount: the middle", pedalAmount(200, 100, 300, CFG), 0.675, 1e-9);
  r.near("pedal amount: clamped below the pedal", pedalAmount(900, 100, 300, CFG), 0.35, 1e-9);
  r.near("pedal amount: clamped above the pedal", pedalAmount(-50, 100, 300, CFG), 1, 1e-9);

  const kind = (steer: number, kmh: number, mode: "brake" | "button" = "brake") =>
    pedalPressKind(steer, kmh, 40, mode, CFG);
  r.eq("press: steer 0.5 above the drift speed is a drift press", kind(0.5, 80), "drift");
  r.eq("press: steer -0.5 above the drift speed is a drift press", kind(-0.5, 80), "drift");
  r.eq("press: steer 0.3 is enough", kind(0.3, 80), "drift");
  r.eq("press: steer 0.1 is a brake press", kind(0.1, 80), "brake");
  r.eq("press: steer 0.5 below the drift speed is a brake press", kind(0.5, 10), "brake");
  r.eq("press: steer 0.5 exactly at the drift speed is a brake press", kind(0.5, 40), "brake");
  r.eq("press: button mode, steer 0.5 at speed is a brake press", kind(0.5, 80, "button"), "brake");

  const stick = { steer: 0.5, throttle: 1, brake: 0 };
  r.eq("combine: no press passes the stick through", combinePedals(stick, null, 0), {
    steer: 0.5,
    throttle: 1,
    brake: 0,
    drift: false,
  });
  r.eq("combine: a brake press zeroes the throttle and brakes by the amount", combinePedals(stick, "brake", 0.8), {
    steer: 0.5,
    throttle: 0,
    brake: 0.8,
    drift: false,
  });
  r.eq("combine: a drift press is drift on, brake 0, throttle 0", combinePedals(stick, "drift", 0.8), {
    steer: 0.5,
    throttle: 0,
    brake: 0,
    drift: true,
  });
  r.eq("combine: the DRIFT button gives drift on with brake 0", combinePedals(stick, null, 0, true), {
    steer: 0.5,
    throttle: 1,
    brake: 0,
    drift: true,
  });
  // The press kind is decided once at touch-down: a later change of steer or speed does not change the kind the
  // caller keeps; combine only follows the kind it is given.
  const decided = kind(0.5, 80);
  const later = combinePedals({ steer: 0, throttle: 1, brake: 0 }, decided, 1);
  r.eq("press: the drift kind stays until release (steer back to 0)", [later.drift, later.brake], [true, 0]);
}

function reconcileChecks(r: UnitRecorder): void {
  let s = pointerDown(emptyAssignment(), 1, "stick");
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
  s = pointerDown(s, 1, "stick");
  s = pointerDown(s, 2, "drift");
  r.ok("two thumbs: stick and drift held", held(s, "stick") && held(s, "drift"));
  r.eq("two thumbs: stick owner", stickOwner(s), 1);
  const s2 = pointerDown(s, 3, "stick");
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

  // grab circle: the stick takes only touches within grabRadius stick radii of its fixed centre
  const o = { x: 100, y: 250 };
  r.ok("grab: the centre grabs", inGrabCircle(100, 250, o, 70, 1.6));
  r.ok("grab: inside the circle (1.5 radii) grabs", inGrabCircle(100 + 105, 250, o, 70, 1.6));
  r.ok("grab: outside the circle (1.7 radii) does not", !inGrabCircle(100, 250 - 119, o, 70, 1.6));
  r.ok("grab: a far corner of the old zone does not", !inGrabCircle(100 + 200, 250 + 90, o, 70, 1.6));
  const target = (x: number, y: number) => (inGrabCircle(x, y, o, 70, 1.6) ? "stick" : null);
  r.ok("grab: a touch inside takes the stick", held(pointerDown(emptyAssignment(), 1, target(150, 250)), "stick"));
  r.eq("grab: a touch outside does nothing", pointerDown(emptyAssignment(), 1, target(400, 100)).size, 0);

  // the pedal is in the slide group; BRAKE -> DRIFT -> BRAKE re-targets each time
  let p = pointerDown(emptyAssignment(), 1, "stick");
  p = pointerDown(p, 2, "pedal");
  r.ok("pedal: held next to the stick", held(p, "pedal") && held(p, "stick"));
  p = pointerMove(p, 2, "drift");
  r.ok("pedal: slide BRAKE -> DRIFT", held(p, "drift") && !held(p, "pedal"));
  p = pointerMove(p, 2, "pedal");
  r.ok("pedal: slide DRIFT -> BRAKE", held(p, "pedal") && !held(p, "drift"));
  r.ok("pedal: overshooting onto ROOF keeps the brake", held(pointerMove(p, 2, "roof"), "pedal"));
  r.ok("pedal: sliding onto REAR keeps the brake", held(pointerMove(p, 2, "rear"), "pedal"));
  r.ok("pedal: DRIFT -> REAR still slides", held(pointerMove(pointerMove(p, 2, "drift"), 2, "rear"), "rear"));
  r.ok(
    "pedal: ROOF -> BRAKE slides on",
    held(pointerMove(pointerDown(emptyAssignment(), 3, "roof"), 3, "pedal"), "pedal"),
  );
  p = pointerMove(p, 2, null);
  r.ok("pedal: sliding off onto empty space keeps the pedal", held(p, "pedal"));
  r.ok("pedal: no slide onto the stick", held(pointerMove(p, 2, "stick"), "pedal"));
  r.same("pedal: the stick pointer never slides onto the pedal", pointerMove(p, 1, "pedal"), p);
  const stale = pointerDown(p, 9, "pedal");
  r.ok("pedal: a new press takes over a stale one", stale.get(9) === "pedal" && !stale.has(2));
}

function settingsChecks(r: UnitRecorder): void {
  const D = DEFAULT_SETTINGS;
  const parse = (o: Record<string, unknown>) => parseSettings(JSON.stringify({ ...D, ...o }));
  r.eq("defaults: touch", D.touch, {
    mode: "auto",
    autoAccelerate: false,
    sensitivity: 1,
    scheme: "joystick",
    pedalDrift: "brake",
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
        scheme: "pedals",
        pedalDrift: "button",
        autoAccelerate: true,
        haptics: false,
        coachSeen: true,
      },
    }).touch,
    {
      mode: "on",
      autoAccelerate: true,
      sensitivity: 1.2,
      scheme: "pedals",
      pedalDrift: "button",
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
      scheme: "tilt",
      pedalDrift: 3,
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
    "an old joystick value loads and is ignored",
    parse({ touch: { ...D.touch, joystick: "fixed" } }).touch,
    D.touch,
  );
  r.eq(
    "unknown scheme -> joystick, unknown pedalDrift -> brake",
    [parse({ touch: { scheme: "x" } }).touch.scheme, parse({ touch: { pedalDrift: "x" } }).touch.pedalDrift],
    ["joystick", "brake"],
  );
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
    { name: "unit: touch stick vector", run: stickVectorChecks },
    { name: "unit: touch joystick scheme", run: joystickChecks },
    { name: "unit: touch pedals scheme", run: pedalsChecks },
    { name: "unit: touch pointer assignment", run: reducerChecks },
    { name: "unit: touch reconcile", run: reconcileChecks },
    { name: "unit: touch settings parsing", run: settingsChecks },
  ];
}
