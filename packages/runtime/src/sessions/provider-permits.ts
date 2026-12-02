/** A permit follows a local response stream, not a turn's lifetime or approval wait. */
export class ProviderPermits {
  private active = 0;
  private readonly waiting: {
    signal: AbortSignal | undefined;
    capacity: number;
    grant(): void;
    reject(reason: unknown): void;
    abort(): void;
  }[] = [];
  /** Requests in flight at once for a caller that names none; the user's setting changes it live. */
  capacity: number;
  constructor(capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new TypeError("invalid provider capacity");
    this.capacity = capacity;
  }
  private drain(): void {
    while (this.waiting[0] && this.active < this.waiting[0].capacity) this.waiting.shift()?.grant();
  }
  private acquire(signal: AbortSignal | undefined, capacity: number): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const entry = {
        signal,
        capacity,
        reject,
        abort: () => {
          const index = this.waiting.indexOf(entry);
          if (index >= 0) this.waiting.splice(index, 1);
          this.drain();
          reject(signal?.reason);
        },
        grant: () => {
          signal?.removeEventListener("abort", entry.abort);
          this.active++;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            this.active--;
            this.drain();
          });
        },
      };
      if (this.waiting.length === 0 && this.active < capacity) entry.grant();
      else {
        this.waiting.push(entry);
        signal?.addEventListener("abort", entry.abort, { once: true });
      }
    });
  }
  wrap(fetcher: typeof fetch, capacity = this.capacity): typeof fetch {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new TypeError("invalid provider capacity");
    return async (input, init) => {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const release = await this.acquire(signal ?? undefined, capacity);
      try {
        const response = await fetcher(input, init);
        if (!response.body) {
          release();
          return response;
        }
        const reader = response.body.getReader();
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const result = await reader.read();
              if (result.done) {
                release();
                controller.close();
              } else controller.enqueue(result.value);
            } catch (error) {
              release();
              controller.error(error);
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              release();
            }
          },
        });
        return new Response(stream, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      } catch (error) {
        release();
        throw error;
      }
    };
  }
}
