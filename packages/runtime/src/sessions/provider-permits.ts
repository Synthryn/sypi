/** A permit follows a local response stream, not a turn's lifetime or approval wait. */
export class ProviderPermits {
  private active = 0;
  private readonly activeBy = new Map<string, number>();
  private readonly waiting: {
    signal: AbortSignal | undefined;
    capacity: number;
    provider: string | undefined;
    grant(): void;
    reject(reason: unknown): void;
    abort(): void;
  }[] = [];
  /** Requests in flight at once for a caller that names none; the user's setting changes it live. */
  capacity: number;
  /** Requests in flight at once per provider id, on top of the overall capacity; changes apply live. */
  limits: ReadonlyMap<string, number> = new Map();
  constructor(capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new TypeError("invalid provider capacity");
    this.capacity = capacity;
  }
  private providerHasRoom(provider: string | undefined): boolean {
    const limit = provider === undefined ? undefined : this.limits.get(provider);
    return limit === undefined || (this.activeBy.get(provider as string) ?? 0) < limit;
  }
  /**
   * Grants in order. A request held back only by its own provider's cap is passed over, so a slow
   * provider never blocks another; one held back by the overall capacity stops the line.
   */
  private drain(): void {
    for (let index = 0; index < this.waiting.length;) {
      const entry = this.waiting[index] as (typeof this.waiting)[number];
      if (this.active >= entry.capacity) return;
      if (!this.providerHasRoom(entry.provider)) index++;
      else {
        this.waiting.splice(index, 1);
        entry.grant();
        index = 0;
      }
    }
  }
  private acquire(
    signal: AbortSignal | undefined,
    capacity: number,
    provider: string | undefined,
  ): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const entry = {
        signal,
        capacity,
        provider,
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
          if (provider !== undefined)
            this.activeBy.set(provider, (this.activeBy.get(provider) ?? 0) + 1);
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            this.active--;
            if (provider !== undefined) {
              const left = (this.activeBy.get(provider) ?? 1) - 1;
              if (left > 0) this.activeBy.set(provider, left);
              else this.activeBy.delete(provider);
            }
            this.drain();
          });
        },
      };
      this.waiting.push(entry);
      signal?.addEventListener("abort", entry.abort, { once: true });
      this.drain();
    });
  }
  /** `provider` is the account's provider id; a cap set for it in `limits` holds its requests back alone. */
  wrap(fetcher: typeof fetch, capacity = this.capacity, provider?: string): typeof fetch {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new TypeError("invalid provider capacity");
    return async (input, init) => {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const release = await this.acquire(signal ?? undefined, capacity, provider);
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
