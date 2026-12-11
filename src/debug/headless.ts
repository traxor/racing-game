// Headless entry (Node, via scripts/sim.mjs): NullEngine + Havok, no rendering, no DOM.
// Owned by the lead.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { runAiScenarios } from "./aiScenarios";
import { runCarScenarios } from "./carScenarios";
import { runHandlingScenarios } from "./handlingScenarios";
import { runIceScenarios } from "./iceScenarios";
import { runIceHoleScenarios } from "./iceHoleScenarios";
import { runPredictScenarios } from "./predictScenarios";
import { runRampScenarios } from "./rampScenarios";
import { runStuckScenarios } from "./stuckScenarios";
import { runTunnelScenarios } from "./tunnelScenarios";
import { runGearboxScenarios } from "./gearboxScenarios";
import { checkLifecycle } from "./lifecycle";
import { runRepairScenarios } from "./repairScenarios";
import { runSpectateScenarios } from "./spectateScenarios";
import { runTetherScenarios } from "./tetherScenarios";
import { runTutorialScenarios } from "./tutorialScenarios";
import { runWeaponScenarios } from "./weaponScenarios";
import { runSmokeScenarios } from "./smokeScenarios";
import { runChainshotScenarios } from "./chainshotScenarios";
import { runGrappleScenarios } from "./grappleScenarios";
import { formatResults, runScenarios, scenarioGroups } from "./scenarios";
import type { ScenarioResult } from "./scenarios";
import { runOfflineScenario } from "../sandbox/OfflineTarget";
import {
  frameClockScenario,
  motionBlurPatchScenario,
  pausedCameraScenario,
  smoothnessScenarios,
  turnSmoothnessScenario,
} from "./smoothness";
import { scenarioLibrary } from "../sandbox/library";
import { runUnitSuites } from "./unitChecks";

export async function runHeadless(opts: {
  wasmBinary: ArrayBuffer;
  filter?: string;
  verbose?: boolean;
}): Promise<number> {
  const engine = new NullEngine();
  const started = Date.now();
  const results: ScenarioResult[] = [];
  // Pure-logic unit suites ("unit: ..."): app/settings/menu logic, server validation, scenario format, net maths, placement hashes.
  results.push(...(await runUnitSuites({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // One session per map + racers group the matching scenarios run on.
  for (const group of scenarioGroups(opts.filter)) {
    const map = getMap(group.mapId);
    if (!map) throw new Error(`scenario map "${group.mapId}" is not registered`);
    const session = await RaceSession.create({
      engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: opts.wasmBinary,
      racers: group.racers ? [...group.racers] : undefined,
      gridSeed: group.gridSeed,
    });
    results.push(...runScenarios(session.debug, opts.filter, group));
    session.dispose();
  }
  // Car classes: per-class measurements and role checks ("cars:") and the class x map lap matrix ("balance:").
  results.push(...(await runCarScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose)));
  // Handling: the controllable powerslide and the grip feel per class ("handling:").
  results.push(...(await runHandlingScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose)));
  // Frozen lake and ice lane of Frostline Pass ("ice:").
  results.push(...(await runIceScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose)));
  // Breakable ice: holes on the lane ("ice: hole").
  results.push(...(await runIceHoleScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose)));
  // Ramps: every map ramp launched by every class ("ramps:").
  results.push(...(await runRampScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose)));
  // Stuck hint and manual reset ("stuck:").
  results.push(...(await runStuckScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Tunnel tube on Frostline Pass: full-speed drive, wall scrapes, rays ("tunnel:").
  results.push(...(await runTunnelScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Automatic gearbox on a real car ("gearbox:").
  results.push(...(await runGearboxScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Weapons: the missile family against parked cars ("weapons:").
  results.push(...(await runWeaponScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Smoke: the concealment volumes and the Smoke item ("smoke:").
  results.push(...(await runSmokeScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Chain shot: wraps, pairs, shields, the bots ("chainshot:").
  results.push(...(await runChainshotScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Grapple: the front item, harpoon and anchor ("grapple:").
  results.push(...(await runGrappleScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Tethers: cables between cars and anchors, tow / break / swing ("tether:").
  results.push(...(await runTetherScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Repair kits: a damaged car drives through the oval's kit ("repair:").
  results.push(...(await runRepairScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Spectator mode: a finished player cycles the cars still racing ("spectate:").
  results.push(...(await runSpectateScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // The tutorial on the Training Grounds, played by a scripted student ("tutorial:").
  results.push(...(await runTutorialScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose)));
  // AI bots: a lone bot per class x map and difficulty against the limit autopilot ("ai:").
  results.push(...(await runAiScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose)));
  // Prediction determinism: the shared per-car step, restore + replay ("predict:") and its cost ("perf: predicted").
  results.push(...(await runPredictScenarios({ engine, wasmBinary: opts.wasmBinary }, opts.filter)));
  // Render-side smoothness (FrameClock + render interpolation + chase camera) on the test oval.
  if (!opts.filter || "smoothness".includes(opts.filter.toLowerCase())) {
    results.push(frameClockScenario(), motionBlurPatchScenario());
    const session = await RaceSession.create({
      engine,
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: opts.wasmBinary,
    });
    results.push(...smoothnessScenarios(session), turnSmoothnessScenario(session), pausedCameraScenario(session));
    session.dispose();
  }
  // Saved scenario files (scenarios/offline/*.json): one fresh session each. An invalid file fails the run.
  for (const entry of scenarioLibrary()) {
    if (!entry.def) {
      if (!entry.file.includes("/offline/")) continue; // online files are validated by netsim
      results.push({ name: entry.file, ok: false, checks: [], error: entry.error });
      continue;
    }
    const def = entry.def;
    if (def.mode !== "offline") continue;
    if (opts.filter && !def.name.toLowerCase().includes(opts.filter.toLowerCase())) continue;
    results.push(await runOfflineScenario(def, { engine, wasmBinary: opts.wasmBinary }));
  }
  console.log(formatResults(results, opts.verbose));
  // Leak checks run after every session has been disposed (skipped when a scenario filter is given).
  let lifecycleOk = true;
  if (opts.filter) {
    console.log(`(filter "${opts.filter}" given: lifecycle checks skipped)`);
  } else {
    const life = await checkLifecycle(engine, opts.wasmBinary);
    lifecycleOk = life.ok;
    const shown = opts.verbose ? life.lines : life.lines.filter((l) => l.startsWith("FAIL"));
    for (const l of shown) console.log(l);
    console.log(
      `lifecycle: ${life.lines.length} checks, ${life.lines.filter((l) => l.startsWith("FAIL")).length} failed`,
    );
  }
  console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`);
  return results.every((r) => r.ok) && results.length > 0 && lifecycleOk ? 0 : 1;
}
