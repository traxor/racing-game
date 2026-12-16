// Unit suites: the surface and lights of a damaged car (v35 WP4, vehicle/surfaceWear.ts): the light state per level and side, the beam
// a night spot may give with a lamp out (intensity, never the light count), cracked glass, repair, the wear uniform pack (layout,
// determinism, planes and dents of every class) and the live surface of a built car (lamps follow the drawn levels, wrecks put them out,
// a repair restores all; the crushed tail moves the exhaust).
import { CAR_CLASSES } from "../vehicle/CarClass";
import { buildWearProfile, crackCentre, crushShift } from "../vehicle/surfaceWear";
import {
  CRACKED_LAMP_K,
  LAMP_CRACKED,
  LAMP_OK,
  LAMP_OUT,
  WEAR_COUNT,
  WEAR_DENTS,
  WEAR_FLOATS,
  WEAR_INFO,
  WEAR_LEVELS,
  WEAR_PLANES,
  WEAR_ROOF,
  glassCracked,
  headlightBeam,
  lampState,
  lampStates,
  packWear,
} from "../vehicle/surfaceWear";
import type { LampState } from "../vehicle/surfaceWear";
import { build } from "./unitChecksDamageParts";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const Z = { F: 0, FR: 1, R: 2, RR: 3, B: 4, RL: 5, L: 6, FL: 7, ROOF: 8, FLOOR: 9 };
const lv = (o: Partial<Record<keyof typeof Z, number>>): number[] => {
  const a = new Array<number>(10).fill(0);
  for (const [k, v] of Object.entries(o)) a[Z[k as keyof typeof Z]] = v as number;
  return a;
};

function lights(r: UnitRecorder): void {
  const states = (l: number[], wrecked = false): LampState[] => lampStates(l, wrecked, [0, 0, 0, 0]);
  r.eq("an undamaged car: every lamp whole", states(lv({})), [0, 0, 0, 0]);
  // head L is driven by the front-left corner and the nose (part table: zones FL, F; crack 3, out 4)
  r.eq("front left level 2: the head light is whole", lampState("headL", lv({ FL: 2 })), LAMP_OK);
  r.eq("front left level 3: the head light is cracked", lampState("headL", lv({ FL: 3 })), LAMP_CRACKED);
  r.eq("front left level 4: the head light is out", lampState("headL", lv({ FL: 4 })), LAMP_OUT);
  r.eq("front left level 7 stays out", lampState("headL", lv({ FL: 7 })), LAMP_OUT);
  r.eq("a front left hit leaves the right head light alone", lampState("headR", lv({ FL: 7 })), LAMP_OK);
  r.eq("the nose drives both head lights", states(lv({ F: 4 })).slice(0, 2), [LAMP_OUT, LAMP_OUT]);
  r.eq("the nose does not touch the tail lights", states(lv({ F: 7 })).slice(2), [LAMP_OK, LAMP_OK]);
  r.eq("rear right level 3: only the right tail light is cracked", states(lv({ RR: 3 })), [0, 0, 0, 1]);
  r.eq("rear right level 4: only the right tail light is out", states(lv({ RR: 4 })), [0, 0, 0, 2]);
  r.eq("the roof never touches a lamp", states(lv({ ROOF: 7, FLOOR: 7 })), [0, 0, 0, 0]);
  r.eq("a wreck puts every lamp out", states(lv({}), true), [2, 2, 2, 2]);
  r.eq("repair (all zero again) restores every lamp", states(lv({})), [0, 0, 0, 0]);
  // glass: cracked from level 3 until the pane is gone (5)
  r.ok("side glass cracks at 3", glassCracked("glassL", lv({ L: 3 })));
  r.ok("side glass is whole at 2", !glassCracked("glassL", lv({ L: 2 })));
  r.ok("side glass that is gone has no crack to draw", !glassCracked("glassL", lv({ L: 5 })));
  r.ok("the other side is untouched", !glassCracked("glassR", lv({ L: 4 })));
  r.ok("the roof cracks the side glass too", glassCracked("glassR", lv({ ROOF: 3 })));
  r.ok(
    "windscreen cracks from the nose or the roof",
    glassCracked("windscreen", lv({ F: 3 })) && glassCracked("windscreen", lv({ ROOF: 4 })),
  );
  r.ok("windscreen gone at 5: no crack", !glassCracked("windscreen", lv({ F: 5 })));
  r.ok(
    "rear screen from the tail",
    glassCracked("rearScreen", lv({ B: 3 })) && !glassCracked("rearScreen", lv({ F: 6 })),
  );
}

function beam(r: UnitRecorder): void {
  const b = (l: LampState, rr: LampState): { k: number; side: number } => headlightBeam(l, rr, { k: 0, side: 0 });
  r.eq("two whole lamps: full beam, centred", b(LAMP_OK, LAMP_OK), { k: 1, side: 0 });
  r.eq("left lamp out: half the beam, moved to the right lamp", b(LAMP_OUT, LAMP_OK), { k: 0.5, side: 1 });
  r.eq("right lamp out: half the beam, moved to the left lamp", b(LAMP_OK, LAMP_OUT), { k: 0.5, side: -1 });
  r.eq("both lamps out: no beam", b(LAMP_OUT, LAMP_OUT).k, 0);
  r.near("both cracked: the cracked share of the beam", b(LAMP_CRACKED, LAMP_CRACKED).k, CRACKED_LAMP_K);
  r.near("cracked and whole: between, leaning to the whole one", b(LAMP_CRACKED, LAMP_OK).k, (1 + CRACKED_LAMP_K) / 2);
  r.ok("cracked and whole: the beam leans to the whole lamp", b(LAMP_CRACKED, LAMP_OK).side > 0);
  r.ok("cracked is dimmer than whole and brighter than out", CRACKED_LAMP_K > 0 && CRACKED_LAMP_K < 1);
  // allocation-free with a given output object, and a pure function of its inputs
  const o = { k: 9, side: 9 };
  r.ok("writes into the object it is given", headlightBeam(LAMP_OUT, LAMP_OK, o) === o && o.k === 0.5);
}

function pack(r: UnitRecorder): void {
  r.eq(
    "slots fit the array",
    [WEAR_ROOF + 4, WEAR_DENTS + 16, WEAR_PLANES + 24, WEAR_LEVELS + 3],
    [WEAR_COUNT, WEAR_ROOF, WEAR_DENTS, WEAR_PLANES],
  );
  r.eq("array length in floats", WEAR_FLOATS, WEAR_COUNT * 4);
  r.near("a level 4 crush moves a fold by more than level 2", crushShift(4, 0.26) > crushShift(2, 0.26) ? 1 : 0, 1);
  r.eq("level 0 does not move anything", crushShift(0, 0.26), 0);
  r.ok("a side zone (cap 0) is never shifted", crushShift(7, 0) === 0);
}

function profile(r: UnitRecorder, ctx: UnitContext): void {
  for (const cls of CAR_CLASSES) {
    const { model } = build(ctx, cls, "dense");
    const geo = model.damageGeometry!;
    const p = buildWearProfile(geo.meshes, cls, geo.mode);
    const out = new Float32Array(WEAR_FLOATS);
    const again = new Float32Array(WEAR_FLOATS);
    const levels = [4, 2, 0, 0, 0, 0, 0, 3, 5, 1];
    packWear(p, levels, true, 0, out);
    packWear(p, levels, true, 0, again);
    r.ok(
      `${cls}: no NaN or infinity in the pack`,
      out.every((x) => Number.isFinite(x)),
    );
    r.eq(`${cls}: the same levels give the same numbers`, Array.from(out), Array.from(again));
    r.eq(`${cls}: the levels are copied`, Array.from(out.slice(WEAR_LEVELS * 4, WEAR_LEVELS * 4 + 10)), levels);
    r.eq(`${cls}: a damaged car switches the block on`, out[WEAR_INFO * 4], 1);
    packWear(p, levels, false, 0, again);
    r.eq(`${cls}: the setting off switches it off whatever the levels`, again[WEAR_INFO * 4], 0);
    packWear(p, new Array<number>(10).fill(0), true, 0, again);
    r.eq(`${cls}: an undamaged car skips the block`, again[WEAR_INFO * 4], 0);
    packWear(p, new Array<number>(10).fill(0), true, 1, again);
    r.eq(`${cls}: a wreck switches it on and burns`, [again[WEAR_INFO * 4], again[WEAR_INFO * 4 + 1]], [1, 1]);
    r.range(`${cls}: the roof band starts inside the cabin height`, p.roofY, 0.7, 1.6);
    r.range(`${cls}: plan stretch is sane`, p.stretch, 0.6, 2);
    // planes: unit normals (or empty with a huge distance), in every sector; the end sectors have all three folds
    let bad = 0;
    let endPlanes = 0;
    for (let k = 0; k < 8; k++)
      for (let j = 0; j < 3; j++) {
        const o = (WEAR_PLANES + k * 3 + j) * 4;
        const n = Math.hypot(out[o]!, out[o + 1]!, out[o + 2]!);
        if (n > 0.5) {
          if (Math.abs(n - 1) > 1e-3) bad++;
          if (k % 2 === 0 && k !== 2 && k !== 6) endPlanes++;
        } else if (out[o + 3]! < 50) bad++;
      }
    r.eq(`${cls}: every fold plane is a unit plane or empty`, bad, 0);
    r.ok(`${cls}: the nose and the tail have their folds`, endPlanes >= 4);
    // dents: end sectors have them (radius > 0), sides do not
    let dents = 0;
    for (let k = 0; k < 8; k++) for (let j = 0; j < 2; j++) if (out[(WEAR_DENTS + k * 2 + j) * 4 + 3]! > 0.05) dents++;
    r.ok(`${cls}: the end sectors carry dents`, dents >= 4);
    r.eq(
      `${cls}: the flanks carry none`,
      [out[(WEAR_DENTS + 2 * 2) * 4 + 3], out[(WEAR_DENTS + 6 * 2) * 4 + 3]],
      [0, 0],
    );
    // the crush moves a fold: the same plane at level 7 sits elsewhere than at level 2
    const lo = new Float32Array(WEAR_FLOATS);
    const hi = new Float32Array(WEAR_FLOATS);
    packWear(p, lv({ F: 2 }), true, 0, lo);
    packWear(p, lv({ F: 7 }), true, 0, hi);
    const oF = WEAR_PLANES * 4;
    r.ok(`${cls}: a deeper crush moves the nose's fold plane`, Math.abs(lo[oF + 3]! - hi[oF + 3]!) > 0.01);
    // crack centres: deterministic and inside the pane's bounds
    const gb = geo.meshes.find((m) => m.key === "glass")!.bounds;
    const wb = gb.windscreen;
    if (wb) {
      const c1: [number, number, number] = [0, 0, 0];
      const c2: [number, number, number] = [0, 0, 0];
      crackCentre("windscreen", wb, lv({ F: 3, FR: 3 }), c1);
      crackCentre("windscreen", wb, lv({ F: 3, FR: 3 }), c2);
      r.eq(`${cls}: the windscreen crack is deterministic`, c1, c2);
      r.ok(
        `${cls}: the windscreen crack lies on the pane, toward the damaged side`,
        c1[0] >= wb.min[0]! &&
          c1[0] <= wb.max[0]! &&
          c1[1] >= wb.min[1]! &&
          c1[1] <= wb.max[1]! &&
          c1[0] > (wb.min[0]! + wb.max[0]!) / 2,
      );
    }
    // the live surface of a built car
    const s = model.surface!;
    r.ok(
      `${cls}: a damage build has a surface and an exhaust offset`,
      !!s && model.bodyShape!.exhaustOffset.length === 3,
    );
    s.set(lv({ FL: 4, RR: 3 }), false);
    r.eq(`${cls}: lamps follow the drawn levels`, Array.from(s.lamps), [LAMP_OUT, LAMP_OK, LAMP_OK, LAMP_CRACKED]);
    s.set(lv({ FL: 4, RR: 3 }), true);
    r.eq(`${cls}: a wreck puts every lamp out`, Array.from(s.lamps), [2, 2, 2, 2]);
    s.tick(0.016, false);
    r.eq(`${cls}: the wreck flag going away restores the lamps`, Array.from(s.lamps), [
      LAMP_OUT,
      LAMP_OK,
      LAMP_OK,
      LAMP_CRACKED,
    ]);
    s.set(null, false);
    r.eq(`${cls}: repair restores all four lamps`, Array.from(s.lamps), [0, 0, 0, 0]);
    // a cracked lamp flickers: ticking does not change the state and never throws
    s.set(lv({ FL: 3 }), false);
    for (let i = 0; i < 20; i++) s.tick(0.016, false);
    r.eq(`${cls}: a flicker never changes the state`, Array.from(s.lamps), [LAMP_CRACKED, LAMP_OK, LAMP_OK, LAMP_OK]);
    s.set(null, false);
    // the exhaust follows a crushed tail
    const shape = model.bodyShape!;
    shape.restore();
    r.eq(`${cls}: an undamaged tail leaves the exhaust where it is`, Array.from(shape.exhaustOffset), [0, 0, 0]);
    shape.apply(lv({ RL: 6, B: 7, RR: 6 }));
    const eo = shape.exhaustOffset;
    r.ok(
      `${cls}: a crushed tail moves the exhaust forward, by less than the crush limit`,
      eo[2]! > 0.005 && Math.hypot(eo[0]!, eo[1]!, eo[2]!) < 0.35,
    );
    shape.restore();
    r.eq(`${cls}: restore puts the exhaust back`, Array.from(shape.exhaustOffset), [0, 0, 0]);
    model.nodes[0]?.getScene().dispose();
  }
}

export function damageSurfaceSuites(): UnitSuite[] {
  return [
    { name: "unit: car damage lights and glass (levels, sides, repair)", run: lights },
    { name: "unit: car damage headlight beam (intensity, side, no light count change)", run: beam },
    { name: "unit: car damage wear pack layout", run: pack },
    { name: "unit: car damage surface (wear uniforms, cracks, lamps, exhaust)", run: profile },
  ];
}
