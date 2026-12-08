// Short game tips for the loading screen (original text). Pure: the screen rotates through them.

export const LOAD_HINTS: readonly string[] = [
  "Items land on three mounts: roof, front bumper and rear. Fire the roof with E, the rear with Q.",
  "Hold C (RB on a pad) to look back. Roof weapons then aim backward.",
  "Hold the steer through a corner to slide: the nose keeps turning while the car keeps its momentum.",
  "Counter-steer to shrink a slide, and straighten out early to leave it clean and fast.",
  "Stuck or wrecked on a wall? Press R (pad Y) to reset to the last checkpoint.",
  "A rear guard or ram plate soaks up to 60 damage from its side of the car. Pick one up again to refresh it.",
  "Drop oil or spikes in a narrow stretch, where the car behind has the least room to dodge.",
  "Flares pull homing missiles off your tail. Fire them when the red MISSILE warning shows.",
  "Drive through a whole row of item boxes: you still get one item, so pick any lane.",
  "Grass is drivable but slow, and trees and rocks are solid. Keep the wheels on the road for speed.",
  "Heavy cars win shoving matches, light cars win the corners. Choose a class that suits the track.",
  "Gatling overheating? Let go of the trigger for a moment and let it cool before the next burst.",
  "Missed a checkpoint gate? The next gate lights up. Go back through it or the lap will not count.",
];

/** Touch variants: every hint that names a key or a pad button is reworded for the on-screen controls. */
export const TOUCH_HINTS: readonly string[] = [
  "Items land on three mounts: roof, front bumper and rear. Tap ROOF to fire the roof item, REAR for the rear one.",
  "Hold LOOK BACK to see behind you. Roof weapons then aim backward.",
  "Hold the steer through a corner to slide: the nose keeps turning while the car keeps its momentum.",
  "Counter-steer to shrink a slide, and straighten out early to leave it clean and fast.",
  "Stuck on a wall? A RESET button appears: tap it to return to the last checkpoint.",
  "A rear guard or ram plate soaks up to 60 damage from its side of the car. Pick one up again to refresh it.",
  "Drop oil or spikes in a narrow stretch, where the car behind has the least room to dodge.",
  "Flares pull homing missiles off your tail. Tap REAR when the red MISSILE warning shows.",
  "Drive through a whole row of item boxes: you still get one item, so pick any lane.",
  "Grass is drivable but slow, and trees and rocks are solid. Keep the wheels on the road for speed.",
  "Heavy cars win shoving matches, light cars win the corners. Choose a class that suits the track.",
  "Gatling overheating? Let go of ROOF for a moment and let it cool before the next burst.",
  "Missed a checkpoint gate? The next gate lights up. Go back through it or the lap will not count.",
  "Drag the car in the garage to look at it from every side.",
];

/** The hint list for the input style (`data-touch`). */
export function hintsFor(touch: boolean): readonly string[] {
  return touch ? TOUCH_HINTS : LOAD_HINTS;
}

/** The hint shown at step `i` (wraps around; stable for any integer). */
export function hintAt(i: number, list: readonly string[] = LOAD_HINTS): string {
  const n = list.length;
  return list[((Math.trunc(i) % n) + n) % n]!;
}
