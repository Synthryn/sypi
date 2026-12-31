import { encodeRpcResponse, type RpcId } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { PluginHostDialogAsk } from "../../../protocol/src/plugin-host-contract.ts";
import type { AskedInFull } from "../tools/ask-in-full.ts";
import type { McpClientPolicy } from "./client-policy.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";

export type McpClientReply =
  | { readonly result: ControlObject }
  | { readonly error: { readonly code: number; readonly message: string } };

/** What the client does for one connected server: what it advertises and how it answers its requests. */
export interface McpClientHandlers {
  /** The client capabilities sent when the connection starts. */
  readonly capabilities: ControlObject;
  /** `undefined`: the method is not one this client answers. */
  handle(
    method: string,
    params: ControlValue | undefined,
    signal: AbortSignal,
  ): Promise<McpClientReply | undefined>;
  /** Whether the server has been told the workspace folders, so a change is worth announcing. */
  readonly sharesRoots: () => boolean;
}

/** One feature of the client side: its capability and the methods it answers. */
export interface McpClientFeature {
  readonly capability: ControlObject;
  handle(
    method: string,
    params: ControlValue | undefined,
    signal: AbortSignal,
  ): Promise<McpClientReply | undefined>;
}

/** What the features need from the runtime. */
export interface McpClientContext {
  readonly server: { readonly id: string; readonly name: string };
  readonly policy: () => McpClientPolicy;
  /** Puts a question to the person with all of its text; `unavailable` when nobody is attached. */
  readonly dialog: (spec: PluginHostDialogAsk, signal: AbortSignal) => Promise<AskedInFull>;
}

/**
 * Counts the requests the client is answering. A person's thinking time is not the server's
 * delay, so the caller's timers wait while this is busy and start over afterwards.
 */
export class ClientWait {
  #busy = 0;
  #epoch = 0;
  get busy(): boolean {
    return this.#busy > 0;
  }
  /** Changes whenever an answer finishes. */
  get epoch(): number {
    return this.#epoch;
  }
  async run<T>(work: () => Promise<T>, spent: (ms: number) => void): Promise<T> {
    const started = performance.now();
    this.#busy++;
    try {
      return await work();
    } finally {
      this.#busy--;
      this.#epoch++;
      spent(performance.now() - started);
    }
  }
}

/**
 * Answers one request a server sent after the connection started; unknown methods get the standard
 * refusal. The person's time to answer is not the server's delay: `budget` moves later by it and the
 * call timer in `ClientWait` starts over.
 */
export async function answerServerRequest(input: {
  readonly transport: CurrentMcpTransport;
  readonly message: { readonly id: RpcId; readonly method: string; readonly params?: ControlValue };
  readonly client: McpClientHandlers | undefined;
  readonly signal: AbortSignal;
  readonly wait: ClientWait;
  /** A deadline that moves later by the time the person took. */
  readonly budget: { deadline: number } | undefined;
}): Promise<void> {
  const { transport } = input;
  const { id, method, params } = input.message;
  const isRecord = params !== null && typeof params === "object" && !Array.isArray(params);
  const reply = async (body: McpClientReply): Promise<void> => {
    await transport.send(encodeRpcResponse(id, body));
  };
  if (method === "ping") {
    await reply(
      params === undefined || isRecord
        ? { result: {} }
        : { error: { code: -32602, message: "Invalid ping parameters" } },
    );
    return;
  }
  let answer: McpClientReply | undefined;
  try {
    answer = await input.wait.run(
      () => input.client?.handle(method, params, input.signal) ?? Promise.resolve(undefined),
      (ms) => {
        if (input.budget) input.budget.deadline += ms;
      },
    );
  } catch {
    if (input.signal.aborted) return;
    answer = { error: { code: -32603, message: "The client could not answer this request" } };
  }
  await reply(
    answer ?? {
      error: {
        code: -32601,
        message: `MCP client does not support ${method}; no client capability was advertised`,
      },
    },
  );
}
