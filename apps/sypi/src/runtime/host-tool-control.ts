import {
  HOST_TOOLS_CALL,
  HOST_TOOLS_CANCEL,
  HOST_TOOLS_RESULT,
  HOST_TOOLS_SET,
  HOST_TOOLS_UPDATE,
} from "../../../../packages/protocol/src/host-tools-contract.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { failure, type ControlResult } from "./control.ts";

/** What the runtime tells the program that declared the tools. */
export type HostToolFrame =
  | {
      readonly type: "call";
      readonly callId: string;
      readonly toolCallId: string;
      readonly name: string;
      readonly arguments: ControlObject;
    }
  | { readonly type: "cancel"; readonly callId: string };

/** The tools this connection offers the model: declared, answered, and called back by the runtime. */
export interface HostToolControl {
  /**
   * Replaces this connection's tools; refuses, naming the tool and the rule, when one is invalid.
   * `owner` is the runtime's token for this connection: only consent prompts carrying it are ours.
   */
  set(
    tools: readonly ControlObject[],
  ): Promise<{ readonly ok: true; readonly owner: string } | Extract<ControlResult, { ok: false }>>;
  result(
    callId: string,
    content: readonly ControlValue[],
    isError?: boolean,
  ): Promise<ControlResult>;
  update(callId: string): Promise<ControlResult>;
  /** Answers a pending consent prompt for a call of one of these tools (allow once, or deny). */
  decide(approval: ControlObject, allow: boolean): Promise<ControlResult>;
  /** Called for each call or cancel the runtime sends this connection. Returns the unsubscribe. */
  onFrame(listener: (frame: HostToolFrame) => void): () => void;
  /** Called for each consent prompt the runtime raises for a tool call. Returns the unsubscribe. */
  onApproval(listener: (approval: ControlObject) => void): () => void;
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** The control over the runtime's `client.hosttools.*` calls, and the route its `runtime.hosttools.*` notices take. */
export function hostToolControl(
  call: (method: string, params: ControlObject) => Promise<ControlResult>,
  request: (method: string, params: ControlObject) => Promise<unknown>,
): {
  readonly control: HostToolControl;
  readonly receive: (method: string, params: Record<string, unknown> | undefined) => void;
} {
  const listeners = new Set<(frame: HostToolFrame) => void>();
  const approvals = new Set<(approval: ControlObject) => void>();
  return {
    control: {
      set: async (tools) => {
        try {
          const reply = await request(HOST_TOOLS_SET, { tools: [...tools] });
          const owner = (reply as ControlObject | undefined)?.["owner"];
          if (typeof owner !== "string")
            throw new Error("the runtime named no owner for the host tools");
          return { ok: true, owner };
        } catch (error) {
          return failure(error);
        }
      },
      result: (callId, content, isError) =>
        call(HOST_TOOLS_RESULT, {
          callId,
          content: [...content],
          ...(isError === undefined ? {} : { isError }),
        }),
      update: (callId) => call(HOST_TOOLS_UPDATE, { callId }),
      decide: (approval, allow) =>
        call("client.mcp.approval.decide", { approval, decision: allow ? "allow-once" : "deny" }),
      onApproval(listener) {
        approvals.add(listener);
        return () => void approvals.delete(listener);
      },
      onFrame(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    receive(method, params) {
      if (method === "runtime.mcp.approval.pending") {
        if (params !== undefined)
          for (const listener of approvals) listener(params as ControlObject);
        return;
      }
      const callId = text(params?.["callId"]);
      if (callId === undefined) return;
      let frame: HostToolFrame | undefined;
      if (method === HOST_TOOLS_CANCEL) frame = { type: "cancel", callId };
      else if (method === HOST_TOOLS_CALL) {
        const name = text(params?.["name"]);
        const toolCallId = text(params?.["toolCallId"]);
        const args = params?.["arguments"];
        if (
          name !== undefined &&
          toolCallId !== undefined &&
          typeof args === "object" &&
          args !== null
        )
          frame = { type: "call", callId, toolCallId, name, arguments: args as ControlObject };
      }
      if (frame !== undefined) for (const listener of listeners) listener(frame);
    },
  };
}
