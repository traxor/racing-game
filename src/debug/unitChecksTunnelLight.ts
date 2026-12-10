// unit: checks for the tunnel lighting (docs/PLAN-v8-snow.md WP4): the baked light map of a day map's tunnels (sky
// visibility, lamp pools, outdoor shade, road height; cached per map; none without tunnels), the eye adaptation curve
// and the proximity test of the tunnel headlights. All pure: the shaders, headlights and post-process are browser only.
import { getMap } from "../maps";
import { TUNING } from "../config/tuning";
import { newEye, stepEye, eyeExposureScale, eyeGlare, ADAPT_STOPS } from "../effects/eyeAdaptation";
import { TrackSpline } from "../track/TrackSpline";
import { tunnelDims, tunnelFrameRange } from "../track/Tunnel";
import {
  bakeTunnelLightMap,
  tunnelLightMapForGen,
  nearTunnel,
  sampleTunnelLightMap,
  tunnelLampDistances,
  tunnelLampLight,
  tunnelLightMapFor,
  tunnelOutdoorShade,
  tunnelPoolProfile,
  tunnelSkyVisibility,
  TUNNEL_CUT_SHADE,
  TUNNEL_SKY_MIN,
} from "../track/tunnelLightMap";
import { tunnelDepthAt } from "../track/arcRanges";
import { runSync } from "../core/slicing";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function mathChecks(r: UnitRecorder): void {
  r.near("sky visibility: 1 in the open", tunnelSkyVisibility(0, 0), 1);
  r.near("sky visibility: the floor deep inside", tunnelSkyVisibility(1, 0), TUNNEL_SKY_MIN);
  r.ok(
    "sky visibility: a cutting is a little darker, never as dark as the tube",
    tunnelSkyVisibility(0, 1) < 1 && tunnelSkyVisibility(0, 1) > 0.7,
  );
  r.ok(
    "sky visibility falls monotonically with depth",
    [0, 0.25, 0.5, 0.75, 1].every(
      (d, i, a) => i === 0 || tunnelSkyVisibility(d, 0) < tunnelSkyVisibility(a[i - 1]!, 0),
    ),
  );
  r.near("outdoor shade: none far from a portal", tunnelOutdoorShade(0), 1);
  r.near("outdoor shade: the cutting shade at the portal", tunnelOutdoorShade(1), 1 - TUNNEL_CUT_SHADE);

  r.ok("lamp pool: 1 under the fixture", Math.abs(tunnelPoolProfile(0, 0) - 1) < 1e-9);
  r.ok(
    "lamp pool: falls with distance, along and across",
    tunnelPoolProfile(3, 0) < 1 &&
      tunnelPoolProfile(6, 0) < tunnelPoolProfile(3, 0) &&
      tunnelPoolProfile(0, 6) < tunnelPoolProfile(0, 3),
  );
  r.eq("lamp pool: exactly zero past the cut-off", tunnelPoolProfile(16, 0), 0);
  const lamps = [0, 12, 24, 36, 48, 60];
  const under = tunnelLampLight(36, 0, lamps);
  const between = tunnelLampLight(42, 0, lamps);
  r.ok(
    `lamp light: brighter under a fixture (${under.toFixed(2)}) than between two (${between.toFixed(2)}), but the road between stays lit`,
    under > between * 2.5 && between > 0.1 * under,
  );
  r.ok(
    "lamp light: dimmer towards the wall than under the lamp's line",
    tunnelLampLight(36, 8, lamps) < tunnelLampLight(36, 0, lamps),
  );
}

function bakeChecks(r: UnitRecorder): void {
  const map = getMap("frostline-pass")!;
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const tunnels = map.tunnels!;
  const t = tunnels[0]!;
  const d = tunnelDims(t);

  // lamps: the fixtures TunnelBuilder places, one per lampSpacing, inside the range
  const lamps = tunnelLampDistances(sp, tunnels);
  const { i0, i1 } = tunnelFrameRange(sp, t);
  r.ok(
    `lamps: ${lamps.length} fixtures inside the tunnel range`,
    lamps.length >= 25 && lamps.every((s) => s >= i0 * sp.ds && s <= i1 * sp.ds),
  );
  let maxErr = 0;
  for (let i = 1; i < lamps.length; i++) maxErr = Math.max(maxErr, Math.abs(lamps[i]! - lamps[i - 1]! - d.lampSpacing));
  r.ok(
    `lamps: every ${d.lampSpacing} m (largest error ${maxErr.toFixed(2)} m, one frame is ${sp.ds} m)`,
    maxErr <= sp.ds + 1e-6,
  );

  const m = bakeTunnelLightMap(sp, tunnels)!;
  r.ok("bake: a map for a map with a tunnel", m !== null && m.width > 100 && m.height > 20);
  r.ok("bake: stays small (texture bytes)", m.data.length < 4 * 2048 * 2048);
  r.eq("bake: reports the lamp count", m.lamps, lamps.length);
  r.eq("bake: none for no tunnels", bakeTunnelLightMap(sp, []), null);
  r.eq("bake: cache returns none without tunnels", tunnelLightMapFor("test-oval", sp, []), null);
  r.same(
    "bake: cached per map id",
    tunnelLightMapFor("unit-frostline", sp, tunnels),
    tunnelLightMapFor("unit-frostline", sp, tunnels),
  );

  // the sliced bake and the cache give exactly a fresh bake
  const fresh = bakeTunnelLightMap(sp, tunnels)!;
  const viaGen = runSync(tunnelLightMapForGen("unit-frostline-gen", sp, tunnels))!;
  r.ok(
    "bake: the sliced bake equals a fresh bake",
    viaGen.width === fresh.width &&
      viaGen.height === fresh.height &&
      viaGen.originX === fresh.originX &&
      viaGen.lamps === fresh.lamps &&
      viaGen.data.every((v, i) => v === fresh.data[i]),
  );
  r.same(
    "bake: the sliced form fills the shared cache",
    runSync(tunnelLightMapForGen("unit-frostline-gen", sp, tunnels)),
    tunnelLightMapFor("unit-frostline-gen", sp, tunnels),
  );
  r.ok(
    "bake: the cached map equals a fresh bake",
    fresh.data.every((v, i) => v === m.data[i]),
  );

  const at = (s: number, lateral = 0): ReturnType<typeof sampleTunnelLightMap> => {
    const f = sp.frame(s);
    return sampleTunnelLightMap(m, f.x + f.rx * lateral, f.z + f.rz * lateral);
  };
  const mid = t.from + (t.to - t.from) / 2;
  const deep = at(mid);
  r.ok(`R: dark deep inside (${deep.sky.toFixed(2)})`, Math.abs(deep.sky - TUNNEL_SKY_MIN) < 0.02);
  r.ok("R: 1 far outside the tunnel", at(t.from - 120).sky > 0.99 && at(t.to + 120).sky > 0.99);
  const ramp = TUNING.track.tunnel.portalRamp;
  r.ok(
    "R: ramps down over the portal ramp, monotonically",
    [0, 3, 6, 9, 12, 15, 18].every((o, i, a) => i === 0 || at(t.from + o).sky <= at(t.from + a[i - 1]!).sky + 0.004),
  );
  r.ok("R: dark by the end of the ramp", at(t.from + ramp + 1).sky < 0.2);
  r.ok("R: the cutting before the portal is a little darker", at(t.from - 8).sky < 0.99 && at(t.from - 8).sky > 0.75);
  r.ok(
    "R: matches the depth function along the tunnel (within a texel's worth)",
    [4, 10, 25, 100, 200].every(
      (o) => Math.abs(at(t.from + o).sky - (1 - 0.9 * tunnelDepthAt(tunnels, t.from + o, sp.length))) < 0.04,
    ),
  );
  const G = (s: number): number => at(s).lamp;
  const lampS = lamps[Math.floor(lamps.length / 2)]!;
  r.ok(
    `G: lamp pool under a fixture (${G(lampS).toFixed(2)}) brighter than between two (${G(lampS + d.lampSpacing / 2).toFixed(2)})`,
    G(lampS) > G(lampS + d.lampSpacing / 2) * 1.15,
  );
  r.ok("G: the road between fixtures is dimly lit, not black", G(lampS + d.lampSpacing / 2) > 0.08);
  r.ok("G: no lamp light on the open road", G(t.from - 100) === 0 && G(t.to + 100) === 0);
  r.ok("G: the walls are lit less than the road under the lamp", at(lampS, 8.2).lamp < at(lampS, 0).lamp);
  r.near("G: peak is the lamp peak times the pool sum", G(lampS), tunnelLampLight(lampS, 0, lamps), 0.08);
  r.ok("B: no outdoor shade over the middle of the mountain", at(mid, 20).shade > 0.99);
  r.ok(
    "B: the portal faces and the cutting are shaded",
    at(t.from - 4, 12).shade < 0.9 && at(t.to + 4, 12).shade < 0.9,
  );
  r.ok(
    "B: fades out sideways (no hard edge)",
    at(t.from - 4, 12).shade <= at(t.from - 4, 26).shade && at(t.from - 4, 26).shade >= 0.95,
  );
  const f = sp.frame(mid);
  r.ok(
    `A: the road height at the middle (${deep.y.toFixed(1)} m) is within a quantisation step of the road (${f.y.toFixed(1)} m)`,
    Math.abs(deep.y - f.y) < m.heightRange / 255 + 0.01,
  );
  r.ok(
    "border outside the map reads sky 1, lamp 0",
    (() => {
      const s = sampleTunnelLightMap(m, m.originX - 500, m.originZ - 500);
      return s.sky === 1 && s.lamp === 0 && s.shade === 1;
    })(),
  );
}

function proximityChecks(r: UnitRecorder): void {
  const map = getMap("frostline-pass")!;
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const t = map.tunnels![0]!;
  const L = sp.length;
  r.ok("proximity: inside", nearTunnel(map.tunnels!, t.from + 100, L, 80));
  r.ok("proximity: 60 m before the south portal is near (margin 80)", nearTunnel(map.tunnels!, t.from - 60, L, 80));
  r.ok(
    "proximity: 100 m before it is not (margin 80), but is with margin 110",
    !nearTunnel(map.tunnels!, t.from - 100, L, 80) && nearTunnel(map.tunnels!, t.from - 100, L, 110),
  );
  r.ok(
    "proximity: 60 m past the north portal is near, 120 m is not",
    nearTunnel(map.tunnels!, t.to + 60, L, 80) && !nearTunnel(map.tunnels!, t.to + 120, L, 110),
  );
  r.ok("proximity: the lodge straight is far", !nearTunnel(map.tunnels!, 200, L, 110));
  r.ok("proximity: no tunnels, never near", !nearTunnel([], 10, L, 1000));
}

function eyeChecks(r: UnitRecorder): void {
  const run = (
    depthAt: (t: number) => number,
    seconds: number,
    dt = 1 / 60,
  ): { adapted: number; scale: number; glare: number }[] => {
    const s = newEye();
    const out: { adapted: number; scale: number; glare: number }[] = [];
    for (let t = 0; t < seconds; t += dt) {
      stepEye(s, depthAt(t), dt);
      out.push({ adapted: s.adapted, scale: eyeExposureScale(s), glare: eyeGlare(s, depthAt(t)) });
    }
    return out;
  };
  const inside = run(() => 1, 3);
  const at = <T>(a: T[], seconds: number): T => a[Math.min(a.length - 1, Math.round(seconds * 60))]!;
  r.near("eye: starts at the base exposure", run(() => 0, 1)[0]!.scale, 1, 0.01);
  r.near(`eye: ends ${ADAPT_STOPS} stop(s) up deep inside`, at(inside, 3).scale, 2 ** ADAPT_STOPS, 0.01);
  r.ok(
    `eye: about one stop up over ~0.6 s going in (${at(inside, 0.6).scale.toFixed(2)})`,
    at(inside, 0.6).scale > 1.85 && at(inside, 0.6).scale < 2 ** ADAPT_STOPS,
  );
  r.ok(
    "eye: monotonic going in, no overshoot",
    inside.every((v, i) => i === 0 || (v.scale >= inside[i - 1]!.scale - 1e-9 && v.scale <= 2 ** ADAPT_STOPS + 1e-9)),
  );
  r.ok(
    "eye: no glare going in",
    inside.every((v) => v.glare === 0),
  );
  // out: deep inside for 3 s, then the depth drops to 0 over 0.65 s (18 m at 100 km/h)
  const leave = (t: number): number => (t < 3 ? 1 : Math.max(0, 1 - (t - 3) / 0.65));
  const out = run(leave, 6);
  const peakGlare = Math.max(...out.map((v) => v.glare));
  r.ok(`eye: a glare flash when coming out (peak ${peakGlare.toFixed(2)} bloom)`, peakGlare > 0.25 && peakGlare < 1);
  r.ok(
    `eye: overexposed at the portal (${at(out, 3.65).scale.toFixed(2)}x), settling by ~0.8 s after it (${at(out, 4.5).scale.toFixed(2)}x)`,
    at(out, 3.65).scale > 1.3 && at(out, 3.65 + 0.8).scale < 1.12,
  );
  r.ok("eye: settles back to the base exposure", Math.abs(at(out, 6).scale - 1) < 0.01);
  r.ok("eye: glare is gone once settled", at(out, 6).glare < 0.005);
  const last = (dt: number): number => run(leave, 4.2, dt).slice(-1)[0]!.scale;
  r.ok("eye: frame rate independent (30 vs 120 fps agree)", Math.abs(last(1 / 30) - last(1 / 120)) < 0.03);
  const s = newEye();
  stepEye(s, 5, 0.1);
  r.ok("eye: depth is clamped to 0..1", s.adapted <= 1 && s.adapted >= 0);
}

export function tunnelLightSuites(): UnitSuite[] {
  return [
    {
      name: "unit: tunnel light maths and the bake",
      run: (r) => {
        mathChecks(r);
        bakeChecks(r);
      },
    },
    {
      name: "unit: tunnel headlight proximity and eye adaptation",
      run: (r) => {
        proximityChecks(r);
        eyeChecks(r);
      },
    },
  ];
}
