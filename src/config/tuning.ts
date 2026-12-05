// tuning: all handling/physics/weapon numbers in one place for easy tweaking.
//
// Each section has one owning module (see docs/PLAN.md). Owners may change values and add keys
// in their own section. Keys marked [spec] are read by src/debug/scenarios.ts: keep the key,
// and keep the game's behaviour consistent with its value.
// Per-class overrides are loosely typed here (tuning.ts cannot name its own `car` type); vehicle/CarClass.ts resolves
// them and src/debug/unitChecksCars.ts checks every key against TUNING.car.
type ClassOverride = { damage?: { maxHealth?: number; armor?: number; partResist?: number } } & Record<string, unknown>;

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
      kerbRadius: 120, // m, corners tighter than this get kerbs on the inside
      barrierStep: 4, // frames (~m) per barrier collider box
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
    // steering
    maxSteerAngle: 0.52, // rad at low speed
    steerAngleAtTopSpeed: 0.09, // rad at maxSpeed (speed-sensitive steering)
    steerSpeed: 4.5, // how fast the steering angle follows input, 1/s
    // grip
    frontGrip: 9.5, // lateral velocity cancelled per second, per unit of load
    rearGrip: 10.5,
    driftRearGrip: 6, // rear grip while drift is held
    driftMinSpeedKmh: 30, // [spec] `drifting` only reports true above this speed
    downforce: 1.6, // N per (m/s)^2
    angularDamping: 1.2,
    airControlTorque: 0, // none for now
    // boost
    boostForce: 16000,
    boostMaxSpeedKmh: 250, // [spec] hard-ish cap while boosting
    boostFadeTime: 0.6,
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
    driftRearMu: 1.1,
    gripLift: 0.45, // tyre forces act this far above the contact point (less body roll)
    driftBlendRate: 8, // 1/s, how fast rear grip moves between normal and drift
    driftYawRate: 0.7, // rad/s at full steer while drifting (yaw-rate controller target, at >= 20 m/s)
    driftYawGain: 12, // 1/s, strength of that controller (also damps spin-outs)
    driftEngineCut: 0.35, // fraction of engine force lost while sliding (scrubbed speed)
    driftYawMaxAccel: 12, // rad/s^2 cap
    flipRecoverTime: 1.2, // s upside down / on the side and nearly still before the car is flipped back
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
    // Final balance (npm run sim -- balance -v, limit autopilot, measured in src/debug/carScenarios.ts):
    //                              striker  bulwark   wasp   lance
    //   0-100 km/h (s)                2.62     3.11    2.24    2.79
    //   flat top speed (km/h)          190      182     179     205
    //   skidpad lateral (m/s^2)       21.5     20.7    21.6    18.4   (best of a 40..100 km/h sweep, steer held)
    //   100-0 km/h braking (m)        19.6     19.3    18.4    18.8
    //   boosted peak (km/h)            250      236     238     266
    //   off-road top speed (km/h)      110      115     125      95
    //   missile knock-up (m)          1.42     1.09    2.10    1.55
    //   wall 80 km/h HP lost           40       58      59      71
    //   effective HP (hp / armor)     100      133      86      92
    //   missiles to wreck                3        4       3       3
    //   clean lap oval (s)           27.75    28.90   27.65   28.95
    //   clean lap pinewood (s)       69.75    72.75   71.45   70.70
    //   clean lap canyon (s)         71.10    74.15   73.80   71.05
    //   under fire, model (s): oval 34.9 / 34.8 / 35.9 / 36.7, Pinewood 76.1 / 77.9 / 78.7 / 77.5,
    //   Canyon 80.0 / 81.5 / 84.0 / 80.6 (striker / bulwark / wasp / lance; spreads 5.3%, 3.5%, 5.0% vs the 6% limit)
    // Under fire is an expected-cost model, not a simulated lap (simulated laps after hits are chaotic): clean lap +
    // hits per lap (3) x mean HP lost per hit / HP pool x the map's wreck cost (see expectedUnderFire in
    // src/debug/balanceMath.ts). The HP pools above (bulwark 120, wasp 76, lance 97 with armor 0.9 / 0.88 / 1.05)
    // were set so that model lands inside 6% with bulwark in the top two and lance in the bottom two.
    // 0-100 is physics: ~ 28 / (engineForce / mass), so Striker's 13000 N / 1200 kg is 2.6 s (the old "3 s" note on
    // car.engineForce was wrong). Clean laps stay within 5% per map. The wall-hit numbers: Striker's contact is
    // resolved over two ticks (peak dv 16 m/s) while the other three stop in one (21-22 m/s), so Striker looks
    // tougher there than its numbers say; among the new classes the Bulwark loses the least HP (armor 0.9).
    // Bulwark is exempt from the "fastest or second on at least one map" balance rule: Striker beats it on 0-100, top
    // speed and grip, so on a limit-autopilot lap it cannot be better than third. It must still stay inside the 5%
    // clean-lap spread and not be last on all three maps.
    // Striker: the all-rounder, today's base `car` values (no overrides).
    striker: {} as ClassOverride,
    // Bulwark: heavy brawler. Biggest health pool (most effective HP), resists part damage, strong brakes, barely
    // moves when hit; the worst cornering of the heavies, slowest launch (3.1 s) and
    // slowest clean lap on average; it pays back in durability (armor 0.9, 120 hp, most effective HP, least HP lost in a crash).
    bulwark: {
      width: 2.0,
      height: 1.0,
      length: 4.8,
      wheelBaseHalf: 1.48,
      trackHalf: 0.88,
      wheelRadius: 0.37,
      mass: 1500,
      centerOfMassY: -0.38,
      springStiffness: 75000,
      springDamping: 6500,
      suspensionTravel: 0.22,
      maxSpeedKmh: 182,
      engineForce: 13750,
      brakeForce: 28000,
      reverseForce: 8700, // x mass / 1200
      engineBraking: 4500, // x mass / 1200
      frontMu: 1.46,
      rearMu: 1.56,
      downforce: 2.1,
      maxSteerAngle: 0.48,
      steerAngleAtTopSpeed: 0.085,
      steerSpeed: 3.8,
      yawInertiaScale: 1.05,
      driftRearMu: 1.05,
      driftEngineCut: 0.4,
      driftYawRate: 0.6,
      offRoad: { gripFactor: 0.75, maxSpeedKmh: 115 },
      boostForce: 20000,
      boostMaxSpeedKmh: 236,
      damage: { maxHealth: 120, armor: 0.9, partResist: 0.75 },
    },
    // Wasp: light and agile. Best grip, steering, launch and off-road pace; low top speed and weak boost, soft on
    // crashes (small pool, parts break a bit easier).
    wasp: {
      width: 1.78,
      height: 1.0,
      length: 3.9,
      wheelBaseHalf: 1.22,
      trackHalf: 0.78,
      wheelRadius: 0.32,
      mass: 950,
      centerOfMassY: -0.32,
      springStiffness: 50000,
      springDamping: 4300,
      suspensionTravel: 0.24,
      maxSpeedKmh: 179,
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
      driftRearMu: 1.15,
      driftEngineCut: 0.3,
      driftYawRate: 0.8,
      offRoad: { gripFactor: 0.82, maxSpeedKmh: 125 },
      boostForce: 13500,
      boostMaxSpeedKmh: 238,
      damage: { maxHealth: 76, armor: 0.88, partResist: 1.1 },
    },
    // Lance: fast and fragile. Highest top speed and boost speed, strong downforce, poor off-road; low health,
    // takes extra missile/crash damage and parts break easily.
    lance: {
      width: 1.98,
      height: 0.8,
      length: 4.6,
      wheelBaseHalf: 1.4,
      trackHalf: 0.86,
      wheelRadius: 0.35,
      mass: 1100,
      centerOfMassY: -0.4,
      springStiffness: 62000,
      springDamping: 5600,
      suspensionTravel: 0.16,
      maxSpeedKmh: 205,
      engineForce: 11200,
      brakeForce: 21000,
      reverseForce: 6400, // x mass / 1200
      engineBraking: 3300, // x mass / 1200
      frontMu: 1.23,
      rearMu: 1.33,
      downforce: 2.6,
      maxSteerAngle: 0.5,
      steerAngleAtTopSpeed: 0.075,
      steerSpeed: 4.2,
      yawInertiaScale: 0.95,
      driftRearMu: 1.0,
      driftEngineCut: 0.4,
      driftYawRate: 0.65,
      offRoad: { gripFactor: 0.6, maxSpeedKmh: 95 },
      boostForce: 15000,
      boostMaxSpeedKmh: 266,
      damage: { maxHealth: 97, armor: 1.05, partResist: 1.25 },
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
  },

  pickup: {
    size: 1.6,
    hoverHeight: 1.1,
    respawnTime: 4, // [spec]
    spinSpeed: 1.2,
  },

  missile: {
    speed: 85, // m/s (must clearly outrun a car at top speed)
    turnRate: 3.2, // rad/s
    lifetime: 4, // [spec] seconds before self-destruct
    armTime: 0.15, // cannot hit anything (incl. owner) before this
    lockRange: 150, // [spec]
    lockConeDeg: 35, // [spec] half-angle in front of the owner
    hitRadius: 2.2, // proximity fuse
    explosionImpulse: 9000, // N*s on a direct hit: upward + away
    explosionRadius: 8,
    spawnAhead: 2.8,
    spawnUp: 0.5,
    flyHeight: 0.8, // cruise altitude above the ground
    leadFactor: 1, // aim-ahead multiplier on the target's velocity * time-to-impact
    splashFactor: 0.5, // impulse of the falloff splash on non-struck cars, relative to explosionImpulse
    upFraction: 0.55, // share of the direct-hit impulse directed upward (rest is horizontal, away)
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

  autopilot: {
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
    bloomThreshold: 1.2, // linear HDR before the (PBR neutral) tonemapper: sun glints and brake lights, not the sky
    bloomWeight: 0.35,
    depthOfField: false,
    exposure: 1.0,
    contrast: 1.1,
    saturation: 1.0,
    bloomKernel: 48,
    vignetteWeight: 1.6,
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
      residualFog: 0.12, // scene fog density multiplier while the atmosphere pass is on
      maxFog: 0.7, // max fraction of the fog colour
      fogBrightness: 0.72, // fog colour scale: keeps fogged far trees from glowing brighter than the HDR horizon
    },
    // Light shafts: sun disc mesh + radial scattering (effects/PostProcessing.ts)
    lightShafts: { exposure: 0.16, decay: 0.965, weight: 0.45, density: 0.85, discSize: 120, distance: 1100 },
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
      },
    },
  },

  hud: {
    speedBarMaxKmh: 260,
    lapToastSeconds: 2.5, // lap split toast after each completed lap
    minimapSizePx: 280, // 1080p units, bottom-left
  },

  // Car health / damage (src/vehicle/Damage.ts). Sim time, deterministic.
  damage: {
    maxHealth: 100, // [spec]
    // Impacts: the chassis velocity change in one tick beyond what driving can do (braking is ~0.3 m/s per
    // tick) is a crash. damage = (dv - impactThreshold) * impactScale.
    impactThreshold: 5, // [spec] m/s per tick
    impactScale: 4, // [spec] HP per m/s above the threshold
    missileDamage: 35, // [spec] per direct hit / blast
    // Tumble after a missile hit is not a second crash: until the car has sat settled (4 wheels grounded and upright)
    // for settleSeconds, or maxSeconds have passed, impact damage and its part damage are x crashFactor.
    knock: {
      crashFactor: 0.1, // [spec]
      settleSeconds: 0.5, // [spec]
      maxSeconds: 3, // [spec]
    },
    wreckSeconds: 2.5, // [spec] wrecked -> respawn (player: last passed checkpoint, dummies: their spot)
    lowHealthSmoke: 0.35, // (legacy) engine smoke is now driven by engine damage: parts.engineSmokeStart
    // Per-part damage (src/vehicle/Damage.ts). Parts are 0..100 each, order fl, fr, rl, rr, front, rear, engine.
    // A hit still costs the HP pool as above; the same hp is spread over the parts it struck:
    // part += hp * weight * gain. Engine at 100 wrecks the car like health 0.
    parts: {
      hitGain: 1.6, // [spec] crashes: part damage per HP of the hit (x the hit-table weight)
      missileGain: 1.4, // [spec] direct missile hits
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
    // Water (maps with terrain.waterLevel; no wall at the shore any more)
    water: {
      dragStart: 0.25, // m of water under the car before the drag starts (shallows are just splashy)
      drag: 1.6, // 1/s speed decay per metre of depth (capped at 1 m), engine power fades the same way
      damageDepth: 0.6, // [spec] m: deeper than this the engine floods
      damagePerSecond: 80, // [spec] HP/s while deeper than damageDepth
    },
  },

  // Race flow (src/race/RaceClock.ts). All sim time.
  race: {
    countdownSeconds: 3, // 3-2-1, then GO
    goBannerSeconds: 0.8, // "GO!" stays up this long after the start
    finishDelaySeconds: 4, // player finished -> onFinished (scoreboard) after this
    coolDownSpeedFactor: 0.6, // cool-down autopilot speed after the finish, x autopilot target speed
    // Start grid (Track.gridSpot): slot 0 is the pole (map.spawn), the rest are staggered two-wide behind it.
    grid: {
      rowSpacing: 8, // m between rows
      lateralOffset: 3, // m left/right of the pole's lateral position
    },
    botSpeedStep: 0.04, // browser ?racers=N: each further bot targets this fraction less autopilot speed
    // Checkpoint gates (src/race/Checkpoints.ts)
    checkpoints: {
      // A handful of gates per lap besides the start/finish line: round(length / metresPerGate), clamped to
      // [minGates, maxGates]. Evenly spread, each snapped to the sharpest corner nearby (corner cuts).
      metresPerGate: 700,
      minGates: 3,
      maxGates: 5,
      apexSnap: 0.3, // a gate may move up to this fraction of the even spacing toward a corner apex
      apexCurvature: 1 / 90, // 1/m, only corners tighter than this attract a gate
      margin: 8, // m beyond the road edge on each side
      heightWindow: 4, // m above/below the road height (separates the decks of a crossover)
      wrongWaySeconds: 1.5,
    },
  },

  input: {
    gamepadDeadzone: 0.15, // left-stick X below this is ignored, the rest rescaled to 0..1
  },
};

export type Tuning = typeof TUNING;
