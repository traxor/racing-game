// tuning: all handling/physics/weapon numbers in one place for easy tweaking.
//
// Each section has one owning module (see docs/PLAN.md). Owners may change values and add keys
// in their own section. Keys marked [spec] are read by src/debug/scenarios.ts: keep the key,
// and keep the game's behaviour consistent with its value.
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
    engineForce: 13000, // gives roughly 0-100 km/h in ~3 s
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
    // looks only (see src/vehicle/CarModel.ts)
    visual: {
      paintMetallic: 0.35, // metallic-flake paint; high values blow out under the low sun + bloom
      paintRoughness: 0.34,
      clearCoatIntensity: 0.4, // lower keeps the sky/sun reflection from washing the colour out
      paintEnvIntensity: 0.55, // x scene.environmentIntensity: strength of the HDR reflection on the paint
      clearCoatRoughness: 0.1, // low = small sharp glint instead of a broad hot spot
      tailIdle: 0.6, // tail light emissive strength
      tailBrake: 2.4, // ... while braking (>1 so bloom picks it up)
    },
  },

  camera: {
    distance: 6.2,
    height: 2.3,
    lookAhead: 2.5,
    positionLerp: 6,
    rotationLerp: 5,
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
    bloomThreshold: 1.0,
    bloomWeight: 0.3,
    depthOfField: false,
    exposure: 1.0,
    contrast: 1.15,
    bloomKernel: 48,
    vignetteWeight: 1.6,
    sharpen: 0.15,
    ssaoStrength: 1.0,
    ssaoRadius: 2.0,
    motionBlurStrength: 0.35, // at rest-speed; raised while boosting
    motionBlurBoostAdd: 0.45,
    boostChromatic: 22, // chromatic aberration amount at full boost
    boostBloomAdd: 0.25, // extra bloom weight at full boost
  },

  hud: {
    speedBarMaxKmh: 260,
    lapToastSeconds: 2.5, // lap split toast after each completed lap
    minimapSizePx: 280, // 1080p units, bottom-left
  },

  // Race flow (src/race/RaceClock.ts). All sim time.
  race: {
    countdownSeconds: 3, // 3-2-1, then GO
    goBannerSeconds: 0.8, // "GO!" stays up this long after the start
    finishDelaySeconds: 4, // player finished -> onFinished (scoreboard) after this
    coolDownSpeedFactor: 0.6, // cool-down autopilot speed after the finish, x autopilot target speed
  },

  input: {
    gamepadDeadzone: 0.15, // left-stick X below this is ignored, the rest rescaled to 0..1
  },
};

export type Tuning = typeof TUNING;
