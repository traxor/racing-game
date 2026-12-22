// unit: long-map HUD models and the phone profile (plan v31 WP7): sector times with split deltas, gaps in seconds, the radar's
// speed zoom and the grand default, the overview fit, and the reduced-detail profile of a grand map on a phone.
import { grandPhoneGraphics, grandPhoneProfile, grandPhoneRain } from "../app/mobilePerf";
import { TUNING } from "../config/tuning";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { LONG_TEST } from "../maps/longTest";
import { PINEWOOD_RIDGE } from "../maps/pinewoodRidge";
import { lodFarBase } from "../scenery/Scenery";
import {
  courseFraction,
  courseLeftM,
  courseLeftText,
  courseTickFractions,
  ringPoint,
  roundRectLength,
  roundRectPieces,
  roundRectPoint,
  showsCourseProgress,
} from "../ui/hud/courseProgress";
import { gapSeconds, gaps } from "../ui/hud/gapModel";
import { courseLabelPose } from "../ui/hud/hudLayout";
import { effectiveMinimapModeFor, radarRadiusFor, stepRadarRadius } from "../ui/hud/minimapMode";
import { fitOverview, overviewPoint } from "../ui/hud/overviewModel";
import { SectorTimer, sectorText } from "../ui/hud/sectorModel";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function sectorChecks(r: UnitRecorder): void {
  const t = new SectorTimer(4);
  r.eq(
    "sector: fraction to sector",
    [0, 0.24, 0.25, 0.99, 1].map((f) => t.sectorOf(f)),
    [0, 0, 1, 3, 3],
  );
  // lap 1: sector times 10, 12, 11, 9 (race time starts at 0 at the line)
  r.ok("sector: no line crossed at the start", !t.update(1, 0.01, 0));
  r.ok("sector: first line crossed", t.update(1, 0.26, 10));
  let v = t.view(10.5);
  r.eq("sector: first sector shown with no delta", [v.sector, v.time, v.delta, v.visible], [1, 10 - 0, null, true]);
  t.update(1, 0.51, 22);
  t.update(1, 0.76, 33);
  r.ok("sector: the lap line closes the last sector", t.update(2, 0.01, 42));
  v = t.view(42.5);
  r.eq("sector: last sector time", [v.sector, Math.round(v.time * 100) / 100], [4, 9]);
  // lap 2 is faster in sector 1 (9.5 vs 10)
  t.update(2, 0.26, 51.5);
  v = t.view(52);
  r.eq("sector: delta against the best of the sector", [v.sector, Math.round(v.delta! * 100) / 100], [1, -0.5]);
  r.ok("sector: the readout hides after sectorShowS", !t.view(51.5 + TUNING.longMap.hud.sectorShowS + 0.1).visible);
  r.ok("sector: the better time is kept as best", Math.abs(t.bestOf(0) - 9.5) < 1e-9);
  r.eq("sector: text", sectorText({ sector: 3, time: 46.123, delta: -0.4, visible: true }), "S3  46.12  -0.40");
  r.eq("sector: text without a best", sectorText({ sector: 1, time: 9, delta: null, visible: true }), "S1  9.00");
}

function gapChecks(r: UnitRecorder): void {
  const me = { distance: 1000, speed: 50 };
  const g = gaps(me, [
    { distance: 1100, speed: 50 },
    { distance: 1400, speed: 50 },
    { distance: 900, speed: 25 },
    { distance: 200, speed: 70 },
  ]);
  r.eq("gap: ahead is the nearest car in front, at my speed", g.ahead, 2);
  r.eq("gap: behind is the nearest car back, at its speed", g.behind, 4);
  r.eq("gap: the leader has nobody ahead", gaps({ distance: 5, speed: 10 }, [{ distance: 1, speed: 1 }]).ahead, null);
  r.eq("gap: the last has nobody behind", gaps({ distance: 1, speed: 10 }, [{ distance: 5, speed: 1 }]).behind, null);
  r.eq("gap: a standing car uses the speed floor", gapSeconds(80, 0), 80 / TUNING.longMap.hud.gapMinSpeed);
  r.eq("gap: capped", gapSeconds(1e9, 50), TUNING.longMap.hud.gapMaxS);
}

function radarChecks(r: UnitRecorder): void {
  const R = TUNING.longMap.radar;
  r.eq(
    "radar: zoom at standstill and at full speed",
    [radarRadiusFor(0), radarRadiusFor(R.fullSpeed * 3)],
    [R.radiusSlow, R.radiusFast],
  );
  r.ok("radar: zoom grows with speed", radarRadiusFor(20) < radarRadiusFor(40));
  const s = stepRadarRadius(R.radiusSlow, R.radiusFast, 0.5);
  r.ok("radar: the shown radius eases toward the target", s > R.radiusSlow && s < R.radiusFast);
  r.eq("radar: auto on a grand map is the radar on desktop", effectiveMinimapModeFor("auto", false, true), "rotating");
  r.eq("radar: auto on a normal map is unchanged", effectiveMinimapModeFor("auto", false, false), "fixed");
  r.eq("radar: an explicit full map wins on a grand map", effectiveMinimapModeFor("fixed", false, true), "fixed");
}

function overviewChecks(r: UnitRecorder): void {
  const xs = [0, 1000, 1000, 0];
  const zs = [0, 0, 500, 500];
  const fit = fitOverview(xs, zs, 0.1);
  const a = overviewPoint(fit, 0, 0);
  const b = overviewPoint(fit, 1000, 500);
  r.ok("overview: inside the margin", a.x >= 0.1 - 1e-9 && b.x <= 0.9 + 1e-9 && a.y >= 0.1 && b.y <= 0.9);
  r.ok("overview: aspect kept", Math.abs((b.x - a.x) / (b.y - a.y) - 2) < 1e-9);
  r.ok("overview: centred on the short axis", Math.abs((a.y + b.y) / 2 - 0.5) < 1e-9);
  const big = fitOverview(
    new Float64Array(5000).map((_, i) => i),
    new Float64Array(5000).map((_, i) => i % 7),
  );
  r.eq("overview: polyline sampled to the point budget", big.line.length / 2, TUNING.longMap.overview.points);
}

function courseProgressChecks(r: UnitRecorder): void {
  r.eq(
    "course progress: every round minimap shows it",
    [showsCourseProgress(false, 3, true), showsCourseProgress(true, 2, true), showsCourseProgress(true, 1, true)],
    [true, true, true],
  );
  r.eq(
    "course progress: a square minimap only on a grand map over one lap",
    [showsCourseProgress(true, 1, false), showsCourseProgress(true, 2, false), showsCourseProgress(false, 1, false)],
    [true, false, false],
  );
  r.eq("course progress: lap lines over several laps", courseTickFractions(4, [0.3, 0.6]), [0.25, 0.5, 0.75]);
  r.eq("course progress: sector lines over one lap", courseTickFractions(1, [0, 0.3, 0.6, 1]), [0.3, 0.6]);
  r.eq("course progress: no lines on a one-lap map without sectors", courseTickFractions(1, []), []);
  r.eq("course progress: the grid behind the line is the start", courseFraction(-0.002, 1), 0);
  r.eq("course progress: past the line is the finish", courseFraction(1.03, 1), 1);
  r.eq("course progress: share of a race over laps", courseFraction(1.5, 2), 0.75);
  r.eq(
    "course progress: no laps or a broken progress is the start",
    [courseFraction(0.5, 0), courseFraction(NaN, 1)],
    [0, 0],
  );
  r.eq("course progress: metres left", courseLeftM(0.25, 15000), 11250);
  r.eq("course progress: never negative", courseLeftM(1.2, 15000), 0);
  r.eq(
    "course progress: km left rounded up to 100 m",
    [courseLeftText(11250), courseLeftText(15000), courseLeftText(100), courseLeftText(3), courseLeftText(0)],
    ["11.3 KM LEFT", "15.0 KM LEFT", "0.1 KM LEFT", "0.1 KM LEFT", "FINISH"],
  );
  const pt = { x: 0, y: 0, dir: 0 };
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;
  const ring = (f: number): number[] => {
    const p = ringPoint(f, 100, 100, 50, pt);
    return [p.x, p.y, p.dir].map((v) => Math.round(v * 1000) / 1000);
  };
  r.eq("course progress: the ring starts at 12 o'clock heading right", ring(0), [100, 50, 0]);
  r.eq("course progress: a quarter is at 3 o'clock heading down", ring(0.25), [
    150,
    100,
    Math.round((Math.PI / 2) * 1000) / 1000,
  ]);
  r.eq("course progress: half is at 6 o'clock", ring(0.5).slice(0, 2), [100, 150]);
  r.ok(
    "course progress: rounded square outline length",
    near(roundRectLength(100, 60, 10), 2 * 80 + 2 * 40 + 2 * Math.PI * 10),
  );
  const sq = (f: number): number[] => {
    const p = roundRectPoint(f, 0, 0, 100, 100, 10, pt);
    return [p.x, p.y].map((v) => Math.round(v * 1000) / 1000);
  };
  const L = roundRectLength(100, 100, 10);
  r.eq("course progress: the border starts at the top centre", sq(0), [50, 0]);
  r.eq("course progress: along the top edge", sq(30 / L), [80, 0]);
  const c45 = roundRectPoint((40 + (Math.PI * 10) / 4) / L, 0, 0, 100, 100, 10, pt);
  r.ok(
    "course progress: half way round the top-right corner",
    near(c45.x, 90 + 10 * Math.SQRT1_2) && near(c45.y, 10 - 10 * Math.SQRT1_2) && near(c45.dir, Math.PI / 4),
  );
  r.eq(
    "course progress: the right edge runs down",
    [...sq((40 + Math.PI * 5 + 20) / L), roundRectPoint((40 + Math.PI * 5 + 20) / L, 0, 0, 100, 100, 10, pt).dir],
    [100, 30, Math.PI / 2],
  );
  r.eq("course progress: half way is the bottom centre", sq(0.5), [50, 100]);
  r.eq("course progress: the left edge runs up", sq(0.75), [0, 50]);
  r.eq("course progress: the whole way is back at the start", sq(1), [50, 0]);
  // the driven part as pieces: their length is the fraction of the outline, and they end where the dot is
  const pieceCheck = (f: number): boolean => {
    let x = 50;
    let y = 0;
    let total = 0;
    for (const pc of roundRectPieces(f, 0, 0, 100, 100, 10)) {
      if (pc.kind === "line") {
        total += Math.hypot(pc.x - x, pc.y - y);
        x = pc.x;
        y = pc.y;
      } else {
        total += (pc.a1 - pc.a0) * pc.r;
        x = pc.cx + pc.r * Math.cos(pc.a1);
        y = pc.cy + pc.r * Math.sin(pc.a1);
      }
    }
    const end = roundRectPoint(f, 0, 0, 100, 100, 10, pt);
    return near(total, f * L) && Math.abs(x - end.x) < 1e-6 && Math.abs(y - end.y) < 1e-6;
  };
  r.ok(
    "course progress: the driven pieces match the fraction and end at the dot",
    [0.05, 30 / L, (40 + (Math.PI * 10) / 4) / L, 0.37, 0.5, 0.75, 0.99, 1].every(pieceCheck),
  );
  r.eq("course progress: nothing driven is no pieces", roundRectPieces(0, 0, 0, 100, 100, 10).length, 0);
  const desk = courseLabelPose({ h: "left", v: "bottom", left: 40, top: -40, scale: 1, cx: 0, cy: 0 }, 280, 4);
  r.eq("course progress: km label right above a bottom minimap", [desk.v, desk.top, desk.cy], ["bottom", -324, 1]);
  const touch = courseLabelPose({ h: "left", v: "top", left: 176, top: 28, scale: 1.2, cx: 0, cy: 0 }, 280, 4);
  r.eq(
    "course progress: km label under a top radar, at its scale",
    [touch.v, touch.top, touch.scale],
    ["top", 28 + 284 * 1.2, 1.2],
  );
}

function phoneChecks(r: UnitRecorder): void {
  r.eq("phone: no profile on desktop", grandPhoneProfile("desktop", "grand"), null);
  r.eq("phone: no profile on a circuit", grandPhoneProfile("phone", "circuit"), null);
  const p = grandPhoneProfile("phone", "grand");
  r.ok("phone: profile on a phone on a grand map", p !== null && p.terrainMinLod >= 1 && p.foliageScale === 0.5);
  const g = grandPhoneGraphics({ foliageDensity: 1, grassDensity: 0.8 }, p);
  r.eq("phone: densities halved", [g.foliageDensity, g.grassDensity], [0.5, 0.4]);
  const same = { foliageDensity: 1, grassDensity: 1 };
  r.ok("phone: graphics untouched without a profile", grandPhoneGraphics(same, null) === same);
  const wet = { rain: "high" as const, rainLens: true };
  r.eq("phone: rain capped to low, lens off", Object.values(grandPhoneRain(wet, p)), ["low", false]);
  r.eq("phone: rain off stays off", grandPhoneRain({ rain: "off" as const, rainLens: true }, p).rain, "off");
  r.ok("phone: rain untouched without a profile", grandPhoneRain(wet, null) === wet);
  r.ok("phone: impostors earlier than on desktop", lodFarBase(LONG_TEST, "phone") < lodFarBase(LONG_TEST, "desktop"));
  r.eq(
    "phone: other maps keep the far distance",
    lodFarBase(PINEWOOD_RIDGE, "phone"),
    lodFarBase(PINEWOOD_RIDGE, "desktop"),
  );
}

/** A Restart must not carry the old run's sector times, crossing bell, horn cues or delayed wreck blasts into the new one. */
async function restartChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
  });
  try {
    const s = session as unknown as {
      sectorTimer: object | null;
      lastBellTick: number;
      worldCued: Set<string>;
      wreckBlasts: object[];
    };
    s.sectorTimer = {};
    s.lastBellTick = 5000;
    s.worldCued.add("train:0:0");
    s.wreckBlasts.push({ car: session.cars[0], source: -1, item: undefined });
    session.debug.reset();
    r.eq("restart: sector times start over", s.sectorTimer, null);
    r.ok("restart: the crossing bell may ring from tick 0", s.lastBellTick < 0, String(s.lastBellTick), "< 0");
    r.eq("restart: the horn cues of the old run are forgotten", s.worldCued.size, 0);
    r.eq("restart: no wreck blast is pending", s.wreckBlasts.length, 0);
  } finally {
    session.dispose();
  }
}

export function longHudSuites(): UnitSuite[] {
  return [
    { name: "unit: sector times", run: sectorChecks },
    { name: "unit: gaps in seconds", run: gapChecks },
    { name: "unit: grand radar", run: radarChecks },
    { name: "unit: scoreboard overview fit", run: overviewChecks },
    { name: "unit: grand map phone profile", run: phoneChecks },
    { name: "unit: course progress", run: courseProgressChecks },
    { name: "unit: restart clears the hud and cue state", run: restartChecks },
  ];
}
