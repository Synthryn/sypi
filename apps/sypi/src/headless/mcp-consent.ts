import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { RuntimeControl } from "../runtime/control.ts";

/** A consent prompt for a tool of a configured MCP server, raised for one of this run's calls. */
export interface McpPrompt {
  readonly approval: ControlObject;
  readonly approvalId: string;
  /** The card of the call this asks about; absent from a runtime that does not send it. */
  readonly toolCallId?: string;
  readonly tool: string;
  readonly server: string;
  readonly arguments: string;
}

type Outcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const isObject = (value: unknown): value is ControlObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Why `--print` stops at a configured server's tool: it never answers for the caller. */
export const mcpRefusal = (prompt: McpPrompt): string =>
  `MCP tool "${prompt.tool}" on server "${prompt.server}" needs approval; headless runs never ` +
  `approve for you: allow it once with --allow ${prompt.tool}`;

export const decideMcp = (
  control: RuntimeControl,
  prompt: McpPrompt,
  allow: boolean,
): Promise<Outcome> =>
  control.hostTools?.decide(prompt.approval, allow) ??
  Promise.resolve({ ok: false, reason: "this runtime cannot answer MCP prompts" });

/**
 * Calls `onPrompt` for each consent prompt of a configured MCP server that one of this run's calls
 * raised. A host tool's prompt (it names its owner; `host-tools.ts` handles it) and a prompt for
 * anyone else's run are skipped. Returns the unsubscribe.
 */
export function mcpPrompts(
  control: RuntimeControl,
  owns: (runId: string) => boolean,
  onPrompt: (prompt: McpPrompt) => void,
): () => void {
  return (
    control.hostTools?.onApproval((approval) => {
      const approvalId = approval["approvalId"];
      const tool = approval["tool"];
      const selector = approval["selector"];
      const execution = approval["execution"];
      if (
        typeof approvalId !== "string" ||
        typeof tool !== "string" ||
        approval["owner"] !== undefined
      )
        return;
      if (!isObject(selector) || typeof selector["serverIdentity"] !== "string") return;
      if (!isObject(execution) || typeof execution["runId"] !== "string") return;
      if (!owns(execution["runId"])) return;
      onPrompt({
        approval,
        approvalId,
        ...(typeof approval["toolCallId"] === "string"
          ? { toolCallId: approval["toolCallId"] }
          : {}),
        tool,
        // The configured name; a runtime that sends none leaves the connection's digest.
        server:
          typeof approval["serverName"] === "string"
            ? approval["serverName"]
            : selector["serverIdentity"],
        arguments: JSON.stringify(approval["arguments"] ?? {}),
      });
    }) ?? (() => undefined)
  );
}

/**
 * The `--mode ndjson` side: a prompt for the run's own call goes to the caller as `approval_request`
 * (scope "once"), unless `--allow` names the tool. Once the caller's input has ended nobody can answer,
 * so a prompt is denied and the run stopped.
 */
export function createMcpConsent(
  control: RuntimeControl,
  owns: (runId: string) => boolean,
  hooks: {
    readonly allowed: (tool: string) => boolean;
    readonly send: (event: Record<string, unknown>) => void;
    readonly closed: () => boolean;
    /** The runtime refused an answer given up front, which leaves the run waiting on it. */
    readonly failed: (message: string) => void;
  },
) {
  const waiting = new Map<string, McpPrompt>();
  const refuse = async (prompt: McpPrompt): Promise<void> => {
    waiting.delete(prompt.approvalId);
    await decideMcp(control, prompt, false);
    await control.stop();
  };
  const approve = async (prompt: McpPrompt): Promise<void> => {
    const result = await decideMcp(control, prompt, true);
    if (result.ok) return;
    hooks.failed(`approval ${prompt.approvalId}: ${result.reason}`);
    await refuse(prompt);
  };
  const unsubscribe = mcpPrompts(control, owns, (prompt) => {
    if (hooks.allowed(prompt.tool)) {
      void approve(prompt);
      return;
    }
    waiting.set(prompt.approvalId, prompt);
    hooks.send({
      type: "approval_request",
      approvalId: prompt.approvalId,
      tool: prompt.tool,
      arguments: prompt.arguments,
      scope: "once",
      prompt: `Run the MCP tool "${prompt.tool}" on server "${prompt.server}"?`,
    });
    if (hooks.closed()) void refuse(prompt);
  });
  return {
    /** Answers a prompt raised here; undefined for any other approval. */
    answer(approvalId: string, choice: string): Promise<Outcome> | undefined {
      const prompt = waiting.get(approvalId);
      if (prompt === undefined) return undefined;
      if (choice !== "once" && choice !== "deny")
        return Promise.resolve({
          ok: false,
          reason: `"${choice}" is not offered for an MCP tool; answer once or deny`,
        });
      waiting.delete(approvalId);
      return decideMcp(control, prompt, choice === "once");
    },
    stop: unsubscribe,
    /** The caller's input ended: deny what still waits, then stop the run. */
    async close(): Promise<void> {
      await Promise.all([...waiting.values()].map(refuse));
    },
  };
}
