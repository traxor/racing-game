// Prefetcher: background download of the files a map's race will need, so the first visit does not wait on the network.
// Browser only: headless (no window / fetch) every method is a no-op and the sim never sees it.
//
// Two ways to fetch a file (`prefetchMode` in mapAssets.ts):
//  - "buffer": `AssetLibrary.fetchBuffer(url)`: the bytes stay in the library (race code asks it for the same url).
//    Not abortable (small files: models and 1k textures), so a pause only stops starting new ones.
//  - "http": `fetch(url, { cache: "force-cache", priority })` and the body is read and dropped: only the HTTP cache is warm.
// Priorities: "high" (hovered / selected / loading map) runs before "low" (idle background). `pause()` aborts the low
// requests in flight (they return to the front of the queue) and holds the low queue: the loading race owns the network.
// `resume()` continues. High work always runs, even while paused (it is what the race itself is about to ask for).
import type { AssetLibrary } from "./AssetLibrary";
import { isTransientStatus, prefetchMode } from "./mapAssets";

export type PrefetchPriority = "high" | "low";

export interface PrefetchStats {
  queued: number;
  active: number;
  done: number;
  failed: number;
  /** Bytes downloaded (buffer files: their size; http files: bytes read; aborted partial reads count). */
  bytes: number;
  paused: boolean;
}

interface Job {
  url: string;
  priority: PrefetchPriority;
  abort?: AbortController;
}

export interface PrefetcherOptions {
  getAssets: () => Promise<AssetLibrary>;
  /** Parallel downloads. Default 2. */
  concurrency?: number;
}

export class Prefetcher {
  private readonly queue: Job[] = [];
  private readonly active = new Map<string, Job>();
  private readonly done = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly concurrency: number;
  private bytes = 0;
  private paused = false;
  private disposed = false;
  private readonly enabled = typeof window !== "undefined" && typeof fetch === "function";

  constructor(private readonly opts: PrefetcherOptions) {
    this.concurrency = opts.concurrency ?? 2;
  }

  /** Queues urls (deduped against queued, running and finished ones; a queued low url is upgraded by a high request). */
  enqueue(urls: readonly string[], priority: PrefetchPriority): void {
    if (!this.enabled || this.disposed) return;
    for (const url of urls) {
      if (this.done.has(url)) continue;
      const running = this.active.get(url);
      if (running) {
        if (priority === "high") running.priority = "high";
        continue;
      }
      const queued = this.queue.find((j) => j.url === url);
      if (queued) {
        if (priority === "high") queued.priority = "high";
        continue;
      }
      this.queue.push({ url, priority });
    }
    this.pump();
  }

  /** The loading race owns the network: abort low-priority requests in flight (re-queued) and hold the low queue. */
  pause(): void {
    this.paused = true;
    for (const job of this.active.values()) if (job.priority === "low") job.abort?.abort();
  }

  resume(): void {
    this.paused = false;
    this.pump();
  }

  stats(): PrefetchStats {
    return {
      queued: this.queue.length,
      active: this.active.size,
      done: this.done.size,
      failed: this.failed.size,
      bytes: this.bytes,
      paused: this.paused,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    for (const job of this.active.values()) job.abort?.abort();
  }

  private next(): Job | null {
    let best = -1;
    for (let i = 0; i < this.queue.length; i++) {
      const j = this.queue[i]!;
      if (this.paused && j.priority === "low") continue;
      if (j.priority === "high") {
        best = i;
        break;
      }
      if (best < 0) best = i;
    }
    return best < 0 ? null : this.queue.splice(best, 1)[0]!;
  }

  private pump(): void {
    while (!this.disposed && this.active.size < this.concurrency) {
      const job = this.next();
      if (!job) return;
      this.active.set(job.url, job);
      void this.run(job).finally(() => {
        this.active.delete(job.url);
        this.pump();
      });
    }
  }

  private async run(job: Job): Promise<void> {
    try {
      if (prefetchMode(job.url) === "buffer") {
        const assets = await this.opts.getAssets();
        const buf = await assets.fetchBuffer(job.url);
        if (buf) {
          this.bytes += buf.byteLength;
          this.settle(job.url);
        } else {
          this.failed.add(job.url);
          // a transient failure isn't done: the next request for the url asks again
          if (!assets.isRetryable(job.url)) this.done.add(job.url);
        }
        return;
      }
      job.abort = new AbortController();
      const res = await fetch(job.url, { cache: "force-cache", priority: job.priority, signal: job.abort.signal });
      // a dev server answers an unknown path with index.html: that is a miss, not a download
      if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) {
        await res.body?.cancel();
        this.failed.add(job.url);
        if (!isTransientStatus(res.status)) this.done.add(job.url);
        return;
      }
      const reader = res.body?.getReader();
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          this.bytes += value.byteLength;
        }
      } else {
        this.bytes += (await res.arrayBuffer()).byteLength;
      }
      this.settle(job.url);
    } catch {
      if (job.abort?.signal.aborted && !this.disposed) {
        this.queue.unshift({ url: job.url, priority: job.priority }); // aborted by pause: try again on resume
        return;
      }
      this.failed.add(job.url); // thrown (network, body read): left out of `done`
    }
  }

  private settle(url: string): void {
    this.failed.delete(url);
    this.done.add(url);
  }
}
