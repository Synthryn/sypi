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
export * from "./handoff.ts";
export * from "./manager.ts";
export * from "./question.ts";
export * from "./report.ts";
export * from "./roster.ts";
export * from "./seed.ts";
export * from "./stream.ts";
export * from "./tasks.ts";
export * from "./usage.ts";
export * from "./worktree.ts";
