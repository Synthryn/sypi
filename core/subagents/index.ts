/**
 * sypi-core/subagents — the subagent subsystem: agent definitions, the roster
 * and its routing, the child's authority and launch, the lifecycle registry,
 * the child↔parent channel, and the text the orchestrating model reads.
 * Everything here is decidable without a terminal; mounting a board, drawing a
 * widget, and registering the tool belong to whatever wires it up.
 */
export * from "./agentdefs.ts";
export {
  subagentAuthKeysFor as authKeysFor,
  createSubagentCooldownRegistry as createCooldownRegistry,
  createSubagentQuirkRegistry as createQuirkRegistry,
  subagentCredentialValid as credentialValid,
  decaySubagentEffort as decayEffort,
  gateSubagentOfferedModels as gateOfferedModels,
  isSubagentExhaustionSignal as isExhaustionSignal,
  subagentProviderAuthed as providerAuthed,
  readSubagentAuthMap as readAuthMap,
  subagentStepAvailability as stepAvailability,
  subagentStepKey as stepKey,
  walkSubagentFallback as walkFallback,
  type SubagentAuthMap as AuthMap,
  type SubagentAuthState as AuthState,
  type SubagentCooldownRegistry as CooldownRegistry,
  type SubagentQuirkRegistry as QuirkRegistry,
  type SubagentRoutingPolicy as RoutingPolicy,
  type SubagentWalkResult as WalkResult,
  type SubagentWalkSkip as WalkSkip,
} from "@synthryn/sypi-coding-agent";
export * from "./channel.ts";
export {
  DEFAULT_CHILD_TOOLS,
  allowedToolsFor,
  buildChildPrompt,
  catalogLine,
  childArgs,
  childEnv,
  childFailureReason,
  launchChild,
  type ChildHandle,
  type ChildOutcome,
} from "@synthryn/sypi-coding-agent";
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
export {
  SUBAGENT_ASK_NO_PARENT as ASK_NO_PARENT,
  SUBAGENT_ASK_TIMED_OUT as ASK_TIMED_OUT,
  SUBAGENT_WAIT_TIMEOUT_MS as WAIT_TIMEOUT_MS,
  noteSubagentExhaustion as noteExhaustion,
  renderSubagentRecord as renderRecord,
  subagentDefinitionSource as agentSource,
  subagentParentNotesText as parentNotesText,
  subagentPersonaBlock as personaBlock,
  subagentSettledNotice as settledNoticeText,
  subagentSettledNoticesBlock as settledNoticesBlock,
  subagentStatusText as statusText,
  waitForSubagentSettle as waitForSettle,
} from "@synthryn/sypi-coding-agent";

export type AgentSource = "built-in" | "user" | "project";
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
