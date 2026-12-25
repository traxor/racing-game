// tuning: all handling/physics/weapon numbers in one place for easy tweaking.
//
// Each section has one owning module (see docs/PLAN.md). Owners may change values and add keys
// in their own section. Keys marked [spec] are read by src/debug/scenarios.ts: keep the key,
// and keep the game's behaviour consistent with its value.
// Per-class overrides are loosely typed here (tuning.ts cannot name its own `car` type); vehicle/CarClass.ts resolves
// them and src/debug/unitChecksCars.ts checks every key against TUNING.car.
import type { ItemId } from "../types";

/**
 * A class's one perk (docs/PLAN-v37-cars-and-customization.md). Everything optional; read through `car.spec.perk`
 * (never TUNING directly): item charges by weapons/loadout.ts `itemMetaFor`, the rest where the text says.
 */
export interface CarPerk {
  /** Multiplies an item's pickup charges and charge cap (rounded). */
  chargeScale?: Partial<Record<ItemId, number>>;
  /** Adds to an item's pickup charges and charge cap. */
  extraCharges?: Partial<Record<ItemId, number>>;
  /** Replaces a shield item's hit points. */
  shieldHp?: Partial<Record<ItemId, number>>;
  /** Spawn protection after a wreck respawn, s (default TUNING.respawn.protectS). */
  protectS?: number;
  /** Micro-missiles per Hornet salvo (default TUNING.weapons.hornet.count). */
  hornetCount?: number;
  /** HP repaired by every wreck the car is credited with (capped at the class max). */
  takedownHp?: number;
  /** A powerslide held for `minHoldS` that ends in a clean exit pushes the car: `force` x boostForce for `durationS`. */
  driftExitPush?: { minHoldS: number; force: number; durationS: number };
}
type ClassOverride = {
  damage?: { maxHealth?: number; armor?: number; partResist?: number };
  perk?: CarPerk;
} & Record<string, unknown>;

export const TUNING = {
  sim: {
    fixedDt: 1 / 60, // [spec]
    gravity: -14, // a bit heavier than real for a planted, arcade feel
    rngSeed: 1337,
  },

  // Flat oval. Two straights along Z at x = +turnRadius (driven toward +Z) and x = -turnRadius
  // (driven toward -Z), joined by two semicircles centred at (0, +-straightLength / 2).
  track: {
    straightLength: 300, // [spec]
    turnRadius: 60, // [spec]
    halfWidth: 8, // [spec]
    waypointSpacing: 5,
    wallHeight: 1.2,
    wallThickness: 0.6,
    groundSize: 700, // flat drivable ground everywhere (infield and beyond), [spec] infield is empty
    spawnZ: -140, // [spec] player spawn: (turnRadius, spawnZ), heading 0
    // Generic spline tracks (src/track/*): construction numbers, not handling.
    build: {
      trendStrength: 0.85, // how much the far-field hills follow the large-scale road elevation
      trendSigma: 150, // m, smoothing radius of that trend
      bridgeRamp: 25, // m, terrain meets the deck at a bridge end and drops away over this distance
      bridgeClearance: 7, // m, terrain is at least this far below a bridge deck (mid-bridge)
      bridgeFlareLength: 30, // m: a flared bridge start (BridgeSpec.flare) closes in to the road edge over this distance
      kerbRadius: 120, // m, corners tighter than this get kerbs on the inside
      iceFriction: 0.05, // Havok friction of the ice bodies (ice lane runs and the lake sheet): wrecks, barriers and car contacts slide
      iceSheetCell: 1, // m, collider heightfield cell of the frozen lake's ice sheet
      iceSheetRenderCell: 2, // m, render mesh cell of the ice sheet
      bermWidth: 3, // m, snow berm beside the ice lane: from the lane edge to where it meets the sheet
      bermPeak: 1, // m from the lane edge where the berm peaks
      iceMarkerSpacing: 24, // m between the marker poles along the ice lane's berms (both sides)
      iceSheetWaterDrop: 0.3, // m, the water plane renders this far below the ice sheet top: the ice thickness (waves and the far-distance depth precision must not poke it through the sheet)
      barrierStep: 4, // frames (~m) per barrier collider piece
      barrierChamferLength: 1.5, // m: an open end of a wall piece continues this far past the joint as a chamfer (no end face to catch on)
      barrierChamferDrop: 0.3, // m the chamfer recedes from the road-facing face over that length (slope ~1:5)
      barrierChamferBackDrop: 0.15, // m the same on the back face (a thin wall: the tip keeps wallThickness minus both drops)
    },
    // Road tunnels (MapDefinition.tunnels, docs/PLAN-v8-snow.md WP3). Defaults for TunnelSpec.
    tunnel: {
      wallGap: 1.5, // m from the road edge to the tunnel wall
      wallHeight: 4.2, // m of straight wall before the arch springs
      height: 6.5, // m, apex above the road
      lampSpacing: 12, // m between ceiling lamps
      carveMargin: 6, // m beyond the wall the terrain is carved to the road (about one terrain cell)
      portalRamp: 18, // m: the dark-interior / boundary ramps over this distance at each portal
      boundaryGap: 1.0, // m beyond the wall the boundary sits in the tunnel range
      wallThickness: 1.0, // m: wall collider thickness (the carve corridor starts behind it)
      shellThickness: 0.8, // m of rock/concrete over the arch (the cap never dips below it plus capCover)
      capCover: 1.5, // m: minimum ground over the arch (the cap is raised to this where the terrain is lower)
      cuttingLength: 40, // m before and after each portal where the mountain eases back to the ordinary terrain
      cameraMargin: 0.5, // m: the chase camera stays this far inside the walls and below the arch
      buildingRoundM: 0.5, // m: a building tunnel's (hangar, terminal deck) ceiling rises this much over the wall tops (nearly flat)
      buildingOverhangM: 0.6, // m: the outer shell's roof edge overhangs the walls
      buildingRoofM: 0.9, // m: roof slab thickness over the ceiling
    },
    // Route branches (MapDefinition.branches, v31 WP4b, src/track/branches.ts).
    branch: {
      junctionM: 12, // m of the main road's tangent kept at the fork and before the merge (the branch is the main road's width and heading there)
      lift: 0.012, // m: the branch road ribbon rides this far above a coincident main road (no z-fighting at the junction)
      nearM: 40, // m: a branch is only searched for a point within this distance of its bounding box
      barrierOpenM: 45, // m: no road-edge barrier on the main road this far past a fork / before a merge, and none on the branch's first / last stretch (the mouth stays open)
      barrierBackM: 10, // m: the main road's barrier gap starts this far before a fork and ends this far after a merge
      minLenRatio: 0.55, // a branch shorter than this share of the main road it replaces (or longer than 1 / this) is a map bug (unit check)
    },
  },

  car: {
    mass: 1200,
    // chassis collision box (metres)
    width: 1.9,
    height: 0.9,
    length: 4.4,
    centerOfMassY: -0.35, // below box centre: resists rollover
    // suspension (per wheel ray)
    wheelRadius: 0.34,
    wheelBaseHalf: 1.35, // z offset of axles from centre
    trackHalf: 0.82, // x offset of wheels from centre
    suspensionRest: 0.35,
    suspensionTravel: 0.2,
    springStiffness: 60000,
    springDamping: 5200,
    // drive
    maxSpeedKmh: 190, // [spec] top speed on flat ground without boost
    engineForce: 13000, // 0-100 km/h in ~2.6 s (~ 28 / (engineForce / mass))
    brakeForce: 22000,
    reverseMaxSpeedKmh: 45,
    reverseForce: 7000,
    rollingResistance: 0.012,
    airDrag: 0.42,
    frontalArea: 2.2, // m^2: what a force zone pushes on (acceleration = pressure x this / mass)
    // steering
    maxSteerAngle: 0.52, // rad at low speed
    steerAngleAtTopSpeed: 0.09, // rad at maxSpeed (speed-sensitive steering)
    steerSpeed: 4.5, // how fast the steering angle follows input (turning in), 1/s
    steerReturnSpeed: 9, // ... and back toward centre (smaller |target| or a sign change), 1/s
    // grip
    frontGrip: 9.5, // lateral velocity cancelled per second, per unit of load
    rearGrip: 10.5,
    driftMinSpeedKmh: 30, // [spec] `drifting` only reports true above this speed
    downforce: 1.6, // N per (m/s)^2
    angularDamping: 1.2,
    // In the air (no wheel grounded; RaycastVehicle): no drive, brake, steer or grip forces. A PD controller turns the
    // car's up axis toward the last non-ramp road normal so a jump lands flat; torques are x the body's inertia, so
    // every class gets the same angular accelerations. Off while a missile knock grace runs (the tumble stays).
    air: {
      levelStiffness: 22, // rad/s^2 of pitch/roll acceleration per rad of tilt from the target normal
      levelDamping: 8, // 1/s: pitch/roll rate damping (on top of angularDamping)
      levelMaxAccel: 9, // rad/s^2 cap on the levelling pitch/roll acceleration
      yawRate: 0.6, // rad/s: full steer in the air turns the nose at most this fast ...
      yawGain: 4, // 1/s: ... reached at this rate (only while steering)
      yawMaxAccel: 3, // rad/s^2 cap on that yaw acceleration
      yawDelay: 0.4, // s in the air before the steer yaws the car (a crest hop is not a jump; bots still steer over crests)
      // Ramp landing grace (Damage.ts rampGraceHp): a landing after leaving a ramp costs no impact damage while the
      // tick's crash dv is at most landingGraceDv and the wheels are on the road. Measured (handling: air control, 10 deg
      // 1 m kicker over flat road): design speed 2.0-3.4 m/s (below impactThreshold), 1.3x design speed (what landing
      // zones are sized for) 2.9-6.4 (wasp worst); this is that worst x 1.3.
      landingGraceDv: 8.3, // m/s per tick
      landingGraceSeconds: 0.3, // the grace runs this long after the first wheel touches down
    },
    // Ground guard (RaycastVehicle.guardGround): a landing that uses up the suspension is stopped at the body's lower corners along
    // the ground's own normal, just above the surface, and for that tick Havok does not test the body against the road and terrain
    // meshes. Havok looks ahead along the fall, and close to the surface it takes the seam of the next road triangle, up to half a
    // metre in front of the car, for something to stop at: an invisible wall on a smooth road.
    groundGuard: {
      margin: 0.03, // m kept between a body corner and the ground
      near: 0.09, // m: the guard takes over when a corner would come this close (well under the ride height; 0.05 lets some seams through)
      reach: 0.6, // m above a corner where its ground ray starts
      depth: 2.5, // m below a corner where it ends (a nose-down landing: the tail is still high up)
      below: 0.2, // m a corner may be under the surface and still be guarded: a curb or the verge beside the road (deeper = the side of something: Havok's)
      minNormalY: 0.7, // steeper ground is a wall (Havok's)
      minUpY: 0.8, // a car tilted further (a tumble, on its side or roof) is Havok's: body contacts drive the roof damage and the flip recovery
      minSpeed: 8, // m/s along the ground: below it no seam is in reach within a tick (a car leaning on something stays with Havok)
      pushOut: 0.5, // m/s at most to lift a corner that is already inside the margin (no kick)
      iterations: 6, // passes over the corners (they share one body)
    },
    // boost
    boostForce: 16000,
    boostMaxSpeedKmh: 250, // [spec] hard-ish cap while boosting
    boostFadeTime: 0.6,
    // automatic gearbox (src/vehicle/gearbox.ts): drives the HUD and the engine sound only, never the forces. Top gear puts
    // boostMaxSpeedKmh at ~1.04 x limiter (a boost bounces on the limiter), maxSpeedKmh at ~80% of the redline.
    gearbox: {
      ratios: [4.46, 3.12, 2.26, 1.69, 1.29, 1.0],
      finalDrive: 3.95,
      reverseRatio: 3.6,
      idleRpm: 850,
      redlineRpm: 7200,
      limiterRpm: 7400,
      upshiftRpm: [4900, 6700] as [number, number], // light / full throttle
      downshiftRpm: 2300,
      kickdownRpm: 3400,
      shiftTime: 0.24,
      downshiftTime: 0.15,
      minGearTime: 0.45,
      launchRpm: 3600,
    },
    // --- handling model details (package B) ---
    anchorY: -0.05, // suspension ray origin height in chassis space
    chassisCenterY: -0.2, // collision box centre in chassis space (close to the CoM so wall hits do not tip the car)
    chassisFriction: 0.05,
    chassisRestitution: 0.1,
    rollInertiaScale: 2.5, // multipliers on the box inertia (bigger = lazier rotation)
    pitchInertiaScale: 1.6,
    yawInertiaScale: 0.9,
    frontMu: 1.5, // peak lateral grip, multiples of wheel load
    rearMu: 1.6,
    loadSensitivity: 0.05, // mu x (1 - this x (N / N_static - 1)), clamped 0.75..1.05 (tyreLoadFactor)
    corneringDrag: 0.35, // speed-opposing force = this x net lateral tyre force while gripping (fades out in a drift)
    corneringDragSlipDeg: 3, // ... full up to this body slip angle (deg), fading to nothing over the next corneringDragFadeDeg
    corneringDragFadeDeg: 10,
    corneringDragFromKmh: 70, // the scrub is full below this speed ...
    corneringDragSpanKmh: 60, // ... and eases to corneringDragFast of itself over this much more
    corneringDragFast: 0.4,
    corneringDragMaxAccel: 8, // m/s^2 cap on the cornering scrub (landings and impacts spike the tyre force)
    gripLift: 0.45, // tyre forces act this far above the contact point (less body roll)
    // --- powerslide (src/vehicle/driftModel.ts + RaycastVehicle): the drift steers the slip angle, not the yaw rate ---
    driftBlendRate: 8, // 1/s, how fast the drift forces fade in (and out when not exiting)
    driftYawGain: 12, // 1/s, how fast the yaw rate follows its target
    driftYawMaxAccel: 12, // rad/s^2 cap on the drift's yaw acceleration
    driftEngineCut: 0.3, // fraction of engine force lost while sliding
    driftSlipCounter: 6, // deg, steady slip angle at full counter-steer
    driftSlipNeutral: 28, // deg, ... with the steering centred
    driftSlipFull: 48, // deg, ... at full steer into the turn (reached slowly: driftSlipRate)
    driftSlipThrottle: 4, // deg added at full throttle (lifting tightens the angle)
    driftSlipLoose: 5, // deg added with all wheels off-road (loose surface)
    driftSlipDamage: 25, // deg per unit of rear grip lost (full rear damage loses 0.2: +5 deg)
    driftSlipCap: 55, // deg, hard cap on the target angle
    driftEntrySteer: 0.02, // |steer| above this (or |slip| > driftEntryBeta) starts a drift while the button is held: any steer past the stick deadzone (a touch / pad stick gives exactly 0 inside it), so the button answers wherever the thumb is
    driftEntryBeta: 8, // deg
    driftFlickWindow: 0.4, // s: a brake or throttle lift this long before the entry makes it a flick (stronger swing)
    driftEnterTime: 0.8, // s, longest the entering phase lasts
    driftHoldFrac: 0.85, // entering becomes holding at this share of the target angle
    driftSwitchTime: 0.65, // s the opposite steer must be held to swap the drift's side (S-bends)
    driftSwitchSteer: 0.5, // steer into the opposite side that counts
    driftSpinBeta: 90, // deg: beyond this the car has spun and the drift ends
    driftAirTime: 0.3, // s with fewer than 2 wheels down before the drift ends
    driftExitSpeedMargin: 5, // km/h below driftMinSpeedKmh that ends the drift
    driftYawK: 5, // 1/s, slip-angle error -> yaw-rate command
    driftSlipRate: 0.7, // rad/s, fastest the slip angle opens (the body's extra rotation over the path's turn)
    driftSlipReturnRate: 0.6, // rad/s, fastest it closes (counter-steer, centring the steer)
    driftTurnRampDeg: 12, // deg of slip at which the path force is full
    driftEnterBoost: 2, // x driftYawK while entering
    driftFlickBoost: 1.2, // extra x driftYawK at the start of a flick entry (fades with the flick window)
    driftCounterYaw: 0.3, // rad/s, fastest the nose may swing back out of the drift (counter-steer)
    driftRearRelief: 0.95, // share of rear lateral grip given up while drifting
    driftFrontRelief: 0.9, // share of front lateral grip given up while drifting
    driftTurnShare: 0.8, // x mu * g: the centre-of-mass force that turns the path at full slip
    driftCoastRelief: 0.7, // share of engine braking given up while drifting (coasting keeps the momentum)
    driftSlideFriction: 0.7, // x g * |sin(slip)|: sliding-tyre friction slowing the car along its velocity
    driftExitBlendRate: 3, // 1/s, how fast the drift forces fade out in the exit phase
    driftExitAlign: 0.5, // share of the remaining slip closed by turning the velocity (the rest by the nose)
    driftExitK: 8, // 1/s, rate at which the exit closes the slip angle
    driftExitMaxTurn: 1.2, // rad/s, cap on the velocity direction change in the exit
    driftExitYaw: 0.7, // rad/s, fastest the nose swings back toward the travel direction in the exit
    driftExitYawGain: 3.5, // 1/s, how the exit's yaw rate follows its target (softer than driftYawGain)
    driftExitYawMaxAccel: 3, // rad/s^2, cap on the exit's yaw acceleration
    driftExitRegripDeg: 15, // deg of slip at which the tyres' lateral grip is fully given up in the exit (less: partly back)
    driftExitDoneDeg: 3, // deg: the exit ends below this slip ...
    driftExitDoneYaw: 0.15, // rad/s: ... and this distance from the grip yaw rate ...
    driftExitMinTime: 0.15, // s: ... after at least this long
    driftExitMaxTime: 1, // s, longest the exit lasts
    flipRecoverTime: 1.2, // s upside down / on the side and nearly still before the car is flipped back
    // A flipped car that touches the ground (roof / side on the road) scrubs like metal on asphalt, so a roof slide ends and the
    // "nearly still" recovery above fires. Only while up.y < 0.35 and the body is within flipScrubReach of the ground: a car
    // tumbling through the air keeps its tumble.
    flipScrubDecel: 10, // m/s^2 friction along the ground plane against the sliding velocity (never more than the speed left in one tick)
    flipScrubSpin: 3, // 1/s exponential damping of the angular velocity while scrubbing
    flipScrubReach: 1.4, // m, ray from the centre of mass straight down: the body counts as touching the ground within this
    // On the ploughed ice lane (RoadSurfaceKind "ice", docs/PLAN-v8-snow.md WP1), per ice wheel. [spec] per class.
    ice: {
      gripFactor: 0.42, // x lateral grip / mu
      tractionFactor: 0.5, // x drive and brake force (stopping distance roughly 2x)
      rollingFactor: 0.6, // x rolling resistance (the slide keeps its speed)
      driftAngleScale: 1.15, // x the powerslide's target angle on full ice (a wide, sideways slide, never near driftSpinBeta)
      driftScrubScale: 0.4, // x the sliding-friction speed loss
      steerReturnScale: 0.7, // x steering return speed
      floor: 0.22, // the lowest combined grip multiplier (ice x oil x knocks), so a car stays steerable
    },
    // Wet roads (v31 WP5, docs/PLAN-v31-maps.md section 5; src/vehicle/wetGrip.ts). A map with `weather.rain` makes every asphalt
    // wheel wet (scaled by the rain's wetness 0..1), `wet` surface ranges are wet always, `puddle` ranges are pools: above
    // `aquaplaneKmh` the tyres float. Per wheel, blended like the ice. [spec] per class.
    wet: {
      gripFactor: 0.85, // x lateral grip / mu on fully wet asphalt
      tractionFactor: 0.9, // x drive and brake force on fully wet asphalt
      driftAngleScale: 1.08, // x the powerslide's target angle (the car breaks away a little easier)
      driftScrubScale: 0.9, // x the sliding-friction speed loss
      puddleGripFactor: 0.78, // x lateral grip in a puddle below the aquaplane speed (replaces gripFactor there)
      aquaplaneKmh: 110, // km/h where the tyres start to float in a puddle
      aquaplaneSpanKmh: 45, // km/h over which the float is complete (smooth)
      aquaplaneGrip: 0.3, // x lateral grip when fully floating
      aquaplaneTraction: 0.55, // x drive / brake force when fully floating
      floor: 0.2, // the lowest combined grip multiplier
    },
    // Off-road on alpine maps (terrain.surface "alpine"): deep snow. Multipliers on offRoad. [spec] per class.
    snow: {
      speedScale: 0.85, // x offRoad.maxSpeedKmh
      gripScale: 0.9, // x offRoad.gripFactor
      wobbleScale: 0.6, // x offRoad.wobble (snow is smoother than a rutted field)
    },
    // stuck hint (src/vehicle/stuckDetector.ts): HUD "press R to reset" only, the game never resets by itself
    stuck: {
      seconds: 5, // s undrivable (see upY / minWheels) and not moving before the hint shows
      moveM: 1.5, // m from where it got stuck: moving further than this restarts the timer
      upY: 0.5, // up vector y below this = on the side / roof
      minWheels: 3, // fewer wheels on the ground than this = not drivable
      recoveredHold: 0.5, // s drivable in a row before the timer clears (a bounce does not)
    },
    engineBraking: 3600, // N, coast decel when no pedal is pressed
    holdGain: 7, // 1/s, parking-brake stiffness at very low speed
    limiterGain: 1.1, // 1/s, how hard the speed limiter pulls back towards the limit
    overspeedDrag: 0.7, // 1/s, extra decay of speed above the limit (after a boost)
    steerCurve: 0.8, // exponent on speed ratio for steering reduction
    // off the asphalt (wheel ray hit the terrain instead of the road): Car.offRoad = 2+ wheels
    offRoad: {
      gripFactor: 0.7, // x lateral grip/mu per off-road wheel
      maxSpeedKmh: 110, // [spec] top speed with all wheels off-road
      rollingDrag: 0.9, // 1/s extra speed decay per off-road wheel fraction above the off-road limit
      wobble: 0.04, // rad of steering noise from the rough ground (deterministic, from position)
      driftScrub: 0.3, // extra x g * |sin(slip)| speed loss while drifting off-road
    },
    // looks only (see src/vehicle/CarModel.ts)
    visual: {
      paintMetallic: 0.4, // metallic-flake paint; high values blow out under the low sun + bloom
      paintRoughness: 0.36,
      clearCoatIntensity: 0.4, // lower keeps the sky/sun reflection from washing the colour out
      paintEnvIntensity: 0.55, // x scene.environmentIntensity: strength of the HDR reflection on the paint
      clearCoatRoughness: 0.05, // low = small sharp glint instead of a broad hot spot
      clearCoatIor: 1.5,
      // metallic flakes (CarPaintPlugin): object-space cells, base-layer normal jitter + brightness sparkle
      flakeSize: 0.006, // m, flake cell edge
      flakeNormal: 0.14, // normal jitter amplitude (0 = smooth)
      flakeSparkle: 0.18, // +-albedo modulation per flake
      flakeFadeStart: 0.15, // flakes fade out when a pixel covers this many cells ...
      flakeFadeEnd: 0.5, // ... until none are left (anti-aliasing at distance)
      glassEnvIntensity: 1.5, // glass reflects the sky more than the paint
      // multipliers while the dynamic reflection probe is on (see CarReflectionProbe): it reflects the real
      // surroundings, which are darker than the sky patch the base values were tuned against
      probePaintEnv: 4.7,
      probeClearCoat: 2.5,
      probeClearCoatIor: 2.0, // stylised: F0 ~0.11 instead of 0.04, so the sky/horizon reads in the coat
      probePaintRoughness: 0.24, // sharper base-layer reflection of the real surroundings
      probeGlassEnv: 2,
      glassRoughness: 0.04,
      glassTint: [0.012, 0.016, 0.02] as [number, number, number],
      rimMetallic: 0.95,
      rimRoughness: 0.34,
      rimAnisotropy: 0.6, // brushed look (0 = off)
      tyreRoughness: 0.88,
      // lights: emissive HDR strength (bloom threshold is on luminance, so red needs a large factor)
      tailIdle: 1.8, // tail light emissive strength (dim glow, stays under the bloom threshold)
      tailBrake: 8, // ... while braking (above the bloom threshold)
      tailFade: 18, // 1/s, how fast the brake light follows
      headEmissive: 1.7, // headlight lens glow
      // contact shadow blob (vehicle/ContactShadow.ts)
      contactShadow: {
        opacity: 0.55, // peak alpha under the car
        widthScale: 1.5, // x car width
        lengthScale: 1.25, // x car length
        lift: 0.03, // m above the ground
        fadeHeight: 1.6, // m of air under the wheels at which it is gone
      },
    },
  },

  // Per-class overrides of `car` (resolved by src/vehicle/CarClass.ts: plain objects merge recursively, arrays and
  // primitives replace). Empty = the base `car` values. `damage` is per class: maxHealth (default damage.maxHealth),
  // armor (default 1, multiplies all incoming HP loss) and partResist (default 1, multiplies part-damage gains).
  carClasses: {
    // Final balance (npm run sim -- balance -v, limit autopilot, measured in src/debug/carScenarios.ts); v37 added the last four:
    //                              striker  bulwark   wasp   lance  hauler  torque  interc.  courier
    //   0-100 km/h (s)                2.62     3.03    2.24    2.79    3.04    2.16    2.89    3.06
    //   flat top speed (km/h)          190      182     180     205     184     192     199     187
    //   skidpad lateral (m/s^2)       22.9     21.9    23.1    20.1    22.6    20.3    21.3    21.6   (best of a 40..100 km/h sweep, steer held)
    //   powerslide peak angle (deg)   49.4     42.6    53.8    46.1    47.3    54.1    46.5    40.0   (full lock + drift button from 100 km/h, 2.5 s)
    //   100-0 km/h braking (m)        19.6     19.3    18.4    18.8    19.2    23.2    22.1    18.9
    //   boosted peak (km/h)            250      236     238     266     238     248     257     241
    //   off-road top speed (km/h)      110      118     135      95     128     100     105     112   (v29: wasp 135 was 125, bulwark 118 was 115)
    //   missile knock-up (m)          1.59     1.03    2.48    1.89    0.91    1.26    1.18    0.97   (v22: 16500 N*s / 0.48 up, a rear hit)
    //   missile roll, side hit (deg)    91       90     180      97      91      66      65     103   (v22 `missile.roll`; 90 = on its side, 180 = on its roof)
    //   wall 80 km/h HP lost           14       28      29      34      29      32      30      29   (measured v29; the older 40 / 58 / 59 / 71 predate crash tuning)
    //   effective HP (hp / armor)     100      127      95      95     122     100     106     136   (courier 125 / 0.92: the biggest pool of the eight; hauler 110 / 0.9)
    //   missiles to wreck                3        3       3       3       3       3       3       4
    //   clean lap oval (s)           28.15    29.15   27.90   29.15   28.85   28.50   28.80   29.25
    //   clean lap pinewood (s)       70.70    73.25   72.05   71.30   72.60   71.50   70.85   72.95
    //   clean lap canyon (s)         71.75    74.60   74.20   71.10   73.85   72.50   71.05   74.05
    //   clean lap canal quarter (s)  63.05    65.25   62.60   65.30   64.70   64.10   64.65   65.65   (city: the agile Wasp's map)
    //   clean lap skyline (s)        80.20    83.10   79.60   82.50   82.35   81.15   81.95   83.45
    //   clean lap frostline (s)      81.80    84.85   81.70   84.65   83.50   84.00   83.15   85.30
    //   clean lap stockholm (s)      79.00    81.30   78.00   81.80   80.65   80.35   80.90   81.85
    //   clean lap container port (s) 54.45    55.70   54.90   55.75   55.25   54.15   55.20   56.25
    //   clean lap iron gorge (s)    116.85   120.75  118.40  118.95  119.50  119.15  117.65  120.70
    //   clean lap thames reach (s)  178.95   184.80  177.15  185.90  182.70  182.90  181.90  185.65
    //   clean lap meridian (s)      129.10   133.60  131.20  129.10  132.30  130.35  129.00  133.00
    //   clean lap five boroughs (s) 390.70   404.75  399.45  389.35  400.85  390.80  395.85  401.30
    //   Clean-lap spreads (max / min - 1) stay within 5% on all twelve maps; the canyon is the tight one (bulwark 74.60 and courier 74.05 vs interceptor 71.05).
    //   v37 roles: hauler = off-road between bulwark and wasp, effective HP above striker, 0-100 about 3.0 s; torque = the fastest 0-100,
    //   a skidpad among the two lowest, the largest powerslide angle (cap `driftSlipCap` 55); interceptor = second-highest top speed, never the
    //   worst of a stat; courier = the biggest effective HP, the slowest 0-100 and the slowest clean lap on average (it pays that back in HP), and it rolls further than the bulwark (rollInertiaScale 1.1, mass 1550).
    // Grip retune (cornering scrub + load sensitivity + steer return) made laps ~1.5% slower than the old baseline; Bulwark
    // got mu 1.50/1.60 + 14100 N + corneringDrag 0.25, Wasp maxSpeed 180, Lance mu 1.27/1.37 to keep the spreads.
    // Under fire is an expected-cost model, not a simulated lap (simulated laps after hits are chaotic): clean lap +
    // hits per lap (3) x mean HP lost per hit / HP pool x the map's wreck cost (see expectedUnderFire in
    // src/debug/balanceMath.ts). The HP pools (v29: bulwark 114, wasp 84, lance 100 with armor 0.9 / 0.88 / 1.05)
    // were set so that model lands inside 6% with bulwark in the top two and lance in the bottom two.
    // 0-100 is physics: ~ 28 / (engineForce / mass), so Striker's 13000 N / 1200 kg is 2.6 s (the old "3 s" note on
    // car.engineForce was wrong). Clean laps stay within 5% per map. The wall-hit numbers: Striker's contact is
    // resolved over two ticks (peak dv 16 m/s) while the other three stop in one (21-22 m/s), so Striker looks
    // tougher there than its numbers say; among the new classes the Bulwark loses the least HP (armor 0.9).
    // Bulwark is exempt from the "fastest or second on at least one map" balance rule: Striker beats it on 0-100, top
    // speed and grip, so on a limit-autopilot lap it cannot be better than third. It must still stay inside the 5%
    // clean-lap spread and not be last on all three maps.
    // Striker: the all-rounder, today's base `car` values (no overrides).
    striker: {
      perk: { chargeScale: { boost: 1.2 } }, // Boost fuel +20%: 36 a pickup, 54 at most
    } as ClassOverride,
    // Bulwark: heavy brawler. Biggest health pool (most effective HP), resists part damage, strong brakes, barely
    // moves when hit; the worst cornering of the heavies, slowest launch (3.1 s) and
    // slowest clean lap on average; it pays back in durability (armor 0.9, 120 hp, most effective HP, least HP lost in a crash).
    bulwark: {
      perk: { shieldHp: { rearguard: 80 } }, // Rear guard 60 -> 80 HP
      width: 2.0,
      height: 1.0,
      length: 4.8,
      wheelBaseHalf: 1.48,
      trackHalf: 0.88,
      wheelRadius: 0.37,
      mass: 1500,
      frontalArea: 2.2, // v31: acceleration under a force zone = pressure x area / mass: the heaviest moves least (1.47e-3 per Pa)
      centerOfMassY: -0.38,
      springStiffness: 75000,
      springDamping: 6500,
      suspensionTravel: 0.22,
      maxSpeedKmh: 182,
      engineForce: 14100,
      brakeForce: 28000,
      reverseForce: 8700, // x mass / 1200
      engineBraking: 4500, // x mass / 1200
      frontMu: 1.5,
      rearMu: 1.6,
      corneringDrag: 0.25, // heavy car: less cornering scrub (it is the slowest class on the laps otherwise)
      downforce: 2.1,
      maxSteerAngle: 0.48,
      steerAngleAtTopSpeed: 0.085,
      steerSpeed: 3.8,
      yawInertiaScale: 1.05,
      // powerslide: small angles, lazy entry (inertia), keeps its momentum
      driftSlipCounter: 5,
      driftSlipNeutral: 24,
      driftSlipFull: 42,
      driftSlipRate: 0.55,
      driftYawK: 3.5,
      driftYawMaxAccel: 9,
      driftEnterBoost: 1.6,
      driftSlideFriction: 0.55,
      driftEngineCut: 0.25,
      offRoad: { gripFactor: 0.75, maxSpeedKmh: 118 }, // v29: 118 (was 115) so the Wasp's 135 leaves a gap above it
      // ice: stable and heavy (a little more grip), but the long brake: the lowest traction; small drift angles open up the most
      ice: { gripFactor: 0.44, tractionFactor: 0.44, driftAngleScale: 1.25 },
      // wet: the heavy car presses the water out (a little above the Striker), the long brake still shows
      wet: { gripFactor: 0.86, tractionFactor: 0.88, aquaplaneKmh: 118, aquaplaneGrip: 0.34 },
      boostForce: 20000,
      boostMaxSpeedKmh: 236,
      // automatic gearbox (src/vehicle/gearbox.ts): drives the HUD and the engine sound only, never the forces. Top gear puts
      // boostMaxSpeedKmh at ~1.04 x limiter (a boost bounces on the limiter), maxSpeedKmh at ~80% of the redline.
      gearbox: {
        ratios: [3.04, 2.08, 1.51, 1.13, 0.86],
        finalDrive: 4.57,
        reverseRatio: 3.4,
        idleRpm: 700,
        redlineRpm: 6200,
        limiterRpm: 6400,
        upshiftRpm: [4100, 5700] as [number, number], // light / full throttle
        downshiftRpm: 1900,
        kickdownRpm: 2800,
        shiftTime: 0.28,
        downshiftTime: 0.15,
        minGearTime: 0.5,
        launchRpm: 3000,
      },
      damage: { maxHealth: 114, armor: 0.9, partResist: 0.75 }, // v29: 114 (was 118: with the Lance more fragile the oval under-fire spread would pass 6%); v28: 118 (was 110: a wreck now costs ~4 s, armour is worth less); v22: 110 (was 112) keeps the under-fire spread <= 6% with the harder throws (chip share must stay <= 0.8 x striker)
    },
    // Wasp: light and agile. Best grip, steering, launch and off-road pace; low top speed and weak boost, soft on
    // crashes (small pool, parts break a bit easier).
    wasp: {
      perk: { extraCharges: { flares: 1, smoke: 15 } }, // Flares +1 charge; Smoke +1 burst of fuel (burstFuel 15)
      width: 1.78,
      height: 1.0,
      length: 3.9,
      wheelBaseHalf: 1.22,
      trackHalf: 0.78,
      wheelRadius: 0.32,
      mass: 950,
      frontalArea: 1.8, // v31 (1.89e-3 per Pa: the lightest is pushed most)
      centerOfMassY: -0.32,
      springStiffness: 50000,
      springDamping: 4300,
      suspensionTravel: 0.24,
      maxSpeedKmh: 180,
      engineForce: 12050,
      brakeForce: 18500,
      reverseForce: 5500, // x mass / 1200
      engineBraking: 2850, // x mass / 1200
      frontMu: 1.5,
      rearMu: 1.6,
      downforce: 1.1,
      maxSteerAngle: 0.58,
      steerAngleAtTopSpeed: 0.1,
      steerSpeed: 5.0,
      yawInertiaScale: 0.8,
      // powerslide: biggest angles, fastest entry, least scrub
      driftSlipCounter: 7,
      driftSlipNeutral: 32,
      driftSlipFull: 52,
      driftSlipRate: 0.88,
      driftYawK: 8,
      driftYawMaxAccel: 16,
      driftEnterBoost: 1.5,
      driftSlideFriction: 0.6,
      driftEngineCut: 0.25,
      // the off-road specialist: most grip and speed on grass / snow, a calmer ride over the rough ground (v29)
      offRoad: { gripFactor: 0.9, maxSpeedKmh: 135, wobble: 0.03, driftScrub: 0.22 },
      // ice (and snow): the light off-road car copes best: most grip and traction; its drift angles are already big
      ice: { gripFactor: 0.47, tractionFactor: 0.54, driftAngleScale: 1.08 },
      // wet: light, narrow and off-road shod: the best in a puddle
      wet: { gripFactor: 0.88, tractionFactor: 0.92, aquaplaneKmh: 128, aquaplaneSpanKmh: 50, aquaplaneGrip: 0.4 },
      snow: { speedScale: 0.9, gripScale: 0.95 },
      boostForce: 13500,
      boostMaxSpeedKmh: 238,
      // automatic gearbox (src/vehicle/gearbox.ts): drives the HUD and the engine sound only, never the forces. Top gear puts
      // boostMaxSpeedKmh at ~1.04 x limiter (a boost bounces on the limiter), maxSpeedKmh at ~80% of the redline.
      gearbox: {
        ratios: [4.3, 3.03, 2.21, 1.66, 1.28, 1.0],
        finalDrive: 4.74,
        reverseRatio: 3.6,
        idleRpm: 1000,
        redlineRpm: 8800,
        limiterRpm: 9000,
        upshiftRpm: [5900, 8100] as [number, number], // light / full throttle
        downshiftRpm: 2900,
        kickdownRpm: 4200,
        shiftTime: 0.22,
        downshiftTime: 0.15,
        minGearTime: 0.4,
        launchRpm: 4400,
      },
      damage: { maxHealth: 84, armor: 0.88, partResist: 1.1 },
    },
    // Lance: fast and fragile. Highest top speed and boost speed, strong downforce, poor off-road; low health,
    // takes extra missile/crash damage and parts break easily.
    lance: {
      perk: { protectS: 3 }, // 3 s of spawn protection after a wreck respawn
      width: 1.98,
      height: 0.8,
      length: 4.6,
      wheelBaseHalf: 1.4,
      trackHalf: 0.86,
      wheelRadius: 0.35,
      mass: 1100,
      frontalArea: 1.7, // v31 (1.55e-3 per Pa)
      centerOfMassY: -0.4,
      springStiffness: 62000,
      springDamping: 5600,
      suspensionTravel: 0.16,
      maxSpeedKmh: 205,
      engineForce: 11200,
      brakeForce: 21000,
      reverseForce: 6400, // x mass / 1200
      engineBraking: 3300, // x mass / 1200
      frontMu: 1.27,
      rearMu: 1.37,
      downforce: 2.6,
      maxSteerAngle: 0.5,
      steerAngleAtTopSpeed: 0.075,
      steerSpeed: 4.2,
      yawInertiaScale: 0.95,
      // powerslide: moderate angle, stable at speed, scrubs more
      driftSlipCounter: 5,
      driftSlipNeutral: 26,
      driftSlipFull: 45,
      driftSlipRate: 0.62,
      driftYawK: 4.5,
      driftYawMaxAccel: 11,
      driftSlideFriction: 0.8,
      driftEngineCut: 0.35,
      offRoad: { gripFactor: 0.6, maxSpeedKmh: 95 },
      // ice (and snow): the worst; its downforce still helps at speed (it is in the lateral g limit already)
      ice: { gripFactor: 0.38, tractionFactor: 0.47 },
      // wet: wide low-profile tyres, and the downforce does not help at the float: the worst in a puddle
      wet: { gripFactor: 0.82, tractionFactor: 0.88, aquaplaneKmh: 98, aquaplaneSpanKmh: 40, aquaplaneGrip: 0.24 },
      snow: { gripScale: 0.85 },
      boostForce: 15000,
      boostMaxSpeedKmh: 266,
      // automatic gearbox (src/vehicle/gearbox.ts): drives the HUD and the engine sound only, never the forces. Top gear puts
      // boostMaxSpeedKmh at ~1.04 x limiter (a boost bounces on the limiter), maxSpeedKmh at ~80% of the redline.
      gearbox: {
        ratios: [4.67, 3.36, 2.49, 1.89, 1.45, 1.13, 0.88],
        finalDrive: 5.39,
        reverseRatio: 3.6,
        idleRpm: 1100,
        redlineRpm: 9000,
        limiterRpm: 9200,
        upshiftRpm: [6000, 8300] as [number, number], // light / full throttle
        downshiftRpm: 3200,
        kickdownRpm: 4400,
        shiftTime: 0.18,
        downshiftTime: 0.12,
        minGearTime: 0.35,
        launchRpm: 4800,
      },
      damage: { maxHealth: 100, armor: 1.05, partResist: 1.15 }, // v29: 100 / 1.15 (was 104 / 1.0): too safe in expert hands; 3 Seekers still wreck it (2 x 45 x 1.05 = 94.5 < 100)
    },
    // ---- v37 classes (docs/PLAN-v37-cars-and-customization.md). First-pass numbers, tuned by `npm run sim -- balance`.
    // Hauler: pickup truck, utility brawler. Long soft travel and big wheels: the best off-road of the heavy cars
    // (between Bulwark and Wasp), a high centre of mass and a loose rear (rear mu close to the front).
    hauler: {
      perk: { extraCharges: { oil: 1, spikes: 1, mine: 1, barrier: 1 } }, // +1 charge on deployables
      width: 2.0,
      height: 1.0,
      length: 5.0,
      wheelBaseHalf: 1.6,
      trackHalf: 0.88,
      wheelRadius: 0.4,
      mass: 1600,
      frontalArea: 2.4,
      centerOfMassY: -0.36,
      springStiffness: 64000,
      springDamping: 5600,
      suspensionTravel: 0.28,
      maxSpeedKmh: 184,
      engineForce: 15000,
      brakeForce: 30000,
      reverseForce: 9300, // x mass / 1200
      engineBraking: 4800, // x mass / 1200
      frontMu: 1.58,
      rearMu: 1.62,
      corneringDrag: 0.25,
      downforce: 1.6,
      maxSteerAngle: 0.5,
      steerAngleAtTopSpeed: 0.085,
      steerSpeed: 3.8,
      yawInertiaScale: 1.05,
      // powerslide: a loose tail, medium angles, lazy entry
      driftSlipCounter: 6,
      driftSlipNeutral: 28,
      driftSlipFull: 46,
      driftSlipRate: 0.65,
      driftYawK: 4.5,
      driftYawMaxAccel: 10,
      driftEnterBoost: 1.6,
      driftSlideFriction: 0.55,
      driftEngineCut: 0.25,
      offRoad: { gripFactor: 0.85, maxSpeedKmh: 128, wobble: 0.04 },
      ice: { gripFactor: 0.45, tractionFactor: 0.48, driftAngleScale: 1.15 },
      wet: { gripFactor: 0.86, tractionFactor: 0.9, aquaplaneKmh: 120, aquaplaneGrip: 0.36 },
      boostForce: 20500,
      boostMaxSpeedKmh: 238,
      gearbox: {
        ratios: [3.04, 2.08, 1.51, 1.13, 0.86],
        finalDrive: 4.76,
        reverseRatio: 3.4,
        idleRpm: 700,
        redlineRpm: 6000,
        limiterRpm: 6200,
        upshiftRpm: [4000, 5500] as [number, number],
        downshiftRpm: 1900,
        kickdownRpm: 2800,
        shiftTime: 0.28,
        downshiftTime: 0.15,
        minGearTime: 0.5,
        launchRpm: 2900,
      },
      damage: { maxHealth: 110, armor: 0.9, partResist: 0.7 },
    },
    // Torque: muscle car, drift specialist. The strongest launch, weak and even grip front to rear, the largest and
    // easiest powerslide with the least scrub.
    torque: {
      perk: { driftExitPush: { minHoldS: 0.6, force: 0.3, durationS: 0.4 } }, // push on a clean drift exit
      width: 1.95,
      height: 0.9,
      length: 4.7,
      wheelBaseHalf: 1.42,
      trackHalf: 0.84,
      wheelRadius: 0.35,
      mass: 1350,
      frontalArea: 2.0,
      centerOfMassY: -0.35,
      springStiffness: 56000,
      springDamping: 5000,
      suspensionTravel: 0.2,
      maxSpeedKmh: 192,
      engineForce: 17700,
      brakeForce: 21000,
      reverseForce: 7900, // x mass / 1200
      engineBraking: 3800, // x mass / 1200
      frontMu: 1.32,
      rearMu: 1.34,
      corneringDrag: 0.5, // hard on the gas it still scrubs speed at full lock (handling: H14)
      downforce: 1.4,
      maxSteerAngle: 0.52,
      steerAngleAtTopSpeed: 0.085,
      steerSpeed: 4.4,
      yawInertiaScale: 0.95,
      // powerslide: the biggest angles, quick entry, the least scrub and engine cut
      driftSlipCounter: 7,
      driftSlipNeutral: 38,
      driftSlipFull: 54,
      driftSlipRate: 1.0,
      driftYawK: 10,
      driftYawMaxAccel: 20,
      driftEnterBoost: 1.7,
      driftSlideFriction: 0.5,
      driftEngineCut: 0.2,
      offRoad: { gripFactor: 0.65, maxSpeedKmh: 100 },
      ice: { gripFactor: 0.4, tractionFactor: 0.42, driftAngleScale: 1.1 },
      wet: { gripFactor: 0.84, tractionFactor: 0.84, aquaplaneKmh: 108, aquaplaneSpanKmh: 45, aquaplaneGrip: 0.3 },
      boostForce: 17000,
      boostMaxSpeedKmh: 248,
      gearbox: {
        ratios: [3.55, 2.43, 1.74, 1.285, 0.97, 0.74],
        finalDrive: 5.235,
        reverseRatio: 3.3,
        idleRpm: 750,
        redlineRpm: 6800,
        limiterRpm: 7000,
        upshiftRpm: [5000, 6300] as [number, number],
        downshiftRpm: 2100,
        kickdownRpm: 3100,
        shiftTime: 0.26,
        downshiftTime: 0.15,
        minGearTime: 0.45,
        launchRpm: 3400,
      },
      damage: { maxHealth: 100, armor: 1.0, partResist: 1.0 },
    },
    // Interceptor: sedan, the hunter. Stable and quick at speed, average everywhere else.
    interceptor: {
      perk: { takedownHp: 25 }, // Takedown: +25 HP per credited wreck
      width: 1.92,
      height: 0.92,
      length: 4.8,
      wheelBaseHalf: 1.45,
      trackHalf: 0.83,
      wheelRadius: 0.35,
      mass: 1400,
      frontalArea: 2.1,
      centerOfMassY: -0.37,
      springStiffness: 64000,
      springDamping: 5500,
      suspensionTravel: 0.19,
      maxSpeedKmh: 199,
      engineForce: 13800,
      brakeForce: 23000,
      reverseForce: 7600, // x mass / 1200
      engineBraking: 3500, // x mass / 1200
      frontMu: 1.42,
      rearMu: 1.52,
      downforce: 1.9,
      maxSteerAngle: 0.5,
      steerAngleAtTopSpeed: 0.08,
      steerSpeed: 4.3,
      yawInertiaScale: 1.0,
      // powerslide: moderate and stable
      driftSlipCounter: 5,
      driftSlipNeutral: 26,
      driftSlipFull: 45,
      driftSlipRate: 0.65,
      driftYawK: 5,
      driftYawMaxAccel: 11,
      driftSlideFriction: 0.7,
      driftEngineCut: 0.3,
      offRoad: { gripFactor: 0.7, maxSpeedKmh: 105 },
      ice: { gripFactor: 0.41, tractionFactor: 0.48 },
      wet: { gripFactor: 0.85, tractionFactor: 0.89, aquaplaneKmh: 110, aquaplaneSpanKmh: 45, aquaplaneGrip: 0.3 },
      boostForce: 15500,
      boostMaxSpeedKmh: 258,
      gearbox: {
        ratios: [4.46, 3.12, 2.26, 1.69, 1.29, 1.0],
        finalDrive: 4.043,
        reverseRatio: 3.5,
        idleRpm: 800,
        redlineRpm: 7400,
        limiterRpm: 7600,
        upshiftRpm: [5000, 6900] as [number, number],
        downshiftRpm: 2400,
        kickdownRpm: 3500,
        shiftTime: 0.2,
        downshiftTime: 0.13,
        minGearTime: 0.4,
        launchRpm: 3700,
      },
      damage: { maxHealth: 104, armor: 0.98, partResist: 0.95 },
    },
    // Courier: panel van, the mobile fortress. The biggest HP pool, slow and tall: a higher centre of mass, so it
    // rolls more easily when thrown.
    courier: {
      perk: { chargeScale: { gatling: 1.3 }, hornetCount: 7 }, // Gatling +30% rounds (104 / 156), Hornet 7 micro-missiles
      width: 2.0,
      height: 1.0,
      length: 5.0,
      wheelBaseHalf: 1.6,
      trackHalf: 0.86,
      wheelRadius: 0.36,
      mass: 1550,
      frontalArea: 2.6,
      centerOfMassY: -0.3,
      rollInertiaScale: 1.1, // tall box: lower roll inertia, so a side hit rolls it further than the Bulwark
      pitchInertiaScale: 2.2, // long body: an end hit pitches it less
      springStiffness: 78000,
      springDamping: 6800,
      suspensionTravel: 0.22,
      maxSpeedKmh: 187,
      engineForce: 14430,
      brakeForce: 29500,
      reverseForce: 9900, // x mass / 1200
      engineBraking: 5100, // x mass / 1200
      frontMu: 1.51,
      rearMu: 1.6,
      corneringDrag: 0.25,
      downforce: 1.8,
      maxSteerAngle: 0.47,
      steerAngleAtTopSpeed: 0.06,
      steerSpeed: 3.6,
      yawInertiaScale: 1.1,
      // powerslide: the smallest angles, lazy entry
      driftSlipCounter: 5,
      driftSlipNeutral: 22,
      driftSlipFull: 40,
      driftSlipRate: 0.5,
      driftYawK: 3.2,
      driftYawMaxAccel: 8,
      driftEnterBoost: 1.6,
      driftSlideFriction: 0.65,
      driftEngineCut: 0.25,
      offRoad: { gripFactor: 0.75, maxSpeedKmh: 112 },
      ice: { gripFactor: 0.43, tractionFactor: 0.42, driftAngleScale: 1.25 },
      wet: { gripFactor: 0.86, tractionFactor: 0.88, aquaplaneKmh: 116, aquaplaneGrip: 0.34 },
      boostForce: 21000,
      boostMaxSpeedKmh: 241.5,
      gearbox: {
        ratios: [3.04, 2.08, 1.51, 1.13, 0.86],
        finalDrive: 4.21,
        reverseRatio: 3.4,
        idleRpm: 750,
        redlineRpm: 6000,
        limiterRpm: 6200,
        upshiftRpm: [3900, 5400] as [number, number],
        downshiftRpm: 1900,
        kickdownRpm: 2700,
        shiftTime: 0.3,
        downshiftTime: 0.16,
        minGearTime: 0.5,
        launchRpm: 2800,
      },
      damage: { maxHealth: 125, armor: 0.92, partResist: 0.8 },
    },
  },

  camera: {
    distance: 6.2,
    height: 2.3,
    lookAhead: 2.5,
    positionOmega: 7, // rad/s of the critically damped position spring (frame-rate independent)
    lookOmega: 11, // same for the look-at target (stiffer than the position)
    distanceAtTopSpeed: 7.7, // chase distance grows from `distance` to this at maxSpeedKmh
    accelPull: 0.08, // extra metres of distance per m/s^2 of (smoothed) forward acceleration, clamped
    rotationLerp: 5,
    velocityLean: 0.35, // share of the slip angle the camera yaw leans into (shows the car's side in a drift)
    driftLean: 0.55, // the same share while powersliding (blended in by the drifting flag)
    driftBlendRate: 4, // 1/s, how fast the drift lean and FOV blend in and out
    driftFovAdd: 0.04, // extra FOV while powersliding
    baseFov: 0.95,
    maxFovAdd: 0.35, // at maxSpeed; more while boosting
    boostFovAdd: 0.15,
    shakeDecay: 3.5,
    shakeMaxOffset: 0.35,
  },

  boostPad: {
    width: 5,
    length: 8,
    duration: 1.6, // [spec] seconds of boost granted
    overlapMargin: 0, // m: slack of the pose-only overlap test a predicting client uses (BoostPad.predictOverlap); calibrated against Havok's trigger events by `predict:`
  },

  pickup: {
    size: 1.6,
    hoverHeight: 1.1,
    respawnTime: 4, // [spec]
    spinSpeed: 1.2,
    rowSpacing: 3.2, // m between neighbouring boxes of an item row (MapDefinition.itemRows)
    rowLockout: 0.8, // s after a pickup in which the same car takes no other box (one item per pass through a row)
  },

  /** Repair kits (MapDefinition.repairKits, pickups/RepairKit.ts): a full repair, sparse, one at a time. */
  repair: {
    respawnS: 45, // s until a taken kit is back (item boxes: 4 s)
    triggerSize: 2.2, // m, side of the pickup trigger volume
    hoverHeight: 0.55, // m the case floats above the road
    spinSpeed: 1.4, // rad/s turn of the case
    flashS: 0.8, // s the HUD damage diagram flashes green
    textS: 1.4, // s the "+REPAIR" text stays up
  },

  /** Jump ramps (MapDefinition.ramps, docs/PLAN-v3-maps.md WP3). */
  ramps: {
    designSpeed: 110 / 3.6, // m/s: air boxes sit at the flight apex for this take-off speed
    tableTop: 8, // m: default flat top of a "table" ramp
    airTriggerHeight: 4, // m: an air box's trigger height (centred on the cube), tall enough for every class's flight band
    airBoxMinHeight: 1.5, // m: lowest air box placement height (the trigger then clears a car driving on the road under it)
  },

  // v31 world features (docs/PLAN-v31-maps.md); other work packages add their own keys here (events, rockfall, rain ...)
  world: {
    // Mandatory jumps (track/jumps.ts, race/Jumps.ts)
    jump: {
      minRunUpM: 200, // m of straight run-up before the kicker (no item rows, no drops, a launch assist)
      speedMargin: 0.15, // vDesign = (1 + this) x the speed that just clears the gap + landingBufferM
      landingBufferM: 4, // m the flight must carry past the gap's far edge (the rear axle clears it)
      landingMinFactor: 0.9, // x vDesign: the slowest lip speed the landing is sized for (still clears the gap)
      landingMaxFactor: 1.4, // x vDesign: the fastest lip speed the landing zone covers (flight zone, gates, items)
      slowestClass: "bulwark" as const, // the slowest drivable car the design guarantee is made for ...
      slowestEnginePart: 0.5, // ... with the engine part at this damage (DAMAGE_PARTS "engine", 0..1)
      assistAccel: 8, // m/s^2: the most the launch assist adds on the run-up (a forward force on the car)
      assistGain: 1.2, // 1/s: assist acceleration per m/s a car is below vDesign
      assistFromM: 150, // m before the lip at which the assist starts (the run-up beyond it is free acceleration)
      fallTopM: 1.5, // m below the deck at which the fall zone starts (a car on a deck never touches it)
      fallPadM: 60, // m the fall zone reaches beside the road (a car that left the road over the chasm)
      padChevrons: 4, // visible chevron pads along the assist stretch
      hazardPadM: 12, // m: ground hazards are refused this far before the run-up and past the landing zone
      aiFloorFactor: 1.0, // x vDesign: the bot speed profile floor at the lip
    },
    // Force zones (race/ForceZones.ts)
    force: {
      fadeFraction: 0.3, // share of the half extent over which the push fades to 0 at the volume's edge
      rampS: 0.25, // s: the on / off edges of a duty cycle are smoothed over this
      projectileFactor: 1, // x acceleration on missiles and darts (strength x ref area / ref mass)
      projectileArea: 0.05, // m^2 of a missile
      projectileMass: 40, // kg of a missile (a heavy one: it bends, it is not swept away)
      smokeDrift: 0.35, // x the zone's acceleration on a smoke sphere's centre (m/s^2 per unit)
      shakeAmp: 0.02, // rad: the camera shake at full push (browser only)
      shakeHz: 17,
    },

    // World events and rockfall (WP1 + WP3: race/worldEventMath.ts, WorldHazards.ts, Rockfall.ts)
    lethalSpeedMs: 8, // m/s: relative speed above which touching a lethal event / a falling boulder wrecks a car
    zonePadM: 5, // m: a crossing's hazard zone reaches this far beyond the road's half width (respawn finder, warnings)
    clearS: 1.0, // s an event stays "clear" (just left) after its transit before it is idle again
    hudRangeM: 400, // m: a warning shows when the view car is within this of the crossing (and driving toward it)
    hitContactPadM: 0.4, // m: the car's footprint is grown by this for the lethal overlap test
    killHp: 100000, // HP of the hit a lethal world event deals (a wreck whatever the armour)
    bellLeadS: 5, // s before a crossing opens that its bell starts (and keeps ringing while it is warned or occupied)
    bellEveryTicks: 30, // ticks between two bell strikes of the view car's warning
    respawnLeadS: 3, // s: the respawn finder also avoids a crossing that will warn within this
    respawnPadM: 4, // m: extra clearance the respawn spot finder keeps from a crossing / a container / a boulder
    train: {
      speedMs: 28, // m/s (~100 km/h)
      locoLengthM: 19,
      freightLengthM: 14.5,
      coachLengthM: 24,
      couplerGapM: 0.9,
      widthM: 3.1,
      heightM: 4.3,
      locomotives: 1,
      wagons: 8,
    },
    carrier: {
      lengthM: 9, // a straddle carrier (Container Port): one slow vehicle, a solid box from the ground to the top of the carried container
      widthM: 4.9,
      heightM: 3.5,
    },
    aircraft: {
      lengthM: 64,
      spanM: 60,
      fuselageRadiusM: 3.1, // m: the fuselage is a box of this half width / height
      wheelToCentreM: 3.6, // m from the wheels' contact to the fuselage centre line
      wingY: [-1.4, 0.3], // wing box: centre height relative to the fuselage centre line, half thickness (the model's low wing: its
      // underside ~1.9 m above the ground, over a car's roof; the box only pushes, `engine` is what hits)
      engine: { lateralM: 11, forwardM: -0.85, y: -2.3, radiusM: 1.15, lengthM: 8.3 }, // nacelle boxes (lethal like the fuselage)
      wingChordM: 10, // m: the wing box's length along the fuselage
      overheadClearM: 8, // m: wheels higher than this above the road = a flight overhead (not a hazard, no warning)
      taxiMs: 12,
      takeoffMs: [6, 70],
      landingMs: [70, 8],
      pitchMaxDeg: 14, // nose-up limit when climbing
    },
    bascule: {
      riseS: 5,
      holdS: 6,
      halfDeg: 11, // leaf angle of a half opening (the tips form a jump)
      upDeg: 78, // leaf angle of a full opening (the road is closed)
      widthM: 14,
      thickM: 0.9,
    },
    crane: {
      liftS: 2,
      travelS: 3,
      dropS: 0.9,
      carryHeightM: 12, // m above the road while carried (overhead: harmless)
      length: 12,
      width: 2.5,
      height: 2.6,
      restBodyDisc: 1.2, // m: how far past the container's half extent a bot / the respawn finder keeps clear
    },
    rockfall: {
      rumbleS: 1.5,
      count: 4, // boulders per fall
      sizeM: [1.1, 2.1], // boulder radius range
      restS: 18, // s a landed boulder stays
      fallMinS: 1.0, // s: shortest flight (a low cliff); the flight time is sqrt(2 x drop / g), clamped to [fallMinS, maxFlightS]
      maxFlightS: 3.5,
      staggerS: 0.35, // s between boulders leaving the cliff
      sinkS: 1.5, // s a "clear" boulder takes to sink / crumble away (look only)
      blastHpDefault: 45, // HP a blast with no explicit direct-hit damage does to a resting boulder (the Seeker's)
      bulletHp: 6, // HP a gatling round that ends on a resting boulder does to it
      boulderHp: 150, // weapons can shatter a landed boulder
      blastRadiusM: 28, // m: a blast this close to the cliff line triggers a fall (triggerByBlast zones)
      retriggerS: 25, // s after a fall begins before a blast can trigger the zone again
      roadSpreadFrac: 0.8, // landing points spread over this share of the road's width
      hitPadM: 0.5, // m added to a boulder's radius for the wreck test
    },
    ai: {
      marginBaseS: 0.3, // s: an expert bot's margin round a crossing's occupied window
      marginPerReactionS: 3.5, // margin grows with the bot's reaction time above `reactionFloorMs`
      reactionFloorMs: 100,
      misjudgeScale: 1.5, // a mistake roll (skill.mistakeRate x this) per event cycle: the bot ignores the window (easy: ~12%)
      holdM: 16, // m before the crossing's zone the bot stops to wait
      brakeDecel: 9, // m/s^2 used for the stop-before-the-zone speed cap
      horizonM: 500, // m ahead to look for a crossing
      warnLookS: 1.0, // s: the bot only reacts to a window that opens within warnS + this
      obstacleHalfPadM: 0.8,
      zoneHalfM: 8, // m: half the stretch of road a crossing's event occupies (a bot keeps out of it while it is occupied)
    },
  },

  missile: {
    speed: 85, // m/s at launch
    // The booster (weapons/boosterFlight.ts): lights delayS after the launch, then accel m/s^2 up to maxSpeed. A missile at a constant
    // 85 m/s gained only ~130 m on a car at top speed in its whole life, far less than its lock range.
    boost: { delayS: 0.3, accel: 40, maxSpeed: 150 },
    rangeM: 400, // m flown, then it is spent: reaches a car at top speed from the full lock range, not one that also burns a Boost
    turnRate: 3.2, // rad/s at launch speed; grows with the speed, so the turning circle stays the same
    lifetime: 4, // [spec] seconds before self-destruct (a backstop: rangeM ends the flight first)
    armTime: 0.15, // s before it can hit scenery / terrain (cars: from the first tick, never the owner)
    lockRange: 200, // v27 (was 150)
    lockConeDeg: 35, // [spec] half-angle in front of the owner
    hitRadius: 2.2, // proximity fuse
    explosionImpulse: 16500, // N*s on a direct hit: away (mostly sideways) + upward; v22 (was 13500 / 0.4; 9000 / 0.55 before weapons v7)
    spin: 2000, // N*m*s angular impulse about up on a direct hit: the nose swings INTO the blast side, tail out (x0.25..1 by hit angle)
    explosionRadius: 10,
    spawnAhead: 2.8,
    spawnUp: 0.5,
    flyHeight: 0.8, // cruise altitude above the ground
    // v27 dumb fire (weapons/dumbFire.ts): with no target the missile keeps its heading and holds flyHeight above the TERRAIN
    dumbFire: {
      gain: 0.5, // vertical direction per metre of height error
      maxDescent: 0.25, // most it dives (vertical per horizontal): a bridge edge is not a drop into the valley
      maxClimb: 0.6,
      maxPitchY: 0.35, // launch dir.y from the owner's pitch is clamped to this
    },
    leadFactor: 1, // aim-ahead multiplier on the target's velocity * time-to-impact
    splashFactor: 0.65, // impulse of the falloff splash on non-struck cars, relative to explosionImpulse
    // v22: HP of the falloff splash on non-struck cars, relative to the direct hit's hp (x the same 1 - d / radius falloff)
    splashHp: 0.4,
    upFraction: 0.48, // share of the direct-hit impulse directed upward (rest is horizontal, away)
    // v22: angular impulse (N*m*s) that rolls the struck car away from the blast about its own forward axis on a side hit
    // and pitches it about its right axis on an end hit (Car.onHit, blastRollShare). Scales with the body's inertia.
    roll: 3000, // measured (scripts/probes/knockRoll.ts): a Striker flips (up.y < 0.3) on ~42% of the angles around it, the side ones
  },

  // Item meta for the weapons framework (src/weapons/loadout.ts, src/pickups/ItemTypes.ts). One entry per ItemId.
  // `slot`: the mount the item takes (roof/front/rear); `button`: which fire button drives it ("none" = passive);
  // `charges`: given per pickup; `maxCharges`: cap when the same item is picked up again. Shield items (later phases)
  // add `shield: { hp, sectorDeg, ttl }`.
  weapons: {
    items: {
      missile: { slot: "roof", button: "primary", charges: 1, maxCharges: 1 }, // HUD name SEEKER
      darts: { slot: "roof", button: "primary", charges: 3, maxCharges: 3 },
      tailgunner: { slot: "roof", button: "primary", charges: 1, maxCharges: 1 },
      hornet: { slot: "roof", button: "primary", charges: 1, maxCharges: 1 },
      flares: { slot: "rear", button: "secondary", charges: 2, maxCharges: 2 },
      gatling: { slot: "roof", button: "primary", charges: 80, maxCharges: 120 }, // charges = rounds
      // Bumper shields (passive, no button): `hp` shield hit points over a `sectorDeg` wide sector centred on the mount
      // (front 0, rear 180), gone at 0 hp or after `ttl` seconds. The same pickup again refreshes hp and ttl to full.
      ramplate: {
        slot: "front",
        button: "none",
        charges: 1,
        maxCharges: 1,
        shield: { hp: 60, sectorDeg: 120, ttl: 25 },
      }, // HUD name RAM PLATE
      rearguard: {
        slot: "rear",
        button: "none",
        charges: 1,
        maxCharges: 1,
        shield: { hp: 60, sectorDeg: 120, ttl: 25 },
      }, // HUD name REAR GUARD
      // Rear deployables (Secondary fire, one use each; they share the rear mount with Flares and the Rear guard)
      oil: { slot: "rear", button: "secondary", charges: 1, maxCharges: 1 }, // HUD name OIL
      spikes: { slot: "rear", button: "secondary", charges: 1, maxCharges: 1 }, // HUD name SPIKES
      barrier: { slot: "rear", button: "secondary", charges: 1, maxCharges: 1 }, // HUD name BARRIER
      mine: { slot: "rear", button: "secondary", charges: 1, maxCharges: 1 }, // HUD name MINE
      // Boost (hold Secondary to burn, release to save): charges = fuel in 0.1 s units (3 s a pickup, 4.5 s at most)
      boost: { slot: "rear", button: "secondary", charges: 30, maxCharges: 45 }, // HUD name BOOST
      // Smoke (v23; tap Secondary = a burst cloud, hold = a trail): charges = fuel in 0.1 s units like the Boost: a pickup is
      // 2 bursts (burstFuel each) or 3 s of trail, at most 4.5 s (weapons/smokeItem.ts)
      smoke: { slot: "rear", button: "secondary", charges: 30, maxCharges: 45 }, // HUD name SMOKE
      // Chain shot (v23; roof, Primary): two weights on a chain, fired along the nose (backward with Look back), 2 shots (weapons/ChainShot.ts)
      chainshot: { slot: "roof", button: "primary", charges: 2, maxCharges: 2 }, // HUD name CHAIN SHOT
      // Grapple (v23; front mount, Front fire: F / pad LB / touch FRONT): a bolt that harpoons the car in the front cone, else
      // hooks a tree / rock / building (anchor), else misses. 2 charges (weapons/grappleItem.ts)
      grapple: { slot: "front", button: "front", charges: 2, maxCharges: 2 }, // HUD name GRAPPLE
      // Skyhammer (v26; roof, Primary): the leader-stopper, a one-shot missile that climbs, flies over the field and dives on the best-placed other racer (weapons/Skyhammer.ts)
      skyhammer: { slot: "roof", button: "primary", charges: 1, maxCharges: 1 }, // HUD name SKYHAMMER
    },
    // The rear lock cone (a missile fired with Look back held, and the Tail-gunner): nearest car behind the owner.
    rearLock: { range: 220, coneDeg: 50 }, // v27 (was 120 / 40)
    // Item roll weight by race position: [weight for the leader, weight for the last car], linear in between
    // (src/weapons/rollWeights.ts). Leaders get more defence (Tail-gunner, Flares), the back of the pack more Seeker/Hornet.
    roll: {
      // Offensive: missile, darts, hornet, gatling, ramplate. Defensive: tailgunner, flares, rearguard, oil, spikes, barrier,
      // mine. By design (a unit check holds the bands, docs/WEAPONS.md has the table): the leader rolls ~55% defensive, the
      // last car ~59% offensive, mid-pack a mix (v7: every row pulled halfway toward its mean).
      // Weights are for an empty mount; see repeatPenalty and replaceWeight below.
      missile: [1.075, 1.3], // v26: the back of the pack gives a little Seeker / Hornet / Gatling share to the Skyhammer (bands)
      darts: [1, 1],
      tailgunner: [0.75, 0.45],
      hornet: [0.825, 1.2],
      flares: [1.075, 0.825],
      gatling: [1, 1.1], // v26: was [1, 1.2]
      ramplate: [0.725, 0.975], // the back of the pack: it wants to push through
      rearguard: [1.2, 0.8], // the leader: it has the chasers behind it
      // Deployables favour the leaders (they have the chasers behind them)
      oil: [0.875, 0.625],
      spikes: [0.7, 0.5],
      barrier: [0.487, 0.463],
      mine: [0.475, 0.425],
      // Utility (neither attack nor defence): the catch-up item, a little more often for the back of the pack
      boost: [0.6, 1.0],
      // Smoke (defensive, v23): for the leader, who has the chasers behind it (its weight is part of the defensive share)
      // Chain shot (offensive, v23): a pack weapon, so a little more for the back of the pack
      chainshot: [0.55, 0.7],
      smoke: [0.85, 0.3], // v23: with chainshot + grapple in the roster this keeps the bands (unit check)
      // Grapple (offensive, v23): a catch-up tool, more often for the back of the pack (it tows a car forward toward a rival)
      grapple: [0.4, 0.65],
      // Skyhammer (offensive, v26): as common as an average item (the other 16 average ~0.78) and the same at every position,
      // except that the leader never rolls it (rollWeight: LEADER_NEVER_ROLLS; also 0 below 2 racers)
      skyhammer: [0.8, 0.8],
    },
    // Boost item (weapons/boostItem.ts): while Secondary is held it keeps the car boosting at the pad's force and cap and
    // burns fuel; `holdTail` is the boost seconds left after the release (so a tap does not stutter).
    boost: { holdTail: 0.15 },
    // Smoke (v23, weapons/concealment.ts + weapons/smokeItem.ts). A cloud is a sphere that grows from startFrac to its full
    // radius over growS, holds its density 1 until thinFrom of its life, then thins to 0. A tap drops a burst behind the car
    // (burstFuel of the fuel); holding Secondary for holdDelayS more starts a trail of small puffs (the fuel burns at
    // trailFuelPerS, a puff every puffEveryS). The query numbers are shared by the weapons, the bots and the veil.
    smoke: {
      capacity: 64, // volumes in the pool (the oldest is recycled when it is full)
      burstRadiusM: 12, // a burst spans the whole road width
      burstTtlS: 6,
      burstFuel: 15, // 0.1 s units: 2 bursts per pickup
      puffRadiusM: 5,
      puffTtlS: 4,
      puffEveryS: 0.25,
      holdDelayS: 0.2, // s the button must stay down before the trail starts (a tap stays a burst)
      trailFuelPerS: 10, // 0.1 s units per second of trail (3 s per pickup)
      dropBackM: 4, // m behind the rear mount at which a burst / puff starts
      dropUpM: 1, // m above the ground
      driftDamping: 1.2, // 1/s: the drift velocity (the car's, scaled by carVelShare) decays at this rate
      carVelShare: 0.25, // share of the dropping car's velocity the cloud starts with
      startFrac: 0.45, // radius at the drop, of the full radius
      growS: 0.8, // s to the full radius
      thinFrom: 0.55, // share of the life at which the density starts to thin
      opticalLenM: 3.5, // m of full-density smoke that block 63% of the view (1 - 1/e)
      hiddenDensity: 0.35, // a point in at least this density is hidden (car in the cloud: no lock, no minimap dot)
      lockOcclusion: 0.65, // a way through at least this much smoke cannot be locked
      loseLockS: 0.2, // s a homing missile's target must stay hidden before the lock is lost
      // the screen veil (browser only, effects/SmokeVeil.ts): grey, by the camera's own density and the density ahead
      veilReachM: 18, // m the camera looks ahead / behind for smoke along its view
      veilMax: 0.95, // the most the veil covers (the picture never goes fully blank)
      veilRiseS: 0.12, // s time constants of the veil going up / down
      veilFallS: 0.5,
      veilColor: [0.62, 0.64, 0.67], // linear-ish grey
      ownForwardGraceS: 1.5, // s after a drop that the view car's own cloud does not veil the forward view (the chase camera flies through it); Look back ignores this
    },
    // Repeat avoidance: weight multipliers for the item a car rolled last and the one before it (Car.recentRolls).
    repeatPenalty: [0.25, 0.6],
    // Empty mounts come first: while any mount is empty a box rolls only items for the empty mounts. With every mount
    // filled it rolls over the whole roster: an item for a mount that holds a different item is weighted by this on top
    // of its position weight, and replaces what is mounted (weapons/loadout.ts pickupFactor / replaceItem).
    replaceWeight: 0.5,
    // A shield already mounted takes a box again (refreshed to full hp and life) while its hp is below full or its life
    // is down to this fraction (a fresh, undamaged one counts as a full mount and the car drives through the box).
    shieldRefreshTtlFrac: 0.5,
    // Ramming with the front plate (Car.postPhysics -> CarHealth.impact): a car-to-car crash whose strongest contact is
    // inside the plate's sector moves `damageShare` of the crash HP onto the other car and shoves it with `impulse` N*s
    // along the line between them (the plate then absorbs what is left of the rammer's share). Walls and scenery: no ram.
    ram: {
      damageShare: 0.7,
      // x the moved share: crash damage per m/s was cut (damage.impactScale 4 -> 2.2, threshold 5 -> 7), the ram is a weapon
      // and keeps about its old punch (at a 14 m/s crash: 0.7 x 15.4 x 2.3 = 25 HP, was 25). Ram damage skips the crash limits.
      damageMul: 3.0, // v22 (was 2.3)
      impulse: 6000, // v22 (was 3500)
      upFraction: 0.1, // share of the shove directed upward
    },
    // Dart rockets: unguided, along the nose (backward with Look back), small blast, proximity fuse.
    darts: {
      speed: 140, // m/s
      lifetime: 2, // s
      armTime: 0.04, // s before it can hit scenery / terrain
      fuseRadius: 1.4, // m: a car centre this close to the flight path is hit
      hp: 22, // damage of a hit (v22: was 15)
      partGain: 1.1, // part damage gain (the Seeker's is damage.parts.missileGain)
      impulse: 5500, // N*s on a direct hit (a third of the Seeker's), mostly horizontal
      upFraction: 0.2,
      spin: 450,
      roll: 500, // v22: a wobble (never flips)
      splashRadius: 3,
      splashFactor: 0.3,
      spawnAhead: 2.6,
      spawnUp: 0.45,
      flyHeight: 0.8, // m above the ground it holds (terrain following, no steering)
      cooldown: 0.25, // s between two shots
      fxScale: 0.35, // explosion and trail size relative to the Seeker
    },
    // Chain shot (v23, weapons/chainshot.ts + weapons/ChainWeights.ts): two iron weights on a chain spin flat across the flight path
    // (`spanM` between them) and fly unguided along the nose. The span is swept against every car's box each tick: one car in it
    // is WRAPPED (steering locked near centre, lateral grip down, rear wheels damaged, a drifting car spins out); two cars in it
    // are both lightly wrapped and TETHERED together (race/Tethers.ts kind "chain"). Scenery or the end of the range drops the
    // chain on the road, where it wraps the first car that drives over it. Wrap state is CarHealth.wrap* (in CarState.hp).
    chainshot: {
      speed: 85, // m/s
      rangeM: 150, // m of flight before it drops
      spanM: 5.0, // m between the two weights (v27, was 3.5)
      heightWindowM: 1.3, // v27 (was 1.15) m: a car whose centre is this far above / below the chain's height is missed (bridges)
      gravity: 1.6, // m/s^2: a little drop over the flight
      clearanceM: 0.45, // m above the ground the chain keeps skimming at (a hill does not eat it)
      spawnAhead: 2.8,
      spawnUp: 0.55,
      armTime: 0.03, // s before it can hit scenery / terrain
      spinRate: 22, // rad/s of the visual spin (flat, about the vertical)
      cooldown: 0.6, // s between the two shots
      hp: 10, // direct wrap
      // Wrap of a car caught alone: steer is clamped to +-steerMax (input scale -1..1) and the lateral grip multiplied by gripMul
      // for durationS; partHp is spread over the two rear wheels (CarHealth.wrapParts); a car that was powersliding spins out
      // (spin: N*m*s about the vertical, in the drift's direction).
      wrap: { durationS: 1.5, steerMax: 0.15, gripMul: 0.6, partHp: 30, partGain: 1, spin: 8000 },
      // Two cars inside the span: both are wrapped lightly and tied together.
      pair: {
        hp: 4,
        wrap: { durationS: 0.8, steerMax: 0.5, gripMul: 0.8, partHp: 10, partGain: 1, spin: 0 },
        restMinM: 4, // the tether's rest length is the cars' distance clamped to this range
        restMaxM: 6,
        ttlS: 3,
        stiffnessNpm: 14000,
        dampingNs: 1800,
        maxForceN: 16000,
        slipN: 11000, // slipping clutch (69% of the cap): the rope pays out above this pull, up to restMaxM
        breakN: 40000,
        breakSlipDeg: 35,
        attachSideM: 0.9, // m: the hook sits on the flank facing the other car
        attachHeightM: 0.35,
      },
      // The chain lying on the road (scenery hit or the end of the range): wraps the first car over it, lightly, then it is gone.
      lying: {
        ttlS: 4,
        radiusM: 2.4, // v27 (was 1.9) m: a car centre this close (flat) wraps
        heightWindowM: 1.3,
        hp: 2,
        wrap: { durationS: 0.6, steerMax: 0.4, gripMul: 0.75, partHp: 6, partGain: 1, spin: 0 },
        ownerGraceS: 1, // s: the shooter's own car drives over it freely at first
        cap: 8, // lying chains in the world at once (the oldest is removed first)
      },
    },
    // Tail-gunner: the Seeker's flight, always launched backward at the rear lock.
    tailgunner: {
      speed: 85,
      boost: { delayS: 0.3, accel: 40, maxSpeed: 150 }, // as the Seeker
      rangeM: 400,
      turnRate: 3.2,
      lifetime: 4,
      armTime: 0.15,
      hitRadius: 2.2,
      hp: 38, // v22 (was 30)
      partGain: 1.4,
      impulse: 13500, // v22 (was 11000 / 0.38)
      upFraction: 0.45,
      spin: 1300,
      roll: 2800, // a rear-ish hit is an end hit (pitch): a Striker lifts and sometimes flips, a Wasp often
      explosionRadius: 8,
      splashFactor: 0.5,
      splashHp: 0.4,
      fxScale: 0.85,
    },
    // Skyhammer (v26, docs/PLAN-v26-skyhammer.md; weapons/Skyhammer.ts, SkyMissile.ts, skyFlight.ts, cover.ts). Damage, the
    // impulse size, the blast radius, splashFactor and splashHp are the Seeker's (read from TUNING.damage.missileDamage /
    // parts.missileGain and TUNING.missile.*, never copied); only the push direction, the tumble and the flight live here.
    skyhammer: {
      climbS: 0.7, // s: straight up from the roof mount ...
      apexM: 70, // ... to this height above the launch point
      cruiseSpeed: 140, // m/s of the arc toward the target (raised to distance / maxCruiseS when the target is far)
      minCruiseS: 2, // s: the cruise never takes less (the warned car always has time)
      maxCruiseS: 4, // s: ... or more
      diveHeightM: 60, // m above the target where the dive starts
      diveSpeed: 70, // m/s straight down
      diveTrackMps: 60, // m/s: the most the aim point's x/z may move in the dive (above any car's speed)
      arcM: 30, // m: extra height of the cruise arc at mid-flight
      leadS: 0.5, // s of the target's velocity added to the aim point during the cruise (the dive tracks it directly)
      upFraction: 0.75, // v26: share of the direct-hit impulse that points up (the Seeker's is 0.48; 0.85 wrecked a Wasp driving 120 km/h, see PLAN-v26)
      impulseK: 1.3, // x the Seeker's impulse: the throw of the target and the shove of everyone around it
      blastRadius: 18, // m (the Seeker's: 10): splash, shove, reticle
      splashFactor: 0.75, // share of the impulse a neighbour gets at the centre, falling to 0 at the radius
      splashHp: 0.6, // share of the direct hit's HP a neighbour loses at the centre, same falloff
      roll: 4400, // the mine's roll value (a blast under the car pitches it nose up, see blastRollShare)
      spin: 0,
      fxScale: 2.6, // the biggest blast in the game (Particles.explosion: a fireball column; was 1.6)
      coverRayM: 40, // m: the cover test ray starts this high above the point
      coverMinM: 2.2, // m above the car's origin where the cover ray ends (just above the roof)
      hitRadius: 2.5, // m: the dive reaches the car (centre) this close horizontally and above
      teleportM: 15, // m: a target that moves further than this in one tick was reset / respawned: the lock is lost
      maxLifeExtraS: 3, // s past the planned flight time the missile explodes where it is (a safety net)
      launchUp: 1.0, // m above the car origin the missile starts (roof mount)
      rollCooldownS: 20, // s after any launch during which no item box gives a Skyhammer to anyone (mounted ones stay usable)
      losRayUp: 0.5, // m the blast point is raised for the line-of-sight test (BlastSpec.los)
      // presentation (WP2; never read by the sim): the ground reticle shows while the missile is under reticleAboveM above its aim
      // point (the dive's 60 m + ~0.5 s of the cruise) and within reticleHorizM of it; the launch whoosh reaches the whole field
      reticleAboveM: 95,
      reticleHorizM: 70,
      launchHeardM: 700, // m: the launch cue fades from full level to `launchFarGain` over this distance, never lower
      launchFarGain: 0.45,
    },
    // Hornet swarm: `count` micro-missiles released one every `intervalS` in a fan, weak homing over up to `maxTargets` cars.
    hornet: {
      count: 6,
      intervalS: 0.1, // 6 rockets over 0.5 s
      fanDeg: 24, // total width of the launch fan
      lockRange: 140, // v27 (was 100)
      lockConeDeg: 30,
      maxTargets: 3,
      speed: 75,
      boost: { delayS: 0.25, accel: 40, maxSpeed: 130 },
      rangeM: 300,
      turnRate: 1.4,
      lifetime: 3.5,
      armTime: 0.12,
      hitRadius: 1.7,
      hp: 10, // v22 (was 7)
      partGain: 0.9,
      impulse: 1100, // a shove, little knock-up
      upFraction: 0.1,
      explosionRadius: 3,
      splashFactor: 0.3,
      spawnAhead: 2.4,
      fxScale: 0.3,
    },
    // Gatling cannon (src/weapons/gatling.ts): hold Primary; spin-up, then `roundsPerS` hitscan rounds with spread. An
    // auto-aim turret picks the nearest car in a cone ahead (behind with Look back) with line of sight and slews to it.
    // Heat rises per round and falls when not firing; at 1 the gun locks until it has cooled to `unlockHeat`.
    gatling: {
      spinUpS: 0.3, // s from the press to the first round
      spinDownS: 0.5, // s for the barrels to stop once the button is released (presentation and the next spin-up)
      roundsPerS: 20, // one round every 3 ticks at 60 Hz
      range: 90, // m: target pick and the ray length
      coneDeg: 25, // half-angle of the auto-aim cone around the nose (or tail)
      slewRate: 5, // rad/s: how fast the turret turns toward its aim
      spreadDeg: 0.4, // half-angle of the random cone of one round
      hp: 1.4, // damage of a hit (before shields and armour; v22: was 0.9)
      partGain: 1.2, // part damage gain (crashes: 1.6)
      impulse: 45, // N*s on the struck car, along the ray (a nudge, no knock-up)
      heatPerRound: 1 / 60, // 60 rounds (3 s of fire) from cold to the limit
      coolPerS: 0.4, // heat lost per second while not firing
      unlockHeat: 0.4, // an overheated gun fires again once it has cooled to this
      muzzleAhead: 0.9, // m: the muzzle is this far ahead of the turret axis along its aim
      tracerEvery: 2, // every 2nd round draws a tracer
      tracerSpeed: 260, // m/s (presentation)
      muzzleLifeS: 0.05, // s a muzzle flash stays lit after a round
    },
    // Ground hazards (src/race/GroundHazards.ts): oil slick, spike strip, proximity mine. Pure data tested against each car's
    // wheel contact points every tick; the barrier is a physics body (weapons/Barrier.ts).
    hazards: {
      cap: 24, // live hazards (oil, spikes, mines, barriers); the oldest is removed beyond this
      ownerGraceS: 1.5, // s after the drop during which the owner is immune to its own hazard
      sweepMaxM: 3, // m: a wheel (or car) that moved further than this in one tick teleported: no swept test across the jump
      heightWindowM: 1.6, // m: a wheel contact this far above or below a hazard is on another level (bridge) and not affected
    },
    // Oil slick: a disc that spreads in over spreadS; a wheel inside gets gripMul on its lateral grip and mu (one tick at a time).
    oil: {
      radius: 3.5, // m (7 m across)
      spreadS: 0.3, // s from the drop to the full radius
      ttl: 18, // s
      // x lateral grip, mu and bite of a wheel inside, split by axle (wheels 0, 1 = front; 2, 3 = rear): the rear lets go first
      // (was 0.1 on all four, which mostly slid the car straight on). See OilyTyres in race/GroundHazards.ts.
      gripMulFront: 0.35,
      gripMulRear: 0.06,
      // Amplified steering yaw (RaycastVehicle): while the wheels are oily the car gets a yaw acceleration of
      // steer x spinGain x speedFactor x oilyLevel (rad/s^2, in the direction the driver steers; reversed when reversing),
      // oilyLevel = the mean of the four wheels' OilyTyres levels. After the slick (no wheel inside) only spinResidual of it.
      spinGain: 14,
      spinResidual: 0.5,
      spinFullSpeed: 20, // m/s: speedFactor = |forward speed| / this, capped at 1
      driftCapOff: 0.5, // oilyLevel above this: the powerslide model is off (no rate / angle caps, no new drift)
      residualS: 1.2, // s: "oily tyres": a wheel that touched oil keeps a reduced multiplier that recovers to 1 over this long after it leaves
      dropBackM: 3.5, // m behind the rear mount that the centre lands
      fadeS: 3, // s over which the decal fades out at the end (presentation)
    },
    // Spike strip: a rectangle across the car's heading; each wheel rolling over it for the first time takes wheelDamage.
    spikes: {
      length: 5, // m across the road
      width: 0.6, // m along it
      ttl: 15, // s
      maxCars: 3, // the strip is used up once this many different cars have crossed it
      retireDelayS: 1, // s after the last car's first contact that the strip stays (the rest of that car's wheels cross)
      wheelDamage: 45, // part damage (0..100) added to the wheel that rolled over it
      hpPerWheel: 6, // HP cost of one puncture (before armour; v22: was 3)
      dropBackM: 2.2,
    },
    // Barrier: a procedural crash-barrier block, a dynamic Havok body (CollisionGroup.PROP).
    barrier: {
      length: 2.5, // m across the car's heading
      height: 0.9,
      depth: 0.8, // m along the heading
      mass: 1200, // kg: a concrete-filled block, about a car's weight, so it stops a car rather than being swatted aside
      ttl: 20, // s
      cap: 8, // live barriers (the oldest is removed beyond this)
      dropBackM: 2.4, // m behind the rear mount
      dropLiftM: 0.08, // m above the ground it is dropped from
      friction: 3,
      restitution: 0.05,
      linearDamping: 3,
      angularDamping: 4,
      minBelowGroundM: 2.5, // despawn this far below the ground under it
      maxOffRoadM: 45, // despawn this far from the road (outside the boundary)
    },
    // Proximity mine: arms after armS, then triggers when a car's centre is within triggerRadius; explodes like a small Seeker.
    mine: {
      armS: 1,
      triggerRadius: 2.5, // m (car centre, ground plane)
      heightM: 3, // m: a car further above or below is on another level
      ttl: 30, // s
      dropBackM: 1.6,
      hp: 40, // damage of the direct hit (v22: was 25)
      partGain: 1.3,
      impulse: 14000, // N*s on the triggering car (v22: was 10000 / 0.45; the Seeker's is 16500)
      upFraction: 0.6, // mines throw up: the flip weapon
      spin: 1500,
      roll: 4400, // v22: biased to pitch (Car.onHit: the mine hits from below, see blastRollShare)
      blastRadius: 6, // m of the splash on the other cars
      splashFactor: 0.45,
      splashHp: 0.5,
      fxScale: 0.85, // v22 (was 0.7)
      blinkSlowS: 0.9, // s per blink while arming ... (presentation)
      blinkFastS: 0.25, // ... and once armed
    },
    // Flares: break the lock of every homing projectile aimed at the owner; the projectile veers off by deflectDeg.
    flares: {
      deflectDeg: 22,
      cooldown: 0.5, // s between two bursts
    },
    // Tethers (v23, src/weapons/tether.ts + race/Tethers.ts): shared defaults of every cable (Grapple harpoon / anchor,
    // Chain shot pair). Items override single numbers per tether. Forces only, tension only, no Havok constraints.
    tether: {
      cap: 16, // live + snapping tethers in the pool (nothing is built in a race)
      stiffnessNpm: 16000, // N/m of stretch past the rest length: the cap is reached at 1.5 m of stretch
      dampingNs: 1500, // N*s/m on the stretching speed only (a slack or shrinking cable never pushes)
      maxForceN: 24000, // cap of the pull on each end (~2 g on a Striker): a swing round an anchor at 70 km/h needs m v^2 / r
      breakN: 48000, // the uncapped spring force that snaps the cable: 3 m of stretch (a target that outruns the pull, a car stopped by a wall)
      breakSlipDeg: 35, // an end's slip angle (heading vs velocity) over this cuts the line: a drift is the counterplay
      slipMinSpeed: 8, // m/s: below it no slip break (a car pulling away from rest is not drifting)
      slipHoldS: 0.1, // s the slip must hold, so one noisy tick does not cut the line
      slipGraceS: 0.35, // s after the hook before the slip rule runs (the tow starts side-on)
      losEveryTicks: 6, // line-of-sight ray of an anchored cable every N ticks (staggered per tether)
      losEndGapM: 0.35, // the ray stops this far short of the anchor (it sits on the obstacle's surface)
      ttlS: 5, // default lifetime
      snapHoldS: 0.4, // s a broken tether stays in the list for the whip effect, then the slot is free
      attachHeightM: 0.45, // car end hook height above the root origin
      attachFrontM: 1.9, // car end hook distance ahead of the root (the front bumper: a side pull yaws the car)
      anchorRangeM: 30, // findAnchor: furthest obstacle surface
      anchorMinRangeM: 3, // nearest (a post beside the door is no swing)
      anchorConeDeg: 100, // half angle off the nose: sides and corner inside, never behind
      anchorAngleWeightM: 12, // score = distance + weight * (angle / cone): prefers what is ahead over a slightly nearer post
      anchorHeightM: 1.4, // anchor point height above the obstacle's base (capped by the obstacle's height * 0.6)
      anchorMinHeightM: 0.4,
      segments: 12, // cable segments drawn per tether
      sagMaxM: 2.5, // deepest sag of a slack cable
      cableRadiusM: 0.035,
      hookSizeM: 0.22,
      whipS: 0.35, // snap whip duration
    },
    // Grapple (v23, front mount, Front fire; weapons/grappleItem.ts + GrappleBolt.ts + grappleMath.ts). One item, the mode follows
    // what is in front: a car in the cone = harpoon, else a solid obstacle in reach = anchor, else the bolt misses.
    grapple: {
      cooldownS: 0.35, // s after a press before the next one
      probeEveryTicks: 5, // the HUD mode query (and the bots') runs this often
      boltSpawnAheadM: 2.2,
      boltSpawnUpM: 0.55,
      boltArmS: 0.04, // s before the bolt can hit scenery / terrain
      harpoon: {
        rangeM: 60,
        coneDeg: 25, // half angle
        boltSpeed: 90, // m/s
        boltRadiusM: 1.7, // a car centre this close to the bolt's path is hit
        steerRate: 0.9, // rad/s the bolt turns toward its target (it can still miss a dodging car; Flares clear the lock)
        leadFactor: 1, // aim-ahead on the target's velocity
        reelMps: 14, // m/s the rest length shrinks while the button is held
        holdM: 6, // m: the reel stops at this bumper gap (a slingshot in the target's draft) instead of pulling the owner into it
        maxForceN: 9000, // the pull on each end (a Striker: ~0.7 g)
        slipN: 7000, // slipping clutch: the rope pays out above this pull (78% of the cap), so a faster target tows instead of snapping the line
        ttlS: 5,
        breakSlipDeg: 35,
        tapReelS: 1.2, // s the line reels at least after the hook lands when the button was already up (a tap)
        boltHp: 3, // the bolt's own hit (it chews a covering shield: a Rear guard / Ram plate blocks the hook)
        boltPartGain: 0.4,
        closeM: 11, // m (car centres): the line ends with the owner reeled in this close = a ram contact (reaches the hold gap)
        ramHp: 7,
        ramPartGain: 1.0,
      },
      anchor: {
        rangeM: 30,
        minRangeM: 4,
        coneDeg: 100,
        boltSpeed: 170, // m/s (a 30 m throw lands in ~0.18 s)
        ropeMinM: 12,
        ropeMaxM: 30,
        ttlS: 3,
        breakSlipDeg: 75, // a swing is a slide: the default 35 would cut it (docs/PLAN-v23-tether-shadow.md measured)
        sideBiasM: 14, // search score added to a post on the outside of the way the car is steering
        steerSideMin: 0.15, // |steer| above this names the inside
      },
      miss: { rangeM: 60, boltSpeed: 90 },
      // a car that drives through a live anchor cable (owner's hook to the anchor)
      clothesline: { hp: 8, partGain: 1.0, radiusM: 1.4, lowM: 0.3, highM: 1.7 },
    },
  },

  dummies: {
    // [spec] three parked cars: lateral offset from the centreline (+ = right of driving
    // direction) and the Z where they sit. First is on the main straight, others on the back one.
    lateralOffset: 4.5,
    mainStraightZ: [130],
    backStraightZ: [-60, -120],
  },

  // [spec] positions. Boost pad on the back straight, item box on the main straight, both centred.
  layout: {
    boostPadZ: 50, // at x = -turnRadius, heading PI
    pickupZ: 60, // at x = +turnRadius
  },

  // AI bots (src/ai). Data only; steps 3-5 of the AI plan tune the difficulty rows against the `ai:` checks.
  ai: {
    // Skidpad lateral acceleration per class (m/s^2), from the measurement table in `carClasses` below. A `cars:`
    // check will verify these against a fresh measurement (step 2).
    classGrip: {
      striker: 22.7,
      bulwark: 21.8,
      wasp: 22.9,
      lance: 19.9,
      hauler: 22.3,
      torque: 20.1,
      interceptor: 21.2,
      courier: 21.5,
    }, // v37 classes measured the same way (`cars:` skidpad, v37 WP1)
    // Measured 0-100 km/h time per class (s), from the `carClasses` table below; the garage shows these, not a formula.
    classZeroTo100S: {
      striker: 2.62,
      bulwark: 3.03,
      wasp: 2.24,
      lance: 2.79,
      hauler: 3.04,
      torque: 2.16,
      interceptor: 2.89,
      courier: 3.06,
    },
    // Route choice at a fork (src/ai/routes.ts, v31 WP4b): the bot weighs the estimated time of each route.
    route: {
      decideM: 220, // m before a fork at which a bot picks its route
      prefJitterS: 4, // s: the seeded per-bot preference, added to a route's estimated time (+- this)
      hurtS: 4, // s a route with a repair kit is worth to a bot below half health
      lateM: 30, // m before the fork: a crane's closed lane still moves the bot to the other route up to here (v32: the other route's speed profile brakes for the entry; later it cannot line up, and backs out instead). Before v32 the route was kept from 90 m
      rerouteKmh: 5, // km/h: stopped in a lane a crane has shut, the other lane open: back out to the fork (v32)
      rerouteAheadS: 15, // s: the other lane must stay open this long (the reverse to the fork and the drive in again)
      rerouteBackM: 10, // m past the fork the reverse goes to (the roads overlap there, the bot can take either)
      entryAheadM: 70, // m past the fork where a crane's container may lie (a bot's arrival time there decides if the lane is open)
      arriveSpeedMs: 12, // m/s: the speed floor of the arrival-time estimate
      closePadS: 0.5, // s: a crane's container counts as in the lane this long before / after it is (lifting, dropping)
      arriveSlackS: 1.5, // s: a lane also counts as closed when it is within this much after the estimate (a slower arrival)
      mouthM: 40, // m past a fork / before a merge (x2): the roads overlap there (nearest road is a toss-up), so the route chosen stands
    },
    // Racing line (src/ai/RacingLine.ts): a minimum-curvature elastic band over the waypoints.
    line: {
      margin: 1.6, // m kept between the line and the road edge (Bulwark half width 1.0 plus room)
      levels: 6, // coarse-to-fine levels of the relaxation (each halves the point count)
      levelIterations: 1500, // Gauss-Seidel sweeps on each coarse level (fixed counts: deterministic)
      iterations: 1500, // sweeps on the full-resolution level
      relax: 1.9, // over-relaxation factor of each sweep (1 = plain Gauss-Seidel, must stay below 2)
      maxStep: 0.5, // m, trust region: the most one offset moves in one round
      outer: 40, // Gauss-Newton rounds on the exact curvature after the linear solve (stop early under `tolerance`)
      outerSweeps: 200, // Gauss-Seidel sweeps per round
      apexMinTurning: 60, // deg: corners with at least this much turning get an apex and turn-in pins
      pinRadius: 70, // m: only corners tighter than this are pinned (a gentle corner is faster on the smooth line)
      turnInMetres: 25, // m before and after a corner at which the line is pinned to the outside margin
      tolerance: 0.01, // m, largest offset change at which the rounds stop
      curvatureSpan: 3, // waypoints either side used to measure the line's curvature (5 m spacing noise)
      lengthWeight: 0.0001, // 1/m^2: cost of path length relative to curvature^2 (a small tie-break; higher cuts corners more)
      dummyClearance: 2.9, // m: the line stays this far (centre to centre) from a parked dummy car, on its roomier side
      dummyFlat: 6, // m: along the road either side of a dummy over which that clearance applies in full
      dummyOpen: 0.12, // m of lateral room regained per metre along the road beyond that (a smooth lane change)
      lateApex: 0, // m the apex pin is moved past the curvature peak (later apex, a better exit)
    },
    // Driving controller (src/ai/Controller.ts): pure pursuit steering plus a speed-profile tracking pedal loop.
    control: {
      // --- steering
      lookAheadSeconds: 0.4, // s: pure-pursuit look-ahead L = clamp(speed * this, lookAheadMin, lookAheadMax)
      lookAheadMin: 8, // m
      lookAheadMax: 40, // m
      curvatureFeedForward: 0.3, // 0..1: share of the line's own curvature at the car mixed into the pursuit curvature
      lateralGain: 0.0002, // 1/m^2: curvature added per metre of offset from the line (small: pursuit already corrects)
      lateralRateGain: 0.002, // 1/m per m/s: curvature added per m/s of drift across the line
      yawGain: 0.15, // 0..1: how much of the yaw-rate error (wanted - actual) is turned into extra steer angle
      yawMaxExtra: 0.25, // fraction of the current max steer angle the yaw-rate loop may add
      slipDeadband: 0.07, // rad: slip angle below which no counter-steer is applied
      counterSteerGain: 1.2, // steer angle (rad) per rad of slip beyond the deadband, toward the slide
      aimLockFrom: 0.5, // rad: a recovery aim this far off the nose starts to demand full-lock curvature ...
      aimLockSpan: 0.7, // ... reaching it this much further round
      // --- speed
      previewSeconds: 0.1, // s: the target speed is the profile this far ahead (about the brake reaction)
      brakeScanMargin: 25, // m scanned beyond the car's braking distance for a slower point
      brakeStart: 0.8, // fraction of full braking demand below which the brake stays off (demand 1 = full brake)
      speedP: 0.45, // pedal per m/s of speed error (throttle when below target, brake when above)
      speedI: 0.12, // pedal per m of speed-error integral (per s)
      integralMax: 0.35, // anti-windup clamp of the integral term (pedal units)
      brakeDeadband: 0.1, // pedal: negative loop output below this does not brake (lift instead)
      brakeGain: 1.5, // brake per unit of pedal beyond the deadband
      trailBraking: 0.55, // k_trail: brake = demand * (1 - this * |steer|), the pressure tapers into the apex
      exitThrottle: 0.5, // throttle cap = 1 - this * |steer| above exitFree: power comes in as steer unwinds
      exitFree: 0.12, // |steer| below which the throttle is not limited
      exitMinThrottle: 0.35, // the throttle cap never goes below this
      fearOnset: 0.65, // fraction of top speed above which the skill's high-speed fear starts to cut the cornering budget
      fearCurve: 1, // exponent of the fear ramp (below 1: fear reaches fast-but-gentle corners sooner)
      // --- adaptive grip (a bounded scale on the cornering limit the speed profile uses)
      gripMin: 0.85,
      gripMinDamaged: 0.6, // the lower bound with damaged wheels (blended in by the wheel grip loss over gripDamageSpan)
      gripDamageSpan: 0.15, // wheel grip loss at which the lower bound is gripMinDamaged
      driftQuietTicks: 20, // ticks after a slide that the slip counter-steer and the adaptive grip drop stay off
      gripMax: 1, // never above the table value, so the difficulty levels stay separated
      gripQuantum: 0.01, // s_grip is rounded to this (keeps the profile cache small)
      slipThreshold: 0.13, // rad: sliding beyond this lowers the grip scale
      wideThreshold: 1.6, // m: running this far outside the line in a corner lowers the grip scale
      cornerCurvature: 0.004, // 1/m: line curvature above which "running wide" is judged
      gripDropRate: 0.5, // per second per unit of excess slip ratio
      gripRecoverRate: 0.012, // per second when neither slipping nor running wide
      // --- damage
      damagedGripBlend: 1, // 0..1: how much of the mean wheel grip loss lowers the profile's cornering limit
    },
    // On the ploughed ice lane (docs/AI.md "Ice and tunnels"). The speed profile reads the class's own ice factors
    // (spec.ice), so these only shape the hands: gentler and a little more error prone than on asphalt.
    ice: {
      steerRateScale: 0.75, // x the skill's steering rate limit while on ice
      exitThrottleScale: 1.6, // x control.exitThrottle (the throttle cap while steering) on ice
      brakeJitterScale: 1.6, // x the braking point error (jitter, mistake sizes) of corners that start on or just after ice
      mistakeRateScale: 1.5, // x the mistake chance of such corners
    },
    // Rain (v31 WP5): puddle ranges. The speed profile caps the speed through a puddle at the class's aquaplane onset minus
    // `marginKmh` (the grip drops from there), plus the difficulty's margin; the hands are gentler on wet asphalt.
    rain: {
      marginKmh: 6, // km/h under spec.wet.aquaplaneKmh a bot aims for in a puddle
      fearMarginKmh: 18, // km/h more per unit of the bot's fear (the cautious bots slow more); the backward pass brakes before the puddle
      minKmh: 45, // km/h: the cap never goes below this
      steerRateScale: 0.85, // x the skill's steering rate limit in a puddle
    },
    // A puddle a course phase adds mid-race (the tide): the bots look along the line at the live surface (ai/floodCap.ts) and brake for it.
    flood: {
      horizonM: 220, // m looked ahead for a puddle the cached line does not have
      strideM: 6, // m between the points looked at
      brakeDecel: 6, // m/s^2: the comfortable braking the speed cap before the puddle assumes (a profile brakes harder; this is a human lifting early)
      cushionM: 8, // m: the cap is the puddle speed this far before it, so the bot is not still braking when the water starts
    },
    // Human model (src/ai/HumanModel.ts): shared parameters; the per-level numbers are in `difficulty`.
    human: {
      cornerMinTurningDeg: 45, // corners with at least this much turning get a per-corner plan (jitter, errors, mistakes)
      approachM: 150, // m before a corner's turn-in over which its braking point shift applies
      reactionShare: 0.35, // share of reaction x speed (m) added to the braking point (corners are anticipated)
      lateBrakeM: [6, 15], // m: extra late-braking distance of a late-brake mistake
      wideExitM: [1, 2], // m: outward offset pushed through the exit of a wide-exit mistake
      liftS: [0.2, 0.4], // s: throttle lifted mid-corner by a lift mistake
      liftBeforePeakM: 8, // m before the apex at which the lift starts
      lagLead: 0.8, // 0..1: share of the steering lag the bot anticipates (feed-forward on the steer rate)
      pedalDeadZone: 0.02, // pedal output below this is 0 (the car holds when both pedals are down)
      dummyCalmM: 70, // m before a parked dummy car from which line errors stop and the steering noise is cut
      calmNoise: 0.25, // share of the steering noise kept near a dummy
      offsetBlendS: 0.6, // s: time constant of the blend to the line offset target (no snap changes)
      entryEdgeMargin: 1.1, // m: line offset errors keep the car centre this far inside the road edge
      wallEdgeMargin: 1.6, // m: beside a parapet (bridge ranges) line errors and wide exits keep the car centre this far inside the road edge (the line's own margin)
      wallLeadM: 60, // m before a bridge from which that margin applies (about three offsetBlendS at 110 km/h)
      mistakeEdgeMargin: -0.4, // m: a wide mistake may go this far past the road edge (a wheel on the grass)
    },
    /** v40 WP3: the battle arena brain (ai/arena/): Roam / Hunt / Fetch / Flee / Recover on a coarse grid, no racing line. */
    arena: {
      cellM: 2, // m: the ArenaGraph grid (4 m cells closed the 5 m gaps between the Scrapyard barriers)
      clearM: 1.5, // m: a cell this close to a solid (wall, cover, ramp side) is blocked (car half width + margin)
      decideS: 0.5, // s between state decisions
      huntRangeM: 75, // m: a target further than this is not hunted
      huntNearM: 70, // m: an armed bot hunts a target this close before it fetches a box
      dartConeDeg: 6, // degrees: the cone Darts are fired in (arena only; the race value is `combat.dartConeDeg`)
      hurtWeight: 0.7, // how much a target's missing health shortens its hunt score: score = dist x (1 - hurtWeight x (1 - hp))
      holdMaxS: 2.5, // s a bot waits at the crane's drop zone before it picks another errand
      // blocker memory: what a bot backed away from, it plans round for a while (else it drives into the same corner again)
      recoverReverseS: 1.5, // s a jammed bot reverses (`reverseS` stays the back-off from the crane): 1 s ended too close to clear the corner
      blockAheadM: 1.5, // m ahead of the nose: the centre of the remembered blocker
      blockRadiusM: 2.5, // m: its radius
      blockS: 8, // s it is remembered
      blockCost: 8, // a path step through a remembered cell costs this many times as much
      noProgressM: 4, // m: a car that wants to move and stays this close to one spot ...
      noProgressS: 3, // s: ... this long is stuck too (to and fro never counts as standing)
      repeatM: 8, // m: a recovery this close to the last one is a repeat (a longer reverse; the third: another errand) ...
      repeatS: 12, // s: ... when it comes this soon after
      circleLeadS: 3, // s: a bot treats the safe zone (arena/zone.ts) as the radius it will have this far ahead
      circleMarginM: 6, // m: a bot keeps this far inside that radius, and goes back in when it is outside it
      huntKeep: 1.3, // x huntRangeM: a hunted target is kept until it is this far (hysteresis)
      fetchMaxM: 90, // m: a box / kit further than this (path) is not worth the trip
      kitHp: 0.45, // below this HP share the bot goes for a repair kit
      fleeHp: 0.3, // below this HP share with an enemy in range the bot flees
      fleeRangeM: 45, // m: an enemy this close counts for fleeing
      fleeKeep: 0.1, // HP share above the flee threshold before the bot stops fleeing
      lookM: 14, // m: how far along its path the bot aims
      reverseS: 1.0, // s a stuck bot reverses
      stuckS: 1.2, // s of standing still while wanting to move before a recovery
      stuckKmh: 4, // km/h: slower than this counts as standing
      avoidProbeM: 7, // m: the straight-ahead probe for a blocked cell
      hazardAvoidM: 14, // m: oil / mines / barriers ahead are steered round within this
      zonePadM: 3, // m: an event zone (the crane's drop) is kept this far, with `zoneLeadS` of warning
      zoneLeadS: 3,
      huntStopM: 6, // m: a hunting bot slows within this of its target (no ramming for its own sake, `push` aside)
      /** Per difficulty: the share of the car's top speed it cruises at, how greedy it is for boxes (0..1) and how far it aims ahead of a moving target (s). */
      difficulty: {
        easy: { cruise: 0.62, greed: 0.5, lead: 0.2, ram: 0 },
        medium: { cruise: 0.75, greed: 0.7, lead: 0.4, ram: 0 },
        hard: { cruise: 0.88, greed: 0.85, lead: 0.6, ram: 0.5 },
        expert: { cruise: 0.97, greed: 1, lead: 0.8, ram: 1 },
      },
    },
    // Launch at GO (ai/BotDriver, HumanModel, Tactics, Controller): every bot holds full throttle through the countdown and
    // is at full throttle on the first racing tick.
    launch: {
      launchS: 1.0, // s after GO: no throttle noise, no lift mistake, no exit-throttle cap
      viewS: 0.3, // s: the launch assumption in Tactics lasts the view delay plus this (then the delayed view shows the grid cars moving)
      accelMs2: 8, // m/s^2: a car already moving in the delayed view is taken as still accelerating at this much (grid launch is ~10)
      settleS: 4, // s after the launch window: the follow gap blends back to the normal one, and the bot never brakes to open it
      gapM: 2.0, // m: the follow and stop gap kept to a car ahead during the launch window (the grid rows are 3.5 m apart bumper to bumper)
      minGapM: 1.0, // m: during the launch assumption a car ahead only caps the bot closer than this (the grid cars launch too)
    },
    // Powerslides (src/ai/DriftPlan.ts, DriftControl.ts, driftParams.ts, driftTable.ts): hard and expert bots hold the
    // drift button through some corners. The candidate zones are corners of the centreline (generous: the tuner decides);
    // a zone is only used when the baked table (scripts/tune-drift.mjs) has an entry for (map, zone, class, skill tier).
    // The per-zone numbers (entry speed gain, press point, flick, steer, throttle, release rule, exit, re-press) live in
    // that table; the numbers below are the candidate rules and the law's shared constants.
    drift: {
      minTurnDeg: 25, // corners with at least this much turning (and mostly one way) are candidate zones
      netShare: 0.8, // |net turning| / total turning a zone needs (an S counts as no zone)
      maxRadiusM: 400, // the racing line's tightest radius in the corner must be below this
      minHalfWidthM: 4, // m: the road's narrowest half width in the corner
      maxGripKmh: 260, // candidate corners whose grip corner speed (at refGrip) is above this are no zones
      leadM: 60, // m before the corner start that the zone's entry window opens (the longest press lead)
      tailM: 12, // m past the corner end that the zone lasts
      wallLeadM: 60, // m before a bridge or tunnel that no zone may reach into
      rampMarginM: 40, // m around a ramp zone that no zone may reach into
      refGrip: 22, // m/s^2: the grip budget the zones' corner speeds are judged by (class independent)
      gainBand: 0.05, // the profile cache's budget-gain step
      minSpeedMargin: 12, // km/h above the spec's driftMinSpeedKmh the bot needs to start (and keep) a slide
      pressWhileBraking: false, // the button may go down while the pedal loop still brakes (the brake tap is the flick)
      flickBrake: 1,
      trafficM: 14, // m: another car (racer or dummy) this close, centre to centre, forbids a slide (and ends one)
      guardS: 0.73, // s: the edge guard brakes when the car would reach the outside road edge within this time at its speed toward it
      guardRamp: 0.6, // the guard's brake grows over this share of guardS
      guardBrake: 1,
      enterMinDeg: 30, // no press unless the velocity still has to turn this much
      enterDemand: 0.9, // press when speed^2 x the corner's peak curvature is at least this x the bot's grip budget
      latGain: 0.034, // rad of wanted turn per metre the car is inside the line (+) or outside (-)
      releaseMinBetaDeg: 8.5, // no release before the nose has swung this far
      spinGuardDeg: 70, // release at once beyond this slip angle
      // the tuner's validity limits (src/debug/driftTuner.ts)
      tune: {
        edgeMarginM: 0.9, // the car centre stays this far inside the road edge ...
        edgeSlackM: 0.6, // ... or no closer to it than the grip baseline got, plus this (the grip line itself skims the edge at some exits)
        minGainS: 0.08, // a zone is kept when its mean gain over the grip baseline on the robustness runs is at least this ...
        minWorstS: 0.04, // ... and its worst run is at least this
        leadInM: 330, // the tuned segment: the car starts this far before the corner start (profile speed) ...
        windowInM: 260, // ... the clock opens this far before it ...
        windowOutM: 150, // ... and stops this far after the corner end
        seeds: 3, // robustness: bot seeds ...
        speedScale: 0.03, // ... and start speeds +- this share
      },
    },
    // Traffic tactics (src/ai/Tactics.ts): follow, overtake, defend, avoid. Decisions run every `period` ticks on the
    // delayed view of the other cars; the speed limit for traffic is re-evaluated every tick from the last decision.
    tactics: {
      period: 6, // ticks between decisions (10 Hz)
      horizonS: 2, // s: look-ahead of the collision check (every car predicted at constant velocity)
      slowMs: 6, // m/s: below this speed ...
      slowHorizonS: 5, // s: ... the lane-change time to a car ahead may be this long (a standing bot has not got there yet)
      horizonSteps: 10, // samples over the horizon
      // (the lane-change rate, overtake thresholds, keepSep, corner gap scale and defendBehindM are in `push` below)
      avoidRate: 4, // m/s: lateral rate when avoiding a crash
      returnS: 1, // s: return to the racing line takes about this long
      laneMargin: 0.5, // m: a car ahead within this much beyond the half widths of the bot's lane is "in my lane" (a dummy the line dodges is not)
      capLaneMargin: 0.15, // m: the same for the follow / stopping speed limit (parked dummies at the line stay outside)
      roadMargin: 1.2, // m: the offset keeps the car centre this far inside the road edge
      relRange: [-60, 220], // m: cars further behind / ahead than this are not considered
      sameLevelM: 4, // m: cars at a different height (a bridge over the road) are ignored
      maxSideSpeed: 2, // m/s: cap on the lateral speed used to predict other cars
      commitS: 1.5, // s: a started overtake holds its side at least this long
      passClearM: 3, // m: the overtake is over once the car is this far behind the passed car's tail
      minAggression: 0.15, // overtaking needs at least this aggression
      overtakeSep: [1.4, 0.5], // m: clearance an overtake needs, at aggression 0 and 1
      sideClearM: [1.6, 1], // m: lateral gap kept to the passed car's side, at aggression 0 and 1
      stationaryMs: 3, // m/s: a car slower than this is parked / stopped (passed on the racing line's side)
      finalGapMin: 0.5, // m: an overtake needs this much lateral room to the passed car once beside it
      insideCornerM: 150, // m: an overtake takes the inside of a corner starting within this distance
      timeGapS: [0.8, 0.4], // s: following time gap at aggression 0 and 1
      cornerGapRangeM: 250, // m: "before a corner" for that
      minGapM: 5, // m: never follow closer than this (bumper to bumper)
      pullOutMs: 6, // m/s: below this speed a stopped car close ahead is checked for "too close to steer round"
      pullOutStoppedMs: 1, // m/s: a car slower than this is standing still ...
      pullOutStillS: 1, // s: ... and is an obstacle once it has stood this long (a car launching off the grid is not)
      pullCrawlMs: 1.5, // m/s: the slowest approach limit to a stood-still car that has to be turned round
      pullOutRangeM: 15, // m: gap within which that check applies
      nosedGapM: 5, // m (bumper): something that will not move this close ahead, in the car's path, holds the head of a jam (its way out is planned whatever moves near it)
      nosedMarginM: 0.3, // m added to the two half widths for "in the path"
      pullOutMarginM: 0.3, // m: clearance (box to box) the pull-out needs beside the stopped car
      turnRadiusM: 6, // m: the tightest circle the pull-out is assumed to turn (rear axle path at an easy lock)
      stopGapM: 4, // m: stopping distance kept to an obstacle
      followGain: 0.6, // 1/s: speed difference allowed per metre of gap beyond the wanted gap
      brakeShare: 0.55, // share of the class's braking deceleration used for comfortable stops
      avoidStepM: 1.5, // m: spacing of the avoid candidates (3 steps each way)
      avoidSteps: 3,
      avoidKeepBonus: 0.3, // m of separation: preference for the side the bot is already moving to
      emergencyDropMs: 8, // m/s: the speed limit when no path is clear
      defendMinAggression: 0.7, // only hard and expert defend
      defendCornerM: [40, 220], // m: the corner must start within this range ahead
      defendOffsetM: 2.5, // m: how far toward the inside the defence moves (from the line)
      defendReleaseM: 40, // m before the corner at which the defence is dropped
      // --- racecraft (v25 WP3, docs/AI.md "Racecraft"): the numbers below are [at skill.push 0, at skill.push 1] and are
      // interpolated by the skill's `push` (easy and medium 0 = the numbers above, hard 0.5, expert 1)
      push: {
        fasterMarginMs: [1, 0.3], // m/s: pace advantage that starts an overtake (replaces fasterMarginMs)
        closingMs: [1, 0.4], // m/s: closing speed that does (replaces closingMs)
        startBaseM: [25, 36], // m: an overtake starts at this gap plus startSpeedS x speed (replaces startBaseM)
        startSpeedS: [0.8, 1], // (replaces startSpeedS)
        rate: [1.5, 1.8], // m/s: lateral rate of a lane change (replaces rate)
        keepSep: [0.35, 0.1], // m: the path may come this close to another car before it is a conflict (door to door)
        timeGapMul: [1, 0.72], // x the following time gap
        cornerGapScale: [1.6, 1.3], // the wider gap before and in corners (replaces cornerGapScale)
        touchTolM: [0, 0.3], // m: a predicted overlap this small is no emergency (no brake for a touch)
        defendBehindM: [25, 38], // m: a faster car this close behind starts a defence (replaces defendBehindM)
        swingComp: [0, 1], // share of the racing line's sideways swing that a lane change makes up for (1: the rate is over the road, not over the line)
        lateBrakeM: [0, 3], // m: how much later than its profile a bot on the inside of a corner brakes while passing
      },
      followPatienceS: 3, // s behind the same car in "follow" before a bot with push >= minPush tries a pass without a pace advantage (this / push)
      followMinPush: 0.4,
      swingSideM: 6, // m: a pass side whose path is this far from the racing line at the passed car ... (v32)
      swingSideRatio: 0.6, // ... only against a car slower than this share of the bot's speed (a slow car; pack passes, 0.8-0.9, keep the corner rule)
      swingSideLeadMs: 8, // m/s: ... and the car is moving this fast (a crawling queue keeps the corner rule: pack jams on Skyline Loop)
      swingSideGainM: 2, // m: ... is given up for the other side when that one is at least this much nearer the line
      lateBrakeRangeM: 160, // m: the late-braking pass looks for a corner this close ahead
      lateAheadM: 3.5, // m: ... with the passed car's tail no further than this ahead of the bot's nose (alongside or overlapping)
      lateHoldS: 6, // s: the late shift is dropped at the latest after this long
      // ram: a bot with a live Ram plate that closes on a clearly slower car in its lane on a straight does not lift for it
      ram: {
        minPush: 0.4,
        gapM: 32, // m: bumper gap within which the follow limit is not applied
        minLeadMs: 8, // m/s: the car ahead is moving (a parked or crawling car is passed, never rammed)
        closeMs: 3, // m/s: and at least this much slower than the bot
        aimM: 1.3, // m: lateral offset of the target from the bot's path at most
        straightM: 150, // m: no corner this close ahead (and not in one)
        minHpFrac: 0.4, // the bot has at least this share of its HP
      },
    },
    // Corridor (v32 WP1 + WP2, src/ai/Obstructions.ts + Corridor.ts, docs/AI.md "Corridor"): things that will not get out of the
    // way (a car that has stood still, a wreck, a barrier) are passed on a planned lateral path instead of queued behind.
    corridor: {
      stillS: 4, // s a car that was moving has to stand before it is an obstruction (a queue behind a barrier and a bot backing out stand for a moment and then move in ways a plan cannot count on: 0.7 s made 13-16 s jams on Skyline)
      carefulMs: 15, // m/s: below this (and through any squeeze) the plan cancels the human model's line error; faster with full clearance the error stays (laps past a parked car must not all be the same)
      parkedS: 0.7, // s for a car that has not moved in this race (parked, an idle player on the grid; the launch window is skipped anyway)
      wreckedMs: 3, // m/s: a wrecked car slower than this is an obstruction at once
      lookS: [2.4, 4], // s of travel looked ahead, at aggression 0 and 1 (easy sees it later)
      lookMinM: 60, // m: ... never less than this,
      lookMaxM: 160, // m: ... nor more
      stationM: 4, // m between the planning stations
      cellM: 0.125, // m: lateral cell (the move per station is a whole number of cells, rounded down: finer cells keep it near the rate)
      minClearM: 0.35, // m: the least clearance (box to box) a squeeze takes; the full clearance is tactics.sideClearM
      lineClearM: 0.6, // m: a wanted line that passes an obstruction with this much between the boxes is left alone (the old rules, the drift plan); the planner takes over below it
      edgeSqueezeM: 0.9, // m: a squeeze may take the car centre this close to the road edge (the car's half width: wheels on the edge), tactics.roadMargin otherwise
      rateMps: [1.6, 2.2], // m/s: lateral rate a planned move needs (so slope = rate / speed), at aggression 0 and 1
      slopeMax: 0.2, // the steepest planned path (lateral m per metre along: 11 degrees)
      squeezeMs: 8, // m/s: speed cap through a gap that only fits with the reduced clearance
      minPlanMs: 5, // m/s: the lowest speed a plan assumes (and the speed a bot at a standstill plans with)
      speedSteps: [1, 0.65, 0.4], // shares of the current speed tried when the move does not fit at the current speed (then minPlanMs)
      devW: 0.02, // cost per m of station length per m^2 of distance from the racing line
      moveW: 0.6, // cost per m of lateral move
      hystW: 0.04, // cost per m of station length per m away from the previous plan (keeps the side chosen)
      softM: 1.5, // m: room beyond the clearance that is still paid for (beside an obstruction and on the approach to it)
      lagS: 0.7, // s of travel before an obstruction that soft zone starts (the car lags its plan: the move is made early, not at the last metre)
      softW: 0.5, // cost per m of station length per m^2 of soft-zone penetration
      holdS: 1.5, // s: a plan is kept as the reference for the next one for this long
      aheadS: 0.5, // s ahead on the plan that the commanded offset aims at
      deviatesM: 0.25, // m: a plan this far from the line is an "avoid" (fast lane change), nearer it stays "line"
      minSpeedMs: 3, // m/s: below this nothing is planned (a standing start, a bot that has stopped: the old pull-out and recovery rules decide)
      crawlMs: 9, // m/s: a bot this slow with no way round gets no extra stop limit (the old follow / pull-out rules work it out: a standing start in a grid squeeze, a creeping queue)
      stopGapM: 4, // m: the gap kept to the thing that shuts the road (as tactics.stopGapM)
    },
    // Combat and items (src/ai/Combat.ts): when to fire the missile, which boxes and pads are worth a detour, dodging.
    combat: {
      pressTicks: 4, // the use-item button is held this many ticks, then released (a real rising edge)
      holdCapS: 20, // a held item is fired at the first lock after this long, whatever the shot
      goodDistM: [70, 150], // m: a "good" shot is this close, at aggression 0 and 1 (the lock range is 200; v27 was [50, 110])
      straightSteer: 0.1, // |steer| below this counts as a straight (the missile tracks well from a straight)
      lockLostTicks: 12, // the lock must be gone this long before the bot forgets how long it has had it
      fullM: 60, // m before a box or pad at which its full offset is reached (blended in from boxRangeM)
      boxRangeM: 220, // m ahead within which an active box or pad is considered (a 6 m move at 1.5 m/s takes 4 s)
      passedM: 4, // m past a box that its offset is kept (the trigger is a few metres long)
      boxDetourM: [2.5, 6.5], // m of lateral move a box is worth, at aggression 0 and 1 (the racing line sits 3-6 m off the middle on the straights, so a smaller limit would never allow a box)
      fullLoadoutBoxValue: 0, // a box is worth this share of the detour with a full loadout (it swaps an item), up to 1 with every mount empty. 0 (the old rule: no detour, a bot still swaps when the line goes through a box): 0.1 to 0.35 made the pack-race jam and contact checks fail on some map and grid seed, one different seed per value
      boxStoppedAlongM: 12, // m along the road: a box this close to a car that stands still (a wreck, a parked car) is not worth a detour ...
      boxStoppedLatM: 2.5, // ... when it lies within this much of the car's side (m, plus the bot's own half width): the pack would queue at the obstacle
      boxCurvature: 0.005, // 1/m: a box in a bend tighter than this is skipped
      rowTieM: 4, // m: spots this close along the road are one item row; the box nearest the current aim wins
      kitHpFrac: 0.5, // a bot wants a repair kit below this share of its class maximum HP ...
      kitPartBad: 60, // ... or with a part damaged this many percent
      kitDetourM: [4, 9], // m of lateral move a kit is worth at the greatest need, at aggression 0 and 1 (scaled by the need)
      kitLeaderDetourM: 3, // m: the race leader only takes a kit this close to its line
      padDetourM: [3, 6.5], // m of lateral move a boost pad is worth, at aggression 0 and 1
      padRoadMarginM: 1.2, // m: the pad's centre must be this far inside the road edge
      padBrakeSkipM: 80, // m: a pad this close before a big braking zone is skipped (the boost would overshoot it)
      padBrakeDropMs: 12, // m/s: a drop of the speed profile this big over padBrakeLookM is a big braking zone
      padBrakeLookM: 60,
      padSearchM: 400, // m searched ahead of a pad for a braking zone
      dodgeRangeM: 45, // m: a missile homing on the bot this close is dodged
      dodgeMinM: 6, // m: closer than this a weave no longer helps
      dodgeMinAggression: 0.6, // only hard and expert weave
      dodgeWeaveM: 1.5, // m of late sideways move
      offsetSmoothS: 0.4, // s: time constant of the smoothing of the box / pad offset
      offsetRateMps: 1.5, // m/s: the most the wanted box / pad offset moves (before the smoothing): no steps when the nearest spot changes
      itemOffsetMaxM: 9, // m: the most an item (box, pad, weave) offset may add to the line (the road limits it further)
      // --- weapons v3 items (docs/AI.md "Items")
      dartRangeM: 60, // m: Darts are fired at a car this close on the nose line ...
      dartConeDeg: 2.5, // ... within this many degrees (the dart flies straight; the fuse is 1.4 m)
      tailRangeM: 80, // m (v27, was 50): the Tail-gunner is fired at a car this close behind (the rear lock)
      rearSeekerRangeM: 70, // m (v27, was 45): a Seeker is fired backward (Look back held) at a rear lock this close, with no lock ahead
      hornetMinTargets: 2, // cars locked at once that make the swarm worth firing (one car: after itemPatienceS)
      flareRangeM: [20, 60], // m: a homing projectile aimed at the bot this close is answered with flares, at aggression 0 and 1 (easy is late, expert early)
      boostClearM: [120, 60], // m: the Boost burns while the bot's speed profile shows no braking zone this far ahead, at skill.push 0 and 1 (a corner exit onto a short straight burns too)
      boostPassClearM: 35, // m: ... while it is passing a car (Tactics overtake) with push >= boostPassMinPush: only this much clear road is needed
      boostPassMinPush: 0.4,
      boostCapFrac: 0.97, // the Boost is let go at this share of the class's boost speed cap
      boostBrakeHoldS: 0.3, // s the Boost stays off after the profile speed started to fall (inside a brake zone)
      boostRushS: 3, // s after a respawn / recovery the Boost burns whatever the road ahead
      flareCooldownS: 1, // s between two flare presses
      // Skyhammer (v26, ai/coverMap.ts, Combat.fireSkyhammer / skyDefend): hard and expert (skill push >= skyHoldMinPush) hold the shot while the
      // target is under cover now or will be when the missile lands (up to holdCapS); easy and medium fire after the item patience.
      skyHoldMinPush: 0.25,
      skyCoverPadM: 6, // m added to each end of a covered arc range (the roof's edge is not a line)
      skyCoverJoinM: 10, // m: two covered ranges closer than this are one
      skyImpactSlackM: 10, // m: the landing arc is widened by this against the speed error of the target
      skyDefendLateS: [0.6, 0], // s an easy (aggression 0) bot adds to its reaction before it answers a Skyhammer aimed at it; expert (1) none
      skyBystanderMinPush: 1, // expert only steers clear of the reticle (a soft hazard while the dive lasts)
      skyBystanderRadiusM: 7, // m: footprint (half extent) of the reticle's hazard: the blast radius is 10, its splash falls off
      // --- chain shot (roof item, Primary: weapons/chainshot.ts, docs/AI.md "Chain shot")
      chainMinM: 15, // m: a car closer than this is not worth the shot ...
      chainMaxM: 70, // ... and the chain flies 80 m: only cars up to this far are shot at
      chainSoloLatM: 1.8, // v27 (was 1.2, span 3.5) // m: a lone car is shot at only when its centre is this close to the nose line (the chain is unguided)
      chainPairLatM: 3.0, // m: each of two cars side by side is inside the span (half 2.5 m + a car's half width, with a margin; v27 was 2.2)
      chainPairAlongM: 8, // m: two cars this close along the road count as side by side
      chainSoloWaitS: 0.5, // s a lone car must stay on the nose line, on top of the reaction time (a pair is shot at the reaction time)
      chainDodgeMul: 2.8, // v27 (was 2.2); // the dodge weave (dodgeWeaveM) is this much bigger against an incoming chain: the span is 5 m wide
      gatlingStartDelayS: [0.5, 0.15], // s a target must stay in the cone before the bot holds Primary, at aggression 0 and 1 (easy starts late)
      gatlingKeepS: [0.2, 1], // s the bot keeps holding after the target left the cone, at aggression 0 and 1 (easy stops early)
      gatlingRangeM: [45, 85], // m: the bot opens fire at a car this close, at aggression 0 and 1 (the gun reaches 90)
      gatlingHeatStop: 0.97, // the bot releases above this heat (before the lock), so it never rides the overheat
      // --- rear deployables (oil, spikes, barrier, mine; docs/AI.md "Deployables")
      deployRangeM: [18, 30], // m: a racer this close behind (and on a similar line) is worth a drop, at aggression 0 and 1
      deployMinM: 3, // m: closer than this the drop would land under the chaser's nose before it can be reacted to: still dropped
      deployLineM: 4.5, // m: "a similar line": the chaser's lateral offset from the bot is at most this
      deployCornerM: 50, // m: a braking zone is a corner turn-in this close ahead (or the bot is in one): the place for oil and spikes
      deployNarrowHalfM: 6.5, // m: a road this narrow (half width) is also a good place for oil and spikes
      deployBarrierReactS: 1.2, // s: a barrier is only dropped when the chaser would take at least this long to reach it (it is a wall: time to see it and steer)
      deployBarrierMinSpeedMs: 10, // m/s: the chaser's speed is taken as at least this for that time
      deployHoldCapS: 20, // s: a bot that is not the leader unloads a deployable at a racer within deployFarM after this long
      deployFarM: 70, // m
      deployIceWaitM: 200, // m: a bot holding a mine waits for an ice lane that starts within this distance (a mine on ice makes a hole)
      // --- smoke (rear item, Secondary: tap = burst, hold = trail; weapons/smokeItem.ts, docs/AI.md "Smoke")
      smokeChaseM: 25, // m: a racer this close behind on a similar line (deployLineM) is worth a burst (and a homing missile on the bot, within flareRangeM)
      smokeHoldM: 14, // m: a chaser this close gets a trail after the burst ...
      smokeHoldS: 1.2, // ... held for this long (the fuel left after the burst: 1.5 s of trail)
      smokeCooldownS: 3, // s between two smoke presses
      smokeSlowLookM: 14, // m ahead of the nose a bot looks for fresh dense smoke
      smokeSlowOcc: 0.4, // smoke occlusion along that look at which the bot slows (a soft hazard like an ice hole, but only a little) ...
      smokeSlowFrac: 0.18, // ... to this much less than the speed it entered it with ...
      smokeMinSpeedMs: 22, // m/s: ... and never below this
      smokeSlowHoldS: 0.5, // s the slowdown is kept after the smoke is behind
      // --- grapple (front item, Front fire; weapons/grappleItem.ts, docs/AI.md "Grapple")
      grappleHarpoonMinM: 20, // m: a car closer than this is not worth a harpoon (the bolt is for the gap) ...
      grappleHarpoonMaxM: 55, // ... or further than this (the cone reaches 60)
      grappleLookM: 70, // m of racing line ahead that must be straight-ish for a harpoon
      grappleStraightKappa: 0.0067, // 1/m: the line ahead is straight-ish below this (radius 150 m)
      grappleReleaseLookM: 38, // m ahead: a corner (kappa above grappleCornerKappa) that close lets the bot go
      grappleCornerKappa: 0.011, // 1/m (radius 90 m)
      grappleJumpPadM: 120, // m before a mandatory jump's run-up from which the bot throws no harpoon (the reel would still be on at the kicker)
      grappleReleaseM: 8, // m: the bot lets go of a harpoon when this close to the target (the ram is the payoff)
      grappleCooldownS: 2.5, // s between two grapple presses
      grappleMinSpeedMs: 14, // m/s: no harpoon below this
      grappleAnchorMinSpeedMs: 16, // m/s: no anchor swing below this
      grappleAnchorLeadM: 6, // m: the press is allowed from this far before the listed entry, to the entry itself
      grappleAnchorMinTurnDeg: 75, // a corner needs at least this much turning to be listed
      grappleAnchorMaxRadiusM: 45, // m: ... and a radius (1 / peak curvature) of at most this
      grappleAnchorUseLo: 0.2, // aggression at which a bot never swings ...
      grappleAnchorUseSpan: 0.7, // ... and the aggression span to always swinging (easy 0.07, medium 0.43, hard 0.86, expert 1)
      grappleFreeDelayS: [1.7, 0.25], // s a bot waits before breaking a harpoon on itself, at aggression 0 and 1
      grappleFreeS: 0.9, // s the break-free steer and drift is held
    },
    // How a bot sees another car through smoke (ai/Tactics, weapons/concealment.ts): the occlusion of the line to it (0..1)
    // makes the bot read an older frame of that car, with lateral noise; a car behind dense smoke is not seen at all (unless close).
    smoke: {
      delayOcc: 0.25, // occlusion from which the view is late
      extraDelayS: 0.9, // s of extra delay at full occlusion (scaled by the occlusion)
      noiseM: 2.5, // m of lateral noise on the other car's offset at full occlusion (a seeded hash: no RNG)
      blindOcc: 0.85, // occlusion from which the car is not seen at all ...
      seeNearM: 6, // ... unless it is this close (the bot sees the bumper in the haze)
    },
    // What a bot has seen lying on the road (ai/HazardAwareness): it avoids the hazards it knows through the Tactics' avoid offset.
    hazards: {
      seeRangeM: [40, 130], // m ahead at which a hazard is noticed, at aggression 0 and 1
      extraDelayS: [0.5, 0], // s added to the reaction time before the bot acts on it, at aggression 0 and 1 (easy is late)
      missChance: [0.35, 0], // chance (a seeded hash of bot and hazard, no RNG) that a bot does not see a hazard before closeNoticeM, at aggression 0 and 1
      closeNoticeM: 8, // m: a hazard that was missed is seen at this distance (too late to steer round)
      passedM: 12, // m: a hazard this far behind is forgotten
      holeMarginM: 2.5, // m: a live ice hole (cracking, open or freezing) is steered round with this much room beyond its radius
    },
    // Jump ramps (src/ai/Ramps.ts, docs/AI.md "Ramps"): the line and the traffic lanes keep clear of a ramp the line does
    // not go over; a bot that wants the air box may take the ramp on purpose.
    ramps: {
      clearanceM: 2.2, // m from a ramp's side edge to a car centre passing it (widest half width 1.0 plus room for an easy bot's line error)
      alongMarginM: 4, // m before the run-up and after the ramp's end over which the clearance applies in full
      openRate: 0.08, // m of lateral room the line regains per metre along the road beyond that (a smooth lane change)
      lineMinSpeed: 0.8, // x designSpeed: a ramp the line goes over is taken at least this fast (clears the landing zone) ...
      lineMaxSpeed: 1.2, // ... and at most this fast (the landing zones are sized for 1.3x)
      jumpMaxFactor: 1.0, // x vDesign: a mandatory jump's floor speed is raised to the free profile up to this (a light class lands hard above ~1.1)
      takeChance: [0.35, 0.85], // chance (seeded hash per bot and approach) that a bot wanting an item takes an air box ramp, at aggression 0 and 1 ...
      takeOtherMounts: 0.5, // ... times this when the roof mount is full (only a shield or rear mount is empty)
      decideM: 200, // m before the lip at which the bot decides about the ramp, plus the run the lateral move takes at the line speed
      commitM: 75, // m before the lip: by here the bot must be on the ramp's centre line (else it gives the jump up)
      alignTolM: 1.2, // m: lateral error at the commit point that still counts as lined up
      approachM: 40, // m before the run-up start that the speed is down to the take speed (a straight, steady approach)
      takeSpeed: 1, // x designSpeed: the speed cap while taking a ramp
      minProfile: 0.9, // x designSpeed: the bot's own line speed at the lip must reach this, else it never takes the ramp
      brakeShare: 0.5, // share of the full brake the slow-down to the take speed is planned with
      lateralRateMps: 2, // m/s: the absolute lateral target moves to the ramp's centre line this fast
    },
    // A conditional mandatory jump (Tower Bridge): its kicker and floor speed exist only while the jump is enabled (ai/jumpState.ts). The bot
    // drives the pinned speed profile whenever the jump is on now or is on at any moment before it has left the landing zone, else the free one.
    jump: {
      horizonM: 900, // m before the lip (and until the landing zone is left) within which the bot reads the jump's schedule; farther away it follows the state now
      slackS: 2.5, // s added to the predicted time of leaving the landing zone: the bot commits to the floor speed this much before the window opens
      minSpeedMs: 15, // m/s: the speed floor of that arrival estimate (a slow or stopped bot still looks ahead)
      sampleS: 0.5, // s between the schedule samples over that look-ahead (the windows last tens of seconds)
    },
    // Recovery (src/ai/Recovery.ts): rejoin, unstuck, wrong way, flipped, wrecked, missed gate, water. Times are sim s.
    recovery: {
      teleportJumpM: 8, // m moved in one tick: the car was respawned or teleported (the bot forgets its memory)
      // --- rejoin: back to the racing line from the grass or from far off the line
      offRoadWheels: 3, // wheels off the road for offRoadSeconds start a rejoin (two at the road edge are the normal driving's to fix) ...
      offRoadWheelsFew: 2, // ... two wheels off for offRoadFewSeconds do too
      offRoadFewSeconds: 3,
      offRoadSeconds: 0.3,
      offRoadBusySeconds: 2.5, // ... while the traffic tactics are overtaking or avoiding (running wide on purpose)
      offLineM: 5.5, // m from the line the bot steers for (not counting its own overtake / avoid offset) for offLineSeconds, once it has been on the line
      offLineSeconds: 1,
      backOnLineM: 2.5, // rejoin ends: all wheels on the road, this close to the line, for backSeconds
      backSeconds: 0.3,
      backHeadingDeg: 60, // ... and pointing within this of the track direction
      aimMin: 25, // m ahead on the racing line that the rejoin aims at: aimMin + aimPerMetre x distance off, up to aimMax
      aimMax: 40,
      aimPerMetre: 1,
      grassWheels: 3, // wheels off the road from which the rejoin speed limit is the grass speed
      grassSpeedShare: 0.8, // share of the class's off-road top speed used on the grass
      turnGripShare: 0.5, // share of the cornering budget a rejoin turn uses (the ground is not known)
      minSpeedMs: 5, // m/s: the rejoin speed limit never goes below this
      awaySpeedMs: 7, // m/s: limit while the aim is more than 90 degrees to one side
      farOffM: 12, // v0.53.1: a rejoin on paved ground (the grass has its own limit) this far from the line (a fast exit, a tumble, a hit that threw the car) drives at most farSpeedMs: the probe only sees probeLengthM ahead
      farSpeedMs: 20, // m/s (72 km/h): the speed limit of a far rejoin (150+ km/h into a city block stopped dead against a wall and U-turned for 25 s)
      probeStepM: 3, // m between the points checked along the planned path
      probeLengthM: 24, // m of path checked for trees, rocks, the boundary and water
      clearanceM: 0.8, // m kept from a hazard beyond the car's half width
      waterMarginM: 0.3, // m: ground this close to the water level counts as water
      replanTicks: 6, // the avoidance angle is chosen this often
      probeAnglesDeg: [0, 12, -12, 25, -25, 40, -40, 60, -60, 90, -90, 130, -130],
      // --- unstuck
      stuckKmh: 3, // below this speed while throttling for stuckSeconds
      stuckSeconds: 1.2,
      stuckThrottle: 0.3,
      idleSeconds: 3, // or: at a standstill this long while the profile wants this much speed but traffic holds the throttle off (stopped behind a car or dummy in the lane)
      idleBumpM: 1, // m: a shove (a car queuing behind touches it) that moves the car less than this does not restart the idle count
      boxedInSeconds: 1.6, // or: this long boxed in right behind a stopped car (a grid slot behind a parked one): back off
      boxedInRacedSeconds: 0.3, // ... in a car that has raced (a barrier in a jam, no grid slot): nothing to wait for, the queue behind only grows
      idleIntentMs: 8,
      noProgressM: 2.5, // or: moved less than this over noProgressSeconds while throttling (pushing on an obstacle)
      noProgressSeconds: 2,
      noProgressMaxKmh: 15, // ... and never faster than this in that time
      crawlM: 5, // or: held within this distance of one spot for crawlSeconds without once exceeding crawlMaxKmh, whatever the throttle (a wedge that micro-creeps)
      crawlSeconds: 3,
      crawlMaxKmh: 20,
      reverseSeconds: 1.3, // reverse this long with the opposite steer, then forward again
      reverseSwingRad: 0.35, // rad: the fixed reverse stops steering once it has turned the car this far from the road (it ended 45 degrees across it and shut the gap)
      reverseMaxKmh: 14, // the brake pedal is released above this reverse speed
      cooldownSeconds: 1, // no stuck detection this long after an attempt
      attempts: 3, // failed attempts within attemptWindowS, then the reset button
      attemptWindowS: 20, // a drive-back-into-it cycle of ~5.3 s (nose in to a container stack, Container Port) still ends in a reset
      giveUpSeconds: 25, // s in a row out of the racing state (rejoin / wrong way / unstuck cycling): press reset (v22)
      resetPressSeconds: 0.12, // the reset button is held this long (a person's press)
      // --- flipped, water, wrecked
      flipUpY: 0.3, // body up vector below this: on its roof or side
      flipSeconds: 2, // ... for this long, then reset
      waterDeepBog: 0.5, // waterBog() above this is deep (the engine floods)
      waterDeepSeconds: 3, // deep for this long, then reset
      waterSpeedMs: 12,
      waterAimM: 10, // m ahead on the road the water exit aims at
      waterEdgeM: 2, // m inside the road edge
      // --- wrong way
      wrongWayDeg: 120, // heading error above this at low speed (or the race's wrong-way flag) starts the turn round
      wrongWayKmh: 25,
      wrongWayExitDeg: 60,
      uTurnCentreDeg: 135, // facing back further than this, a U-turn goes round toward the road centre instead of the short way ...
      uTurnCentreM: 2, // ... when the car is at least this far from the centre line
      turnKmh: 14, // speed held while turning round
      turnPhaseMax: 2.2, // s: a forward / reverse leg of a 3-point turn ends at the road edge or after this
      turnEdgeM: 1.2, // m: a leg ends this close to the road edge
      turnMax: 14, // s: give up the turn round
      turnBlockSeconds: 6, // s: no new turn round for this long after giving up (the rejoin and unstuck get their turn)
      turnWidthSlack: 1.5, // m: spare road width a U-turn needs beyond the car's turning circle
      turnLegStuckS: 0.8, // a leg that does not move for this long ends
      unstuckAlignRad: 0.5, // unstuck with no steer wish: turned further than this from the track, reverse the nose toward it
      // --- planned unstuck (v32 WP3, src/ai/Escape.ts): reverse only as far as a clear way forward needs, then drive out, round what blocked it
      escapeCarsM: 15, // m: a MOVING car this close (centre to centre) at the stuck moment keeps the old fixed reverse (a jam: planned reverses would back into each other)
      escapeStandS: 1, // s a car within escapeCarsM has stood still to count as something to plan round (its body is kept clear of) instead of as a jam
      escapeStepM: 0.5, // m between the checked poses of a reverse or a forward arc
      escapeArcM: 10, // m: length of the forward arc that must be clear for a way out
      escapeTurnM: 2.5, // m: a "hard turn to one side" arc holds full lock for this long, then steers at the aim
      escapeAimM: 10, // m ahead on the racing line that the way out aims at (near: a car in a pocket beside the road wants the road, not a point far along it)
      escapeLegAimM: 6, // m ahead on the racing line that the forward leg out steers at (nearer than the plan's aim: it pulls toward the road)
      escapeAimRad: 0.6, // rad of bearing error that is full lock on the arc toward the aim
      escapeEndErrRad: 1.1, // rad: the arc must end turned to within this of the aim
      escapeMarginM: 0.15, // m kept from a hazard beyond the car's half width
      escapeMaxRevM: [8, 14, 20], // m: the longest reverse of the 1st, 2nd and 3rd attempt (each goes further than the one before)
      escapeMinRevAddM: 1.5, // m: a later attempt reverses at least this much further than the last one did
      rerouteStopS: 0.6, // s stopped before a reroute backs out (a brake for the box is not a stop)
      rerouteMaxS: 20, // s a reroute reverse may take (a fork mouth up to ~70 m back at the reverse speed)
      rerouteReverseKmh: 25, // km/h: the reverse speed along the lane
      escapeRevMaxS: 4.5, // s: a reverse leg ends after this whatever it has reached
      escapeFwdMaxS: 3, // s: the forward leg out ends after this
      escapeFwdDoneM: 1.5, // m: ... or once the car has driven this far from where the leg began (escapeArcM at the latest)
      escapeFwdDoneRad: 0.3, // rad: ... and, with a standing car beside it, points this near the aim
      escapeFwdKmh: 25, // the forward leg's speed once it points near the aim
      escapeTurnKmh: 20, // ... and while it is still turning toward it (the plan's arcs are for a car at a crawl: a faster one runs wider)
      escapeReverseMaxKmh: 24, // the brake pedal is released above this reverse speed on a planned reverse (the car came that way)
      escapeReplanTicks: 12, // the plan is made again from where the car is every this many ticks
      escapeBlockedKmh: 2, // a leg that has moved and then stands below this for escapeBlockedS ...
      escapeBlockedS: 0.5, // ... has met something: the leg ends
      escapeBoxedM: 1, // m: a reverse that finds less room than this, or one that meets something within this distance twice, is a pocket: reset at once
      escapeMemoryS: 20, // s a spot the bot got stuck at is remembered (the arcs keep clear of it)
      escapeMemoryM: [0.8, 2, 3.5], // m: radius of the remembered spot after the 1st, 2nd and 3rd attempt
      escapeMemoryAheadM: 0.6, // m past the nose tip that the spot is centred
      escapeTrailSpacingM: 2.5, // m between breadcrumbs (80 of them: 200 m of road)
      escapeTrailMinM: 5, // m: a reverse along the trail aims at a crumb at least this far away
      escapeRearGapM: 1.5, // m kept from a car behind on a reverse
      turnBlockedRevS: 1.2, // s: a reverse leg after a blocked forward leg runs at least this long (ignores the edge)
      // --- missed gate
      missedBackM: 60, // the missed gate is up to this far behind: back up to it; further: press reset
      missedClearM: 4, // m before the gate the backing up stops
      missedDelayS: 0.4,
      missedResetDelayS: 0.5,
      missedMaxS: 9,
      missedReverseMs: 8, // m/s: reverse speed held when backing up to a gate
    },
    // Per-bot variation: each skill field gets a seeded +- this fraction.
    skillJitter: 0.03,
    difficulty: {
      easy: {
        assist: { topSpeed: 1, engine: 1, grip: 1 },
        gripUsage: 0.65,
        reactionMs: 380,
        steerNoise: 0.045,
        mistakeRate: 0.08,
        brakeJitterM: 3,
        aggression: 0.25,
        itemPatienceS: 0,
        steerRateLimit: 3,
        pedalRateLimit: 4,
        steerLagMs: 120,
        pedalLagMs: 160,
        noiseTauS: 0.6,
        lineErrorM: 0.8,
        throttleNoise: 0.04,
        brakeBiasM: -1.5,
        highSpeedFear: 1,
        driftUse: 0,
        push: 0,
      },
      medium: {
        assist: { topSpeed: 1, engine: 1, grip: 1 },
        gripUsage: 0.79,
        reactionMs: 260,
        steerNoise: 0.03,
        mistakeRate: 0.04,
        brakeJitterM: 2,
        aggression: 0.5,
        itemPatienceS: 1,
        steerRateLimit: 4,
        pedalRateLimit: 6,
        steerLagMs: 100,
        pedalLagMs: 130,
        noiseTauS: 0.5,
        lineErrorM: 0.5,
        throttleNoise: 0.03,
        brakeBiasM: -0.8,
        highSpeedFear: 0.8,
        driftUse: 0,
        push: 0,
      },
      hard: {
        assist: { topSpeed: 1, engine: 1, grip: 1 },
        gripUsage: 0.97,
        reactionMs: 180,
        steerNoise: 0.015,
        mistakeRate: 0.015,
        brakeJitterM: 1.5,
        aggression: 0.8,
        itemPatienceS: 2.5,
        steerRateLimit: 5.5,
        pedalRateLimit: 8,
        steerLagMs: 80,
        pedalLagMs: 100,
        noiseTauS: 0.45,
        lineErrorM: 0.3,
        throttleNoise: 0.02,
        brakeBiasM: -0.3,
        highSpeedFear: 0.65,
        driftUse: 1,
        push: 0.5,
      },
      expert: {
        // Expert only: a deliberate performance bonus over the plain class (CarAssist; docs/AI.md "Expert assist"). Not jittered.
        assist: { topSpeed: 1.05, engine: 1.06, grip: 1.03 },
        gripUsage: 0.99,
        reactionMs: 120,
        steerNoise: 0.01,
        mistakeRate: 0.005,
        brakeJitterM: 1,
        aggression: 0.9,
        itemPatienceS: 3,
        steerRateLimit: 8,
        pedalRateLimit: 12,
        steerLagMs: 60,
        pedalLagMs: 70,
        noiseTauS: 0.4,
        lineErrorM: 0.15,
        throttleNoise: 0.01,
        brakeBiasM: 0,
        highSpeedFear: 0,
        driftUse: 2,
        push: 1,
      },
    },
  },

  autopilot: {
    puddleKmh: 88, // km/h: the autopilot's speed through a puddle range, the same for every class (under the lowest aquaplane onset)
    lookAhead: 14,
    targetSpeedKmh: 120,
    steerGain: 2.2, // steer per radian of heading error
    // Corner speed profile: per waypoint, v = sqrt(lateralAccel * radius), then a backward pass so the
    // car brakes in time for slower corners ahead (brakeDecel). 9.3 m/s^2 gives 85 km/h on the oval's
    // 60 m turns and ~57 km/h in a 27 m hairpin.
    lateralAccel: 9.3,
    brakeDecel: 9,
    limitLookAheadSeconds: 0.45, // limit driver only (autopilotInput with a lateralAccel): look-ahead = max(lookAhead, speed x this)
    curvatureSpan: 3, // waypoints either side used to measure the local radius
    throttleRampKmh: 10, // throttle = deficit / ramp + base
    throttleBase: 0.2,
    brakeMarginKmh: 8, // overspeed tolerated before braking
    brakeRampKmh: 30,
  },

  // Look constants. The feature toggles (shadows, ssao, bloom, motionBlur, AA, gpuParticles) live in
  // app/GraphicsConfig.ts presets.
  graphics: {
    preferWebGPU: true,
    // Touch devices: the effective device pixel ratio never exceeds this (hardware scaling base, app/mobilePerf.ts).
    touchDprCap: { phone: 1.5, tablet: 2 },
    bloomThreshold: 1.2, // linear HDR before the (PBR neutral) tonemapper: sun glints and brake lights, not the sky
    bloomWeight: 0.35,
    depthOfField: false,
    exposure: 1.0,
    // Tonemapper (v29): ACES (filmic: richer colour, deeper shadows, soft highlight roll-off) or the older KHR PBR
    // Neutral. ACES renders mid-tones darker, so every exposure (base, night, map themes) is scaled by acesExposure.
    toneMapping: "aces" as "aces" | "neutral",
    acesExposure: 1.2,
    contrast: 1.1,
    saturation: 1.0,
    bloomKernel: 48,
    vignetteWeight: 1.6,
    // Night maps (theme.night, WP6b): render-only look numbers used by effects/Environment, PostProcessing, Atmosphere.
    night: {
      skyLevel: 0.14, // visible HDR sky brightness (linear multiplier on the 2k night HDR; its horizon averages ~0.3)
      fillSky: [0.34, 0.42, 0.62] as [number, number, number], // hemispheric fill colours: dark blue-grey
      fillGround: [0.1, 0.11, 0.14] as [number, number, number],
      exposure: 1.5,
      bloomThreshold: 0.8, // lamp heads, lit windows, neon, headlights (> ~1.5 linear) glow; a moonlit road (< 0.1) does not
      bloomWeight: 0.55,
      vignetteWeight: 2.2,
      fogBrightness: 1, // atmosphere fog colour scale (day 0.72); the fog is a dim blue-grey so far buildings fade into the dark
    },
    sharpen: 0.15,
    ssaoStrength: 1.0,
    ssaoRadius: 2.0,
    motionBlurStrength: 0.35, // at rest-speed; raised while boosting
    motionBlurBoostAdd: 0.45,
    boostChromatic: 22, // chromatic aberration amount at full boost
    boostBloomAdd: 0.25, // extra bloom weight at full boost
    ssaoSamples: { high: 8, ultra: 16 },
    // Atmosphere post-process (effects/Atmosphere.ts); themes may override the optional fields.
    atmosphere: {
      fogStart: 25, // m, distance fog ramps in from here
      density: 0.001, // 1/m exponential aerial perspective (themes scale it with their fogDensity)
      heightFogDensity: 0.0016, // 1/m at heightFogBase
      heightFogFalloff: 0.035, // per metre above heightFogBase
      heightFogBase: 0, // world y
      inscatter: 0.5,
      skyHaze: 0.75, // sky pixels: haze tint toward the horizon, 0 = untouched
      indoorClear: 0.9, // tunnels: fraction of the haze removed at full tunnel depth (atmosphere pass; scene fog without it)
      residualFog: 0.12, // scene fog density multiplier while the atmosphere pass is on
      maxFog: 0.7, // max fraction of the fog colour
      fogBrightness: 0.72, // fog colour scale: keeps fogged far trees from glowing brighter than the HDR horizon
    },
    // Light shafts: sun disc mesh + radial scattering (effects/PostProcessing.ts)
    // strength 0 = no shafts are drawn, only the x1.1 scene brightness the effect always had (effects/lightShaftMath.ts
    // SHAFT_SCENE_GAIN): the old Babylon pass cost a full geometry pass and never showed a shaft. Above 0 = effects/LightShafts.ts.
    lightShafts: { strength: 0, exposure: 0.16, decay: 0.965, weight: 0.45, density: 0.85 },
    // Sun (effects/SunGlare.ts): an HDR sprite (blooms), a glare post-process (halo, starburst, streak, ghosts, dirt, veil) and
    // a small exposure dip when looking into it. All glare strengths are linear HDR adds before the tonemapper.
    dithering: 1 / 255, // tonemapper dither amplitude: removes sky banding
    sun: {
      intensity: 1, // multiplier on the linear sun colour
      sprite: {
        distance: 4000, // metres (kept inside the camera's far plane): beyond the far hills, so they hide it
        quadAngle: 0.34, // radians: the whole quad, corona included (the corona is exactly 0 at its border)
        coreRadius: 0.1, // core disc radius as a fraction of the quad's half width
        limb: 0.03, // half width of the soft limb (same unit)
        coronaTight: 0.06, // radius of the hot inner corona
        coronaWide: 5.5, // exponential falloff of the wide corona
        coreGain: 60, // linear HDR value of the core (x sun colour)
        coronaGain: 5, // linear HDR value of the corona's peak
        coreWhite: 0.7, // 0 = sun coloured core, 1 = white
      },
      glare: {
        halo: 0.5, // wide soft halo around the sun
        haloSize: 0.08, // its e-folding radius, screen heights
        star: 4, // six ray starburst
        starLength: 0.28, // ray length (screen heights, each ray 0.55-1.2x)
        streak: 0.6, // faint horizontal anamorphic streak
        ghost: 0.5, // lens ghosts
        dirt: 0.15, // lens dirt near the sun
        veil: 0.03, // uniform veiling glare when looking into the sun (lifts the blacks)
        veilPower: 6, // veil = veil * facing^power
        visRadius: 0.03, // visibility taps radius, screen heights
      },
      exposureDip: 0.07, // max exposure reduction looking into the sun
      dipPower: 4, // dip share = facing^power * on-screen fade
      dipTau: 0.35, // seconds
      skyKeep: { lo: 2.5, hi: 8 }, // atmosphere: sky brighter than this (linear luminance) keeps its brightness (no haze)
    },
    // TAA: weight of the current frame (history weight = 1 - factor); no reprojection, so it rises with speed
    taa: { factorRest: 0.12, factorFast: 0.7, fastKmh: 150, cutJumpMeters: 12 },
    // SSR (ultra): half resolution, roughness limited
    ssr: {
      ratio: 0.5,
      maxDistance: 120,
      strength: 0.9,
      roughnessFactor: 0.25,
      blur: 0.04,
      thickness: 0.6,
      maxSteps: 90,
      step: 2,
    },
    // Menu backdrop depth of field
    backdropDof: { focalLength: 90, fStop: 2.4, focusDistance: 28000, lensSize: 50 }, // focusDistance in mm
    // Camera far plane = clamp(farBase * drawDistance, farMin, farMax); the sky sphere (900 m) must stay inside it
    farBase: 1200,
    farMin: 900,
    farMax: 2500,
  },

  // Tyre skid marks (effects/SkidMarks.ts, visual only).
  skidMarks: {
    lateralSpeed: 2.5, // m/s sideways speed that counts as a slide without the drift button
    frontLateralSpeed: 5, // m/s: front wheels only mark on stronger slides (or a drift above this slip)
    fullSlipSpeed: 9, // m/s lateral speed at which the mark reaches full opacity
    keep: 0.6, // an open strip continues down to this fraction of the start thresholds (no dashes)
    airGrace: 0.15, // s a wheel may leave the ground (bumps) without breaking its strip
    minAlpha: 0.6, // opacity factor at the slide threshold
    width: 0.26, // m, tyre width
    lift: 0.06, // m along the ground normal (paved pads are drawn 0.03 above their collider)
    maxSegments: 3000, // ring buffer size (quads, all cars)
    minSegmentLength: 0.4, // m the wheel moves before a new quad is added
    breakDistance: 3, // m jump in one update, beyond the distance the car's speed covers, that breaks the strip (teleport)
    breakSpeedFactor: 1.5, // margin on speed x time since the last update (slow frames move fast cars metres)
    maxFrameGap: 0.25, // s between updates beyond which strips break (a hitch leaves a gap, not a long chord)
    lifeSeconds: 8, // fully visible
    fadeSeconds: 4, // then fades to 0
    maxAlpha: 0.8,
    color: [0.18, 0.18, 0.18], // rubber: multiplies the asphalt (marks are multiply-blended)
    depthBias: -2, // material zOffset
    // Off the asphalt (grass, dirt): churned-up soil instead of rubber. Soft ground: all four wheels dig in
    // from the slide threshold on, and the ruts are wider.
    textureLength: 6, // the mark texture repeats every this x the mark width along the strip
    // On the ploughed ice lane: pale scratches. The colour is a multiply factor ABOVE 1 (the ice is dark: a scratch
    // brightens it), the strip is narrow and the marks last a quarter as long as rubber.
    ice: {
      color: [3.4, 3.7, 4.0],
      widthScale: 0.55,
      minAlpha: 0.55,
      maxAlpha: 0.9,
      lifeScale: 0.25,
    },
    offRoad: {
      frontLateralSpeed: 2.5,
      widthScale: 1.4,
      minAlpha: 0.8, // soft ground churns up even on a mild slide
      maxAlpha: 0.95,
      // Tint that multiplies the ground per map terrain surface (MapDefinition.terrain.surface); the texture
      // darkens the churned trough a bit more. Less green/blue than red pulls grass towards brown earth.
      color: {
        forest: [0.85, 0.6, 0.38], // grass -> brown forest earth
        grassland: [0.85, 0.62, 0.4],
        canyon: [0.72, 0.56, 0.48], // red dirt -> darker, deeper red-brown
        city: [0.7, 0.62, 0.52], // park lawns between the paved blocks
        alpine: [0.56, 0.59, 0.66], // ruts in snow: deep grey-blue (the snow is bright, so this reads as a dark rut)
      },
    },
  },

  hud: {
    lapToastSeconds: 2.5, // lap split toast after each completed lap
    minimapSizePx: 280, // 1080p units the map is drawn in; the desktop shows it at minimapShownPx
    minimapShownPx: { fixed: 200, rotating: 232 }, // desktop size on screen, bottom-left: the whole track / the round zoomed map
    /** The item's name (and what it does) over its tile after a pickup. */
    pickupLabel: { seconds: 2, fadeS: 0.25, hintTimes: 3 }, // hintTimes: the hint shows for an item's first pickups only
    incomingMissileM: 60, // a homing projectile aimed at the player this close raises the MISSILE warning
    /** Spectator mode (race/spectate.ts, v19): a finished / retired player watches the cars still racing. */
    spectate: {
      finishHoldS: 3.5, // s: after the own car finishes, the view stays on it with the FINISH banner (place and time) before spectating starts
      holdS: 1.5, // s: the view stays on a car that just finished / retired / left, then moves to the next one
      cooldownS: 0.25, // s: next / previous presses this soon after a switch are ignored (a faster swap grows the engine voice pool)
    },
    /** Rotating (heading-up, player-centred) minimap, the default on touch (ui/hud/Minimap.ts, minimapMath.ts). */
    minimap: {
      rotatingRadiusM: 230, // m: the radar rim shows this far from the car (the pivot is lower, so more road shows ahead)
      pivotDown: 0.16, // the car sits this fraction of the radar radius below the centre
      worldTexelsPerM: 0.7, // static world layer resolution (capped by worldMaxPx)
      worldMaxPx: 1280, // px: longest side of the world layer canvas
      carDotR: 11, // panel units (the radar panel is 280 units across)
      playerLen: 21, // panel units from the pivot to the arrow tip
      gateR: 15, // panel units: the next gate ring (pulses up to +9)
      pickupR: 7.5,
      hazardScale: 1.8,
    },
    /** Nametags over other cars (ui/hud/Nametags.ts, nametagMath.ts): position + name, no health. */
    nametags: {
      range: 70, // m: no tag beyond this
      fade: 15, // m: the last stretch before range over which the tag fades out completely
      nearAlpha: 0.6, // opacity of a close tag (at or inside nearM): still see-through
      farAlpha: 0.3, // opacity at range - fade: the further the car, the more the road and obstacles show through its tag
      maxTags: 6, // nearest first
      minScale: 0.6, // tags shrink with distance down to this scale
      nearM: 8, // m: full size and nearAlpha at or inside this distance
      lift: 0.6, // m above the car's roof
      occlusionFadeS: 0.15, // s: fade time when the line of sight to the car opens or closes
      touchScale: 0.85, // touch layout font scale
      wreckedAlpha: 0.4, // a wrecked car's tag dims to this
      fontSize: 26, // HUD units (1080p)
    },
    /** Floating damage numbers (ui/hud/DamageNumbers.ts, damageNumberModel.ts): dealt over the struck car, taken over yours. */
    damageNumbers: {
      lifeS: 0.9, // s a number lives after its last hit
      riseM: 1.2, // m it drifts up (world space) over lifeS
      popScale: 1.4, // scale at spawn / on every merge, settling to 1
      popS: 0.12, // s of the pop
      fadeS: 0.3, // s of fade at the end of life
      mergeWindowS: 0.3, // s: Gatling bullets and Darts rockets on one target merge inside this
      waterGapS: 0.2, // s: deep-water ticks keep merging while the gap stays under this
      bigAt: 30, // HP: big tier from here
      smallBelow: 10, // HP: small tier below this
      minShowHp: 0.5, // HP: losses below this are not shown on their own (they still add to a live number or build up)
      pool: 20, // labels built with the HUD
      maxDistM: 200, // m: dealt hits on cars farther than this show nothing
      takenOffsetPx: -40, // HUD px: taken numbers sit this far left of the car's anchor
      liftM: 1.1, // m above the car's roof (just above the nametag) for dealt numbers
      takenLiftM: -0.5, // m above (negative: below) your own car's roof, the chase camera looks down on it; taken numbers rise on screen (fixedRisePx) instead, the chase camera is too close for metres
      jitterPx: 26, // HUD px of sideways spread between numbers
      nearM: 12, // m: full size at or inside this distance
      minScale: 0.6, // size at maxDistM
      edgeMarginPx: 70, // HUD px: edge-clamped numbers stay this far inside the screen
      fixedBottomPx: 230, // HUD px above the bottom edge: where taken numbers pin while the car is behind the camera (Look back)
      fixedRisePx: 50, // HUD px that spot's numbers rise
      touchScale: 0.85, // touch layout font scale
      fontSize: { small: 24, normal: 32, big: 44, wreck: 38, blocked: 30, immune: 28, shield: 22 }, // HUD units (1080p)
    },
    /** The Tab scoreboard (ui/hud/Scoreboard.ts, scoreboardModel.ts) and the server-measured latency column. */
    scoreboard: {
      pingTiers: { good: 60, ok: 120, poor: 200 }, // ms: below good = 4 bars, below ok = 3, below poor = 2, else 1
      refreshHz: 5, // rows are rebuilt at most this often while the board is open
      overviewPx: 320, // grand maps: the full-map overview canvas (square, px)
    },
    /** Kill feed (race/killFeed.ts, ui/hud/KillFeed.ts): "KILLER [icon] VICTIM" lines, top right under the lap / position. */
    killFeed: {
      maxLines: 5, // the oldest line drops off past this
      lifeS: 6, // seconds a line stays
      mineLifeS: 9, // a line with the local player (killer or victim) stays longer
      fadeS: 0.6, // fade at the end of a line's life
    },
  },

  // Car health / damage (src/vehicle/Damage.ts). Sim time, deterministic.
  damage: {
    maxHealth: 100, // [spec]
    // Impacts: the chassis velocity change in one tick beyond what driving can do (braking is ~0.3 m/s per
    // tick) is a crash. damage = (dv - impactThreshold) * impactScale.
    impactThreshold: 7, // m/s per tick (was 5: bumps and scrapes up to ~60 km/h head-on now cost nothing)
    impactScale: 2.2, // HP per m/s above the threshold (was 4)
    // Crash limits (CarHealth.impact, crashLimit): one crash never wrecks a healthy car, and only a hard crash wrecks at all.
    //  - every crash tick inside a `windowS` stretch (a crash spread over a few ticks, a grind along a wall) shares one
    //    budget of `maxHp` hit points (before armour);
    //  - a crash smaller than `hardDv` (m/s per tick; ~110 km/h head-on into a wall) cannot take health below `softFloorHp`
    //    or the engine part above `softEngineMax`: scraping and bumping can hurt but never wreck.
    crash: {
      maxHp: 55,
      windowS: 0.4,
      hardDv: 20,
      softFloorHp: 15,
      softEngineMax: 85,
    },
    missileDamage: 45, // [spec] per direct hit / blast (v22: was 35)
    // Tumble after a missile hit is not a second crash: until the car has sat settled (4 wheels grounded and upright)
    // for settleSeconds, or maxSeconds have passed, impact damage and its part damage are x crashFactor.
    knock: {
      // v22: 0.35 (was 0.05): a car thrown into scenery or onto its roof gets hurt, and that crash damage is credited to the
      // hitter (CarHealth knock source). The crash limits (crash.maxHp per window, softFloorHp) still apply.
      crashFactor: 0.35,
      roofHp: 12, // v22: flat HP once per knock when the knocked car touches the ground upside down / on its side (credited to the hitter)
      roofUpY: 0.3, // body up.y below this at the touchdown counts as a roof / side landing
      settleSeconds: 0.5, // [spec]
      maxSeconds: 3, // [spec]
      // Knock slide (weapons v7): a blast hit drops the tyres' lateral grip to gripMul, recovering linearly over gripRecoverS
      // (counted while the car is on the ground), so the push carries the car across the road instead of the tyres killing
      // it in a few ticks. Rocket hits (darts, hornet) get the weaker, shorter one.
      gripMul: 0.25, // v22 (was 0.3)
      gripRecoverS: 0.7,
      rocketGripMul: 0.55,
      rocketRecoverS: 0.35,
    },
    wreckSeconds: 2.0, // [spec] wrecked -> respawn (player: last passed checkpoint, dummies: their spot; v22: was 2.5)
    // v22: a wrecking car explodes (weapons/blast.ts detonate with the wreck as owner): a shove + splash HP on the cars
    // around it, credited to whoever got the KO. Chain reactions in packs.
    wreckBlast: { impulse: 7000, upFraction: 0.5, radius: 7, splashFactor: 1, hp: 12, fxScale: 0.8 },
    // Per-part damage (src/vehicle/Damage.ts). Parts are 0..100 each, order fl, fr, rl, rr, front, rear, engine.
    // A hit still costs the HP pool as above; the same hp is spread over the parts it struck:
    // part += hp * weight * gain. Engine at 100 wrecks the car like health 0.
    parts: {
      hitGain: 1.6, // [spec] crashes: part damage per HP of the hit (x the hit-table weight)
      missileGain: 1.6, // [spec] direct missile hits (v22: was 1.4)
      waterEnginePerSecond: 70, // [spec] engine damage/s while deeper than water.damageDepth
      belowNormalY: 0.7, // a contact whose normal is this vertical (car frame) is a hit from below: the 4 wheels
      // Weights per 45 degrees in the car frame (0 = struck at the front, 90 = right, 180 = rear, 270 = left),
      // blended linearly between rows; columns fl, fr, rl, rr, front, rear, engine. Contact points are normalised
      // by the box half extents, so a corner reads 45 degrees.
      hitTable: [
        [0.05, 0.05, 0, 0, 0.55, 0, 0.35], // 0 front
        [0, 0.45, 0, 0, 0.35, 0, 0.2], // 45 front-right
        [0, 0.45, 0, 0.45, 0.05, 0.05, 0], // 90 right
        [0, 0, 0, 0.5, 0, 0.5, 0], // 135 rear-right
        [0, 0, 0.1, 0.1, 0, 0.8, 0], // 180 rear
        [0, 0, 0.5, 0, 0, 0.5, 0], // 225 rear-left
        [0.45, 0, 0.45, 0, 0.05, 0.05, 0], // 270 left
        [0.45, 0, 0, 0, 0.35, 0, 0.2], // 315 front-left
      ] as readonly (readonly number[])[],
      // Handling at full damage of a part (every effect is linear in damage, so these are also the caps)
      wheelGripLoss: 0.25, // wheel: x(1 - this) lateral grip and mu
      wheelDrag: 0.05, // wheel: extra rolling drag, x the wheel's load (pulls toward that wheel)
      frontWheelPull: 0.025, // front wheel: steering offset toward its side, fraction of the max steer angle
      frontWheelWobble: 0.02, // front wheel: steering wobble amplitude, fraction of the max steer angle
      engineDriveLoss: 0.35, // engine: x(1 - this) engine force
      engineTopSpeedLoss: 0.22, // engine: top speed 190 -> 148 km/h
      engineBoostLoss: 0.3, // engine: boost force
      engineBoostMaxLoss: 0.12, // engine: boost top speed 250 -> 220 km/h
      frontSteerSpeedLoss: 0.35, // front: steering response (steerSpeed)
      frontSteerAngleLoss: 0.08, // front: max steering angle
      rearGripLoss: 0.2, // rear: rear lateral grip
      rearMuLoss: 0.09, // rear: rear peak grip (mu)
      rearTractionLoss: 0.1, // rear: engine force (traction)
      // looks
      engineSmokeStart: 35, // hood smoke above this engine damage, thicker toward 100
      wheelCamber: 0.14, // rad of wheel tilt at full wheel damage
      wheelWobble: 0.06, // rad of spin-axis wobble at full wheel damage
    },
    // Body damage zones (src/vehicle/bodyDamage.ts, v35): what the car looks like. Presentation only: never read by handling.
    // A hit adds to a zone: lost / maxHealth * 100 * weight * gain (lost = the health the car really lost, after shields and armour).
    body: {
      gain: 2.6, // one Seeker (45 HP) in the nose of a 100 HP car = front level 6: bumper and hood off (steps: vehicle/bodyDamage.ts BODY_LEVEL_AT)
      centreWeight: 0.6, // share of the struck 45 degree sector at its centre
      neighbourWeight: 0.2, // share of each of its two neighbours (the three sum to 1)
      // The deformer (carBody/deform.ts, v35 WP3): what a level looks like. Tables are indexed by level 0..7.
      deform: {
        capEndM: 0.26, // m: most a nose, a tail or a corner is crushed
        capSideM: 0.1, // m: most a door or flank is pushed in
        capRoofM: 0.08, // m: most the roof is pushed down
        crush: [0, 0, 0.08, 0.22, 0.4, 0.58, 0.78, 1], // share of the cap that the whole end moves back
        pleatM: [0, 0, 0.012, 0.04, 0.08, 0.11, 0.17, 0.21], // m: height of the buckling folds of an end
        sideDepthM: [0, 0, 0.055, 0.075, 0.09, 0.1, 0.1, 0.1], // m: depth of the hollow beside a door crease
        dentM: [0, 0, 0.025, 0.04, 0.05, 0.056, 0.06, 0.065], // m: depth of a pressed dent
        roofCrease: [0, 0, 0.5, 0.65, 0.8, 0.9, 1, 1], // share of the roof cap
        hang: { bumperDropM: 0.1, bumperPitchRad: 0.04, mirrorRad: 0.95, exhaustRad: 0.6 }, // a hanging bumper drops one end this far
        crushLengthM: 1.15, // m behind the nose over which the front crush fades out (the tail uses 0.65 of it)
        sideLengthM: 0.3, // m into the flank over which a side hit fades out
        tyreFadeM: 0.35, // m round a tyre over which the push fades to nothing (no vertex ever reaches the tyre)
        tyreMarginM: 0.015, // m kept between the body and a tyre (steered front wheels included)
        glassGuardM: [0.03, 0.18], // m from glass over which folds and dents fade in
        lightGuardM: [0.03, 0.14], // m from a light or a plate over which they fade in, below level 5 (from 5 metal may cover them)
        sheetInsetM: 0.03, // m: an uncovered window sheet sits this far behind the metal (fades to nothing at the window's edge)
        splitDeg: [24, 11], // degrees: paint corners split only where the test normals of the triangles round them differ more than this (base, dense)
        dentCount: 2, // dents per end zone (the second shows from level 3)
        endBow: 0.35, // the nose's corners are crushed this much less than its middle (a V: the beam behind it bends)
        angleStretch: 1, // 1 = sector angles measured on the car's plan stretched to a square (corners at 45 degrees)
      },
    },
    // Water (maps with terrain.waterLevel; no wall at the shore any more)
    water: {
      dragStart: 0.25, // m of water under the car before the drag starts (shallows are just splashy)
      drag: 1.6, // 1/s speed decay per metre of depth (capped at 1 m), engine power fades the same way
      damageDepth: 0.6, // [spec] m: deeper than this the engine floods
      damagePerSecond: 80, // [spec] HP/s while deeper than damageDepth
    },
  },

  // Wreck respawn on the road and spawn protection (docs/PLAN-v28-respawn.md). Sim data: track/roadAnchor.ts.
  // Course phases (MapDefinition.phases, v31 WP4a, src/race/CoursePhases.ts).
  phases: {
    blockadeHeight: 1.1, // m: the blockade collider (cones / barriers / debris) stands this high
    blockadeDepth: 2.2, // m: its extent along the road
    clearM: 1.0, // m the bots keep from a closed lane's edge
    lineClearM: 1.8, // m the racing line keeps from a closed lane's edge (a car's half width plus a gap)
  },

  respawn: {
    edgeMarginM: 1.5, // m kept from the road edge: an anchor needs this much road beside it, a respawn is clamped inside it
    backM: 8, // m a respawn is moved back along the road from the anchor (out of the blast / fire that wrecked it)
    maxBackM: 60, // m the back-off may grow to while the spot is blocked
    clearM: 4, // m a respawn keeps from another car (centre to centre)
    hazardClearM: 3, // m a respawn keeps from a mine / spike strip / oil slick / barrier, and from an ice hole's rim
    gateSlackM: 30, // m an anchor may lie beyond the next gate (a gate is passed a moment after the car crosses it)
    startBackM: 60, // m before the start line the first gate interval begins (the grid is behind the line)
    maxWaterM: 0.3, // m of water under the car above which it is not "on the road" (no anchor)
    deckTolM: 2.5, // m the car may sit above / below the road surface of its waypoint and still count as on that deck
    protectS: 2.0, // s of spawn protection after a wreck respawn
    underM: 3, // m under the terrain at which a car has left the world and is put back on the road (a safety net, no wreck)
  },

  // Breakable ice on frozen lakes (docs/PLAN-v8-snow.md WP2b). Sim data: race/IceHoles.ts.
  ice: {
    holes: {
      radius: { missile: 3.5, mine: 3.0, rocket: 1.6, hornet: 0 }, // m per blast kind (0 = crack decal only)
      surfaceReach: 1.2, // m: a blast further above the ice than this does not break it
      crackS: 0.4, // s of cracking before the hole opens (the ice still holds)
      freezeMinS: 5, // s, a hole closes in [freezeMinS, freezeMaxS] ...
      freezeMaxS: 10,
      freezePerRadius: 2.6, // ... base freeze seconds per metre of radius (missile ~9, mine ~8, dart 5 by the clamp), plus jitter
      freezeJitterS: 1, // +- s of seeded jitter
      sinkMargin: 0.3, // m: a car sinks when its centre is this far inside the current radius
      sinkWreckS: 1.2, // s after a car is sunk until it is wrecked ("drowned")
      maxHoles: 12, // open / freezing holes at once (also the shader uniform array size)
      fastCloseS: 1, // s: the oldest hole closes this fast when a new one exceeds maxHoles
      openHoldFrac: 0.3, // share of freezeS the hole stays at full radius before it starts to freeze over
      decalRadius: 1.1, // m: size of the crack decal a radius-0 blast (Hornet) leaves (look only)
      scarS: 45, // s the dark scar of a closed hole stays on the ice (look only)
      scarSlots: 4, // closed holes (the newest) the ice shaders keep drawing as scars
      propSunkM: 0.6, // m: a barrier that fell this far below the ice is removed
      rimMinDropMs: 1.5, // m/s: a skimming car that bangs onto the far rim this fast downward gets the rim boom
      sunkDropM: 0.4, // m: a car whose root has dropped this far below its resting height on the ice is sunk (it cannot skim out any more)
    },
  },

  // Weather (render only, effects/Snowfall.ts: a full-screen post-process, see snowMath.ts).
  weather: {
    snow: {
      layers: { off: 0, low: 4, high: 7 }, // depth layers per graphics setting (each a hashed flake grid on a plane facing the camera)
      zNear: 1.5, // m, view depth where a layer wraps (flakes fade out before it)
      zFar: 40, // m, view depth a wrapped layer re-enters at (fades in)
      fadeNear: 2.5, // m, fade-out band at the near end
      fadeFar: 9, // m, fade-in band at the far end
      cell: 1.1, // m, flake grid cell size on a layer's plane
      presence: 0.55, // share of the cells holding a flake at density 1 and the high layer count
      fallSpeed: 1.4, // m/s
      swayMps: 0.35, // m/s, peak side-to-side gust drift per layer
      streakKmh: 120, // car speed at which flakes are fully stretched into streaks
      shutterS: 0.05, // s of motion a full-speed streak covers
      maxStreakCells: 2, // the streak is clipped to this many cells (the shader samples 3 cells along it)
    },
    // Rain (v31 WP5, effects/Rainfall.ts, rainMath.ts): the same layered overlay as the snow, with thin fast streaks, plus lens droplets.
    rain: {
      layers: { off: 0, low: 3, medium: 5, high: 7 }, // depth layers per graphics setting
      zNear: 1.2, // m
      zFar: 32, // m
      fadeNear: 2, // m
      fadeFar: 8, // m
      cell: 0.9, // m, streak grid cell
      presence: 0.5, // share of the cells holding a drop at intensity 1 and the high layer count
      dropRadius: 0.0065, // m, streak half-width (a thin line)
      fallSpeed: 9, // m/s
      swayMps: 0.2, // m/s, gust drift per layer
      shutterS: 0.035, // s of motion a full-speed streak covers
      minShutterShare: 0.5, // share of shutterS at rest
      maxStreakCells: 2.5,
      alpha: 0.42, // peak streak opacity (before the layer and fog fades)
      lens: {
        buildPerSec: 0.12, // x intensity: lens wetness gained per second at rest
        blowKmh: 90, // km/h at which the airflow blows the droplets off
        blowPerSec: 0.45, // lens wetness lost per second at blowKmh (scales with speed)
        refract: 0.022, // refraction offset of a droplet (fraction of the screen height)
        sizeMin: 0.012, // droplet radius, fraction of the screen height
        sizeMax: 0.034,
        dryPerSec: 1.5, // wetness lost per second inside a tunnel (it dries off)
      },
      // A rainbow opposite the sun (maps with weather.rain.rainbow): a few lines in the rain overlay's shader, no pass of its own
      rainbow: {
        alpha: 0.34, // peak brightness added at strength 1 (display space)
        secondary: 0.28, // x the primary: the faint outer bow with its colours reversed
        inner: 0.035, // brightening of the sky inside the bow
        nearM: 70, // m: nothing nearer than this shows the bow (it hangs in the rain beyond) ...
        farM: 260, // ... and it is at full strength from here on
        maxSunDeg: 40, // degrees: with the sun higher than this the bow is below the horizon ...
        fadeDeg: 10, // ... and it fades in over this many degrees below that
        fullRain: 0.35, // rain intensity from which the bow is at full strength
      },
    },
    // wet-road look: the hub's `rain` (0..1) darkens and glosses the asphalt, puddles appear (scenery/TrackShadingPlugin.ts)
    wet: {
      puddleAmount: 0.5, // default share of the open road under water (weather.rain.puddleDensity)
      rippleCell: 1.1, // m, ripple grid
      rippleSpeed: 1.1, // ring growth per second (in cells)
      rippleStrength: 0.55, // normal tilt of a ring
      riseS: 6, // s, the hub's wetness follows the rain this fast (a front arrives gradually)
    },
    // Effects: tyre spray rooster tails, a mist veil behind cars, wet skid marks
    spray: {
      minKmh: 40, // km/h under which a wet car throws no spray
      fullKmh: 170, // km/h of full spray
      rate: 70, // particles/s at full speed and wetness on the high setting
      lowShare: 0.45, // x the rate on the low setting
      mediumShare: 0.75,
      lifeS: 0.9,
      size: 0.55, // m at birth
      growth: 3.2, // x size at death
      up: 1.7, // m/s upward kick
      back: 0.18, // x speed thrown backward
      mistDistM: 35, // m: a car this close ahead of the camera gets the mist veil
      mistAlpha: 0.28, // peak mist opacity at full wetness and speed
    },
    skidWetFadeScale: 0.45, // x the fade-out time of skid marks laid on wet asphalt (they wash away sooner)
  },

  // Online own-car prediction (v20, docs/PLAN-v20-netcode-prediction.md; src/net/Prediction.ts, correctionSmoothing.ts).
  net: {
    prediction: {
      // reconciliation: a server state within these of the predicted one at the same tick needs no replay. Above the
      // restore noise (Havok loses ~2 float32 ulps of the angular velocity on a restore: 3e-5 m typical, a few cm worst
      // case) and the wire rounding (1e-6), below what the eye sees.
      epsPos: 0.005, // m
      epsVel: 0.05, // m/s (linear velocity and the last tick's velocity)
      epsAngVel: 0.05, // rad/s
      epsRot: 0.001, // per quaternion component
      epsOther: 0.01, // every other number of the state (steer, timers, suspension lengths, hit points ...)
      maxReplayTicks: 30, // a replay longer than this snaps instead of blending (0.5 s)
      historyTicks: 150, // ticks of inputs and states kept (2.5 s)
      hardTeleportM: 4, // m: a car that moved this far in one tick was teleported (reset, respawn): no smoothing
      proxyReachM: 90, // m: remote cars inside this square around the own car are carried to their poses for the predicted steps
      deadReckonS: 1, // s: horizon of the remote cars' dead-reckoned collision proxies (arc at the yaw rate, net/predictionWorld.ts; a longer stall freezes them there). Was 0.25: a car frozen at the cap while a link stalled 150 ms+ was 4 m off after 20 ticks, 12 m after 30
      aheadSnapM: 3, // m: an "ahead" jump (the client stalled and the server state is ahead of our newest tick) beyond this snaps instead of blending: it is lost time, not an error
      leadMarginBonus: 2, // ticks added to the input lead when predicting (the latency is hidden, late inputs cost corrections)
      // The input clock (v21 WP1, src/net/inputClock.ts): the predicted car's ticks run off a fixed-step accumulator fed by the frame
      // dt (like offline), and the input lead is held by time dilation instead of tick jumps.
      clock: {
        maxDilation: 0.05, // the clock runs at most 5% fast / slow to move the car's input position to where the lead asks for it
        gain: 0.02, // dilation per tick of (low-passed) error: saturates at 2.5 ticks; a smaller error decays with a ~0.8 s time constant (slow on purpose: a slowly changing 1-2% is invisible, a rate that follows the clock's noise is not)
        errorTauS: 0.15, // s: low-pass on the error before the gain (the server-tick estimate carries ms noise and slews)
        jumpTicks: 12, // behind by more than this (or a frame this long) is a stall: sample the due keys at once (v20 behaviour, keeps the WP5 stall catch-up)
        holdTicks: 18, // ahead by more than this: stop sampling until the server catches up (inputs would leave its future window); less than this only slows the clock
        leadSlack: 0.5, // ticks added to the fractional lead (v20 rounded RTT/2 up: half a tick on average), so the average lead is unchanged
      },
      // Near cars (v20 WP3, src/net/nearCars.ts): the nearest remote cars are simulated forward on the own car's timeline.
      near: {
        // "forwardSim": dynamic bodies stepped with the own car from the newest snapshot, their last applied input repeated;
        // "deadReckon": the WP2 behaviour (kinematic proxies at dead-reckoned poses, drawn interpolated). A/B for netsim.
        // "continuous" (v21 WP2): the same dynamic bodies, never rewound: each snapshot's error of the car's history at its tick is
        // added to the body (history delta), a joint replay ("reseed") only for an error over reseedM or a lasting flag mismatch.
        mode: "continuous" as "continuous" | "forwardSim" | "deadReckon",
        reseedM: 3, // m: continuous mode re-seeds (a joint replay from the wire) when the position error at a snapshot's tick is over this
        reseedVertM: 1, // m: ... or when the vertical position error is over this (the delta is horizontal only: height, roll and pitch stay with the car's own ground contact)
        reseedVertMps: 8, // m/s: ... or the vertical velocity error
        reseedTiltRad: 0.4, // rad: ... or the roll / pitch error (a flipped or tilted car)
        contactM: 5.5, // m: continuous mode re-runs the own car with the near cars from the server state (a joint replay per snapshot, as forwardSim does) while a near car's centre is within this of the own car's (cars are ~4.5 m long) ...
        contactHorizonS: 0.3, // s: ... or would be after closing at the current speed for this long
        reseedFlagSnaps: 4, // continuous mode re-seeds when the wire's drift / boost flags disagree with the local car's for more than this many snapshots in a row
        count: 3, // K nearest remote cars (RaceSessionOptions.nearCars lowers it on phones: app/mobilePerf.ts)
        enterM: 60, // m: a car closer than this enters the near tier
        swapM: 15, // m: in a full tier a newcomer this much nearer than the farthest member takes its place
        contactReachM: 12, // m: ... and a newcomer within this of the own car takes the place of the member that threatens it least when it is contactSwapM more threatening (a car about to touch it: the one ahead on a start grid)
        contactSwapM: 2, // m: ... threat = distance less the closing speed times contactHorizonS; this margin keeps two cars about equally far from swapping places back and forth
        contactDwellTicks: 30, // ticks (0.5 s): a contact swap takes no place that changed hands, and lets no newcomer in that left, within this (threat alternates by metres per tick between two cars racing nose to tail)
        leaveM: 75, // m: a near car farther than this leaves it (hysteresis)
        halfLifeScale: 1.5, // the near cars' render corrections fade this much slower than the own car's
        tierBlendS: 0.25, // s: the drawn pose blends over this long when a car changes tier
        tierHalfLifeScale: 0.5, // the render correction of a tier change fades this much faster than the own car's
        boostAssumedS: 0.6, // s of boost assumed left when a snapshot says the car is boosting (the wire has no timer)
        missileLeadMaxTicks: 24, // ticks: a missile locked on the own car is drawn at most this far along its path, up to the car
        maxStateAgeTicks: 90, // a near car is not simulated from a snapshot older than this (a stalled link)
      },
      // Instant feedback for weapons and pickups (v20 WP4, src/net/predictedFire.ts): the client plays the press at once and
      // the server's result takes over.
      fire: {
        matchTicks: 4, // a server projectile matches a predicted shot whose launch tick is within [-1, +this] of the snapshot's tick
        fizzleTicks: 3, // a shot fizzles when a snapshot this many ticks past its launch tick shows no projectile of its kind (the first snapshot after the launch has it)
        fizzleMaxS: 1.2, // s: a predicted shot with no match (and no snapshot past its launch window to say so) fizzles after this
        handoverHalfLifeS: 0.045, // s: the offset between the predicted and the server's visual fades with this half-life (~150 ms to gone)
        holdMaxS: 0.35, // s: a matched visual whose server projectile ended waits at its last pose for the rendered explosion this long
        fxTtlTicks: 150, // ticks: a predicted flare / drop puff waits this long for the server's event of it (to swallow it)
        rollGraceTicks: 4, // ticks past the press before an item box the server did not take counts as refused
        rollMaxTicks: 120, // ticks: a predicted pickup that no snapshot resolved is undone after this (stalled link)
        rollStepS: 0.07, // s per icon of the HUD roll
      },
      // render correction (what the replay moved the car by) fades with wall time
      smoothing: {
        halfLifeS: 0.12,
        fastHalfLifeS: 0.06, // below fastBelowM
        fastBelowM: 0.05, // m (rotation counts as angle x 2 m)
        clearBelowM: 0.0002,
        snapAngleRad: 1.2, // a rotation offset beyond this is not blended
        lever: 2, // m: the lever that turns a rotation offset into a position-like error
      },
    },
  },

  // Race flow (src/race/RaceClock.ts). All sim time.
  race: {
    countdownSeconds: 3, // 3-2-1, then GO
    goBannerSeconds: 0.8, // "GO!" stays up this long after the start
    finishDelaySeconds: 4, // player finished -> onFinished (scoreboard) after this
    resultsToLobbySeconds: 8, // online: the results (scoreboard) stay up this long, then everyone is back in the lobby
    // v0.48 (src/race/raceEnd.ts): a race with bots ends when every racer is done; the finished humans spectate. A bot
    // that never gets there is not waited for longer than this after the last human was done (race seconds, sim time).
    botWaitS: 150,
    // v0.48: after the results the next race starts by itself on the next map. Offline: the results screen counts this
    // long, then loads it; online: the lobby counts this long after the results returned everyone there, then the server starts it.
    nextRaceSeconds: 10,
    // Online only (ServerRace -> RaceSessionOptions.idleRetire, src/race/activity.ts): a human racer who has not
    // finished is retired (DNF) when idle or stalled, so an idle player cannot hold the race and the lobby open while a
    // slow one who keeps driving is never cut off. Race seconds, sim time. Offline races always wait for the player.
    idle: {
      idleS: 20, // no fresh non-neutral input for this long (frozen while wrecked): retired
      noProgressS: 90, // no new checkpoint gate for this long (frozen while wrecked): retired
      graceAfterGoS: 10, // nobody is retired before this race time (slow starters, a late tab)
      // client only (src/race/idleWarning.ts, the client's own estimate of the server's clocks): the HUD warns this
      // many seconds before the retirement ("DRIVE OR YOU WILL BE RETIRED IN 7")
      warnS: 10,
      // what counts as driving (generous: any button counts): a pedal above this, steer beyond this dead zone
      pedalThreshold: 0.05,
      steerDeadZone: 0.15,
    },
    coolDownSpeedFactor: 0.6, // cool-down autopilot speed after the finish, x autopilot target speed
    // Start grid (Track.gridSpot, 2+ racers; one racer starts at map.spawn): two cars per row, behind the spawn.
    // Sized for the biggest class (Bulwark, 2.0 x 4.8 m) on the narrowest road.
    grid: {
      rowSpacing: 8, // m between rows (>= max car length 4.8 + 2.5)
      lateralOffset: 1.8, // m left/right of the spawn lateral (>= max half width 1.0 + 0.6 gap; 1.6 m between cars)
      stagger: 4, // m the right-hand car of each row sits further back (half a row)
    },
    botSpeedStep: 0.04, // browser ?racers=N: each further bot targets this fraction less autopilot speed
    // Checkpoint gates (src/race/Checkpoints.ts)
    checkpoints: {
      // Gates per lap besides the start/finish line: round(length / metresPerGate), clamped to [minGates, maxGates]
      // (a circuit gets a handful, a grand map one every ~700 m). Evenly spread, each snapped to the sharpest corner nearby (corner cuts).
      metresPerGate: 700,
      minGates: 3,
      maxGates: 30, // was 5: a long lap (Five Boroughs 16.7 km) then had ~2.8 km between gates, and Reset goes to the last one
      apexSnap: 0.3, // a gate may move up to this fraction of the even spacing toward a corner apex
      apexCurvature: 1 / 90, // 1/m, only corners tighter than this attract a gate
      margin: 8, // m beyond the road edge on each side
      heightWindow: 4, // m above/below the road height (separates the decks of a crossover)
      openSkyAbove: 12, // m above a gate with no other road level over it (a car thrown up by a blast still passes it)
      wrongWaySeconds: 1.5,
      // The next gate as a big translucent globe (race/CheckpointGates.ts, effects/checkpointGlobeShader.ts); presentation only.
      globe: {
        radiusPad: 1.5, // m added to the road half width
        radiusMin: 6,
        radiusMax: 14,
        lift: 0.25, // centre height above the road, in radii
        bodyAlpha: 0.025, // the nearly clear middle
        rimAlpha: 0.5, // the fresnel rim
        bandAlpha: 0.16, // the glow where the globe meets the road
        rimGain: 1.5, // HDR boost of the rim colour (bloom)
        popSeconds: 0.45, // the passed globe expands and fades
        popScale: 1.35,
        fadeRadii: 1, // fades out as the camera comes within this many radii of the surface (and inside)
      },
      // Early "missed checkpoint" detection for the view car (race/missedGateWatch.ts); presentation only, the sim flag is unchanged.
      missedWatch: {
        pastM: 6, // m past the gate (along the lap) before it counts as missed
        holdS: 0.25,
        holdJumpS: 1, // hold when the arc jumped (a shortcut, another road deck)
        arcJumpM: 40,
        backM: 3, // back this far before the gate clears the flag
        teleportM: 20, // a position jump this big is a respawn: reset
        maxLapFraction: 1 / 3,
      },
    },
  },

  input: {
    gamepadDeadzone: 0.15, // left-stick X below this is ignored, the rest rescaled to 0..1
    resetConfirmS: 3, // reset (R / pad Y / touch RESET) needs a second press within this many seconds (input/resetConfirm.ts)
    /** Touch controls (input/touchMath.ts, input/TouchControls.ts). Sizes are css px unless noted. */
    touch: {
      stickRadius: 70, // thumb travel for full deflection
      deadzone: 0.08, // fraction of the radius ignored on X
      steerCurve: 1.6, // exponent applied to the rescaled X (>= 1: finer around the centre)
      reverseConeDeg: 50, // Joystick scheme: within this many degrees of straight down the stick is full brake / reverse
      forwardConeDeg: 100, // ...within this many degrees of straight up (includes sideways and a little below) full gas
      pedalBlendDeg: 15, // each pedal fades out linearly over this many degrees at the edge of its sector (no step)
      pedalDeadzone: 0.12, // fraction of the radius ignored for the pedal amount (Joystick) and the lift (Pedals)
      pedalCurve: 1.2, // exponent on the rescaled distance (Joystick pedal amount; >= 1: finer near the centre)
      liftFull: 0.8, // Pedals scheme: pulling the stick down to this fraction of the radius lifts the throttle fully
      pedalMin: 0.35, // Pedals scheme: brake amount at the bottom of the BRAKE pedal (the top is 1)
      pedalDriftSteer: 0.3, // Pedals scheme (Brake + steer): |steer| at or above this makes a BRAKE press at speed a powerslide
      pedalHeight: 1.4, // Pedals scheme: BRAKE pedal height in DRIFT button diameters (its width is one diameter)
      grabRadius: 1.6, // a touch grabs the fixed stick only within this many stick radii of its centre
      sensitivityRange: [0.5, 1.5], // steering multiplier
      buttonScale: { s: 0.85, m: 1, l: 1.2 },
      edgeMargin: 24, // clear of the left edge (iOS back swipe)
      defaultStickX: 0.16, // fixed stick centre (fraction of width, from the stick side)
      defaultStickY: 0.68, // (fraction of height)
      driftSizeVmin: 24,
      itemSizeVmin: 20,
      smallSizeVmin: 12,
      gapVmin: 2, // space between the corner buttons and to the screen edges
      hapticMs: 12,
      coachHideAfterGoS: 1.5, // the first-race coach labels hide this long after GO
      opacityRange: [0.3, 1],
      reconcileRadius: 120, // css px: a tracked pointer further than this from every live touch is stale (lost pointerup) and is dropped
    },
    /** Gamepad rumble (v41: input/rumbleMix.ts, rumbleEvents.ts, rumbleDriver.ts). Presentation only: nothing here reaches the sim. */
    rumble: {
      levels: { off: 0, low: 0.45, high: 1 }, // UserSettings.vibration -> output scale
      cap: 0.9, // no motor goes above this
      knee: 0.6, // below this the sum of all sources is linear, above it eases into the cap
      attackFloorS: 0.025, // no pulse rises faster than this (no click)
      smoothS: 0.04, // continuous channels ease to their level with this time constant
      quantise: 32, // output steps (the driver compares cheaply)
      refreshMs: 60, // the driver sends a fresh short effect this often
      durationMs: 90, // each effect lasts this long: a dead tab never leaves the pad buzzing
      minGapMs: 30, // a changed value is sent at once, but not more often than this
      changeEps: 0.03, // a motor must move more than this to be sent early
      giveUpAfter: 3, // consecutive failed playEffect calls on a pad, then no more tries for retryAfterMs
      retryAfterMs: 30000, // a pad that was given up on is tried again after this long
      testMs: 200, // the pulse that plays when the setting changes
      /** One-shot shapes. Strength 0..1 scales strong / weak. attack up, hold, then exponential decay (time constant decayS).
       *  `muteS`: the continuous channels are silent for this long after the pulse starts. `echo`: a second, delayed pulse. */
      kinds: {
        hit: { strong: 1, weak: 0.5, attackS: 0.03, holdS: 0.05, decayS: 0.09, cooldownS: 0.06, muteS: 0.15 },
        spikes: {
          strong: 0.7,
          weak: 0.7,
          attackS: 0.025,
          holdS: 0.03,
          decayS: 0.04,
          cooldownS: 0.1,
          muteS: 0.1,
          echoDelayS: 0.12,
          echoScale: 0.8,
        },
        bullet: { strong: 0.3, weak: 0.5, attackS: 0.025, holdS: 0.0, decayS: 0.03, cooldownS: 0.07, muteS: 0 },
        crash: { strong: 1, weak: 0.7, attackS: 0.025, holdS: 0.04, decayS: 0.1, cooldownS: 0.08, muteS: 0.2 },
        landing: { strong: 0.9, weak: 0.3, attackS: 0.03, holdS: 0.05, decayS: 0.12, cooldownS: 0.2, muteS: 0.15 },
        wreck: { strong: 1, weak: 0.8, attackS: 0.03, holdS: 0.25, decayS: 0.22, cooldownS: 1, muteS: 0.7 },
        blast: { strong: 1, weak: 0.6, attackS: 0.03, holdS: 0.06, decayS: 0.18, cooldownS: 0.15, muteS: 0.3 },
        kick: { strong: 0.8, weak: 0.2, attackS: 0.025, holdS: 0.03, decayS: 0.06, cooldownS: 0.4, muteS: 0 },
        test: { strong: 0.7, weak: 0.7, attackS: 0.03, holdS: 0.12, decayS: 0.05, cooldownS: 0, muteS: 0 },
      },
      /** Continuous channels set every frame (level 0..1): strong / weak weights; `incoming` is a pulse train that rises in rate. */
      channels: {
        scrape: { strong: 0, weak: 0.45 },
        surface: { strong: 0, weak: 0.22 },
        gatling: { strong: 0, weak: 0.5 },
        boost: { strong: 0, weak: 0.3 },
        incoming: { strong: 0, weak: 0.6, hzMin: 2, hzMax: 7 },
      },
      events: {
        damageFullHp: 45, // a hit this big (a Seeker) is full strength; smaller hits scale down to damageMin
        damageMin: 0.25,
        shieldFactor: 0.5, // absorbed HP counts this much
        landingFullVy: 14, // downward m/s for a full-strength landing
        blastReachM: 30, // a blast of scale 1 is felt this far (times its scale)
        blastMin: 0.1,
        scrapeMinSpeed: 4, // m/s, as the audio's scrape loop
        surfaceFullSpeed: 40, // m/s for the full rough-road level
        lockScale: 0.5, // a missile lock rumbles at this share of the Skyhammer warning
        itemTick: false, // a tiny tick when the own item fires (off)
      },
    },
  },

  /** Headless render-cost budgets per preset (max over maps, the `budget:` suite in `npm run sim`, src/debug/budgetChecks.ts). */
  /** Long maps (plan v31 WP7): size classes, tiled terrain, chunked road, scenery and phone profile, sectors and gaps,
   *  the radar zoom, the grand-map pace checks. */
  longMap: {
    /** Lap length classes (m): below `sprintMaxM` sprint, below `circuitMaxM` circuit, else grand (maps/scale.ts). */
    scale: { sprintMaxM: 4000, circuitMaxM: 10000 },
    /** Per scale: default laps for a map without its own, the minimap mode "auto" resolves to on desktop, sectors per lap. */
    scaleDefaults: {
      sprint: { laps: 3, minimap: "fixed", sectors: 0 },
      circuit: { laps: 2, minimap: "fixed", sectors: 3 },
      grand: { laps: 1, minimap: "rotating", sectors: 6 },
    } as Record<"sprint" | "circuit" | "grand", { laps: number; minimap: "fixed" | "rotating"; sectors: number }>,
    terrain: {
      /** Default TerrainTilesSpec.corridor (m) and lodDistances (m, tile centre at drawDistance 1). */
      corridor: 300,
      lodDistances: [800, 1800],
      /** Skirt depth under a tile LOD's edge: this many metres plus this share of the LOD's vertex spacing. */
      skirtBase: 1.5,
      skirtPerCell: 0.35,
      /** Largest trend grid side of a tiled terrain (the single grid caps at 96). */
      trendMaxN: 256,
      /** A tile is not drawn from this camera distance (tile centre, m): the haze hides it. The budget counts tiles to it. */
      cullDistance: 3000,
    },
    /** Per-km budget of a grand map: scenery instances placed over the whole lap per km (measured x 1.05), medium / high. */
    perKm: { "long-test": { medium: 10340, high: 13950 }, "long-haul": { medium: 6000, high: 10720 } } as Record<
      string,
      { medium: number; high: number }
    >,
    /** The road, lines and curbs are built in pieces of about this many metres (frustum culling) on tiled maps. */
    roadChunkM: 250,
    scenery: {
      /** On a grand map no scenery rule reaches further than this from the road (m). */
      maxRoadDistance: 170,
      /** Trees switch to the far impostor beyond this distance on a grand map at drawDistance 1 (Scenery LOD_FAR is 250). */
      impostorFrom: 400,
    },
    /** Reduced-detail profile of a grand map on a phone (app/mobilePerf.ts `grandPhoneProfile`). */
    phone: {
      foliageScale: 0.5,
      terrainMinLod: 1,
      impostorFrom: 200,
      skylineShare: 0.5,
      rain: "low" as const,
    },
    /** Sector times (ui/hud/sectorModel.ts): seconds the split delta stays on screen after a sector line, and the
     *  gap readout (ui/hud/gapModel.ts): the speed floor (m/s) a gap is computed at, and the longest gap shown (s). */
    hud: { sectorShowS: 4, gapMinSpeed: 8, gapMaxS: 99.9 },
    /** The rotating radar's zoom by speed: radius shown (m) at standstill and at `fullSpeed` (m/s), smoothed by `rate` (1/s). */
    radar: { radiusSlow: 140, radiusFast: 420, fullSpeed: 70, rate: 1.2 },
    /** The Tab scoreboard's full-map overview (ui/hud/overviewModel.ts): the drawn lap polyline's point count. */
    overview: { points: 200 },
    /** Sim pace checks on a grand map (debug/aiScenarios): the band per sector against the predicted time. */
    pace: { sectorM: 2500, bandLow: 0.95, bandHigh: 1.15 },
  },

  perfBudget: {
    // WP4: the max over the six maps x 1.05 after the data tuning (the per-map table below is tighter)
    medium: {
      sceneryInstances: 7601,
      sceneryGroups: 156,
      cityMeshes: 115,
      cityBuildings: 587,
      terrainTriangles: 525000,
      shadowCasters: 1032,
    },
    high: {
      sceneryInstances: 16707,
      sceneryGroups: 196,
      cityMeshes: 120,
      cityBuildings: 616,
      terrainTriangles: 525000,
      shadowCasters: 1450,
    },
  },

  /** Battle arena (docs/PLAN-v40-battle-arena.md): lives, match length and spawn rules. */
  arena: {
    defaultLives: 3,
    livesMin: 1,
    livesMax: 9,
    defaultDurationS: 180, // KO race length
    durationMinS: 60,
    durationMaxS: 600,
    capS: 360, // Last car standing: the match ends here, the tie-break decides
    spawnClearM: 8, // m a spawn keeps from any car (centre to centre)
    resetCooldownS: 5, // R (reset to a spawn) is accepted once per this many seconds; no life is lost
    /** v0.61.0: the Last car standing safe zone (`arena/zone.ts`): a circle round the middle of the floor that closes in so the last cars meet.
     *  Whole floor until `startS` (warned `warnS` before), then it shrinks linearly from `startR` (covers the corners) to `endR` over
     *  `shrinkS`; a car outside loses `dps` HP a second (before `damageScale`). The match cap is `capS`. KO races have no zone. */
    zone: { startS: 90, warnS: 15, shrinkS: 150, startR: 114, endR: 34, dps: 6 },
    damageScale: 1.5, // v0.60.1: every hit and crash costs this many times the hit points in an arena (a match is 1-3 minutes: a car must go down in a few hits)
    /** v0.60.1: item weights of an arena box (flat, `ctx.arenaRoll`): the race table is by position, which means nothing in an
     *  arena. Primary weapons that kill are common; items a bot cannot use in a fight (the front items: `Combat.stepArena` leaves
     *  them alone, and one that sits in the front mount blocks a better box) and the shields are rare. Not listed = 1. */
    roll: {
      missile: 1.6,
      darts: 1.4,
      hornet: 1.2,
      gatling: 1.8,
      tailgunner: 0.7,
      skyhammer: 0.9,
      chainshot: 0.5,
      ramplate: 0.25,
      grapple: 0.12,
      flares: 0.5,
      rearguard: 0.45,
      smoke: 0.3,
      boost: 0.55,
      oil: 0.55,
      spikes: 0.55,
      barrier: 0.3,
      mine: 0.55,
    } as Record<string, number>,
  },

  /** Grand Prix (src/race/cup.ts, docs/PLAN-v39-grand-prix.md). */
  cup: {
    /** Points by finishing position 1..8 (fewer racers use the top of the table). */
    positionPoints: [12, 9, 7, 5, 4, 3, 2, 1] as readonly number[],
    koBonus: 1, // per KO
    koCap: 3, // KOs that score per race
    damageBonus: 1, // the most damage dealt in a race
    fastestLapBonus: 1, // the fastest lap of a finisher
    tableSeconds: 20, // the standings screen counts this long before the next race may start by itself (WP3)
    maxCupMinutes: 22, // budget for a cup's clean-lap racing time, checked by unit: cup map budget
    maxGrandMaps: 1,
    /** Cup cash (race/cupCash.ts), x the bots' difficulty multiplier: on top of each race's own pay. */
    cash: { complete: 600, place: [2000, 1200, 700] as readonly number[] },
  },

  /** Per-map budgets (WP4): each map's measured maxima x 1.05, checked in place of `perfBudget` where a map has an entry
   *  (src/debug/budgetChecks.ts). Metric order: instances, groups, city meshes, buildings, terrain triangles, casters. */
  perfBudgetByMap: {
    scrapyard: { medium: [0, 0, 0, 0, 3, 0], high: [0, 0, 0, 0, 3, 0] }, // v40 arena: no scenery or city (the walled yard's set pieces are outside this model: see the draw-call probe in the plan)
    "test-oval": { medium: [4278, 60, 0, 0, 3, 68], high: [10108, 70, 0, 0, 3, 125] },
    "pinewood-ridge": { medium: [7601, 147, 0, 0, 189000, 846], high: [16707, 181, 0, 0, 189000, 1126] },
    "sunset-canyon": { medium: [1699, 110, 0, 0, 215040, 72], high: [3480, 137, 0, 0, 215040, 113] },
    "canal-quarter": { medium: [0, 0, 88, 577, 525000, 125], high: [0, 0, 88, 577, 525000, 134] },
    "skyline-loop": { medium: [0, 0, 115, 587, 336000, 68], high: [0, 0, 120, 616, 336000, 79] },
    "training-grounds": { medium: [1794, 116, 0, 0, 3, 56], high: [4652, 147, 0, 0, 3, 82] }, // v23: the longer lap (WP6); v31 WP14: medium shadow casters 45 -> 56 (measured 55: the world-hazards rails and bluff)
    "frostline-pass": { medium: [5522, 156, 0, 0, 164640, 1032], high: [8449, 196, 0, 0, 164640, 1450] },
    "nyc-landmarks": { medium: [0, 0, 103, 810, 756000, 160], high: [0, 0, 120, 931, 756000, 182] }, // v31 dev map: landmark showcase
    "five-boroughs": { medium: [0, 0, 112, 463, 1213000, 141], high: [0, 0, 143, 580, 1213000, 141] }, // v31: measured x 1.05 with the strip cuts (terrain: the 761 grid over 7.4 km)
    stockholm: { medium: [0, 0, 49, 354, 525000, 113], high: [0, 0, 49, 354, 525000, 124] },
    "thames-reach": { medium: [0, 0, 172, 1190, 1213000, 106], high: [0, 0, 205, 1390, 1213000, 114] }, // v31 dev map: measured x 1.05 (terrain: the 761 grid over 3 km)
    "meridian-international": { medium: [1820, 7, 0, 0, 525000, 16], high: [4600, 8, 0, 0, 525000, 16] }, // v31 airport: measured x 1.05 (the airport meshes are 14 draws + 3 tunnel shells, outside this model)
    "iron-gorge": { medium: [5460, 146, 0, 0, 243000, 504], high: [9320, 191, 0, 0, 243000, 782] }, // v31: measured x 1.05
    "long-test": { medium: [5518, 103, 0, 0, 311500, 645], high: [10310, 136, 0, 0, 311500, 1121] }, // v31 WP7: measured x 1.05; terrain = tiles within 3 km, no frustum test
    "long-haul": { medium: [8758, 116, 0, 0, 267600, 374], high: [16076, 156, 0, 0, 267600, 560] }, // v31 WP13: measured x 1.05
  } as Record<string, { medium: readonly number[]; high: readonly number[] }>,

  /**
   * Upgrades (v37 WP6, docs/PLAN-v37-wp6-upgrades.md; src/vehicle/carTune.ts): per part, the value at stage 0 (stock), 1, 2, 3.
   * Multipliers on the class spec (deltas where named). Stage 3 of every part together stays inside the expert bots' assist (5 % top
   * speed, 6 % engine, 3 % grip), so a maxed car is still matched by the best bots. Engine is smaller than the plan's first guess
   * (+4 % force, +2.5 % top speed, was +6 / +5): with more, the light classes pulled away and the clean-lap spread at all stage 3
   * went over 5 % (`balance: all stage 3`, measured with variants 2026-12-20). Tuned specs never stack with the assist.
   */
  tune: {
    tyres: { grip: [1, 1.01, 1.02, 1.03] }, // x frontMu / rearMu / frontGrip / rearGrip and the wet / ice grip factors
    engine: {
      force: [1, 1.014, 1.027, 1.04], // x engineForce
      topSpeed: [1, 1.008, 1.017, 1.025], // x maxSpeedKmh and boostMaxSpeedKmh
    },
    nitro: {
      fuel: [1, 1.11, 1.22, 1.33], // x boost fuel (pickup amount, cap, HUD bar: through the perk's chargeScale)
      force: [1, 1.03, 1.06, 1.09], // x boostForce
    },
    suspension: {
      spring: [1, 1.04, 1.08, 1.12], // x springStiffness and springDamping
      offRoadGrip: [1, 1.04, 1.08, 1.12], // x offRoad.gripFactor
      landingGrace: [0, 1, 2, 3], // + air.landingGraceDv (m/s per tick)
    },
  },

  /**
   * Cash (v37 WP6b, docs/PLAN-v37-wp6-upgrades.md; src/race/earnings.ts, src/app/Progress.ts): what a race pays and what a
   * part stage costs. A first guess, tuned after playtests: about 4 races per stage (~650 a race), 50 races to max a class.
   */
  cash: {
    finish: 300, // for crossing the line
    dnf: 100, // for a race left unfinished
    position: { max: 700, exponent: 1.3 }, // round(max * ((n - pos) / (n - 1)) ^ exponent): 1st of a full grid = max, last 0
    damage: { perHp: 3, cap: 400 }, // per HP dealt (myStats.dealt), at most `cap`
    ko: { each: 120, maxCount: 5 }, // per wreck credited, at most `maxCount` of them
    clean: { bonus: 100, takenUnder: 25 }, // a finished race with under 25 HP taken
    difficulty: { easy: 0.6, medium: 0.8, hard: 1, expert: 1.2 }, // x every line (bots' difficulty; no bots = 1)
    length: { refS: 60, min: 0.6, max: 2.0 }, // x (race length / refS), clamped
    stageCost: [1200, 2600, 4400], // cash for stage 1 / 2 / 3 of any part of any class
    maxPerAward: 20000, // most one `awardCash` call pays
    keepReceipts: 64, // keys remembered for idempotence
  },
};

export type PerfBudgetMetric = keyof (typeof TUNING)["perfBudget"]["high"];

export type Tuning = typeof TUNING;
