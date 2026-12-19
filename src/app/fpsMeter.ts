// FpsMeter: the HUD's "Show FPS" readout, counted from the frames the game really draws.
//
// Babylon's `engine.getFps()` samples every animation frame callback, also the ones the frame cap and the frame pacer skip
// without drawing, so it showed the display's refresh rate (120 on a 120 Hz screen while the game drew 30). The App feeds
// this meter only on drawn race frames, with the real time since the previous drawn frame (frame stamps, before the frame
// clock snaps or clamps it). The readout is frames / time over a window and changes once per window, so it can be read.

export class FpsMeter {
  private frames = 0;
  private timeS = 0;
  private shown = 0;

  constructor(private readonly windowS = 0.5) {}

  /** One drawn frame; `elapsedS` the real time since the previous drawn frame (0 for the first). */
  frame(elapsedS: number): void {
    if (!(elapsedS > 0)) return;
    this.frames++;
    this.timeS += elapsedS;
    if (this.timeS >= this.windowS) {
      this.shown = this.frames / this.timeS;
      this.frames = 0;
      this.timeS = 0;
    }
  }

  /** Frames per second over the last full window; before the first one, the frames so far (0 with none). */
  get fps(): number {
    if (this.shown > 0) return this.shown;
    return this.timeS > 0 ? this.frames / this.timeS : 0;
  }

  reset(): void {
    this.frames = 0;
    this.timeS = 0;
    this.shown = 0;
  }
}
