import {
  PLUGIN_HOST_MAX_DEADLINE_MS,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostOccurrenceReference,
} from "../../protocol/src/plugin-host-contract.ts";

import type { HostRequestFrame } from "./send.ts";

interface Waiter {
  readonly method: PluginHostMethod;
  resolve(value: unknown): void;
  reject(error: Error): void;
  readonly timer: NodeJS.Timeout;
}
const MAX_LATE = 256;
// The host bounds every effect, approval wait included; this only outlasts its longest deadline.
const EFFECT_WAIT_MS = PLUGIN_HOST_MAX_DEADLINE_MS + 60_000;

/** Requests to the host awaiting an answer. A reply that arrives after its deadline is dropped, never fatal. */
export class Pending {
  readonly #live = new Map<string, Waiter>();
  /** Ids whose deadline passed; kept (oldest dropped first) so their late reply can still be decoded and ignored. */
  readonly #late = new Map<string, PluginHostMethod>();
  readonly #send: (frame: HostRequestFrame) => void;

  constructor(send: (frame: HostRequestFrame) => void) {
    this.#send = send;
  }

  /** Sends one request and resolves with its reply, or rejects after `ms` (effects: `EFFECT_WAIT_MS`). */
  call<M extends PluginHostMethod>(
    id: string,
    method: M,
    params: PluginHostMethodMap[M]["params"],
    ms: number,
  ): Promise<PluginHostMethodMap[M]["result"]> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.#live.delete(id);
          this.#expired(id, method);
          reject(new Error(`${method}: deadline`));
          // The host may still be waiting for approval: stop the action so it cannot run after this failure.
          if (method === "host.effect.execute" && "actionId" in params) this.#cancel(id, params);
        },
        method === "host.effect.execute" ? EFFECT_WAIT_MS : ms,
      );
      this.#live.set(id, { method, resolve, reject, timer });
      try {
        this.#send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.#live.delete(id);
        reject(error);
      }
    });
  }

  method(id: string | undefined): PluginHostMethod | undefined {
    return id === undefined ? undefined : (this.#live.get(id)?.method ?? this.#late.get(id));
  }

  /** Delivers a reply; false when `id` was never asked (a protocol fault), true when delivered or late. */
  settle(id: string | undefined, outcome: { error: string } | { result: unknown }): boolean {
    if (id === undefined) return false;
    const waiter = this.#live.get(id);
    if (!waiter) return this.#late.delete(id);
    clearTimeout(waiter.timer);
    this.#live.delete(id);
    if ("error" in outcome) waiter.reject(new Error(outcome.error));
    else waiter.resolve(outcome.result);
    return true;
  }

  #expired(id: string, method: PluginHostMethod) {
    this.#late.set(id, method);
    if (this.#late.size > MAX_LATE) this.#late.delete(this.#late.keys().next().value ?? id);
  }

  #cancel(
    id: string,
    { instanceId, occurrenceId, actionId }: PluginHostOccurrenceReference & { actionId: string },
  ) {
    const cancel = `${id}-cancel`;
    this.#expired(cancel, "host.effect.cancel");
    this.#send({
      jsonrpc: "2.0",
      id: cancel,
      method: "host.effect.cancel",
      params: { instanceId, occurrenceId, actionId, reason: "deadline" },
    });
  }
}
