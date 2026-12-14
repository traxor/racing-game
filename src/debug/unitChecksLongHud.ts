// unit: long-map HUD models and the phone profile (plan v31 WP7): sector times with split deltas, gaps in seconds, the radar's
// speed zoom and the grand default, the overview fit, and the reduced-detail profile of a grand map on a phone.
import { grandPhoneGraphics, grandPhoneProfile, grandPhoneRain } from "../app/mobilePerf";
import { TUNING } from "../config/tuning";
import { LONG_TEST } from "../maps/longTest";
import { PINEWOOD_RIDGE } from "../maps/pinewoodRidge";
import { lodFarBase } from "../scenery/Scenery";
import { gapSeconds, gaps } from "../ui/hud/gapModel";
import { effectiveMinimapModeFor, radarRadiusFor, stepRadarRadius } from "../ui/hud/minimapMode";
import { fitOverview, overviewPoint } from "../ui/hud/overviewModel";
import { SectorTimer, sectorText } from "../ui/hud/sectorModel";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function sectorChecks(r: UnitRecorder): void {
  const t = new SectorTimer(4);
  r.eq("sector: fraction to sector", [0, 0.24, 0.25, 0.99, 1].map((f) => t.sectorOf(f)), [0, 0, 1, 3, 3]);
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
  r.eq("radar: zoom at standstill and at full speed", [radarRadiusFor(0), radarRadiusFor(R.fullSpeed * 3)], [R.radiusSlow, R.radiusFast]);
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
  const big = fitOverview(new Float64Array(5000).map((_, i) => i), new Float64Array(5000).map((_, i) => i % 7));
  r.eq("overview: polyline sampled to the point budget", big.line.length / 2, TUNING.longMap.overview.points);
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
  r.eq("phone: other maps keep the far distance", lodFarBase(PINEWOOD_RIDGE, "phone"), lodFarBase(PINEWOOD_RIDGE, "desktop"));
}

export function longHudSuites(): UnitSuite[] {
  return [
    { name: "unit: sector times", run: sectorChecks },
    { name: "unit: gaps in seconds", run: gapChecks },
    { name: "unit: grand radar", run: radarChecks },
    { name: "unit: scoreboard overview fit", run: overviewChecks },
    { name: "unit: grand map phone profile", run: phoneChecks },
  ];
}
