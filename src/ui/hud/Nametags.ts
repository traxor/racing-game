// Nametags: `P3  Name` above every other racer within range (ui/hud/nametagMath.ts has the maths). A pool of `maxTags`
// labels in the HUD's fullscreen AdvancedDynamicTexture, built once with the HUD (nothing is created during the race) and
// placed by hand every frame with the ACTIVE camera (so Look back works), on each car's interpolated render position.
// Name and position only: no health or damage state (a wrecked car's tag just dims).
import type { Scene } from "@babylonjs/core/scene";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { PhysicsEngine } from "@babylonjs/core/Physics/v2/physicsEngine";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import type { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture";
import { Control } from "@babylonjs/gui/2D/controls/control";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock";
import { TUNING } from "../../config/tuning";
import { GROUND_QUERY } from "../../types";
import type { Car } from "../../vehicle/Car";
import { measureText } from "./ButtonPrompt";
import { HUD_FONT } from "./hudFont";
import { COLORS } from "../theme";
import { projectAnchor, segmentHitsBox, selectTags, stepFade, tagAlpha, tagScale } from "./nametagMath";
import type { BoxOccluder, Projected } from "./nametagMath";

/** Race info the tags need beyond the car itself (the RaceManager answers both). */
export interface TagRaceInfo {
  position(car: Car): number;
  finished(car: Car): boolean;
}

export interface TagCar {
  readonly car: Car;
  /** CSS colour of the car's paint (the underline). */
  readonly color: string;
  /** The car the camera follows: never tagged. */
  readonly isPlayer: boolean;
}

/** Glyph for a finished car (U+2691 BLACK FLAG; falls back to the system symbol font when the HUD font has none). */
export const FINISH_GLYPH = "⚑";

const UNDERLINE_PX = 3;
const PAD_X = 14;
const PAD_Y = 5;

interface Slot {
  box: Rectangle;
  text: TextBlock;
  line: Rectangle;
  /** car index shown by this slot, -1 = free */
  car: number;
  /** cached text key (position / glyph + name) and paint */
  key: string;
  color: string;
}

export class Nametags {
  private readonly slots: Slot[] = [];
  private readonly cars: readonly TagCar[];
  /** The car index that never gets a tag (the camera subject); setView moves it. */
  private view: number;
  private readonly live: Slot[] = [];
  private readonly info: TagRaceInfo;
  private readonly adt: AdvancedDynamicTexture;
  private readonly scene: Scene;
  private scale = 1;
  private shown = true;
  /** Tutorial mode: the tag shows the name only (there is no race position to show). */
  private showPosition = true;

  private readonly selected: number[] = [];
  private readonly positions: Vector3[];
  private readonly anchor = new Vector3();
  private readonly viewProj = new Matrix();
  private readonly proj: Projected = { x: 0, y: 0, behind: false };
  private readonly ray = new PhysicsRaycastResult();
  private readonly rayFrom = new Vector3();
  /** Per car index: the smoothed line-of-sight fade (1 = clear), the last ray's answer, and whether a ray has run since it was selected. */
  private readonly vis: Float32Array;
  private readonly clear: Uint8Array;
  private readonly checked: Uint8Array;
  /** Per car index: 1 = shown, fading to 0 while the car sits in smoke (the veil of weapons/concealment.ts). */
  private readonly smokeVis: Float32Array;
  private cursor = 0;
  private readonly eligible: (i: number) => boolean;

  /** `buildings`: the city's box colliders (trees and rocks do not hide a tag: the ray tests the ground and these only). */
  constructor(
    adt: AdvancedDynamicTexture,
    scene: Scene,
    cars: readonly TagCar[],
    info: TagRaceInfo,
    private readonly buildings: readonly BoxOccluder[] = [],
    private readonly concealed?: (car: Car) => boolean,
  ) {
    this.adt = adt;
    this.scene = scene;
    this.cars = cars;
    this.info = info;
    this.view = cars.findIndex((c) => c.isPlayer);
    this.positions = cars.map((c) => c.car.renderPosition);
    this.vis = new Float32Array(cars.length);
    this.clear = new Uint8Array(cars.length);
    this.checked = new Uint8Array(cars.length);
    this.smokeVis = new Float32Array(cars.length).fill(1);
    this.eligible = (i) => this.cars[i]!.car.role === "racer";
    const N = TUNING.hud.nametags;
    for (let i = 0; i < N.maxTags; i++) {
      const box = new Rectangle(`nametag${i}`);
      box.thickness = 0;
      box.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_CENTER;
      box.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
      box.isHitTestVisible = false;
      box.isVisible = false;
      const text = new TextBlock(`nametagText${i}`);
      text.fontFamily = HUD_FONT;
      text.fontWeight = "700";
      text.fontSize = N.fontSize;
      text.color = COLORS.ink;
      text.shadowColor = "rgba(0,0,0,0.85)";
      text.shadowBlur = 5;
      text.shadowOffsetX = 0;
      text.shadowOffsetY = 2;
      text.textWrapping = false;
      text.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
      text.heightInPixels = Math.ceil(N.fontSize * 1.25);
      text.isHitTestVisible = false;
      const line = new Rectangle(`nametagLine${i}`);
      line.thickness = 0;
      line.heightInPixels = UNDERLINE_PX;
      line.verticalAlignment = Control.VERTICAL_ALIGNMENT_BOTTOM;
      line.isHitTestVisible = false;
      box.heightInPixels = text.heightInPixels + PAD_Y + UNDERLINE_PX;
      box.addControl(text);
      box.addControl(line);
      adt.addControl(box);
      this.slots.push({ box, text, line, car: -1, key: "", color: "" });
    }
  }

  /** The camera subject moved to car `index` (spectating): it loses its tag, the previous one can get one. */
  setView(index: number): void {
    if (index === this.view || index < 0 || index >= this.cars.length) return;
    this.view = index;
  }

  /** Font scale of the layout (the touch layout is a little smaller). */
  setScale(s: number): void {
    this.scale = s;
  }

  /** `false`: tags show the name without a position (tutorial). */
  setShowPosition(show: boolean): void {
    if (show === this.showPosition) return;
    this.showPosition = show;
    for (const s of this.slots) s.key = ""; // rewrite the text on the next update
  }

  /** Hides every tag (setting off, HUD hidden). */
  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    for (const s of this.slots) {
      s.box.isVisible = false;
      s.car = -1;
    }
    this.checked.fill(0);
  }

  update(dt: number): void {
    const cam = this.scene.activeCamera;
    if (!cam || this.view < 0) return this.hide();
    this.shown = true;
    const N = TUNING.hud.nametags;
    const camPos = cam.globalPosition;
    selectTags(this.positions, this.view, camPos, N.maxTags, N.range, this.selected, this.eligible);

    // slots keep their car while it stays selected (so the text is not rewritten when the distance order flips)
    for (const s of this.slots) {
      if (s.car >= 0 && !this.selected.includes(s.car)) {
        this.checked[s.car] = 0;
        s.car = -1;
        s.box.isVisible = false;
      }
    }
    for (const ci of this.selected) {
      if (this.slots.some((s) => s.car === ci)) continue;
      const free = this.slots.find((s) => s.car < 0);
      if (!free) break;
      free.car = ci;
      this.checked[ci] = 0;
    }

    // one line-of-sight ray per frame, round-robin over the tags in use (a fresh tag gets its first ray at once)
    const view = cam.getViewMatrix();
    view.multiplyToRef(cam.getProjectionMatrix(), this.viewProj);
    const size = this.adt.getSize();
    const W = size.width;
    const H = size.height;
    const live = this.live;
    live.length = 0;
    for (const s of this.slots) if (s.car >= 0) live.push(s);
    let rayed = false;
    for (const s of live) {
      if (this.checked[s.car]) continue;
      this.castFor(s.car, camPos);
      rayed = true;
    }
    if (!rayed && live.length > 0) {
      this.cursor = (this.cursor + 1) % live.length;
      this.castFor(live[this.cursor]!.car, camPos);
    }

    for (const s of this.slots) {
      if (s.car < 0) continue;
      const tc = this.cars[s.car]!;
      const car = tc.car;
      const p = car.renderPosition;
      const dx = p.x - camPos.x;
      const dy = p.y - camPos.y;
      const dz = p.z - camPos.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      this.vis[s.car] = stepFade(this.vis[s.car]!, this.clear[s.car]!, dt, N.occlusionFadeS);
      // a car in smoke loses its tag (faded over the occlusion time, so a puff does not flicker it)
      this.smokeVis[s.car] = stepFade(
        this.smokeVis[s.car]!,
        this.concealed && this.concealed(car) ? 0 : 1,
        dt,
        N.occlusionFadeS,
      );
      const alpha = tagAlpha(dist, N, this.vis[s.car]!, car.wrecked) * this.smokeVis[s.car]!;
      projectAnchor(p.x, p.y + car.spec.height + N.lift, p.z, this.viewProj.m, W, H, this.proj);
      if (
        alpha <= 0.01 ||
        this.proj.behind ||
        this.proj.x < -200 ||
        this.proj.x > W + 200 ||
        this.proj.y < -100 ||
        this.proj.y > H + 100
      ) {
        s.box.isVisible = false;
        continue;
      }
      this.setText(s, tc, car);
      const k = tagScale(dist, N.nearM, N.range, N.minScale) * this.scale;
      s.box.isVisible = true;
      s.box.alpha = alpha;
      s.box.scaleX = k;
      s.box.scaleY = k;
      // the tag sits on the anchor (its bottom edge), centred horizontally
      s.box.leftInPixels = Math.round(this.proj.x - W / 2);
      s.box.topInPixels = Math.round(this.proj.y - H / 2 - (s.box.heightInPixels * k) / 2);
    }
  }

  private castFor(ci: number, camPos: Vector3): void {
    const pe = this.scene.getPhysicsEngine() as PhysicsEngine | null;
    const fresh = this.checked[ci] === 0;
    this.checked[ci] = 1;
    if (!pe) {
      this.clear[ci] = 1;
      if (fresh) this.vis[ci] = 1;
      return;
    }
    const car = this.cars[ci]!.car;
    const p = car.renderPosition;
    this.anchor.set(p.x, p.y + car.spec.height + TUNING.hud.nametags.lift, p.z);
    this.rayFrom.copyFrom(camPos);
    this.ray.reset(this.rayFrom, this.anchor);
    pe.raycastToRef(this.rayFrom, this.anchor, this.ray, { collideWith: GROUND_QUERY });
    let blocked = this.ray.hasHit;
    for (let i = 0; !blocked && i < this.buildings.length; i++)
      blocked = segmentHitsBox(this.rayFrom, this.anchor, this.buildings[i]!);
    this.clear[ci] = blocked ? 0 : 1;
    // a tag that has just appeared starts from its answer instead of fading in from this car's old value
    if (fresh) this.vis[ci] = this.clear[ci]!;
  }

  private setText(s: Slot, tc: TagCar, car: Car): void {
    const done = this.info.finished(car);
    const key = this.showPosition ? `${done ? FINISH_GLYPH : `P${this.info.position(car)}`}  ${car.name}` : car.name;
    if (key !== s.key) {
      s.key = key;
      s.text.text = key;
      const N = TUNING.hud.nametags;
      const w = Math.ceil(measureText(key, `700 ${N.fontSize}px ${HUD_FONT}`)) + PAD_X * 2;
      s.box.widthInPixels = w;
      s.text.widthInPixels = w;
    }
    if (tc.color !== s.color) {
      s.color = tc.color;
      s.line.background = tc.color;
    }
  }
}
