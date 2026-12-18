/** Reserve capacity until the stream ends, including the client's disconnect path. */
export class CapacityError extends Error {}
type Ticket = { memory: number; admit(): void };
export class DeviceQueue {
  private active = 0;
  private reserved = 0;
  private waiting: Ticket[] = [];

  constructor(
    private readonly slots = 1,
    private readonly depth = 8,
    private readonly budget = Infinity,
  ) {
    if (!Number.isInteger(slots) || slots < 1 || !Number.isInteger(depth) || depth < 0 || !(budget > 0))
      throw new RangeError("Invalid device limits");
  }

  get status() {
    return {
      active: this.active,
      queued: this.waiting.length,
      reservedMiB: this.reserved,
      limitMiB: Number.isFinite(this.budget) ? this.budget : null,
    };
  }

  private drain() {
    while (this.waiting.length && this.active < this.slots) {
      const ticket = this.waiting[0];
      if (!ticket || this.reserved + ticket.memory > this.budget) break;
      this.waiting.shift();
      this.active++;
      this.reserved += ticket.memory;
      ticket.admit();
    }
  }

  check(memory: number) {
    if (!Number.isFinite(memory) || memory < 0 || memory > this.budget)
      throw new CapacityError("memory_limit");
    if (
      (this.active >= this.slots || this.reserved + memory > this.budget || this.waiting.length) &&
      this.waiting.length >= this.depth
    )
      throw new CapacityError("queue_full");
  }
  async acquire(signal: AbortSignal, memory = 0) {
    signal.throwIfAborted();
    this.check(memory);
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        this.waiting = this.waiting.filter((t) => t !== ticket);
        reject(signal.reason);
        this.drain();
      };
      const ticket = {
        memory,
        admit: () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        },
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.waiting.push(ticket);
      this.drain();
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.reserved -= memory;
      this.drain();
    };
  }

  async stream(signal: AbortSignal, memory: number, request: () => Promise<Response>) {
    const release = await this.acquire(signal, memory);
    try {
      signal.throwIfAborted();
      const response = await request();
      if (!response.body) {
        release();
        return response;
      }
      const reader = response.body.getReader();
      const abort = () => {
        void reader.cancel().catch(() => {});
        release();
      };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      const finish = () => {
        signal.removeEventListener("abort", abort);
        release();
      };
      return new Response(
        new ReadableStream({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                finish();
                controller.close();
              } else controller.enqueue(value);
            } catch (e) {
              finish();
              controller.error(e);
            }
          },
          async cancel(reason) {
            finish();
            await reader.cancel(reason);
          },
        }),
        { headers: response.headers, status: response.status },
      );
    } catch (e) {
      release();
      throw e;
    }
  }
}
