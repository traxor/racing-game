// FrameStamp: the time between display refreshes, from the animation frame's own timestamp.
//
// When a frame takes longer than a refresh the browser runs the next callback at once, so `performance.now()` intervals
// look even (12, 12, 12 ms) while the screen alternates between 8.3 and 16.7 ms. The frame timestamp
// (`document.timeline.currentTime` inside the callback) is the refresh the frame belongs to, so it shows what the player
// sees: the frame pacer needs it to notice the judder, and the sim moves by the time that really passes on the screen.
// Frames drawn outside an animation frame (debug `renderNow`) see a timestamp that stands still: they count by `nowMs`.

export class FrameStamp {
  private stamp = -1;
  private last = -1;

  /** Seconds since the previous call. `stampMs` the frame timestamp (null: unknown), `nowMs` performance.now(). */
  next(stampMs: number | null, nowMs: number): number {
    const fresh = stampMs !== null && stampMs !== this.stamp;
    const t = fresh ? stampMs : nowMs;
    if (fresh) this.stamp = stampMs;
    const dt = this.last < 0 ? 0 : Math.max(0, t - this.last) / 1000;
    this.last = this.last < 0 ? t : Math.max(this.last, t);
    return dt;
  }
}
