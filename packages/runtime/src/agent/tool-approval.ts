import type { CommandToolExecutor, CommandToolResult, FileToolCall } from "./file-tool-prepare.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

export type ToolApprovalMode = "allow" | "ask" | "deny";
export interface ToolApprovalRule {
  readonly glob: string;
  readonly mode: ToolApprovalMode;
}

export const TOOL_APPROVAL_MODES: readonly string[] = ["allow", "ask", "deny"];

let rules: readonly ToolApprovalRule[] = [];

/** Installs the rules, in the order they were listed; empty leaves every tool as it is. */
export function setToolApproval(next: readonly ToolApprovalRule[]): void {
  rules = Object.freeze([...next]);
}

/** Whether any rule is set; with none, nothing here changes how a batch runs. */
export const toolApprovalActive = (): boolean => rules.length > 0;

/**
 * The name a rule matches: the model's tool name for built-in tools, `mcp.<server>.<tool>` for an
 * MCP tool and `<package>.<tool>` for a plugin tool.
 */
export function toolApprovalName(call: FileToolCall): string {
  switch (call.kind) {
    case "mcp-tool": {
      const binding = call.binding;
      if ("plugin" in binding)
        return `${binding.plugin.key.packageId}.${binding.plugin.key.contributionId}`;
      const provenance = binding.entry.provenance as {
        readonly source: unknown;
        readonly name: string;
      };
      return binding.alias === "search_mcp_tools"
        ? binding.alias
        : `mcp.${String(provenance.source)}.${provenance.name}`;
    }
    case "workspace-search":
      return "workspace_search";
    case "skill-resource":
      return "read_skill_resource";
    default:
      return call.kind;
  }
}

const matches = (glob: string, name: string): boolean =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
      .replace(/\*/gu, ".*")
      .replace(/\?/gu, ".")}$`,
    "su",
  ).test(name);

/** Literal characters in a glob: the more of them, the more specific the rule. */
const specificity = (glob: string): number => glob.replace(/[*?]/gu, "").length;

/** The mode of the most specific matching rule; a tie goes to the one listed last. */
function toolApprovalMode(name: string): ToolApprovalMode | undefined {
  let best: ToolApprovalRule | undefined;
  for (const rule of rules)
    if (
      matches(rule.glob, name) &&
      (best === undefined || specificity(rule.glob) >= specificity(best.glob))
    )
      best = rule;
  return best?.mode;
}

const SECRET_KEYS = new Set(["binding", "environment", "secretEnvironment"]);

/**
 * Applies the rules to one call: undefined lets it go on to its usual checks, which `allow` and
 * no rule never skip; a result is the refusal, with the reason the model reads.
 */
export async function gateToolCall(
  call: FileToolCall,
  commandExecutor: CommandToolExecutor | undefined,
  requestId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<CommandToolResult | undefined> {
  const name = toolApprovalName(call);
  const mode = toolApprovalMode(name);
  if (mode === "deny")
    return {
      status: "denied",
      reason: "policy",
      detail: `the tool ${name} is set to deny in tools.approval; do not retry it, use another way or ask the person`,
    };
  // A command already asks through its own approval; asking twice would only repeat the question.
  if (mode !== "ask" || call.kind === "command") return undefined;
  const shown = JSON.stringify(call, (key, value: unknown) =>
    SECRET_KEYS.has(key) || key === "callId" || key === "kind" ? undefined : value,
  );
  const approved =
    commandExecutor?.decide !== undefined &&
    requestId !== undefined &&
    (await commandExecutor.decide({
      call: {
        kind: "command",
        callId: `${call.callId}-ask`,
        executable: realPath(process.execPath),
        argv: ["tool", name, shown.length > 2000 ? `${shown.slice(0, 2000)}...` : shown],
        cwd: ".",
        why: `tools.approval asks before the model runs ${name}; the arguments are the last argument`,
      },
      requestId,
      ...(signal ? { signal } : {}),
    }));
  if (approved) return undefined;
  return signal?.aborted
    ? { status: "denied", reason: "stopped" }
    : {
        status: "denied",
        reason: "policy",
        detail: `the tool ${name} needs the person's approval (tools.approval is ask) and it was not given`,
      };
}
