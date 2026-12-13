import { randomUUID } from "node:crypto";
import {
  HOST_TOOL_LIMITS,
  HOST_TOOLS_CALL,
  HOST_TOOLS_CANCEL,
  type HostToolDeclaration,
} from "../../../protocol/src/host-tools-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { toolCallResult } from "../mcp/catalogue-validation.ts";
import { notify } from "../service/application/rpc-frames.ts";
import { parseHostToolDeclarations } from "./validate.ts";

export const HOST_TOOL_GONE = "the program that provided this tool is no longer connected";

/** What a settled call gives the model; `cancelled` is a turn abort. */
export type HostToolOutcome =
  | { readonly content: readonly ControlValue[]; readonly isError?: boolean }
  | "cancelled";

/** A refused frame: the message goes back to the program that sent it. */
export class HostToolRefusal extends Error {}

interface Connection {
  tools: readonly HostToolDeclaration[];
}

interface Pending {
  readonly connectionId: string;
  readonly settle: (outcome: HostToolOutcome) => void;
  readonly touch: () => void;
}

const failed = (text: string): HostToolOutcome => ({
  content: [{ type: "text", text }],
  isError: true,
});

/** Tools that programs connected to the runtime offer the model, and the calls waiting on them. */
export class HostToolRegistry {
  readonly #connections = new Map<string, Connection>();
  readonly #channelFor: (connectionId: string) => ((frame: Uint8Array) => boolean) | undefined;
  readonly #pending = new Map<string, Pending>();

  /** `channelFor` is the one connection's own notice channel; calls are never broadcast. */
  constructor(channelFor: (connectionId: string) => ((frame: Uint8Array) => boolean) | undefined) {
    this.#channelFor = channelFor;
  }

  /** Replaces what `connectionId` offers. Nothing changes when the list is refused. */
  declare(
    connectionId: string,
    value: unknown,
    reserved: ReadonlySet<string>,
    credentials: readonly string[],
  ): readonly string[] {
    const tools = parseHostToolDeclarations(value, reserved, credentials);
    if (this.#channelFor(connectionId) === undefined)
      throw new HostToolRefusal("host tools need a connection that receives runtime notices");
    this.#connections.set(connectionId, { tools });
    return tools.map((tool) => tool.name);
  }

  declared(connectionId: string): readonly HostToolDeclaration[] {
    return this.#connections.get(connectionId)?.tools ?? [];
  }

  connected(connectionId: string): boolean {
    return this.#connections.has(connectionId);
  }

  /** The connection closed: its tools drop and every call waiting on it fails at once. */
  connectionClosed(connectionId: string): void {
    this.#connections.delete(connectionId);
    for (const pending of this.#pending.values())
      if (pending.connectionId === connectionId) pending.settle(failed(HOST_TOOL_GONE));
  }

  /** Sends the call to its declaring connection alone and waits for that connection's result. */
  invoke(
    connectionId: string,
    name: string,
    args: ControlObject,
    toolCallId: string,
    signal?: AbortSignal,
  ): Promise<HostToolOutcome> {
    const send = this.#channelFor(connectionId);
    if (signal?.aborted) return Promise.resolve("cancelled");
    if (send === undefined || !this.#connections.has(connectionId))
      return Promise.resolve(failed(HOST_TOOL_GONE));
    const callId = randomUUID();
    let resolve!: (outcome: HostToolOutcome) => void;
    const promise = new Promise<HostToolOutcome>((accept) => {
      resolve = accept;
    });
    let timer: NodeJS.Timeout;
    const settle = (outcome: HostToolOutcome): void => {
      if (!this.#pending.delete(callId)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const onAbort = (): void => {
      notify(send, HOST_TOOLS_CANCEL, { callId });
      settle("cancelled");
    };
    const capped = Date.now() + HOST_TOOL_LIMITS.callMs;
    const touch = (): void => {
      clearTimeout(timer);
      const left = capped - Date.now();
      // The host is told to stop: its late result would be ignored anyway.
      // oxlint-disable-next-line promise/no-multiple-resolved -- settle ignores every call after the first
      timer = setTimeout(
        () => {
          notify(send, HOST_TOOLS_CANCEL, { callId });
          settle(
            failed(
              left <= HOST_TOOL_LIMITS.timeoutMs
                ? `host tool "${name}" ran past the ${HOST_TOOL_LIMITS.callMs / 60_000} minute limit for one call`
                : `host tool "${name}" did not answer in time`,
            ),
          );
        },
        Math.max(0, Math.min(left, HOST_TOOL_LIMITS.timeoutMs)),
      );
    };
    this.#pending.set(callId, { connectionId, settle, touch });
    touch();
    signal?.addEventListener("abort", onAbort, { once: true });
    if (!notify(send, HOST_TOOLS_CALL, { callId, toolCallId, name, arguments: args }))
      settle(failed(HOST_TOOL_GONE));
    return promise;
  }

  #owned(connectionId: string, callId: string): Pending | undefined {
    const pending = this.#pending.get(callId);
    if (pending !== undefined && pending.connectionId !== connectionId)
      throw new HostToolRefusal("that tool call belongs to another connection");
    return pending;
  }

  /** Settles a call; a late or repeated result finds nothing waiting and is ignored (false). */
  result(
    connectionId: string,
    callId: string,
    content: unknown,
    isError: boolean | undefined,
  ): boolean {
    const pending = this.#owned(connectionId, callId);
    if (pending === undefined) return false;
    const value = toolCallResult({
      content: content as ControlValue,
      ...(isError === undefined ? {} : { isError }),
    });
    if (value === undefined) {
      pending.settle(failed("the host returned a result that is not valid tool content"));
      throw new HostToolRefusal("host tool result content is invalid");
    }
    if (Buffer.byteLength(JSON.stringify(value)) > HOST_TOOL_LIMITS.resultBytes) {
      pending.settle(failed(`host tool result exceeds ${HOST_TOOL_LIMITS.resultBytes} bytes`));
      throw new HostToolRefusal(`host tool result exceeds ${HOST_TOOL_LIMITS.resultBytes} bytes`);
    }
    pending.settle({
      content: value["content"] as readonly ControlValue[],
      ...(isError === undefined ? {} : { isError }),
    });
    return true;
  }

  /** Progress on a call restarts its deadline; false when nothing is waiting. */
  update(connectionId: string, callId: string): boolean {
    const pending = this.#owned(connectionId, callId);
    pending?.touch();
    return pending !== undefined;
  }
}
