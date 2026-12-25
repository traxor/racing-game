// Ground scenarios ("ground: ..."): a car never leaves the world. Headless only (npm run sim -- ground).
//   - a car that rolls over right after a landing stays on the road (Car.restoreGround)
//   - no wall of any map stands past the last ground (Boundary.computeBoundaryGen), and Iron Gorge's edge holds a car
//   - a car that is under the terrain all the same comes back to the road (RaceSession.rescueFallen), at no cost
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { ARENA_MAPS, getMap, MAPS } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { RaceSessionOptions } from "../race/RaceSession";
import { Track } from "../track/Track";
import type { CarClassId } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

const DT = TUNING.sim.fixedDt;
const CLASSES: readonly CarClassId[] = ["striker", "bulwark", "wasp"];
/** A flat airport, hills and a city: each dropped a car in three or more of these landings before the fix. */
const ROLL_MAPS = ["meridian-international", "pinewood-ridge", "canal-quarter"];

const num = (name: string, value: number, ok: boolean, expect: string): Check => ({
  name,
  ok,
  value: String(Math.round(value * 100) / 100),
  expect,
});
const none = (name: string, bad: readonly string[]): Check => ({
  name,
  ok: bad.length === 0,
  value: bad.length === 0 ? "none" : `${bad.length}: ${bad.slice(0, 3).join("; ")}`,
  expect: "none",
});

async function race(ctx: Ctx, mapId: string, extra: Partial<RaceSessionOptions> = {}): Promise<RaceSession> {
  const s = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    dummies: false,
    racers: CLASSES.map((c) => ({ name: c, control: "external" as const, carClass: c })),
    ...extra,
  });
  toGo(s);
  return s;
}
function toGo(s: RaceSession): void {
  s.debug.reset();
  while (s.debug.snapshot().phase !== "racing") s.debug.advance(DT);
}
/** Height of car `i` over the terrain, m. */
const over = (s: RaceSession, i: number): number => {
  const p = s.cars[i]!.position;
  return p.y - s.track.terrain.terrainHeight(p.x, p.z);
};

/** Cars that come down leaning with a roll rate: the guard holds the body for a few ticks, then the car tips past what it guards. */
async function rollOver(ctx: Ctx, mapId: string): Promise<Check[]> {
  const s = await race(ctx, mapId);
  try {
    const d = s.debug;
    const fell: string[] = [];
    let n = 0;
    for (const v of [12, 30])
      for (const roll of [28, 34, 36])
        for (const rate of [5, 7])
          for (const vy of [-1, -3.5])
            for (const h of [0.1, 0.3]) {
              toGo(s);
              CLASSES.forEach((_, i) => {
                const sp = s.track.spotAt(s.track.length * (0.02 + 0.3 * i), 0);
                d.teleportCar(i, sp.position.x, sp.position.z, sp.heading, v);
                const c = d.carState(i);
                const q = new Quaternion(...c.rot).multiply(
                  Quaternion.RotationYawPitchRoll(0, 0, (roll * Math.PI) / 180),
                );
                d.setCarState(i, {
                  ...c,
                  pos: [c.pos[0], c.pos[1] + h, c.pos[2]],
                  rot: [q.x, q.y, q.z, q.w],
                  linVel: [c.linVel[0], vy, c.linVel[2]],
                  angVel: [Math.sin(sp.heading) * rate, 0, Math.cos(sp.heading) * rate],
                });
              });
              const low = CLASSES.map(() => 0);
              for (let k = 0; k < 90; k++) {
                d.advance(DT);
                CLASSES.forEach((_, i) => (low[i] = Math.min(low[i]!, over(s, i))));
              }
              low.forEach((y, i) => {
                n++;
                if (y < -1) fell.push(`${CLASSES[i]} at ${v} m/s, lean ${roll} deg, ${rate} rad/s, ${y.toFixed(1)} m`);
              });
            }
    return [
      num("rolling landings played", n, n >= 100, ">= 100"),
      none("cars under the ground", fell),
      num("... and the safety net was not needed", s.worldFalls, s.worldFalls === 0, "0"),
    ];
  } finally {
    s.dispose();
  }
}

/** The boundary contours of every shipped map lie on its terrain square: past it there is nothing to stand on. */
async function wallsOnGround(ctx: Ctx): Promise<Check[]> {
  const out: string[] = [];
  let points = 0;
  for (const map of [...MAPS, ...ARENA_MAPS]) {
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      const half = map.terrain.size / 2;
      let worst = 0;
      for (const c of track.boundary)
        for (const p of c) {
          points++;
          worst = Math.max(worst, Math.abs(p.x) - half, Math.abs(p.z) - half);
        }
      if (worst > 0) out.push(`${map.id} ${worst.toFixed(1)} m past the edge`);
    } finally {
      scene.dispose();
    }
  }
  return [num("wall corners looked at", points, points > 500, "> 500"), none("maps with a wall past the ground", out)];
}

/** Hands off the wheel where Iron Gorge's road bends along the edge of the map. */
async function gorgeEdge(ctx: Ctx): Promise<Check[]> {
  const s = await race(ctx, "iron-gorge");
  try {
    const d = s.debug;
    const fell: string[] = [];
    for (const at of [2125, 2175, 2225, 2275]) {
      for (const v of [36, 50]) {
        toGo(s);
        CLASSES.forEach((_, i) => {
          const sp = s.track.spotAt(at + 12 * i, 0);
          d.teleportCar(i, sp.position.x, sp.position.z, sp.heading, v);
        });
        const low = CLASSES.map(() => 0);
        for (let t = 0; t < 6; t += DT) {
          CLASSES.forEach((_, i) => d.setRacerInput(i, { throttle: t < 1.5 ? 1 : 0, brake: t < 1.5 ? 0 : 1 }));
          d.advance(DT);
          CLASSES.forEach((_, i) => (low[i] = Math.min(low[i]!, over(s, i))));
        }
        low.forEach((y, i) => {
          if (y < -1) fell.push(`${CLASSES[i]} from lap ${at} m at ${v} m/s`);
        });
      }
    }
    return [
      none("cars that dropped off the edge", fell),
      num("... and the safety net was not needed", s.worldFalls, s.worldFalls === 0, "0"),
    ];
  } finally {
    s.dispose();
  }
}

/** A car put under the terrain comes back within a tick or two, unhurt; an arena match counts no death for it. */
async function safetyNet(ctx: Ctx): Promise<Check[]> {
  const out: Check[] = [];
  const sink = (s: RaceSession): void => {
    const c = s.debug.carState(0);
    s.debug.setCarState(0, { ...c, pos: [c.pos[0], c.pos[1] - 8, c.pos[2]] });
  };
  const s = await race(ctx, "pinewood-ridge");
  try {
    const at = s.track.spotAt(600, 0);
    s.debug.teleportCar(0, at.position.x, at.position.z, at.heading, 20);
    s.debug.advance(0.5);
    const lap = s.track.nearest(s.cars[0]!.position).progress * s.track.length;
    sink(s);
    s.debug.advance(1);
    const car = s.cars[0]!;
    const near = s.track.nearest(car.position);
    out.push(
      num("race: put back once", s.worldFalls, s.worldFalls === 1, "1"),
      num("race: m over the ground a second later", over(s, 0), over(s, 0) > 0 && over(s, 0) < 2, "0..2"),
      num("race: m along the road from where it was", near.progress * s.track.length - lap, Math.abs(near.progress * s.track.length - lap) < TUNING.respawn.maxBackM, `< ${TUNING.respawn.maxBackM}`), // prettier-ignore
      num(
        "race: health kept",
        car.health,
        car.health === car.spec.damage.maxHealth && !car.wrecked,
        String(car.spec.damage.maxHealth),
      ),
    );
    // a wreck stays where it is until its own respawn
    car.fall(-1);
    sink(s);
    s.debug.advance(DT * 5);
    out.push(num("race: a wreck is left to its respawn", s.worldFalls, s.worldFalls === 1 && car.wrecked, "1"));
  } finally {
    s.dispose();
  }
  const a = await race(ctx, "scrapyard", { gameMode: "lastStanding" });
  try {
    sink(a);
    a.debug.advance(1);
    const r = a.arenaMatch!.rules.racers[0]!;
    out.push(
      num("arena: m over the ground a second later", over(a, 0), over(a, 0) > 0 && over(a, 0) < 2, "0..2"),
      num("arena: no death", r.deaths, r.deaths === 0 && a.worldFalls === 1, "0"),
      num("arena: no life lost", r.lives, r.lives === TUNING.arena.defaultLives, String(TUNING.arena.defaultLives)),
    );
  } finally {
    a.dispose();
  }
  return out;
}

const SCENARIOS: readonly [string, (ctx: Ctx) => Promise<Check[]>][] = [
  ...ROLL_MAPS.map((id): [string, (ctx: Ctx) => Promise<Check[]>] => [
    `ground: ${id}, a car that rolls over after a landing stays on the road`,
    (ctx) => rollOver(ctx, id),
  ]),
  ["ground: every map's wall stands on the ground", wallsOnGround],
  ["ground: Iron Gorge, running wide along the edge of the map ends at the wall", gorgeEdge],
  ["ground: a car under the terrain comes back to the road unhurt", safetyNet],
];

export async function runGroundScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const out: ScenarioResult[] = [];
  for (const [name, run] of SCENARIOS) {
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
    const checks = await run(ctx);
    out.push({ name, ok: checks.every((c) => c.ok), checks });
  }
  return out;
}
