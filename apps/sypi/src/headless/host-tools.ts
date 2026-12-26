import type { Erased } from "../features/private/session.ts";
import { randomUUID } from "node:crypto";
import { hostToolsIdentity } from "../../../../packages/protocol/src/host-tools-contract.ts";
import type { HandoffConfig } from "../config/domains/handoff.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import type { ControlResult, RuntimeControl } from "../runtime/control.ts";
import type { RpcResult } from "./rpc.ts";

/** What `openRuntime` adds to the session: whether `headless.hostTools` is on. */
export interface HostToolsGate {
  readonly hostToolsEnabled?: boolean;
  /** The handoff wording and limits for the `handoff` command. */
  readonly handoff?: HandoffConfig;
  /** Erases what a private run started; text says why something was kept. */
  readonly erasePrivate?: () => Promise<Erased | undefined>;
}

const CLOSED = "the program that provided this tool closed its input";

type Handler = (message: Record<string, unknown>) => Promise<RpcResult>;
const callId = (message: Record<string, unknown>): string | undefined =>
  typeof message["id"] === "string" ? message["id"] : undefined;
/** The `content` of an OMP `AgentToolResult`, or undefined when the value is not one. */
const agentResultContent = (value: unknown): ControlValue[] | undefined =>
  typeof value === "object" && value !== null && Array.isArray((value as ControlObject)["content"])
    ? ((value as ControlObject)["content"] as ControlValue[])
    : undefined;
const NO_TOOLS = { ok: false, reason: "this runtime cannot take host tools" } as const;
const refused = (error: string): RpcResult => ({ ok: false, error });
const isObject = (value: unknown): value is ControlObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The host tool frames of `--mode ndjson`: `set_host_tools`, `host_tool_result` and `host_tool_update`
 * go to the runtime; its calls come back as `host_tool_call` and `host_tool_cancel`. The tools stay
 * with the runtime connection that declared them, so nothing is registered while the setting is off.
 */
export function createHostTools(
  control: RuntimeControl,
  enabled: boolean,
  emit: (event: Record<string, unknown>) => void,
): {
  readonly handlers: Record<string, Handler>;
  readonly close: () => Promise<void>;
  /** Answers an approval this module raised; undefined for any other. */
  readonly answer: (approvalId: string, allow: boolean) => Promise<RpcResult> | undefined;
} {
  const consent = new Map<string, ControlObject>(); // prompts the caller has not answered
  const waiting = new Set<string>(); // calls the host has not answered
  const hostTools = control.hostTools;
  const offered = new Set<string>(); // names this connection registered with the runtime
  let owner: string | undefined; // the runtime's token for this connection, from the last set
  const stop = hostTools?.onFrame((frame) => {
    if (frame.type === "cancel") {
      waiting.delete(frame.callId);
      emit({ type: "host_tool_cancel", id: randomUUID(), targetId: frame.callId });
    } else {
      waiting.add(frame.callId);
      emit({
        type: "host_tool_call",
        id: frame.callId,
        toolCallId: frame.toolCallId,
        toolName: frame.name,
        arguments: frame.arguments,
      });
    }
  });
  // Only a prompt for a host tool this connection registered is ours: the runtime sends the same
  // notice to every connection, and raises it for configured MCP servers too. The owner token is
  // what tells our tools from another program's tool of the same name.
  const stopApprovals = hostTools?.onApproval((approval) => {
    const id = approval["approvalId"];
    const tool = approval["tool"];
    const selector = approval["selector"];
    if (typeof id !== "string" || typeof tool !== "string" || hostTools === undefined) return;
    if (!enabled || owner === undefined || !offered.has(tool) || !isObject(selector)) return;
    if (approval["owner"] !== owner || selector["serverIdentity"] !== hostToolsIdentity(owner))
      return;
    consent.set(id, approval);
    emit({
      type: "approval_request",
      approvalId: id,
      tool,
      arguments: JSON.stringify(approval["arguments"] ?? {}),
      scope: "this call",
      prompt: `Run the host tool "${tool}"? It runs in the program driving this session.`,
    });
  });
  const settle = (result: ControlResult): RpcResult =>
    result.ok ? { ok: true } : refused(result.reason);
  return {
    answer(approvalId, allowed) {
      const approval = consent.get(approvalId);
      if (approval === undefined || hostTools === undefined) return undefined;
      consent.delete(approvalId);
      return hostTools.decide(approval, allowed).then(settle);
    },
    handlers: {
      async set_host_tools(message) {
        if (!enabled)
          return refused("headless.hostTools is off; turn it on to let this program offer tools");
        if (hostTools === undefined) return refused("this runtime cannot take host tools");
        const tools = message["tools"];
        if (!Array.isArray(tools) || !tools.every(isObject))
          return refused("tools must be an array of tool declarations");
        const result = await hostTools.set(tools);
        if (result.ok) {
          owner = result.owner;
          offered.clear();
          for (const tool of tools) offered.add(tool["name"] as string);
        }
        return settle(result);
      },
      async host_tool_result(message) {
        const id = callId(message);
        const content = agentResultContent(message["result"]);
        const isError = message["isError"];
        if (id === undefined || content === undefined)
          return refused(
            "a host tool result needs the call's id and a result with a content array",
          );
        if (isError !== undefined && typeof isError !== "boolean")
          return refused("isError must be true or false");
        waiting.delete(id);
        return settle((await hostTools?.result(id, content, isError)) ?? NO_TOOLS);
      },
      async host_tool_update(message) {
        const id = callId(message);
        if (id === undefined || agentResultContent(message["partialResult"]) === undefined)
          return refused(
            "a host tool update needs the call's id and a partialResult with a content array",
          );
        return settle((await hostTools?.update(id)) ?? NO_TOOLS);
      },
    },
    /** The caller's input ended: nobody is left to answer, so every call still waiting fails at once. */
    async close() {
      stop?.();
      stopApprovals?.();
      for (const approval of consent.values()) void hostTools?.decide(approval, false);
      consent.clear();
      const calls = [...waiting];
      waiting.clear();
      if (hostTools !== undefined)
        await Promise.all(
          calls.map((id) => hostTools.result(id, [{ type: "text", text: CLOSED }], true)),
        );
    },
  };
}
