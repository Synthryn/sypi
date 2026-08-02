/**
 * sypi-core/subagents — the subagent subsystem: agent definitions, the roster
 * and its routing, the child's authority and launch, the lifecycle registry,
 * the child↔parent channel, and the text the orchestrating model reads.
 * Everything here is decidable without a terminal; mounting a board, drawing a
 * widget, and registering the tool belong to whatever wires it up.
 */
export * from "./agentdefs.ts";
export * from "./auth.ts";
export * from "./channel.ts";
export * from "./child.ts";
export {
  AgentManager,
  isActiveAgent,
  renderPill,
  type AgentActivitySnapshot,
  type AgentHandle,
  type AgentRecord,
  type AgentStatus,
  type ManagerDeps,
  type MergeResult,
} from "@synthryn/sypi-coding-agent";
export * from "./question.ts";
export * from "./report.ts";
export * from "./roster.ts";
export * from "./seed.ts";
export { TAIL_BULLET, extractAssistantText, extractTailLines } from "@synthryn/sypi-coding-agent";
export * from "./usage.ts";
export {
  mergeSubagentWorktree as mergeWorktreeReal,
  pruneSubagentWorktree as pruneWorktreeReal,
  runSubagentGit as gitRunner,
  subagentWorktreeToken as worktreeToken,
} from "@synthryn/sypi-coding-agent";
