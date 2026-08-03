import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { BuildSystemPromptOptions } from "./system-prompt.ts";

/** Immutable provider-bound context captured for the active request. */
export interface ContextRuntimeSnapshot {
  readonly systemPrompt: string;
  readonly systemPromptOptions: BuildSystemPromptOptions;
  readonly messages: readonly AgentMessage[];
}
