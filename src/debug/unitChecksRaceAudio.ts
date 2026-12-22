// Unit suite: the pure decisions of the race audio view (audio/mixLogic.ts): engine voice selection with hysteresis,
// tyre / surface / wind levels, impact and explosion classification.
import {
  alarmsHalted,
  chooseEngines,
  gunSound,
  missileWarningLevel,
  zoneAlarmOn,
  explosionLayers,
  soundArrived,
  iceEventPlan,
  iceHissLevel,
  iceLaneTarget,
  impactCue,
  lakeEmitterKind,
  landingCue,
  listenerTunnelDepth,
  rollLevels,
  squealCue,
  tunnelMix,
  tyreLevels,
  tyreLoopLevels,
  windLevel,
} from "../audio/mixLogic";
import type { TyreInput } from "../audio/mixLogic";
import { raceCueList } from "../audio/sfx/raceCues";
import { CUES } from "../audio/sfx/cues";
import type { SfxCueId } from "../audio/sfx/cues";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const cand = (id: number, d: number): { id: number; d2: number } => ({ id, d2: d * d });
const tyre = (o: Partial<TyreInput>): TyreInput => ({
  speed: 30,
  lateral: 0,
  forward: 30,
  throttle: 0.5,
  braking: false,
  drifting: false,
  groundedShare: 1,
  offRoadShare: 0,
  ...o,
});

function raceAudio(r: UnitRecorder): void {
  // engines: the 3 nearest, and a swap only when clearly closer
  let set = chooseEngines([], [cand(1, 10), cand(2, 30), cand(3, 50), cand(4, 80)]);
  r.eq("engines: the 3 nearest", [...set].sort(), [1, 2, 3]);
  set = chooseEngines(set, [cand(1, 10), cand(2, 30), cand(3, 50), cand(4, 45)]);
  r.eq("engines: a slightly closer car does not swap in", [...set].sort(), [1, 2, 3]);
  set = chooseEngines(set, [cand(1, 10), cand(2, 30), cand(3, 60), cand(4, 40)]);
  r.eq("engines: a clearly closer car (> 15 m) swaps in", [...set].sort(), [1, 2, 4]);
  set = chooseEngines([1], [cand(1, 300)]);
  r.eq("engines: out of range drops", set, []);
  // tyres
  r.near("tyres: straight driving is silent", tyreLevels(tyre({})).squeal, 0, 1e-9);
  r.ok("tyres: a hard slide squeals", tyreLevels(tyre({ lateral: 8 })).squeal > 0.9);
  r.ok("tyres: off the road squeals less", tyreLevels(tyre({ lateral: 8, offRoadShare: 1 })).squeal < 0.3);
  r.ok("tyres: airborne is silent", tyreLevels(tyre({ lateral: 8, groundedShare: 0 })).squeal === 0);
  r.ok("tyres: a launch squeals", tyreLevels(tyre({ throttle: 1, forward: 2, speed: 2 })).squeal > 0.2);
  // surface
  r.ok("surface: road is asphalt", rollLevels(30, 1, 0, "forest").rollAsphalt > 0.5);
  r.ok("surface: forest off-road is grass", rollLevels(30, 1, 1, "forest").rollGrass > 0.5);
  r.ok("surface: canyon off-road is gravel", rollLevels(30, 1, 1, "canyon").rollGravel > 0.5);
  r.ok("surface: city off-road is concrete", rollLevels(30, 1, 1, "city").rollConcrete > 0.5);
  // snow map: ice lane and snow
  r.ok(
    "surface: the ice lane rolls on ice, not asphalt",
    rollLevels(30, 1, 0, "alpine", "ice").rollIce > 0.5 && rollLevels(30, 1, 0, "alpine", "ice").rollAsphalt === 0,
  );
  r.ok(
    "surface: alpine off-road is snow (not grass)",
    rollLevels(30, 1, 1, "alpine").rollSnow > 0.5 && rollLevels(30, 1, 1, "alpine").rollGrass === 0,
  );
  r.ok("surface: an alpine road without an ice range is asphalt", rollLevels(30, 1, 0, "alpine").rollAsphalt > 0.5);
  r.ok(
    "surface: a car half on the road, half in the snow blends both",
    rollLevels(30, 1, 0.5, "alpine", "ice").rollIce > 0.1 && rollLevels(30, 1, 0.5, "alpine", "ice").rollSnow > 0.1,
  );
  r.ok(
    "surface: forest and canyon are unchanged (no ice or snow loops)",
    rollLevels(30, 1, 1, "forest").rollSnow === 0 && rollLevels(30, 1, 0, "canyon").rollIce === 0,
  );
  r.eq(
    "tyres: the slide loop on the ice lane is the hiss, elsewhere the squeal",
    [squealCue("ice", 0), squealCue("ice", 1), squealCue("asphalt", 0)],
    ["iceHiss", "tyreSqueal", "tyreSqueal"],
  );
  r.eq(
    "tyres: only a car mostly on the road counts as on the lane",
    [iceLaneTarget("ice", 0.25), iceLaneTarget("ice", 0.75), iceLaneTarget("asphalt", 0)],
    [1, 0, 0],
  );
  const slide = tyre({ lateral: 8, drifting: true });
  const onIce = tyreLoopLevels(slide, 1);
  const onAsphalt = tyreLoopLevels(slide, 0);
  r.ok(
    "tyres: a slide on the lane is hiss, no squeal; on asphalt the other way round",
    onIce.iceHiss > 0.8 && onIce.squeal === 0 && onAsphalt.squeal > 0.8 && onAsphalt.iceHiss === 0,
  );
  r.ok(
    "tyres: ice hiss starts at a gentle slip the asphalt squeal ignores",
    iceHissLevel(tyre({ lateral: 2 })) > 0.2 && tyreLevels(tyre({ lateral: 2 })).squeal < 0.01,
  );
  r.ok(
    "tyres: ice hiss is silent when airborne and light when going straight",
    iceHissLevel(tyre({ lateral: 8, groundedShare: 0 })) === 0 && iceHissLevel(tyre({})) < 0.25,
  );
  const mid = tyreLoopLevels(slide, 0.5);
  r.ok(
    "tyres: the lane crossfade is continuous (half on the lane = both audible)",
    mid.squeal > 0.2 && mid.iceHiss > 0.2,
  );
  // tunnels
  r.ok(
    "tunnel: outside is dry and untouched",
    tunnelMix(0).wet === 0 && tunnelMix(0).wind === 1 && tunnelMix(0).ambience === 1 && tunnelMix(0).music === 1,
  );
  const deep = tunnelMix(1);
  r.ok(
    "tunnel: deep inside the reverb is up, wind and weather duck hard, music a little",
    deep.wet > 0.4 && deep.wind < 0.5 && deep.ambience < 0.3 && deep.music > 0.7 && deep.music < 0.9,
  );
  r.ok(
    "tunnel: monotonic in depth",
    [0, 0.25, 0.5, 0.75, 1].every(
      (d, i, a) =>
        i === 0 ||
        (tunnelMix(d).wet > tunnelMix(a[i - 1]!).wet &&
          tunnelMix(d).ambience < tunnelMix(a[i - 1]!).ambience &&
          tunnelMix(d).wind < tunnelMix(a[i - 1]!).wind),
    ),
  );
  r.ok("tunnel: out-of-range depth is clamped", tunnelMix(-1).wet === 0 && tunnelMix(5).wet === tunnelMix(1).wet);
  r.ok(
    "tunnel: a listener on the mountain above the road (far from the centreline) hears no tunnel",
    listenerTunnelDepth(1, 40) === 0 && listenerTunnelDepth(1, 3) === 1 && listenerTunnelDepth(0, 0) === 0,
  );
  // ice
  r.eq(
    "lake emitters: ice creaks on a frozen lake, lapping on open water",
    [lakeEmitterKind(true), lakeEmitterKind(false)],
    ["ice", "lake"],
  );
  r.eq(
    "ice events: one cue each, positional",
    (["crack", "open", "splash", "refreeze", "rim"] as const).map((k) =>
      iceEventPlan(k, false)
        .map((s) => `${s.cue}${s.flat ? "!" : ""}`)
        .join("+"),
    ),
    ["iceCrack", "iceOpen", "iceSplash", "iceRefreeze", "rimBoom"],
  );
  r.eq(
    "ice events: the view car sinks into a muffled flat cue, a rival is a positional splash",
    [
      iceEventPlan("sunk", true).map((s) => `${s.cue}${s.flat ? "!" : ""}`),
      iceEventPlan("sunk", false).map((s) => `${s.cue}${s.flat ? "!" : ""}`),
    ],
    [
      ["iceSplash!", "sunk!", "iceBubbles!"],
      ["iceSplash", "iceBubbles"],
    ],
  );
  r.ok(
    "wind: grows with speed and in the air",
    windLevel(200, false) > windLevel(80, false) && windLevel(150, true) > windLevel(150, false),
  );
  // out parameters give the same numbers as the allocating forms
  const slid = tyre({ lateral: 9, drifting: true });
  const out = { squeal: 9, scrub: 9, iceHiss: 9 };
  r.eq(
    "tyreLoopLevels(out) equals the allocating call",
    { ...tyreLoopLevels(slid, 0.4, out) },
    { ...tyreLoopLevels(slid, 0.4) },
  );
  const rollOut = rollLevels(10, 1, 0, "forest");
  r.eq(
    "rollLevels(out) clears the previous levels",
    { ...rollLevels(30, 1, 1, "alpine", "ice", rollOut) },
    { ...rollLevels(30, 1, 1, "alpine", "ice") },
  );
  // the per-race cue list: derived from the registry, filtered by the map
  const forest = raceCueList({ terrain: "forest", frozen: false, iceLane: false });
  const snow = raceCueList({ terrain: "alpine", frozen: true, iceLane: true });
  const city = raceCueList({ terrain: "city", frozen: false, iceLane: false });
  const canyon = raceCueList({ terrain: "canyon", frozen: false, iceLane: false });
  const has = (l: SfxCueId[], ...ids: SfxCueId[]): boolean => ids.every((i) => l.includes(i));
  r.ok(
    "race cues: every map renders the weapons, repair, race flow and impacts",
    [forest, snow, city].every((l) =>
      has(
        l,
        "gatlingFire",
        "dartLaunch",
        "hornetLaunch",
        "oilSplat",
        "spikesDrop",
        "barrierDrop",
        "mineArm",
        "shieldHit",
        "ramHit",
        "flareLaunch",
        "missileWarning",
        "puncturePop",
        "repairKit",
        "landingHeavy",
        "metalScrape",
        "wreckFire",
        "explosionBigFar",
        "raceFinish",
        "bestLap",
        "finalLap",
        "lockBeep",
        "impactHeavy",
        "wind",
        "rollAsphalt",
      ),
    ),
  );
  r.ok(
    "race cues: no menu cues, ambience cues or beds",
    [forest, snow, city].every((l) =>
      l.every((id) => !CUES[id].heavy && CUES[id].bus !== "ambience" && !id.startsWith("ui") && id !== "startRace"),
    ),
  );
  r.ok(
    "race cues: ice cues only on the snow map, snow rolling only on alpine",
    has(snow, "iceCrack", "sunk", "iceHiss", "rollIce", "rollSnow") &&
      !forest.includes("iceCrack") &&
      !forest.includes("rollIce") &&
      !city.includes("rollSnow"),
  );
  r.ok(
    "race cues: the terrain's own rolling and bullet cues",
    has(forest, "rollGrass", "bulletHitDirt") &&
      has(city, "rollConcrete", "bulletHitConcrete") &&
      has(canyon, "rollGravel") &&
      !city.includes("bulletHitDirt") &&
      !forest.includes("bulletHitConcrete"),
  );
  // every sfx cue is a race cue on some map, a menu cue, or an ambience cue
  const worldCues = raceCueList({ terrain: "forest", frozen: false, iceLane: false, world: true });
  const rainy = raceCueList({ terrain: "city", frozen: false, iceLane: false, rain: true });
  const union = new Set<SfxCueId>([...forest, ...snow, ...city, ...canyon, ...worldCues, ...rainy]);
  const rest = (Object.keys(CUES) as SfxCueId[]).filter((id) => !union.has(id));
  r.ok(
    "race cues: the cues no race renders are menu, ambience or beds",
    rest.every((id) => CUES[id].heavy || CUES[id].bus === "ambience" || /^(ui|garage|lobby|startRace)/.test(id)),
  );
  // impacts, explosions
  r.eq("impact classes", [impactCue(4), impactCue(8), impactCue(14)], ["impactSmall", "impactMedium", "impactHeavy"]);
  r.eq("landing classes", [landingCue(1), landingCue(4), landingCue(9)], [null, "landingLight", "landingHeavy"]);
  const cues = (scale: number, d: number): string[] => explosionLayers(scale, d).map((l) => l.cue);
  r.eq(
    "explosion cues by size, close",
    [cues(0.4, 20), cues(1, 20), cues(1.5, 20)],
    [["explosionSmall"], ["explosionMedium"], ["explosionBig"]],
  );
  r.eq(
    "half way both recordings play, far away only the distant one",
    [cues(1.5, 155), cues(1.5, 300)],
    [["explosionBig", "explosionBigFar"], ["explosionBigFar"]],
  );
  let dull = true;
  for (let d = 0; d < 600; d += 10) {
    const a = explosionLayers(1, d);
    const b = explosionLayers(1, d + 10);
    dull &&= b[0]!.cutoff <= a[0]!.cutoff && b[0]!.pitch <= a[0]!.pitch;
  }
  r.ok("explosions only get duller and deeper with distance", dull);
  // the level at the ear: the layers' gains, the cues' own and the panner's inverse distance law, summed as power
  const level = (scale: number, d: number): number =>
    Math.sqrt(
      explosionLayers(scale, d).reduce(
        (p, l) => p + (l.gain * CUES[l.cue].gain * Math.min(1, CUES[l.cue].ref / d)) ** 2,
        0,
      ),
    );
  let falls = true;
  let smoothly = true;
  for (const scale of [0.4, 1.2, 1.6])
    for (let d = 10; d < 1400; d += 10) {
      falls &&= level(scale, d + 10) <= level(scale, d) * 1.01;
      // (a ratio, so not asked in the fade-out to nothing, which starts at 1400 m for the small blast)
      smoothly &&= level(scale, d + 10) > level(scale, d) * 0.85;
    }
  r.ok("a blast never gets louder with distance (the blend has no bump)", falls);
  r.ok("... and has no sudden drop", smoothly);
  r.range("a Seeker's blast carries: level at 300 m", level(1.2, 300), 0.6, 0.7);
  r.range("... at 1 km", level(1.2, 1000), 0.4, 0.5);
  r.ok("... and is faded out at the end of its range", level(1.2, 2595) < 0.01);
  const at = (d: number) => explosionLayers(1, d)[0]!;
  r.ok("a blast beside the car keeps its crack", at(10).cutoff > 15000 && at(10).pitch === 1);
  r.ok("a blast 300 m away is a dull, deep boom", at(300).cutoff < 600 && at(300).pitch < 0.9);
  r.ok("... and 1 km away only a rumble", at(1000).cutoff < 300 && at(1000).pitch < 0.6);
  r.eq(
    "sound travels 343 m/s",
    [soundArrived(0.99, 343), soundArrived(1, 343), soundArrived(0, 0)],
    [false, true, true],
  );
  // driving toward the blast the sound is met earlier
  const heardAt = (v: number): number => {
    let t = 0;
    while (!soundArrived(t, 343 - v * t)) t += 1 / 60;
    return t;
  };
  r.ok("... and is met sooner when driving toward it", heardAt(50) < heardAt(0) - 0.08);
}

function wreckAndPause(r: UnitRecorder): void {
  const gun = { firing: true, held: true, spin: 1 };
  r.eq("gatling: firing sounds", gunSound(false, gun), { firing: true, wound: true });
  r.eq("gatling: wrecked while firing is silent", gunSound(true, gun), { firing: false, wound: false });
  r.eq("gatling: spinning up, no round yet", gunSound(false, { ...gun, firing: false }), {
    firing: false,
    wound: true,
  });
  r.eq(
    "alarms halt behind the offline pause only",
    [alarmsHalted(true, false), alarmsHalted(true, true)],
    [true, false],
  );
  r.eq(
    "missile warning: on, off when paused, wrecked or covered",
    [
      missileWarningLevel({}, false, false),
      missileWarningLevel({}, false, true),
      missileWarningLevel({}, true, false),
      missileWarningLevel({ safe: true }, false, false),
    ],
    [1, 0, 0, 0],
  );
  const z = { phase: "closing", outsideM: 4 };
  r.eq(
    "zone alarm: outside only, not while paused",
    [
      zoneAlarmOn(z, false, true, false),
      zoneAlarmOn(z, false, true, true),
      zoneAlarmOn({ ...z, outsideM: -1 }, false, true, false),
      zoneAlarmOn(z, true, true, false),
    ],
    [true, false, false, false],
  );
}

export function raceAudioSuites(): UnitSuite[] {
  return [
    { name: "unit: race audio logic", run: raceAudio },
    { name: "unit: race audio wreck and pause", run: wreckAndPause },
  ];
}
