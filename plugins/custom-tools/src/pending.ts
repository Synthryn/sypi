import type { PluginHostMethod } from "@synthryn/sypi/sdk/host";

interface Waiter {
  readonly method: PluginHostMethod;
  resolve(value: unknown): void;
  reject(error: Error): void;
  readonly timer: NodeJS.Timeout;
}
const MAX_LATE = 256;

/** Requests to the host awaiting an answer. A reply that arrives after its deadline is dropped, never fatal. */
export class Pending {
  readonly #live = new Map<string, Waiter>();
  /** Ids whose deadline passed; kept (oldest dropped first) so their late reply can still be decoded and ignored. */
  readonly #late = new Map<string, PluginHostMethod>();

  add<T>(id: string, method: PluginHostMethod, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#live.delete(id);
        this.#late.set(id, method);
        if (this.#late.size > MAX_LATE) this.#late.delete(this.#late.keys().next().value ?? id);
        reject(new Error(`${method}: deadline`));
      }, ms);
      this.#live.set(id, { method, resolve, reject, timer });
    });
  }

  /** The method a reply to `id` answers, whether it is still awaited or late. */
  method(id: string | undefined): PluginHostMethod | undefined {
    return id === undefined ? undefined : (this.#live.get(id)?.method ?? this.#late.get(id));
  }

  drop(id: string) {
    clearTimeout(this.#live.get(id)?.timer);
    this.#live.delete(id);
  }

  /** Delivers a reply; false when `id` was never asked (a protocol fault), true when delivered or late. */
  settle(id: string | undefined, outcome: { error: string } | { result: unknown }): boolean {
    if (id === undefined) return false;
    const waiter = this.#live.get(id);
    if (!waiter) return this.#late.delete(id);
    this.drop(id);
    if ("error" in outcome) waiter.reject(new Error(outcome.error));
    else waiter.resolve(outcome.result);
    return true;
  }
}
