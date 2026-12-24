// Headless entry (Node, via scripts/sim.mjs): NullEngine + Havok, no rendering, no DOM.
// Owned by the lead.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { aiSections, runAiScenarios } from "./aiScenarios";
import { runCarScenarios } from "./carScenarios";
import { runHandlingScenarios } from "./handlingScenarios";
import { runIceScenarios } from "./iceScenarios";
import { runIceHoleScenarios } from "./iceHoleScenarios";
import { runPredictScenarios } from "./predictScenarios";
import { runRampScenarios } from "./rampScenarios";
import { runGroundScenarios } from "./groundScenarios";
import { runLandingScenarios } from "./landingScenarios";
import { runWallScenarios } from "./wallScenarios";
import { runStuckScenarios } from "./stuckScenarios";
import { runTunnelScenarios } from "./tunnelScenarios";
import { runGearboxScenarios } from "./gearboxScenarios";
import { checkLifecycle } from "./lifecycle";
import { runRepairScenarios } from "./repairScenarios";
import { runPerkScenarios } from "./perkScenarios";
import { runRespawnScenarios } from "./respawnScenarios";
import { runEventsScenarios, runRockfallScenarios } from "./worldScenarios";
import { runMeridianScenarios } from "./meridianScenarios";
import { runThamesScenarios } from "./thamesScenarios";
import { runBranchScenarios, runPhaseScenarios } from "./branchScenarios";
import { runJumpScenarios } from "./jumpScenarios";
import { runGorgeScenarios } from "./gorgeScenarios";
import { runWreckHookScenarios } from "./wreckHookScenarios";
import { runArenaScenarios } from "./arenaScenarios";
import { runRaceEndScenarios } from "./raceEndScenarios";
import { runCupScenarios } from "./cupScenarios";
import { runSpectateScenarios } from "./spectateScenarios";
import { runTetherScenarios } from "./tetherScenarios";
import { TUTORIAL_SCENARIO_NAMES, runTutorialScenarios } from "./tutorialScenarios";
import { runWeaponScenarios } from "./weaponScenarios";
import { runSkyhammerScenarios } from "./skyhammerScenarios";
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
import { runUnitSuite, unitSuites } from "./unitChecks";

type Ctx = { engine: NullEngine; wasmBinary: ArrayBuffer };

/** One independent piece of the headless run: its own sessions, no state shared with another section (Havok
 *  and the NullEngine aside), so `npm run sim -- -j N` can hand sections to N worker processes. The order here
 *  is the report order (and the order of a single-process run). */
export interface HeadlessSection {
  name: string;
  /** Matched to the filter by its scenario names, so it surely has work (a suite section may turn out empty). */
  matched?: boolean;
  run(ctx: Ctx, filter: string | undefined, verbose: boolean): Promise<ScenarioResult[]>;
}

type SuiteRunner = (ctx: Ctx, filter?: string, verbose?: boolean) => Promise<ScenarioResult[]>;

/** The sections a run with `filter` has work in (a section whose filter matches nothing may still be listed: it
 *  returns no results). Lifecycle (leak checks) only runs unfiltered. */
export function headlessSections(filter?: string): HeadlessSection[] {
  const out: HeadlessSection[] = [];
  const f = filter?.toLowerCase();
  // Pure-logic unit suites ("unit: ..."): app/settings/menu logic, server validation, scenario format, net maths,
  // placement hashes. One section per suite: a few of them build sessions and take seconds.
  for (const suite of unitSuites()) {
    if (f && !suite.name.toLowerCase().includes(f)) continue;
    out.push({ name: suite.name, matched: true, run: async (ctx) => [await runUnitSuite(suite, ctx)] });
  }
  // One session per map + racers group the matching scenarios run on.
  for (const group of scenarioGroups(filter)) {
    out.push({
      name: `map group ${group.key}`,
      matched: true,
      run: async (ctx, flt) => {
        const map = getMap(group.mapId);
        if (!map) throw new Error(`scenario map "${group.mapId}" is not registered`);
        const session = await RaceSession.create({
          engine: ctx.engine,
          map,
          graphics: HEADLESS_GRAPHICS,
          headless: true,
          wasmBinary: ctx.wasmBinary,
          racers: group.racers ? [...group.racers] : undefined,
          gridSeed: group.gridSeed,
        });
        const r = runScenarios(session.debug, flt, group);
        session.dispose();
        return r;
      },
    });
  }
  const suites: [string, SuiteRunner][] = [
    // Car classes: per-class measurements and role checks ("cars:") and the class x map lap matrix ("balance:").
    ["cars", runCarScenarios],
    // Handling: the controllable powerslide and the grip feel per class ("handling:").
    ["handling", runHandlingScenarios],
    // Frozen lake and ice lane of Frostline Pass ("ice:").
    ["ice", runIceScenarios],
    // Breakable ice: holes on the lane ("ice: hole").
    ["ice holes", runIceHoleScenarios],
    // Ramps: every map ramp launched by every class ("ramps:").
    ["ramps", runRampScenarios],
    // Landings: no invisible wall where a jump comes down on the road ("landing:").
    ["landing", runLandingScenarios],
    // A car never leaves the world: rolling landings, walls past the last ground, the safety net ("ground:").
    ["ground", runGroundScenarios],
    // Stuck hint and manual reset ("stuck:").
    ["stuck", runStuckScenarios],
    // Walls: sliding along parapets and barriers never catches on a seam ("walls:").
    ["walls", runWallScenarios],
    // Tunnel tube on Frostline Pass: full-speed drive, wall scrapes, rays ("tunnel:").
    ["tunnel", runTunnelScenarios],
    // Automatic gearbox on a real car ("gearbox:").
    ["gearbox", runGearboxScenarios],
    // Weapons: the missile family against parked cars ("weapons:").
    ["weapons", runWeaponScenarios],
    // Skyhammer: the leader-stopper, cover and the throw ("skyhammer:").
    ["skyhammer", runSkyhammerScenarios],
    // Smoke: the concealment volumes and the Smoke item ("smoke:").
    ["smoke", runSmokeScenarios],
    // Chain shot: wraps, pairs, shields, the bots ("chainshot:").
    ["chainshot", runChainshotScenarios],
    // Grapple: the front item, harpoon and anchor ("grapple:").
    ["grapple", runGrappleScenarios],
    // Tethers: cables between cars and anchors, tow / break / swing ("tether:").
    ["tether", runTetherScenarios],
    // Repair kits: a damaged car drives through the oval's kit ("repair:").
    ["repair", runRepairScenarios],
    // Wreck respawn on the road and spawn protection ("respawn:").
    ["respawn", runRespawnScenarios],
    // Car perks: Takedown, Torque push, shield / charge / protection numbers per class ("perks:").
    ["perks", runPerkScenarios],
    // World events (train, aircraft, crane) and rockfall on the dev map events-test ("events:", "rockfall:").
    ["events", runEventsScenarios],
    ["rockfall", runRockfallScenarios],
    // Meridian International: aircraft crossings, take-off / landing pass, jet blast and wake zones ("meridian:").
    ["meridian", runMeridianScenarios],
    // Thames Reach: the Tower Bridge bascule, the Blackfriars A / B branches and the tide ("thames:").
    ["thames", runThamesScenarios],
    // Route branches and course phases on the dev map branch-test ("branches:", "phases:").
    ["branches", runBranchScenarios],
    ["phases", runPhaseScenarios],
    // Mandatory jumps and force zones on the dev map jump-test ("jump:", "forces:").
    ["jump", runJumpScenarios],
    // Iron Gorge: the broken bridge, the lap-2 quarry blast, trains and rockfall ("gorge:").
    ["gorge", runGorgeScenarios],
    // Spectator mode: a finished player cycles the cars still racing ("spectate:").
    ["spectate", runSpectateScenarios],
    // Race end with bots: wait for them, End race, the botWaitS cap ("race end:").
    ["race end", runRaceEndScenarios],
    // Battle arena rules on the dev map arena-test ("arena:").
    ["arena", runArenaScenarios],
    // Grand Prix: two races in sequence score one table with the same field ("cup:").
    ["cup", runCupScenarios],
    // RaceSession.onWreckResolved (the arena's hook): once per wreck, unsubscribes ("wreck hook:").
    ["wreck hook", runWreckHookScenarios],
  ];
  for (const [name, fn] of suites) out.push({ name, run: (ctx, flt, verbose) => fn(ctx, flt, verbose) });
  // The tutorial on the Training Grounds, played by scripted students ("tutorial:"): every run is a whole lap of the map, so a
  // section per scenario (the workers share them out).
  for (const name of TUTORIAL_SCENARIO_NAMES) {
    if (f && !name.toLowerCase().includes(f)) continue;
    out.push({ name, matched: true, run: (ctx, _flt, verbose) => runTutorialScenarios(ctx, name, verbose) });
  }
  // AI bots ("ai:", "perf: bot cost"): they take most of the run, so a section per scenario (scenarios that share
  // cached laps stay together, `AI_SECTION_GROUPS`), named after its first scenario.
  for (const names of aiSections()) {
    const wanted = names.filter((n) => !f || n.toLowerCase().includes(f));
    if (wanted.length === 0) continue;
    out.push({ name: names[0], matched: true, run: (ctx, flt, verbose) => runAiScenarios(ctx, flt, verbose, names) });
  }
  // Prediction determinism: the shared per-car step, restore + replay ("predict:") and its cost ("perf: predicted").
  out.push({ name: "predict", run: (ctx, flt) => runPredictScenarios(ctx, flt) });
  // Render-side smoothness (FrameClock + render interpolation + chase camera) on the test oval.
  if (!f || "smoothness".includes(f)) {
    out.push({
      name: "smoothness",
      run: async (ctx) => {
        const session = await RaceSession.create({
          engine: ctx.engine,
          map: getMap("test-oval")!,
          graphics: HEADLESS_GRAPHICS,
          headless: true,
          wasmBinary: ctx.wasmBinary,
        });
        const r = [
          frameClockScenario(),
          motionBlurPatchScenario(),
          ...smoothnessScenarios(session),
          turnSmoothnessScenario(session),
          pausedCameraScenario(session),
        ];
        session.dispose();
        return r;
      },
    });
  }
  // Saved scenario files (scenarios/offline/*.json): one fresh session each. An invalid file fails the run.
  for (const entry of scenarioLibrary()) {
    if (!entry.def) {
      if (!entry.file.includes("/offline/")) continue; // online files are validated by netsim
      const error = entry.error;
      out.push({ name: entry.file, run: () => Promise.resolve([{ name: entry.file, ok: false, checks: [], error }]) });
      continue;
    }
    const def = entry.def;
    if (def.mode !== "offline") continue;
    if (f && !def.name.toLowerCase().includes(f)) continue;
    out.push({ name: `file ${entry.file}`, matched: true, run: async (ctx) => [await runOfflineScenario(def, ctx)] });
  }
  // Leak checks run in a section of their own (they measure a create -> dispose -> create cycle against their own
  // baseline); skipped when a scenario filter is given.
  if (!f) {
    out.push({
      name: LIFECYCLE_SECTION,
      run: async (ctx, _flt, verbose) => {
        const life = await checkLifecycle(ctx.engine, ctx.wasmBinary);
        const shown = verbose ? life.lines : life.lines.filter((l) => l.startsWith("FAIL"));
        for (const l of shown) console.log(l);
        const failed = life.lines.filter((l) => l.startsWith("FAIL")).length;
        console.log(`lifecycle: ${life.lines.length} checks, ${failed} failed`);
        return [
          {
            name: LIFECYCLE_SECTION,
            ok: life.ok,
            checks: [{ name: "leak checks", ok: life.ok, value: `${failed} failed`, expect: "0 failed" }],
          },
        ];
      },
    });
  }
  return out;
}

export { formatResults };

export const LIFECYCLE_SECTION = "lifecycle: leak checks";

let workerEngine: NullEngine | undefined;

/** Runs one section by name (a worker of `npm run sim -- -j N`); one NullEngine per process. */
export async function runHeadlessSection(opts: {
  wasmBinary: ArrayBuffer;
  section: string;
  filter?: string;
  verbose?: boolean;
}): Promise<ScenarioResult[]> {
  const section = headlessSections(opts.filter).find((s) => s.name === opts.section);
  if (!section) throw new Error(`no headless section "${opts.section}"`);
  workerEngine ??= new NullEngine();
  return section.run({ engine: workerEngine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose ?? false);
}

/** The whole run in this process, section after section (`npm run sim -- -j 1`). */
export async function runHeadless(opts: {
  wasmBinary: ArrayBuffer;
  filter?: string;
  verbose?: boolean;
}): Promise<number> {
  const engine = new NullEngine();
  const started = Date.now();
  const results: ScenarioResult[] = [];
  for (const section of headlessSections(opts.filter)) {
    const t0 = Date.now();
    const r = await section.run({ engine, wasmBinary: opts.wasmBinary }, opts.filter, opts.verbose ?? false);
    results.push(...r);
    if (opts.verbose) console.log(`[section] ${section.name}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  console.log(formatResults(results, opts.verbose));
  if (opts.filter) console.log(`(filter "${opts.filter}" given: lifecycle checks skipped)`);
  console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`);
  return results.every((r) => r.ok) && results.length > 0 ? 0 : 1;
}
