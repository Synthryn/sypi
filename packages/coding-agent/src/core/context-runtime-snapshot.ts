import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { BuildSystemPromptOptions } from "./system-prompt.ts";
import type { PromptCacheAuditSummary } from "./prompt-cache-audit.ts";

/** Immutable provider-bound context captured for the active request. */
export interface ContextRuntimeSnapshot {
  readonly systemPrompt: string;
  readonly systemPromptOptions: BuildSystemPromptOptions;
  readonly messages: readonly AgentMessage[];
  /** Byte-free audit facts for the provider-bound prefix, when an audit ran. */
  readonly promptCacheAudit?: PromptCacheAuditSummary;
}
