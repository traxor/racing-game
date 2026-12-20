// The cue table: id -> recipe + playback character (variants, gain, priority, spatial range, cooldown, instance cap).
// Pure data and DOM-free (the recipes render in Node too); SfxPlayer turns it into Web Audio.
//
// Priority 0..10: when the ~32 voices are full, the lowest priority (then quietest, then oldest) is stolen.
//   10 warnings, 9 big explosions / wrecks, 8 weapons + UI feedback, 6-7 impacts, 4-5 car sounds, 2-3 loops, 1 ambience.
// `spatial`: when `opts.position` is given the cue plays through a PannerNode (inverse distance, `ref` .. `max` metres) with a
// distance lowpass; without a position (own car, UI) it plays flat. `gain` is the cue's mix level at full scale.
import {
  alpineBed,
  birdChatter,
  birdCoo,
  birdTrill,
  birdTweet,
  birdWhistle,
  canyonBed,
  cityDayBed,
  cityNightBed,
  distantHorn,
  emitterCanal,
  emitterFountain,
  emitterIce,
  emitterLake,
  emitterNeon,
  forestBed,
  gull,
  hawkCry,
  iceBoom,
  iceCreak,
  ravenCall,
  siren,
  snowSlide,
  testBed,
} from "../ambience/recipes";
import * as car from "./recipes/car";
import * as exp from "./recipes/explosions";
import * as ice from "./recipes/ice";
import * as rain from "./recipes/rain";
import * as ui from "./recipes/ui";
import * as wp from "./recipes/weapons";
import * as world from "./recipes/world";

export type SfxBus = "sfx" | "ui" | "ambience";
export type Rendered = Float32Array | Float32Array[];

export interface CueDef {
  render: (seed: number) => Rendered;
  /** Beds only: renders one channel (the async path yields between channels). */
  renderChannel?: (seed: number, channel: number) => Float32Array;
  channels?: number;
  /** Pre-rendered variants (different seeds); a play picks one at random. */
  variants: number;
  gain: number;
  priority: number;
  spatial: boolean;
  /** Metres: full level inside `ref`, inaudible past `max` (the voice is not even started). */
  ref: number;
  max: number;
  /** Minimum seconds between two starts of this cue. */
  cooldown: number;
  /** Concurrent instances; past it the oldest instance of the cue is replaced. */
  maxInstances: number;
  /** Random playback-rate spread (fraction, +-). */
  pitchJitter: number;
  /** Random gain spread (fraction, +-). */
  gainJitter: number;
  loop: boolean;
  bus: SfxBus;
  /** Too big for the all-cues render budget (long beds); rendered per channel and not part of that check. */
  heavy: boolean;
  /** Extra distance lowpass strength (1 = default air absorption, 0 = none, >1 = duller far away). */
  air: number;
}

type Opts = Partial<Omit<CueDef, "render">>;
function cue(render: (seed: number) => Rendered, o: Opts = {}): CueDef {
  return {
    render,
    variants: 1,
    gain: 1,
    priority: 5,
    spatial: true,
    ref: 8,
    max: 250,
    cooldown: 0,
    maxInstances: 6,
    pitchJitter: 0.03,
    gainJitter: 0.08,
    loop: false,
    bus: "sfx",
    heavy: false,
    air: 1,
    ...o,
  };
}
const loop = (render: (seed: number) => Rendered, o: Opts = {}): CueDef =>
  cue(render, { loop: true, pitchJitter: 0, gainJitter: 0, priority: 3, maxInstances: 8, ...o });
const flat = (render: (seed: number) => Rendered, o: Opts = {}): CueDef =>
  cue(render, { spatial: false, bus: "ui", priority: 8, pitchJitter: 0.01, gainJitter: 0.03, maxInstances: 3, ...o });
const bed = (ch: (seed: number, c: number) => Float32Array, o: Opts = {}): CueDef =>
  loop((seed) => [ch(seed, 0), ch(seed, 1)], {
    spatial: false,
    bus: "ambience",
    heavy: true,
    priority: 1,
    maxInstances: 1,
    renderChannel: ch,
    channels: 2,
    ...o,
  });
const detail = (render: (seed: number) => Rendered, o: Opts = {}): CueDef =>
  cue(render, { bus: "ambience", priority: 1, maxInstances: 3, ref: 20, max: 450, pitchJitter: 0.05, ...o });

const defs = {
  // ------------------------------------------------------------ tyres, surfaces, wind
  tyreSqueal: loop(car.tyreSqueal, { gain: 0.9, ref: 6, max: 140, priority: 4, air: 1.2 }),
  tyreScrub: loop(car.tyreScrub, { gain: 0.45, ref: 6, max: 120, priority: 3 }),
  rollAsphalt: loop(car.rollAsphalt, { gain: 0.4, ref: 5, max: 90, priority: 2 }),
  rollGravel: loop(car.rollGravel, { gain: 0.45, ref: 5, max: 90, priority: 2 }),
  rollGrass: loop(car.rollGrass, { gain: 0.4, ref: 5, max: 80, priority: 2 }),
  rollConcrete: loop(car.rollConcrete, { gain: 0.42, ref: 5, max: 90, priority: 2 }),
  rollIce: loop(ice.rollIce, { gain: 0.4, ref: 5, max: 90, priority: 2 }),
  rollSnow: loop(ice.rollSnow, { gain: 0.5, ref: 5, max: 80, priority: 2 }),
  iceHiss: loop(ice.iceHiss, { gain: 0.8, ref: 6, max: 140, priority: 4, air: 1.2 }),
  wind: loop(car.wind, { gain: 0.5, ref: 5, max: 60, priority: 2 }),
  // rain maps (v31 WP5): the rain on the world and on the roof (the view car only, flat) and the wet tyre hiss (per car)
  rainBed: loop(rain.rainBed, { gain: 0.5, ref: 5, max: 60, priority: 2, maxInstances: 1 }),
  rainRoof: loop(rain.rainRoof, { gain: 0.45, ref: 5, max: 60, priority: 2, maxInstances: 1 }),
  wetHiss: loop(rain.wetHiss, { gain: 0.6, ref: 6, max: 110, priority: 3, air: 1.1 }),
  suspensionThump: cue(car.suspensionThump, {
    variants: 3,
    gain: 0.7,
    priority: 4,
    ref: 6,
    max: 90,
    cooldown: 0.08,
    pitchJitter: 0.08,
  }),
  landingLight: cue(car.landingLight, { variants: 2, gain: 0.8, priority: 6, ref: 8, max: 160, cooldown: 0.15 }),
  landingHeavy: cue(car.landingHeavy, { variants: 2, gain: 0.95, priority: 7, ref: 10, max: 220, cooldown: 0.2 }),
  // ------------------------------------------------------------ collisions
  impactSmall: cue(car.impactSmall, {
    variants: 3,
    gain: 1.0,
    priority: 6,
    ref: 12,
    max: 200,
    cooldown: 0.05,
    maxInstances: 4,
  }),
  impactMedium: cue(car.impactMedium, {
    variants: 3,
    gain: 1.0,
    priority: 7,
    ref: 16,
    max: 280,
    cooldown: 0.06,
    maxInstances: 3,
  }),
  impactHeavy: cue(car.impactHeavy, {
    variants: 2,
    gain: 1.0,
    priority: 8,
    ref: 20,
    max: 380,
    cooldown: 0.08,
    maxInstances: 3,
  }),
  metalScrape: loop(car.metalScrape, { gain: 0.5, ref: 7, max: 140, priority: 5 }),
  windowCrack: cue(car.windowCrack, { variants: 3, gain: 1.0, priority: 6, ref: 10, max: 160, cooldown: 0.15 }),
  glassShatter: cue(car.glassShatter, { variants: 2, gain: 0.9, priority: 6, ref: 8, max: 200, cooldown: 0.1 }),
  waterSplash: cue(car.waterSplash, { variants: 2, gain: 0.85, priority: 5, ref: 8, max: 200, cooldown: 0.1 }),
  // ------------------------------------------------------------ breakable ice (docs/PLAN-v8-snow.md WP2b / WP8)
  iceCrack: cue(ice.iceCrack, {
    variants: 2,
    gain: 0.95,
    priority: 8,
    ref: 30,
    max: 500,
    cooldown: 0.1,
    maxInstances: 3,
    pitchJitter: 0.05,
  }),
  iceOpen: cue(ice.iceOpen, {
    variants: 2,
    gain: 0.95,
    priority: 8,
    ref: 24,
    max: 420,
    cooldown: 0.1,
    maxInstances: 3,
  }),
  iceSplash: cue(ice.iceSplash, {
    variants: 2,
    gain: 0.95,
    priority: 8,
    ref: 18,
    max: 320,
    cooldown: 0.08,
    maxInstances: 3,
  }),
  iceBubbles: cue(ice.iceBubbles, {
    variants: 2,
    gain: 0.6,
    priority: 4,
    ref: 8,
    max: 120,
    cooldown: 0.2,
    maxInstances: 3,
  }),
  iceRefreeze: cue(ice.iceRefreeze, {
    variants: 2,
    gain: 0.6,
    priority: 3,
    ref: 8,
    max: 110,
    cooldown: 0.2,
    maxInstances: 3,
  }),
  rimBoom: cue(ice.rimBoom, {
    variants: 2,
    gain: 0.95,
    priority: 7,
    ref: 20,
    max: 300,
    cooldown: 0.15,
    maxInstances: 3,
  }),
  sunk: flat(ice.sunk, { gain: 0.85, priority: 9, maxInstances: 1 }),
  // ------------------------------------------------------------ boost
  boostStart: cue(car.boostStart, { gain: 0.85, priority: 6, ref: 8, max: 200, cooldown: 0.2 }),
  boostBurner: loop(car.boostBurner, { gain: 0.5, ref: 7, max: 160, priority: 4 }),
  boostPad: cue(car.boostPad, { gain: 0.8, priority: 6, ref: 8, max: 160, cooldown: 0.15 }),
  // ------------------------------------------------------------ explosions
  explosionSmall: cue(exp.explosionSmall, {
    variants: 3,
    gain: 1.0,
    priority: 7,
    ref: 42,
    max: 320,
    cooldown: 0.03,
    maxInstances: 5,
  }),
  explosionMedium: cue(exp.explosionMedium, {
    variants: 2,
    gain: 1.0,
    priority: 8,
    ref: 55,
    max: 450,
    cooldown: 0.05,
    maxInstances: 4,
  }),
  explosionBig: cue(exp.explosionBig, {
    variants: 2,
    gain: 1.0,
    priority: 9,
    ref: 65,
    max: 600,
    cooldown: 0.1,
    maxInstances: 3,
  }),
  explosionSmallFar: cue(exp.explosionSmallFar, {
    variants: 2,
    gain: 0.8,
    priority: 5,
    ref: 60,
    max: 2000,
    cooldown: 0.05,
    maxInstances: 5,
    air: 0,
  }),
  explosionMediumFar: cue(exp.explosionMediumFar, {
    variants: 2,
    gain: 0.95,
    priority: 6,
    ref: 80,
    max: 2600,
    cooldown: 0.1,
    maxInstances: 5,
    air: 0,
  }),
  explosionBigFar: cue(exp.explosionBigFar, {
    variants: 2,
    gain: 1.0,
    priority: 7,
    ref: 100,
    max: 3200,
    cooldown: 0.15,
    maxInstances: 4,
    air: 0,
  }),
  wreckFire: loop(car.wreckFire, { gain: 0.55, ref: 10, max: 160, priority: 5 }),
  // ------------------------------------------------------------ damage, respawn
  respawn: cue(car.respawn, { gain: 0.65, priority: 6, ref: 10, max: 160, cooldown: 0.3 }),
  respawnShield: cue(car.respawnShield, { gain: 0.35, priority: 5, ref: 10, max: 120, cooldown: 0.3 }),
  repairKit: cue(car.repairKit, { gain: 0.85, priority: 7, ref: 9, max: 180, cooldown: 0.3 }),
  puncturePop: cue(car.puncturePop, { variants: 2, gain: 0.85, priority: 7, ref: 8, max: 160, cooldown: 0.1 }),
  tyreFlap: loop(car.tyreFlap, { gain: 0.6, ref: 6, max: 100, priority: 5 }),
  // ------------------------------------------------------------ item box
  boxBreak: cue(wp.boxBreak, { variants: 2, gain: 0.8, priority: 7, ref: 8, max: 160, cooldown: 0.05 }),
  rollTick: flat(wp.rollTick, { variants: 3, gain: 0.5, priority: 7, maxInstances: 4, pitchJitter: 0 }),
  revealOffensive: flat(wp.revealOffensive, { gain: 0.75, priority: 8 }),
  revealDefensive: flat(wp.revealDefensive, { gain: 0.7, priority: 8 }),
  // ------------------------------------------------------------ rockets and locks
  missileLaunch: cue(wp.missileLaunch, { variants: 2, gain: 1.0, priority: 8, ref: 16, max: 400, cooldown: 0.05 }),
  missileMotor: loop(wp.missileMotor, { gain: 0.6, ref: 8, max: 260, priority: 6 }),
  dartLaunch: cue(wp.dartLaunch, {
    variants: 3,
    gain: 1.0,
    priority: 7,
    ref: 12,
    max: 320,
    cooldown: 0.04,
    maxInstances: 5,
  }),
  hornetLaunch: cue(wp.hornetLaunch, { variants: 2, gain: 1.0, priority: 7, ref: 12, max: 300, cooldown: 0.1 }),
  // Skyhammer (v26): the launch is flat (no panner, no distance fade to nothing): everyone should know one is up; RaceAudio sets
  // its gain by distance (TUNING.weapons.skyhammer.launchHeardM / launchFarGain). The whistle falls on the car it ends on.
  skyhammerLaunch: flat(wp.skyhammerLaunch, { gain: 1.0, priority: 9, maxInstances: 2, cooldown: 0.2 }),
  skyhammerWhistle: flat(wp.skyhammerWhistle, {
    gain: 0.8,
    priority: 10,
    maxInstances: 2,
    pitchJitter: 0,
    gainJitter: 0,
  }),
  skyhammerRefuse: flat(wp.skyhammerRefuse, { gain: 0.6, priority: 8, maxInstances: 1, cooldown: 0.15 }),
  lockBeep: flat(wp.lockBeep, { gain: 0.55, priority: 9, maxInstances: 2 }),
  lockAcquired: flat(wp.lockAcquired, { gain: 0.6, priority: 9, maxInstances: 2 }),
  missileWarning: flat(wp.missileWarning, {
    gain: 0.6,
    priority: 10,
    maxInstances: 1,
    loop: true,
    pitchJitter: 0,
    gainJitter: 0,
  }),
  // ------------------------------------------------------------ gatling
  gatlingSpinUp: cue(wp.gatlingSpinUp, { gain: 1.0, priority: 7, ref: 12, max: 280, cooldown: 0.05 }),
  gatlingSpinDown: cue(wp.gatlingSpinDown, { gain: 0.4, priority: 6, ref: 10, max: 260, cooldown: 0.05 }),
  gatlingFire: loop(wp.gatlingFire, { gain: 1.0, ref: 14, max: 360, priority: 7 }),
  gatlingOverheat: cue(wp.gatlingOverheat, { gain: 0.6, priority: 7, ref: 8, max: 160, cooldown: 0.3 }),
  gatlingCooled: cue(wp.gatlingCooled, { variants: 2, gain: 0.55, priority: 7, ref: 6, max: 100, cooldown: 0.2 }),
  bulletHitCar: cue(wp.bulletHitCar, {
    variants: 4,
    gain: 0.6,
    priority: 5,
    ref: 6,
    max: 160,
    cooldown: 0.03,
    maxInstances: 6,
    pitchJitter: 0.1,
  }),
  bulletHitDirt: cue(wp.bulletHitDirt, {
    variants: 3,
    gain: 0.55,
    priority: 3,
    ref: 6,
    max: 120,
    cooldown: 0.03,
    maxInstances: 5,
    pitchJitter: 0.1,
  }),
  bulletHitConcrete: cue(wp.bulletHitConcrete, {
    variants: 3,
    gain: 0.6,
    priority: 3,
    ref: 6,
    max: 140,
    cooldown: 0.03,
    maxInstances: 5,
    pitchJitter: 0.1,
  }),
  // ------------------------------------------------------------ shields, deployables
  ramHit: cue(wp.ramHit, { variants: 2, gain: 0.95, priority: 8, ref: 10, max: 260, cooldown: 0.08 }),
  shieldHit: cue(wp.shieldHit, { variants: 3, gain: 0.8, priority: 7, ref: 8, max: 200, cooldown: 0.05 }),
  shieldBreak: cue(wp.shieldBreak, { gain: 0.9, priority: 8, ref: 10, max: 260, cooldown: 0.1 }),
  flareLaunch: cue(wp.flareLaunch, { variants: 2, gain: 0.7, priority: 6, ref: 8, max: 200, cooldown: 0.1 }),
  flareFizz: loop(wp.flareFizz, { gain: 0.5, ref: 8, max: 160, priority: 4 }),
  chainLaunch: cue(wp.chainLaunch, { variants: 2, gain: 1, priority: 8, ref: 12, max: 260, cooldown: 0.1 }),
  chainWhirl: loop(wp.chainWhirl, { gain: 0.9, ref: 8, max: 220, priority: 6 }),
  chainClank: cue(wp.chainClank, { variants: 2, gain: 0.85, priority: 7, ref: 10, max: 240, cooldown: 0.06 }),
  smokeBurst: cue(wp.smokeBurst, { variants: 2, gain: 0.75, priority: 6, ref: 10, max: 220, cooldown: 0.1 }),
  oilSplat: cue(wp.oilSplat, { variants: 2, gain: 0.75, priority: 5, ref: 8, max: 140, cooldown: 0.1 }),
  spikesDrop: cue(wp.spikesDrop, { variants: 2, gain: 0.75, priority: 5, ref: 8, max: 160, cooldown: 0.1 }),
  barrierDrop: cue(wp.barrierDrop, { gain: 0.9, priority: 7, ref: 10, max: 240, cooldown: 0.1 }),
  mineArm: cue(wp.mineArm, { gain: 0.5, priority: 5, ref: 6, max: 90, cooldown: 0.2 }),
  // tethers (v23): the hook biting, the cable snapping, and the taut-cable whine of the view car's tension
  grappleFire: cue(wp.grappleFire, { variants: 2, gain: 0.8, priority: 7, ref: 10, max: 240, cooldown: 0.1 }),
  tetherHook: cue(wp.tetherHook, { variants: 2, gain: 0.85, priority: 8, ref: 10, max: 240, cooldown: 0.08 }),
  tetherSnap: cue(wp.tetherSnap, { variants: 2, gain: 0.8, priority: 8, ref: 10, max: 260, cooldown: 0.08 }),
  tetherWhine: loop(wp.tetherWhine, { gain: 0.4, priority: 5, maxInstances: 1 }),
  mineChirp: cue(wp.mineChirp, { gain: 0.6, priority: 8, ref: 6, max: 90, cooldown: 0.2, pitchJitter: 0 }),
  // world hazards (v31): trains, aircraft, level-crossing bells, rockfalls
  trainHorn: cue(world.trainHorn, { variants: 2, gain: 0.9, priority: 8, ref: 30, max: 600, cooldown: 2 }),
  crossingBell: cue(world.crossingBell, {
    gain: 0.55,
    priority: 5,
    ref: 12,
    max: 260,
    cooldown: 0.4,
    pitchJitter: 0,
    gainJitter: 0,
  }),
  jetPass: cue(world.jetPass, { gain: 0.9, priority: 7, ref: 40, max: 700, cooldown: 3 }),
  rockRumble: cue(world.rockRumble, { gain: 0.9, priority: 8, ref: 30, max: 500, cooldown: 1 }),
  rockThud: cue(world.rockThud, { variants: 2, gain: 0.9, priority: 7, ref: 15, max: 400, cooldown: 0.1 }),
  rockShatter: cue(world.rockShatter, { variants: 2, gain: 0.85, priority: 7, ref: 12, max: 300, cooldown: 0.1 }),
  // ------------------------------------------------------------ race flow
  countdownBeep: flat(ui.countdownBeep, { gain: 0.65, priority: 10, pitchJitter: 0, gainJitter: 0 }),
  countdownGo: flat(ui.countdownGo, { gain: 0.75, priority: 10, pitchJitter: 0, gainJitter: 0 }),
  lapComplete: flat(ui.lapComplete, { gain: 0.6, priority: 9 }),
  bestLap: flat(ui.bestLap, { gain: 0.65, priority: 9 }),
  finalLap: flat(ui.finalLap, { gain: 0.65, priority: 10 }),
  raceFinish: flat(ui.raceFinish, { gain: 0.7, priority: 10 }),
  placeGained: flat(ui.placeGained, { gain: 0.5, priority: 6 }),
  placeLost: flat(ui.placeLost, { gain: 0.5, priority: 6 }),
  wrongWay: flat(ui.wrongWay, { gain: 0.55, priority: 9, maxInstances: 1 }),
  missedGate: flat(ui.missedGate, { gain: 0.6, priority: 9, maxInstances: 1 }),
  zoneWarn: flat(ui.zoneWarn, { gain: 0.6, priority: 10, maxInstances: 1, pitchJitter: 0, gainJitter: 0 }),
  zoneClose: flat(ui.zoneClose, { gain: 0.7, priority: 10, maxInstances: 1, pitchJitter: 0, gainJitter: 0 }),
  zoneAlarm: flat(ui.zoneAlarm, { gain: 0.5, priority: 9, maxInstances: 1, pitchJitter: 0.01, gainJitter: 0 }),
  stuckPing: flat(ui.stuckPing, { gain: 0.5, priority: 8, maxInstances: 1 }),
  resetArm: flat(ui.resetArm, { gain: 0.4, priority: 7, maxInstances: 1 }),
  shieldEnd: flat(ui.shieldEnd, { gain: 0.3, priority: 5, maxInstances: 1 }),
  // ------------------------------------------------------------ menu
  uiHover: flat(ui.uiHover, { variants: 2, gain: 0.5, cooldown: 0.03 }),
  uiSelect: flat(ui.uiSelect, { gain: 0.6 }),
  uiBack: flat(ui.uiBack, { gain: 0.6 }),
  uiTick: flat(ui.uiTick, { variants: 2, gain: 0.45, cooldown: 0.02, maxInstances: 4 }),
  garageClass: flat(ui.garageClass, { gain: 0.6 }),
  garagePaint: flat(ui.garagePaint, { variants: 2, gain: 0.5 }),
  startRace: flat(ui.startRace, { gain: 0.7 }),
  lobbyJoin: flat(ui.lobbyJoin, { gain: 0.55 }),
  lobbyReady: flat(ui.lobbyReady, { gain: 0.55 }),
  // ------------------------------------------------------------ ambience beds (stereo, long) and details
  bedForest: bed(forestBed, { gain: 0.6 }),
  bedCanyon: bed(canyonBed, { gain: 0.6 }),
  bedCityDay: bed(cityDayBed, { gain: 0.6 }),
  bedCityNight: bed(cityNightBed, { gain: 0.6 }),
  bedAlpine: bed(alpineBed, { gain: 0.6 }),
  bedTest: bed(testBed, { gain: 0.5 }),
  emitterFountain: loop(emitterFountain, { bus: "ambience", gain: 0.55, ref: 6, max: 90, priority: 1 }),
  emitterCanal: loop(emitterCanal, { bus: "ambience", gain: 0.5, ref: 8, max: 110, priority: 1 }),
  emitterLake: loop(emitterLake, { bus: "ambience", gain: 0.5, ref: 10, max: 140, priority: 1 }),
  emitterIce: loop(emitterIce, { bus: "ambience", gain: 0.5, ref: 10, max: 140, priority: 1 }),
  emitterNeon: loop(emitterNeon, { bus: "ambience", gain: 0.4, ref: 4, max: 50, priority: 1 }),
  birdTweet: detail(birdTweet, { variants: 3, gain: 0.5, ref: 12, max: 160 }),
  birdTrill: detail(birdTrill, { variants: 2, gain: 0.45, ref: 12, max: 160 }),
  birdWhistle: detail(birdWhistle, { variants: 2, gain: 0.5, ref: 14, max: 200 }),
  birdCoo: detail(birdCoo, { variants: 2, gain: 0.5, ref: 14, max: 200 }),
  birdChatter: detail(birdChatter, { variants: 2, gain: 0.45, ref: 12, max: 160 }),
  hawkCry: detail(hawkCry, { gain: 0.55, ref: 40, max: 500 }),
  gull: detail(gull, { variants: 2, gain: 0.5, ref: 25, max: 300 }),
  iceCreak: detail(iceCreak, { variants: 3, gain: 0.5, ref: 30, max: 420 }),
  iceBoom: detail(iceBoom, { variants: 2, gain: 0.6, ref: 60, max: 600 }),
  ravenCall: detail(ravenCall, { variants: 3, gain: 0.5, ref: 40, max: 450 }),
  snowSlide: detail(snowSlide, { variants: 2, gain: 0.5, ref: 14, max: 200 }),
  distantHorn: detail(distantHorn, { variants: 2, gain: 0.45, ref: 40, max: 450 }),
  siren: detail(siren, { gain: 0.45, ref: 60, max: 600 }),
} satisfies Record<string, CueDef>;

export type SfxCueId = keyof typeof defs;
export const CUES: Record<SfxCueId, CueDef> = defs;
export const SFX_CUE_IDS = Object.keys(defs) as SfxCueId[];

/** Deterministic seed for a cue variant (FNV-1a of the id, plus the variant). */
export function cueSeed(id: string, variant: number): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) + variant * 7919) >>> 0;
}

/** Renders one variant of a cue as channel arrays (mono cues give one channel). Pure; Node and browser. */
export function renderCue(id: SfxCueId, variant = 0): Float32Array[] {
  const out = CUES[id].render(cueSeed(id, variant));
  return Array.isArray(out) ? out : [out];
}

/** Like `renderCue` but yields to the event loop between channels of a heavy cue (beds), so the menu keeps animating. */
export async function renderCueAsync(
  id: SfxCueId,
  variant: number,
  yieldFn: () => Promise<void>,
): Promise<Float32Array[]> {
  const def = CUES[id];
  if (def.renderChannel && def.channels) {
    const chans: Float32Array[] = [];
    for (let c = 0; c < def.channels; c++) {
      await yieldFn();
      chans.push(def.renderChannel(cueSeed(id, variant), c));
    }
    return chans;
  }
  await yieldFn();
  return renderCue(id, variant);
}
