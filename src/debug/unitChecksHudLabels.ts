// Unit suites: the nametag maths (selection, fades, scale, projection). Pure logic.
import { projectAnchor, segmentHitsBox, selectTags, stepFade, tagAlpha, tagScale } from "../ui/hud/nametagMath";
import type { Projected } from "../ui/hud/nametagMath";
import {
  DamageNumberPool,
  edgeClamp,
  jitterOf,
  numberText,
  projectSigned,
  shieldText,
  tierOf,
} from "../ui/hud/damageNumberModel";
import type { DamageSpawn } from "../ui/hud/damageNumberModel";
import { DEFAULT_SETTINGS } from "../app/AppState";
import { parseSettings, sanitizeDamageNumbers } from "../app/Settings";
import { TUNING } from "../config/tuning";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const CAM = { x: 0, y: 0, z: 0 };
const at = (d: number) => ({ x: d, y: 0, z: 0 });

function selectChecks(r: UnitRecorder): void {
  const out: number[] = [];
  const cars = [at(50), at(10), at(30), at(5), at(90), at(20), at(40), at(60)];
  r.eq(
    "nearest first, view car skipped, range applied, capped",
    [...selectTags(cars, 3, CAM, 6, 70, out)],
    [1, 5, 2, 6, 0, 7],
  );
  r.eq("cap of 3 keeps the nearest", [...selectTags(cars, -1, CAM, 3, 70, out)], [3, 1, 5]);
  r.eq("out is cleared between calls", [...selectTags(cars, -1, CAM, 2, 70, out)], [3, 1]);
  r.eq("beyond the range gets nothing", [...selectTags([at(71), at(200)], -1, CAM, 6, 70, out)], []);
  r.eq("exactly at the range counts", [...selectTags([at(70)], -1, CAM, 6, 70, out)], [0]);
  r.eq("the view car alone gets nothing", [...selectTags([at(0)], 0, CAM, 6, 70, out)], []);
  r.eq("eligible filter", [...selectTags(cars, -1, CAM, 6, 70, out, (i) => i % 2 === 0)], [2, 6, 0]);
  r.eq("zero cap", [...selectTags(cars, -1, CAM, 0, 70, out)], []);
  // a full list is replaced by a nearer car
  r.eq(
    "a nearer car displaces the farthest",
    [...selectTags([at(60), at(61), at(62), at(10)], -1, CAM, 3, 70, out)],
    [3, 0, 1],
  );
  // 3-D distance, not horizontal
  r.eq("height counts", [...selectTags([{ x: 0, y: 80, z: 0 }], -1, CAM, 6, 70, out)], []);
}

function fadeChecks(r: UnitRecorder): void {
  const N = TUNING.hud.nametags;
  r.eq("defaults", [N.range, N.fade, N.maxTags], [70, 15, 6]);
  const C = { range: 70, fade: 15, nearM: 8, nearAlpha: 1, farAlpha: 0.3, wreckedAlpha: 0.4 };
  r.eq("near alpha when close", tagAlpha(3, C, 1, false), 1);
  r.eq("near alpha at nearM", tagAlpha(8, C, 1, false), 1);
  r.near("far alpha at range - fade", tagAlpha(55, C, 1, false), 0.3, 1e-9);
  r.near("half way between nearM and range - fade", tagAlpha(31.5, C, 1, false), 0.65, 1e-9);
  const ramp = [10, 20, 30, 40, 50, 54].map((d) => tagAlpha(d, C, 1, false));
  r.eq(
    "more transparent the further away",
    ramp.every((a, i) => i === 0 || a < ramp[i - 1]!),
    true,
  );
  r.near("half way through the edge fade", tagAlpha(62.5, C, 1, false), 0.15, 1e-9);
  r.eq("zero at the range", tagAlpha(70, C, 1, false), 0);
  r.eq("zero beyond", tagAlpha(90, C, 1, false), 0);
  r.near("occlusion multiplies", tagAlpha(5, C, 0.25, false), 0.25, 1e-9);
  r.near("wrecked dims to 40%", tagAlpha(5, C, 1, true), 0.4, 1e-9);
  r.near("wrecked, occluded and fading multiply", tagAlpha(62.5, C, 0.5, true), 0.15 * 0.5 * 0.4, 1e-9);
  r.eq("visible is clamped", tagAlpha(5, C, 3, false), 1);
  r.near("fade 0 is a hard edge", tagAlpha(69.9, { ...C, fade: 0 }, 1, false), 1 + (0.3 - 1) * (61.9 / 62), 1e-9);
  r.eq("fade 0: zero at the range", tagAlpha(70, { ...C, fade: 0 }, 1, false), 0);
  r.eq("tuned near/far alphas", [N.nearAlpha, N.farAlpha], [0.6, 0.3]);
  // the 0.15 s occlusion fade
  let v = 1;
  for (let i = 0; i < 5; i++) v = stepFade(v, 0, 1 / 60, 0.15);
  r.near("fades out in 0.15 s: 5 frames of 1/60 s is a third left", v, 1 - 5 / 9, 1e-9);
  for (let i = 0; i < 5; i++) v = stepFade(v, 0, 1 / 60, 0.15);
  r.eq("and is gone after 9 frames", v, 0);
  r.eq("fades back in and stops at 1", stepFade(0.95, 1, 1, 0.15), 1);
  r.eq("zero fade time snaps", stepFade(1, 0, 0.001, 0), 0);
}

function scaleChecks(r: UnitRecorder): void {
  r.eq("full size when near", tagScale(2, 8, 70, 0.6), 1);
  r.eq("full size at near", tagScale(8, 8, 70, 0.6), 1);
  r.eq("min scale at far", tagScale(70, 8, 70, 0.6), 0.6);
  r.eq("clamped beyond far", tagScale(500, 8, 70, 0.6), 0.6);
  const mid = tagScale(39, 8, 70, 0.6);
  r.ok("in between", mid > 0.6 && mid < 1);
  r.near("linear half way", mid, 0.8, 1e-9);
  r.ok("monotone", tagScale(20, 8, 70, 0.6) > tagScale(30, 8, 70, 0.6));
}

/** An identity-like view * projection of a camera at the origin looking down +z: x' = x, y' = y, w = z (a 90 degree fov). */
const LOOK_Z = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0];

function projectChecks(r: UnitRecorder): void {
  const o: Projected = { x: 0, y: 0, behind: false };
  projectAnchor(0, 0, 10, LOOK_Z, 1920, 1080, o);
  r.eq("straight ahead is the screen centre", [o.x, o.y, o.behind], [960, 540, false]);
  projectAnchor(10, 0, 10, LOOK_Z, 1920, 1080, o);
  r.eq("right at the edge", [o.x, o.y], [1920, 540]);
  projectAnchor(0, 10, 10, LOOK_Z, 1920, 1080, o);
  r.eq("up is a smaller y", [o.x, o.y], [960, 0]);
  projectAnchor(0, 0, -10, LOOK_Z, 1920, 1080, o);
  r.ok("behind the camera is flagged", o.behind);
  projectAnchor(0, 0, 0, LOOK_Z, 1920, 1080, o);
  r.ok("on the camera plane counts as behind", o.behind);
}

function boxChecks(r: UnitRecorder): void {
  const b = { x: 0, y: 0, z: 0, radius: 5, halfAlong: 10, heading: 0, height: 20 };
  const P = (x: number, y: number, z: number) => ({ x, y, z });
  r.ok("through the box", segmentHitsBox(P(-20, 2, 0), P(20, 2, 0), b));
  r.ok("along the long side, past it", !segmentHitsBox(P(8, 2, -30), P(8, 2, 30), b));
  r.ok("along the long side, through it", segmentHitsBox(P(3, 2, -30), P(3, 2, 30), b));
  r.ok("over the roof", !segmentHitsBox(P(-20, 25, 0), P(20, 25, 0), b));
  r.ok("under the ground", !segmentHitsBox(P(-20, -2, 0), P(20, -2, 0), b));
  r.ok("segment ending short of it", !segmentHitsBox(P(-20, 2, 0), P(-6, 2, 0), b));
  r.ok("segment starting inside", segmentHitsBox(P(0, 2, 0), P(30, 2, 0), b));
  // rotated a quarter turn: the long axis now runs along world x
  const q = { ...b, heading: Math.PI / 2 };
  r.ok("rotated: long axis along x is hit at x = 8", segmentHitsBox(P(8, 2, -30), P(8, 2, 30), q));
  r.ok("rotated: narrow across z, past it at z = 8", !segmentHitsBox(P(-30, 2, 8), P(30, 2, 8), q));
  r.ok(
    "no halfAlong = square footprint",
    segmentHitsBox(P(0, 2, -9), P(0, 2, 9), { x: 0, y: 0, z: 0, radius: 5, height: 5 }) &&
      !segmentHitsBox(P(6, 2, -9), P(6, 2, 9), { x: 0, y: 0, z: 0, radius: 5, height: 5 }),
  );
}

function settingChecks(r: UnitRecorder): void {
  r.ok("nametags default on", DEFAULT_SETTINGS.nametags);
  const old = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>;
  delete old.nametags;
  r.ok("an old save without nametags loads on", parseSettings(JSON.stringify(old)).nametags);
  r.ok("a junk value loads on", parseSettings(JSON.stringify({ ...old, nametags: "no" })).nametags);
  r.ok("false round-trips", !parseSettings(JSON.stringify({ ...old, nametags: false })).nametags);
}

// ---------------------------------------------------------------- damage numbers

const D = TUNING.hud.damageNumbers;
const hit = (o: Partial<DamageSpawn> = {}): DamageSpawn => ({
  side: "dealt",
  target: 1,
  lost: 20,
  absorbed: 0,
  kind: "missile",
  wrecked: false,
  ...o,
});

function dmgLifeChecks(r: UnitRecorder): void {
  r.eq(
    "defaults",
    [
      D.lifeS,
      D.riseM,
      D.popScale,
      D.popS,
      D.fadeS,
      D.mergeWindowS,
      D.bigAt,
      D.smallBelow,
      D.minShowHp,
      D.pool,
      D.maxDistM,
      D.takenOffsetPx,
    ],
    [0.9, 1.2, 1.4, 0.12, 0.3, 0.3, 30, 10, 0.5, 20, 200, -40],
  );
  const pool = new DamageNumberPool(4);
  const e = pool.spawn(hit())!;
  r.ok("a hit spawns a live number", e.active && pool.liveCount === 1);
  r.eq("born at full pop scale and alpha", [e.scale, e.alpha, e.riseM], [D.popScale, 1, 0]);
  pool.step(D.popS);
  r.near("the pop has settled after popS", e.scale, 1, 1e-9);
  pool.step(0.3);
  r.ok("rises", e.riseM > 0 && e.riseM < D.riseM);
  r.eq("fully opaque before the fade", e.alpha, 1);
  pool.step(0.3);
  r.ok("fading in the last fadeS", e.alpha < 1 && e.alpha > 0);
  pool.step(0.2);
  r.near("rise reaches riseM by the end of life", e.riseM, D.riseM, 0.05);
  const live = pool.step(0.1);
  r.ok("expired after lifeS", live.length === 0 && !e.active);
  const e2 = pool.spawn(hit({ lost: 5 }));
  r.ok("a slot is reused after expiry", e2 !== null && e2.slot === e.slot && e2.active);
  r.eq(
    "numbers are rounded, minus-prefixed",
    [numberText({ tier: "normal", lost: 11.6 }), numberText({ tier: "normal", lost: 0.5 })],
    ["-12", "-1"],
  );
  r.eq("wreck text", numberText({ tier: "wreck", lost: 42 }), "-42  WRECKED");
  r.eq("immune text", numberText({ tier: "immune", lost: 0 }), "IMMUNE");
  r.eq("immune has no shield text", shieldText({ tier: "immune", absorbed: 5 }), "");
  {
    const ip = new DamageNumberPool(4);
    const a = ip.spawn(hit({ lost: 0, immune: true }))!;
    r.ok("an immune hit spawns an IMMUNE number", a.tier === "immune" && ip.liveCount === 1);
    const rev = a.rev;
    ip.step(0.2);
    const b = ip.spawn(hit({ lost: 0, immune: true }))!;
    r.ok("rapid immune hits merge into one quiet number", b === a && ip.liveCount === 1 && a.rev === rev);
    ip.spawn(hit({ lost: 0, immune: true, target: 2 }));
    r.eq("another target gets its own", ip.liveCount, 2);
    ip.step(0.6);
    const c = ip.spawn(hit({ lost: 0, immune: true }))!;
    r.ok("after the merge window a new IMMUNE number", c !== a || c.ageS === 0);
    r.eq("a taken immune hit still shows", ip.spawn(hit({ side: "taken", immune: true }))?.tier, "immune");
  }
  r.eq("blocked text", numberText({ tier: "blocked", lost: 0 }), "BLOCKED");
  r.eq(
    "shield text",
    [
      shieldText({ tier: "normal", absorbed: 25 }),
      shieldText({ tier: "blocked", absorbed: 25 }),
      shieldText({ tier: "normal", absorbed: 0 }),
    ],
    ["⛨25", "", ""],
  );
  const j = [0, 1, 2, 3, 4, 5].map(jitterOf);
  r.ok(
    "jitter is in range, varied and repeatable",
    j.every((v) => v >= -1 && v < 1) && new Set(j).size === 6 && jitterOf(7) === jitterOf(7),
  );
}

function dmgPoolChecks(r: UnitRecorder): void {
  const pool = new DamageNumberPool(3);
  for (let i = 0; i < 3; i++) {
    pool.spawn(hit({ target: i }));
    pool.step(0.1);
  }
  r.eq("full", pool.liveCount, 3);
  const e = pool.spawn(hit({ target: 9 }))!;
  r.eq("a full pool recycles the oldest (the first spawned)", [e.slot, e.target, pool.liveCount], [0, 9, 3]);
  const ages = pool.entries.map((x) => x.ageS);
  r.ok("the recycled entry restarted its age", ages[0] === 0 && ages[1]! > 0);
  pool.clear();
  r.eq("clear empties it", pool.liveCount, 0);
  pool.spawn(hit({ side: "taken", target: 0 }));
  pool.spawn(hit({ side: "dealt", target: 1 }));
  pool.clearSide("taken");
  r.eq("clearSide keeps the other side", [pool.liveCount, pool.entries.find((x) => x.active)!.side], [1, "dealt"]);
}

function dmgMergeChecks(r: UnitRecorder): void {
  const gun = (o: Partial<DamageSpawn> = {}) => hit({ kind: "bullet", lost: 6, ...o });
  const pool = new DamageNumberPool(6);
  const a = pool.spawn(gun())!;
  pool.step(0.1);
  const b = pool.spawn(gun())!;
  r.ok("a second bullet inside the window merges", a === b && pool.liveCount === 1);
  r.eq("and adds up", b.lost, 12);
  r.eq("and restarts the pop", [b.popAgeS, b.scale], [0, D.popScale]);
  r.eq("without restarting the rise clock", b.ageS > 0, true);
  pool.step(0.25);
  const c = pool.spawn(gun())!;
  r.ok("the window is measured from the LAST hit (rolling)", c === a && c.lost === 18);
  r.eq("tier follows the total", c.tier, "normal");
  pool.step(0.35);
  const d = pool.spawn(gun())!;
  r.ok("outside the window it is a new number", d !== a && pool.liveCount === 2);
  pool.step(0.1);
  r.ok("another target does not merge", pool.spawn(gun({ target: 2 }))!.target === 2 && pool.liveCount === 3);
  r.ok("the other side does not merge", pool.spawn(gun({ side: "taken" }))!.side === "taken" && pool.liveCount === 4);
  r.ok(
    "another kind does not merge",
    pool.spawn(hit({ kind: "rocket", lost: 6 }))!.kind === "rocket" && pool.liveCount === 5,
  );
  const m1 = pool.spawn(hit({ kind: "missile", target: 4 }))!;
  const m2 = pool.spawn(hit({ kind: "missile", target: 4 }))!;
  r.ok("missiles never merge", m1 !== m2);
  // Darts: rockets merge on the same target
  const p2 = new DamageNumberPool(4);
  const r1 = p2.spawn(hit({ kind: "rocket", lost: 12 }))!;
  p2.step(0.15);
  const r2 = p2.spawn(hit({ kind: "rocket", lost: 12 }))!;
  p2.step(0.15);
  const r3 = p2.spawn(hit({ kind: "rocket", lost: 12 }))!;
  r.ok("a Darts volley merges into one number", r1 === r2 && r2 === r3 && r3.lost === 36 && r3.tier === "big");
  // shield share adds up
  const p3 = new DamageNumberPool(2);
  p3.spawn(gun({ lost: 2, absorbed: 4 }));
  const s3 = p3.spawn(gun({ lost: 2, absorbed: 4 }))!;
  r.eq("the shield share merges too", [s3.lost, s3.absorbed], [4, 8]);
  // crash window
  const p4 = new DamageNumberPool(2);
  const c1 = p4.spawn(hit({ kind: "crash", side: "taken", target: 0, lost: 8 }))!;
  p4.step(TUNING.damage.crash.windowS - 0.05);
  const c2 = p4.spawn(hit({ kind: "crash", side: "taken", target: 0, lost: 9 }))!;
  r.ok("crash ticks inside the crash window merge", c1 === c2 && c2.lost === 17);
  p4.step(TUNING.damage.crash.windowS + 0.05);
  r.ok(
    "and a later crash is a new number",
    p4.spawn(hit({ kind: "crash", side: "taken", target: 0, lost: 9 }))!.lost === 9,
  );
}

function dmgWaterChecks(r: UnitRecorder): void {
  const w = (o: Partial<DamageSpawn> = {}) => hit({ kind: "water", side: "taken", target: 0, lost: 2, ...o });
  const pool = new DamageNumberPool(4);
  const first = pool.spawn(w())!;
  for (let i = 0; i < 6; i++) {
    pool.step(0.15);
    r.ok(`tick ${i + 1} at a 0.15 s gap keeps merging`, pool.spawn(w()) === first);
  }
  r.eq("one rolling number", [pool.liveCount, first.lost], [1, 14]);
  pool.step(0.25);
  const next = pool.spawn(w())!;
  r.ok("a gap above 0.2 s ends it", next !== first && next.lost === 2);
  // small ticks add up until they show
  const p2 = new DamageNumberPool(4);
  const out: boolean[] = [];
  for (let i = 0; i < 4; i++) {
    out.push(p2.spawn(w({ lost: 0.2 })) !== null);
    p2.step(0.1);
  }
  r.eq("0.2 HP ticks below minShowHp build up until 0.6 shows", out, [false, false, true, true]);
  r.near("the shown number carries the accumulated loss", p2.entries.find((x) => x.active)!.lost, 0.8, 1e-9);
  const p3 = new DamageNumberPool(4);
  r.ok("a lone tiny loss is dropped", p3.spawn(hit({ lost: 0.3 })) === null && p3.liveCount === 0);
  r.ok(
    "a tiny loss merges into a live number",
    (() => {
      const q = new DamageNumberPool(4);
      const e = q.spawn(hit({ kind: "bullet", lost: 3 }))!;
      q.spawn(hit({ kind: "bullet", lost: 0.1 }));
      return Math.abs(e.lost - 3.1) < 1e-9;
    })(),
  );
  const p4 = new DamageNumberPool(4);
  p4.spawn(w({ lost: 0.3 }));
  p4.step(2);
  r.ok("stale pending ticks do not carry over", p4.spawn(w({ lost: 0.3 })) === null);
  r.ok(
    "a taken wreck shows no number",
    new DamageNumberPool(2).spawn(hit({ side: "taken", wrecked: true, lost: 50 })) === null,
  );
  const dw = new DamageNumberPool(2);
  const wr = dw.spawn(hit({ lost: 42, wrecked: true }))!;
  r.eq("a dealt wreck shows", [wr.tier, numberText(wr)], ["wreck", "-42  WRECKED"]);
  const gm = new DamageNumberPool(2);
  const g1 = gm.spawn(hit({ kind: "bullet", lost: 5 }))!;
  gm.spawn(hit({ kind: "bullet", lost: 5, wrecked: true }));
  r.eq("a wrecking bullet turns the rolling number into the wreck", g1.tier, "wreck");
  const bl = new DamageNumberPool(2).spawn(hit({ lost: 0, absorbed: 25 }))!;
  r.eq("a fully shielded hit shows BLOCKED", [bl.tier, numberText(bl)], ["blocked", "BLOCKED"]);
}

function dmgTierChecks(r: UnitRecorder): void {
  r.eq("below 10 is small", tierOf("dealt", 9.9, 0, false, "bullet"), "small");
  r.eq("10 is normal", tierOf("dealt", 10, 0, false, "missile"), "normal");
  r.eq("29.9 is normal", tierOf("dealt", 29.9, 0, false, "missile"), "normal");
  r.eq("30 is big", tierOf("dealt", 30, 0, false, "missile"), "big");
  r.eq("dealt wreck", tierOf("dealt", 42, 0, true, "missile"), "wreck");
  r.eq("taken wreck is not a wreck tier", tierOf("taken", 42, 0, true, "missile"), "big");
  r.eq("all absorbed is blocked", tierOf("dealt", 0, 25, false, "missile"), "blocked");
  r.eq("a part absorbed keeps its size tier", tierOf("dealt", 10, 25, false, "missile"), "normal");
  r.eq("nothing lost, nothing absorbed is small", tierOf("dealt", 0, 0, false, "missile"), "small");
  r.eq("blocked on the taken side too", tierOf("taken", 0.2, 25, false, "missile"), "blocked");
}

function dmgEdgeChecks(r: UnitRecorder): void {
  const vp = { w: 1920, h: 1080 };
  const m = 70;
  r.eq("on screen: unchanged, no chevron", edgeClamp(800, 400, false, vp, m), { x: 800, y: 400, angle: null });
  r.eq("inside the margin band counts as off screen", edgeClamp(1900, 540, false, vp, m).x, 1850);
  const right = edgeClamp(3000, 540, false, vp, m);
  r.eq("right of the screen: right edge, pointing right", [right.x, right.y, right.angle], [1850, 540, 0]);
  const left = edgeClamp(-500, 540, false, vp, m);
  r.near("left: pointing left (pi)", Math.abs(left.angle!), Math.PI, 1e-9);
  r.eq("left clamps to the margin", left.x, 70);
  const up = edgeClamp(960, -400, false, vp, m);
  r.near("above: pointing up (-pi/2, y is down)", up.angle!, -Math.PI / 2, 1e-9);
  r.eq("above clamps to the top margin", [up.x, up.y], [960, 70]);
  const corner = edgeClamp(3000, 2000, false, vp, m);
  r.ok(
    "diagonal: on the inset rectangle, pointing down-right",
    corner.angle! > 0 && corner.angle! < Math.PI / 2 && (corner.x === 1850 || corner.y === 1010),
  );
  r.ok("clamped point is inside the rectangle", corner.x <= 1850 + 1e-9 && corner.y <= 1010 + 1e-9);
  const dead = edgeClamp(960, 540, true, vp, m);
  r.near("dead behind points down", dead.angle!, Math.PI / 2, 1e-9);
  r.eq("dead behind sits on the bottom edge", [dead.x, dead.y], [960, 1010]);
  const behindRight = edgeClamp(1500, 540, true, vp, m);
  r.ok("behind-right is forced to the edge, pointing right", behindRight.angle === 0 && behindRight.x === 1850);
  // projectSigned: a car behind the camera keeps the side it is on
  const o = { x: 0, y: 0, behind: false };
  projectSigned(5, 0, -10, LOOK_Z, 1920, 1080, o);
  r.ok("behind and to the right: flagged, x still to the right of centre", o.behind && o.x > 960);
  projectSigned(-5, 0, -10, LOOK_Z, 1920, 1080, o);
  r.ok("behind and to the left: x left of centre", o.behind && o.x < 960);
  projectSigned(0, 0, 10, LOOK_Z, 1920, 1080, o);
  r.eq("ahead matches projectAnchor", [o.x, o.y, o.behind], [960, 540, false]);
}

function dmgSettingChecks(r: UnitRecorder): void {
  r.eq("default is all", DEFAULT_SETTINGS.damageNumbers, "all");
  r.eq("sanitise", ["all", "dealt", "off", "junk", undefined, 3, true].map(sanitizeDamageNumbers), [
    "all",
    "dealt",
    "off",
    "all",
    "all",
    "all",
    "all",
  ]);
  const old = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>;
  delete old.damageNumbers;
  r.eq("an old save loads on", parseSettings(JSON.stringify(old)).damageNumbers, "all");
  r.eq("dealt round-trips", parseSettings(JSON.stringify({ ...old, damageNumbers: "dealt" })).damageNumbers, "dealt");
  r.eq("off round-trips", parseSettings(JSON.stringify({ ...old, damageNumbers: "off" })).damageNumbers, "off");
  r.eq("junk falls back", parseSettings(JSON.stringify({ ...old, damageNumbers: "loud" })).damageNumbers, "all");
}

export function hudLabelSuites(): UnitSuite[] {
  return [
    { name: "unit: nametag selection", run: selectChecks },
    { name: "unit: nametag fade", run: fadeChecks },
    { name: "unit: nametag scale", run: scaleChecks },
    { name: "unit: nametag projection", run: projectChecks },
    { name: "unit: nametag building occlusion", run: boxChecks },
    { name: "unit: nametag setting", run: settingChecks },
    { name: "unit: damage number life", run: dmgLifeChecks },
    { name: "unit: damage number pool", run: dmgPoolChecks },
    { name: "unit: damage number merging", run: dmgMergeChecks },
    { name: "unit: damage number water and small losses", run: dmgWaterChecks },
    { name: "unit: damage number tiers", run: dmgTierChecks },
    { name: "unit: damage number edge clamp", run: dmgEdgeChecks },
    { name: "unit: damage number setting", run: dmgSettingChecks },
  ];
}
