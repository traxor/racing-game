// Pose-holder autopilot for test bots (moved from src/debug/netAutopilot.ts): a light headless RaceSession whose single car is teleported to the latest
// server pose, then asked for the waypoint autopilot's input. Node only (not part of the game bundle).
import "../../babylonSideEffects";
import { BotDriver } from "../../ai/BotDriver";
import type { BotDifficulty } from "../../ai/types";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../app/GraphicsConfig";
import { TUNING } from "../../config/tuning";
import { getMap } from "../../maps";
import type { NetCar } from "../protocol";
import { autopilotInput } from "../../race/Autopilot";
import { RaceSession } from "../../race/RaceSession";
import type { InputState } from "../../types";
import { DEFAULT_CAR_CLASS, IDENTITY_ASSIST } from "../../vehicle/CarClass";
import type { CarClassId } from "../../vehicle/CarClass";

export class BotAutopilot {
  /** `ai`: drive with the racing-line BotDriver at that difficulty instead of the waypoint autopilot (netbot --ai). */
  static async create(
    wasmBinary: ArrayBuffer,
    mapId: string,
    laps: number,
    name: string,
    ai?: { difficulty: BotDifficulty; carClass?: CarClassId },
  ): Promise<BotAutopilot> {
    const engine = new NullEngine();
    const session = await RaceSession.create({
      engine,
      map: getMap(mapId)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      laps,
      racers: [{ name, control: "external", ...(ai?.carClass ? { carClass: ai.carClass } : {}) }],
      dummies: false,
    });
    const brain = ai ? new BotDriver(0, ai.difficulty, ai.carClass ?? DEFAULT_CAR_CLASS, undefined, IDENTITY_ASSIST) : null;
    return new BotAutopilot(engine, session, brain);
  }

  private constructor(
    private readonly engine: NullEngine,
    private readonly session: RaceSession,
    private readonly brain: BotDriver | null,
  ) {}

  /** The autopilot's input for a car at the pose of `car`, extrapolated `ageS` seconds along its velocities. */
  input(car: NetCar, ageS: number, speedKmh: number = TUNING.autopilot.targetSpeedKmh): InputState {
    const holder = this.session.racers[0]!;
    const st = holder.getState();
    st.pos = [car.p[0] + car.v[0] * ageS, car.p[1] + car.v[1] * ageS, car.p[2] + car.v[2] * ageS];
    // rotate by the angular velocity over the horizon (world frame: q' = dq * q, small-angle dq)
    const h = 0.5 * ageS;
    const [dx, dy, dz] = [car.w[0] * h, car.w[1] * h, car.w[2] * h];
    const [x, y, z, w] = car.q;
    const q: [number, number, number, number] = [
      w * dx + dy * z - dz * y + x,
      w * dy + dz * x - dx * z + y,
      w * dz + dx * y - dy * x + z,
      w - dx * x - dy * y - dz * z,
    ];
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    st.rot = [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
    st.linVel = [...car.v];
    st.angVel = [0, 0, 0];
    holder.setState(st);
    if (this.brain) return { ...this.brain.input(holder, this.session.track) }; // the brain reuses its result object
    return autopilotInput(holder, this.session.track, speedKmh);
  }

  dispose(): void {
    this.session.dispose();
    this.engine.dispose();
  }
}
