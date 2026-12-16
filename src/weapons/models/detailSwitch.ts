// Near / far choice of a car's weapon models by its distance to the camera, with hysteresis so a car hovering at the
// threshold does not flip every frame. Pure: the session feeds squared distances, one per car per frame.

/** A car switches to the far models beyond this distance (m) and back to the near ones inside the second. */
export const FAR_ENTER_M = 35;
export const FAR_LEAVE_M = 30;

/** The new far state for a car at squared distance `d2` that was `far` before. */
export function nextFar(far: boolean, d2: number): boolean {
  return far ? d2 > FAR_LEAVE_M * FAR_LEAVE_M : d2 > FAR_ENTER_M * FAR_ENTER_M;
}
