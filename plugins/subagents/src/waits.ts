import type { DelegateHost } from "./delegate.ts";

/** How many waits on children the host holds at once for one plugin process; it refuses more. */
const HOST_WAITS = 16;

/** The waits of every call in this process: past the host's limit, a wait queues for its turn. */
export class ChildWaits {
  private free = HOST_WAITS;
  private readonly queue: (() => void)[] = [];

  /** Runs `wait` once there is room; rejects when `signal` aborts before that. */
  async run<T>(signal: AbortSignal, wait: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await this.turn(signal);
    try {
      return await wait();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }

  private turn(signal: AbortSignal): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const stop = () => {
      this.queue.splice(this.queue.indexOf(start), 1);
      reject(new Error("cancelled while waiting for a turn"));
    };
    const start = () => {
      signal.removeEventListener("abort", stop);
      resolve();
    };
    if (signal.aborted) reject(new Error("cancelled while waiting for a turn"));
    else {
      this.queue.push(start);
      signal.addEventListener("abort", stop, { once: true });
    }
    return promise;
  }
}

/** `host` for one call, whose waits take their turn among those of all calls. */
export const takingTurns = (
  host: DelegateHost,
  waits: ChildWaits,
  signal: AbortSignal,
): DelegateHost => ({
  ...host,
  effect: (occurrenceId, spec) =>
    spec.kind === "child.await"
      ? waits.run(signal, () => host.effect(occurrenceId, spec))
      : host.effect(occurrenceId, spec),
});
