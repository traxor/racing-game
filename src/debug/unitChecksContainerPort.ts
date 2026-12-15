// unit: Container Port (src/maps/containerPort.ts, docs/PLAN-v31-maps.md section 12): the lap and its fillets, the container yard (a
// seeded layout of solid bays that never stands on the road), the crane events (one of the two lanes closed at any time, drops clear
// of the item rows) and the straddle-carrier events (not lethal).
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../core/Physics";
import { CONTAINER_PORT, CONTAINER_PORT_FILLET_WARNINGS, CONTAINER_PORT_LENGTH } from "../maps/containerPort";
import { containerAt, craneBlockedSlot, resolveEvents, scheduleProblem } from "../race/worldEventMath";
import type { ContainerState } from "../race/worldEventMath";
import { expandItemRows } from "../track/placements";
import { wpIndexAt } from "../track/roadAnchor";
import { CONTAINER_PITCH } from "../track/containerYard";
import { Track } from "../track/Track";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function layout(r: UnitRecorder): void {
  r.range("lap length (m)", CONTAINER_PORT_LENGTH, 1400, 1800);
  r.range("fillets: corners whose radius had to shrink on a short leg", CONTAINER_PORT_FILLET_WARNINGS.length, 0, 3);
  r.eq("six laps by default", CONTAINER_PORT.defaultLaps, 6);
  r.eq("sprint scale", CONTAINER_PORT.scale, "sprint");
  r.eq("two repair kits", CONTAINER_PORT.repairKits?.length, 2);
  r.range("item rows (more than the usual)", CONTAINER_PORT.itemRows?.length ?? 0, 9, 20);
}

async function yard(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const build = async (): Promise<Track> => {
    const scene = new Scene(ctx.engine);
    await initPhysics(scene, ctx.wasmBinary);
    return new Track(scene, CONTAINER_PORT, { lite: true });
  };
  const a = await build();
  const b = await build();
  const bays = a.city?.containers ?? [];
  r.range("bays", bays.length, 400, 1200);
  const sig = (t: Track): string =>
    (t.city?.containers ?? []).map((c) => `${c.x.toFixed(2)},${c.z.toFixed(2)},${c.levels},${c.n}`).join("|");
  r.ok("the yard layout is deterministic", sig(a) === sig(b));
  // no bay closer to the road than the gap (centre distance minus the bay's half diagonal is a safe bound)
  let worst = Infinity;
  for (const c of bays) {
    const hu = (c.n * CONTAINER_PITCH.across) / 2;
    const hv = CONTAINER_PITCH.along / 2;
    const cs = Math.cos(c.heading);
    const sn = Math.sin(c.heading);
    for (const [su, sv] of [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ] as const)
      worst = Math.min(worst, a.distanceToRoad(c.x + cs * hu * su + sn * hv * sv, c.z - sn * hu * su + cs * hv * sv));
  }
  r.ok(`no container on the road (closest bay edge ${worst.toFixed(2)} m)`, worst >= 0);
  r.range("solid obstacles are the bays", a.obstacles.length, bays.length, bays.length + 400);
}

async function events(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const scene = new Scene(ctx.engine);
  await initPhysics(scene, ctx.wasmBinary);
  const track = new Track(scene, CONTAINER_PORT, { lite: true });
  const res = resolveEvents(CONTAINER_PORT.events ?? [], {
    locate: (d, lat, branch) => {
      const piece = branch === undefined ? 0 : (CONTAINER_PORT.branches ?? []).findIndex((b) => b.id === branch) + 1;
      const s = track.spotAt(d, lat, 0, piece);
      return { x: s.position.x, y: s.position.y, z: s.position.z, heading: s.heading, piece };
    },
    halfWidthAt: (d) => track.halfWidthAt(wpIndexAt(track, d)),
    groundAt: (x, z) => track.heightAt(x, z),
  });
  r.eq(
    "two cranes (one per canyon) and two straddle carriers",
    res.map((e) => e.kind),
    ["crane", "crane", "train", "train"],
  );
  for (const e of res) r.eq(`${e.id}: the schedule is sound`, scheduleProblem(e), null);
  const rowD = expandItemRows(CONTAINER_PORT.itemRows ?? [], 3.4).map((p) => p.distance);
  const cs: ContainerState = { x: 0, y: 0, z: 0, yaw: 0, phase: "rest", slot: 0, clearM: 0, n: -1 };
  for (const e of res.filter((x) => x.kind === "crane")) {
    const spec = (CONTAINER_PORT.events ?? []).find((s) => s.id === e.id)!;
    const drop = spec.crossings[0]!;
    let nearest = Infinity;
    for (const d of rowD) nearest = Math.min(nearest, Math.abs(d - drop));
    r.ok(`${e.id}: the drop is at least 15 m from any item row (${nearest.toFixed(1)} m)`, nearest >= 15);
    // exactly one slot holds the container at rest, and over 300 s of cycles it uses both
    const used = new Set<number>();
    let bad = 0;
    for (let t = 0; t < 300; t += 0.2) {
      containerAt(e, 7, t, null, cs);
      if (cs.phase === "rest") used.add(cs.slot);
      if (cs.phase === "rest" && cs.slot !== 0 && cs.slot !== 1) bad++;
    }
    r.ok(`${e.id}: it rests in one of the two lanes, never both, and uses both`, bad === 0 && used.size === 2);
  }
  // every crane's `closes` ids are fired by exactly one phase per slot, and the blocked slot alternates over time
  for (const e of res.filter((x) => x.kind === "crane")) {
    const spec = (CONTAINER_PORT.events ?? []).find((s) => s.id === e.id)!;
    if (spec.kind !== "crane") continue;
    for (let k = 0; k < 2; k++) {
      const ph = (CONTAINER_PORT.phases ?? []).filter((p) => p.trigger.kind === "event" && p.trigger.id === spec.closes?.[k]);
      r.eq(`${e.id}: slot ${k} has one closing phase`, ph.length, 1);
    }
    const seen = new Set<number>();
    for (let t = 0; t < 400; t += 0.1) seen.add(craneBlockedSlot(e, 7, t, null));
    r.ok(`${e.id}: a lane is blocked at times and both lanes take turns`, seen.has(0) && seen.has(1));
  }
  for (const s of CONTAINER_PORT.events ?? []) {
    if (s.kind === "train") r.eq(`${s.id}: a straddle carrier is not lethal`, s.lethal, false);
    if (s.kind === "crane") r.eq(`${s.id}: a dropped container is lethal`, s.lethal, true);
  }
}

export function containerPortSuites(): UnitSuite[] {
  return [
    { name: "unit: container port layout", run: layout },
    { name: "unit: container port yard", run: yard },
    { name: "unit: container port events", run: events },
  ];
}
