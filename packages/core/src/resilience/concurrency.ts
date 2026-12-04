/** Releases a slot taken with `ConcurrencyLimiter.acquire`. Safe to call more than once. */
export type Release = () => void;

interface Waiter {
  resolve: (release: Release) => void;
  reject: (reason: unknown) => void;
  signal: AbortSignal | undefined;
  onAbort: () => void;
}

/**
 * Per-credential concurrency limit with a FIFO queue (docs/SPEC.md section 6: "fila").
 * Local engines such as Ignis serve one request at a time, so their limit is usually 1.
 */
export class ConcurrencyLimiter {
  private readonly active = new Map<string, number>();
  private readonly queues = new Map<string, Waiter[]>();

  constructor(private readonly limitFor: (key: string) => number) {}

  inFlight(key: string): number {
    return this.active.get(key) ?? 0;
  }

  queued(key: string): number {
    return this.queues.get(key)?.length ?? 0;
  }

  acquire(key: string, signal?: AbortSignal): Promise<Release> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const limit = Math.max(1, this.limitFor(key));
    if (this.inFlight(key) < limit) return Promise.resolve(this.take(key));
    return new Promise<Release>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        signal,
        onAbort: () => {
          const queue = this.queues.get(key) ?? [];
          const i = queue.indexOf(waiter);
          if (i >= 0) queue.splice(i, 1);
          reject(signal?.reason);
        },
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      const queue = this.queues.get(key) ?? [];
      queue.push(waiter);
      this.queues.set(key, queue);
    });
  }

  private take(key: string): Release {
    this.active.set(key, this.inFlight(key) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active.set(key, this.inFlight(key) - 1);
      this.next(key);
    };
  }

  private next(key: string): void {
    const queue = this.queues.get(key);
    const waiter = queue?.shift();
    if (!waiter) return;
    waiter.signal?.removeEventListener("abort", waiter.onAbort);
    waiter.resolve(this.take(key));
  }
}
