import { Type, type Static } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import type { InteractiveToolRegistration } from "../interactive-tool-host.ts";

/** The complete model-facing schema for the package-hosted subagent adapter. */
export const subagentToolParameters = Type.Object({
  op: Type.Union([
    Type.Literal("spawn"),
    Type.Literal("list"),
    Type.Literal("status"),
    Type.Literal("wait"),
    Type.Literal("cancel"),
    Type.Literal("send"),
    Type.Literal("merge"),
    Type.Literal("collisions"),
    Type.Literal("ask"),
    Type.Literal("ping"),
  ]),
  name: Type.Optional(Type.String({ description: "spawn: agent def name" })),
  task: Type.Optional(Type.String({ description: "spawn: what the subagent should do" })),
  id: Type.Optional(Type.String({ description: "status|wait|cancel|send|merge: agent id" })),
  message: Type.Optional(
    Type.String({ description: "send|ping: note for a child or compact status for its parent" }),
  ),
  timeoutS: Type.Optional(
    Type.Number({ description: "wait: seconds before returning live status (default 600)" }),
  ),
  worktree: Type.Optional(
    Type.Boolean({ description: "spawn: isolate in a git worktree; default runs in place" }),
  ),
  ticket: Type.Optional(Type.String({ description: "spawn: ticket id a clean merge auto-closes" })),
  tickets: Type.Optional(
    Type.Array(Type.String(), { description: "collisions: batch ids; omit for the whole board" }),
  ),
  question: Type.Optional(Type.String({ description: "ask: the one question for your parent" })),
});

export type SubagentToolParams = Static<typeof subagentToolParameters>;

export interface SubagentToolDetails {
  readonly op: string;
  readonly id?: string;
  readonly count?: number;
}

export interface SubagentToolResult {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly details: SubagentToolDetails | undefined;
  readonly isError?: boolean;
}

/** The adapter keeps domain actions and UI host seams, while package owns the tool contract. */
export interface SubagentToolAdapter {
  readonly catalog?: string;
  execute(
    params: SubagentToolParams,
    ctx: ExtensionContext,
    signal: AbortSignal | undefined,
  ): Promise<SubagentToolResult>;
}

/** Host-owned manager execution, bounded by the package transaction lifecycle. */
export interface SubagentToolAdapterOptions {
  readonly catalog?: string;
  readonly transactions: Pick<InteractiveToolRegistration, "run">;
  execute(
    params: SubagentToolParams,
    ctx: ExtensionContext,
    signal: AbortSignal,
  ): Promise<SubagentToolResult>;
}

/**
 * Bind a host manager to the package-owned `agent` transaction boundary.
 * The host retains its roster and process policy; reload, shutdown, and a
 * caller abort always reach its executor as one scoped signal.
 */
export function createSubagentToolAdapter(
  options: SubagentToolAdapterOptions,
): SubagentToolAdapter {
  return {
    ...(options.catalog === undefined ? {} : { catalog: options.catalog }),
    execute: (params, ctx, signal) =>
      options.transactions.run(
        "agent",
        (transactionSignal) => options.execute(params, ctx, transactionSignal),
        signal,
      ),
  };
}

const description =
  "Background subagents. spawn name+task starts one, in place unless worktree:true " +
  "isolates it for parallel or risky edits; ticket:<id> binds it so a clean merge " +
  "closes that ticket. list shows active agents. status id reports a running agent, " +
  "and returns its full answer once done. wait id blocks for the result — prefer it " +
  "over polling status. cancel id aborts one (settles canceled, worktree discarded). " +
  "send id message delivers a note it reads next turn. merge id folds a finished " +
  "worktree back and prunes it. collisions tickets previews which of a batch touch " +
  "the same files, so you serialize instead of colliding. ask (subagents only) routes " +
  "one clarifying question to your parent rather than guessing. ping (subagents only) " +
  "sends one compact progress note to the parent without sending reasoning. You are " +
  "notified when an agent settles, so never poll.";

/** Construct the one `agent` definition; adapters own only the domain execution. */
export function createSubagentToolDefinition(
  adapter: SubagentToolAdapter,
): ToolDefinition<typeof subagentToolParameters, SubagentToolDetails | undefined> {
  return {
    name: "agent",
    label: "Subagent",
    description: description + (adapter.catalog ?? ""),
    parameters: subagentToolParameters,
    async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<SubagentToolResult> {
      return adapter.execute(params, ctx, signal);
    },
  };
}
