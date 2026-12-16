// Time slicing for heavy builders. DOM-free and safe to import headless (only touches `performance`, `scheduler`,
// `MessageChannel` and `setTimeout` when they exist).
//
// Pattern: a heavy builder is written once as a generator (`function*`) that `yield`s at safe points (per scatter
// row, per terrain row, per building chunk, ...). Two drivers run it:
//   - `runSync(gen)`: runs to the end without yielding. The sync APIs (`new Track(...)`, `placeScenery(...)`, the
//     headless sim, probes, tests) use it, so they stay synchronous and deterministic.
//   - `runSliced(gen, slicer)`: the browser driver. It lets the generator run for `slicer.budgetMs`, then yields to
//     the browser (`scheduler.yield()` when present, else a MessageChannel / setTimeout(0)) so frames paint and input
//     is handled, and resumes. Never relies on requestAnimationFrame (a hidden tab does not hang).
// The generator does the same work in the same order whichever driver runs it, so results are bit-identical.
//
// A generator may yield a number in 0..1 (its own progress) or undefined; `runSliced` forwards the numbers to
// `onProgress`. `scaled(gen, a, b)` maps a nested generator's progress into [a, b] of the outer one.

/** A resumable computation: yields at safe points (optionally with a 0..1 progress), returns its result. */
export type Sliced<T> = Generator<number | undefined, T, undefined>;

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Thrown by `runSliced` when `isCancelled()` turns true (a superseded build stops at its next safe point). */
export class SliceCancelled extends Error {
  constructor() {
    super("slice cancelled");
    this.name = "SliceCancelled";
  }
}

/** Runs a generator to completion without yielding to the browser. */
export function runSync<T>(gen: Sliced<T>): T {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

let channel: { port: MessagePort; waiting: (() => void)[] } | null = null;

/** A MessageChannel message (no 4 ms timer clamp), else setTimeout(0) outside a page. */
function yieldViaChannel(): Promise<void> {
  const g = globalThis as { document?: unknown };
  // a MessageChannel keeps a Node process alive: only use it in a page
  if (typeof MessageChannel !== "undefined" && typeof g.document !== "undefined") {
    if (!channel) {
      const mc = new MessageChannel();
      const waiting: (() => void)[] = [];
      mc.port1.onmessage = () => waiting.shift()?.();
      channel = { port: mc.port2, waiting };
    }
    const c = channel;
    return new Promise<void>((resolve) => {
      c.waiting.push(resolve);
      c.port.postMessage(0);
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Yields the main thread: `scheduler.yield()`, else a MessageChannel message, else setTimeout(0). */
export function yieldToMain(): Promise<void> {
  const g = globalThis as { scheduler?: { yield?: () => Promise<void> } };
  if (g.scheduler && typeof g.scheduler.yield === "function") return g.scheduler.yield();
  return yieldViaChannel();
}

/**
 * Like `yieldToMain` but never `scheduler.yield()`. Measured in Chrome: its continuations run before the next
 * rendering opportunity, so a menu animating behind a sliced build painted only every ~100 ms (18 fps); a
 * MessageChannel yield let it paint at 46 fps with about the same build throughput. Use it where a visible
 * animation must keep running during a build (the menu backdrop).
 */
export function yieldToPaint(): Promise<void> {
  return yieldViaChannel();
}

/** A per-slice time budget: `runSliced` calls `due()` after every generator step and `yield()` when it is true. */
export class Slicer {
  private sliceStart = now();
  /** Slices taken so far / longest synchronous slice, ms (diagnostics: `maxSliceMs` is the long-task estimate). */
  yields = 0;
  maxSliceMs = 0;

  constructor(
    public budgetMs: number,
    private readonly yieldFn: () => Promise<void> = yieldToMain,
  ) {}

  /** True once the current slice has used its budget. */
  due(): boolean {
    return now() - this.sliceStart >= this.budgetMs;
  }

  /** Ends the current slice, lets the browser run, and starts the next slice. */
  async yield(): Promise<void> {
    this.maxSliceMs = Math.max(this.maxSliceMs, now() - this.sliceStart);
    this.yields++;
    await this.yieldFn();
    this.sliceStart = now();
  }

  /** Marks the start of a slice (after awaiting something else): the budget counts from here. */
  begin(): void {
    this.sliceStart = now();
  }

  /** Records the running slice in `maxSliceMs` (call when a run ends). */
  end(): void {
    this.maxSliceMs = Math.max(this.maxSliceMs, now() - this.sliceStart);
  }
}

export interface SliceOptions {
  /** Receives each progress value (0..1) the generator yields. */
  onProgress?: (fraction: number) => void;
  /** Checked after every step: true stops the run with SliceCancelled (the generator is closed). */
  isCancelled?: () => boolean;
}

/** Slice budgets, ms: behind the menu backdrop (it keeps animating while a map builds) and on the loading screen
 *  (throughput matters, the progress bar only has to paint). */
export const MENU_SLICE_MS = 6;
export const LOAD_SLICE_MS = 35;

/** Runs a generator in slices of `slicer.budgetMs`, yielding to the browser between slices. Progress is reported once
 *  per slice (not per step), so a listener that touches the DOM is not called thousands of times. */
export async function runSliced<T>(gen: Sliced<T>, slicer: Slicer, opts: SliceOptions = {}): Promise<T> {
  slicer.begin();
  let latest: number | undefined;
  for (;;) {
    if (opts.isCancelled?.()) {
      gen.return(undefined as never);
      throw new SliceCancelled();
    }
    const r = gen.next();
    if (r.done) {
      slicer.end();
      return r.value;
    }
    if (r.value !== undefined) latest = r.value;
    if (slicer.due()) {
      if (latest !== undefined) opts.onProgress?.(latest);
      await slicer.yield();
    }
  }
}

/** A nested generator whose 0..1 progress is mapped into [a, b] of the caller's range (`yield* scaled(g, 0.2, 0.6)`). */
export function* scaled<T>(gen: Sliced<T>, a: number, b: number): Sliced<T> {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
    yield r.value === undefined ? undefined : a + (b - a) * r.value;
  }
}

/** True every `every`-th call (a counter for yielding at a coarser grain than the loop it sits in). */
export function ticker(every: number): () => boolean {
  let n = 0;
  return () => ++n % every === 0;
}

/**
 * How an async builder (one that awaits assets, so it is not a generator) paces itself: `slicer` is its budget,
 * `onProgress` gets 0..1 of the build, `isCancelled` makes `pause()` throw SliceCancelled once the build is superseded.
 */
export interface BuildPacing {
  slicer: Slicer;
  onProgress?: (fraction: number) => void;
  isCancelled?: () => boolean;
}

/** A `pause()` for an async builder: throws SliceCancelled when cancelled, yields to the browser when the slice is used up.
 *  Without pacing (headless, tests) it is a no-op. Call it every few tens of microseconds of work, `await`ed. */
export function makePause(p?: BuildPacing): () => Promise<void> {
  return async () => {
    if (!p) return;
    if (p.isCancelled?.()) throw new SliceCancelled();
    if (p.slicer.due()) await p.slicer.yield();
  };
}

/** Pacing for a sub-range [a, b] of the caller's progress. */
export function subPacing(p: BuildPacing | undefined, a: number, b: number): BuildPacing | undefined {
  if (!p) return undefined;
  return {
    slicer: p.slicer,
    isCancelled: p.isCancelled,
    onProgress: p.onProgress ? (f) => p.onProgress!(a + (b - a) * f) : undefined,
  };
}
