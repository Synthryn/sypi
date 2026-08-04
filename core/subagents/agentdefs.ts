/**
 * sypi-core/subagents/agentdefs — markdown agent definitions.
 *
 * Shipped from the coding-agent package: frontmatter parsing, fallback-ref
 * parsing, tools-frontmatter rewriting, the roster lint, the dir loaders, the
 * legacy dir helpers, and the renamed-role / prior-hash registries.
 */
import type {
  SubagentAgentDef,
  SubagentAgentDefDiagnostic,
} from "../../packages/coding-agent/src/core/subagent-facade.ts";

export {
  isSubagentEffortLevel as isEffortLevel,
  loadSubagentDefinitions as loadAgentDefsFromDirs,
  parseSubagentDefinition as parseAgentDef,
  projectSubagentAgentsDir as projectAgentsDir,
  subagentRosterDir as rosterDir,
  SUBAGENT_EFFORTS as EFFORT_LEVELS,
} from "../../packages/coding-agent/src/core/subagent-host-policy.ts";
export {
  lintSubagentDefinition as lintAgentDef,
  parseSubagentFallbackRef as parseFallbackRef,
  rewriteSubagentRosterTools as rewriteToolsFrontmatter,
  SubagentAgentDefSchema as AgentDefSchema,
  SubagentFallbackStepSchema as FallbackStepSchema,
  subagentUserAgentsDir as userAgentsDir,
  validateSubagentAgentDef as validateAgentDef,
  validateSubagentFallbackStep as validateFallbackStep,
} from "../../packages/coding-agent/src/core/subagent-roster-files.ts";
export { getBundledRosterDir as repoAgentsDir } from "../../packages/coding-agent/src/core/roster-inspection.ts";
export {
  PRIOR_ROSTER_FILE_HASHES,
  RENAMED_ROLE_SEEDS,
} from "../../packages/coding-agent/src/core/subagent-roster-seed.ts";
export type { SubagentAgentDef as AgentDef } from "../../packages/coding-agent/src/core/subagent-facade.ts";
export type { SubagentAgentDefDiagnostic as AgentDefDiagnostic } from "../../packages/coding-agent/src/core/subagent-facade.ts";
export type { SubagentEffortLevel as EffortLevel } from "../../packages/coding-agent/src/core/subagent-facade.ts";
export type { SubagentFallbackStep as FallbackStep } from "../../packages/coding-agent/src/core/subagent-facade.ts";

/** A `.md` file that could not be parsed — surfaced as a startup diagnostic. */
export type LoadedDefs = {
  readonly defs: Map<string, SubagentAgentDef>;
  readonly diagnostics: SubagentAgentDefDiagnostic[];
};

export {
  BUILTIN_TOOL_NAMES,
  ROSTER_OPTIONAL_TOOL_CATALOG,
  rosterKnownTools,
  resolveTools,
  type ToolsSpec,
} from "@synthryn/sypi-coding-agent";
