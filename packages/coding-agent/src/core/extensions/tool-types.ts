/**
 * Tool definitions registered with the host: the executable contract the LLM
 * calls, and the reusable TUI presentation kept separate from it.
 */

import type {
  AgentToolResult,
  AgentToolUpdateCallback,
  ToolExecutionMode,
} from "@synthryn/sypi-agent-core";
import type { ConstrainedSamplingConfig } from "@synthryn/sypi-ai";
import type { Component } from "@synthryn/sypi-tui";
import type { Static, TSchema } from "typebox";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { SourceInfo } from "../source-info.ts";
import type { ActivityDeclaration } from "../tui/activity.ts";
import type { ExtensionContext } from "./context-types.ts";

/** Rendering options for tool results */
export interface ToolRenderResultOptions {
  /** Whether the result view is expanded */
  expanded: boolean;
  /** Whether this is a partial/streaming result */
  isPartial: boolean;
}

/** Context passed to tool renderers. */
// oxlint-disable-next-line typescript/no-explicit-any -- renderer state is an existential across tool collections; a concrete default breaks assignability of renderCall's contravariant context param.
export interface ToolRenderContext<TState = any, TArgs = any> {
  /** Current tool call arguments. Shared across call/result renders for the same tool call. */
  args: TArgs;
  /** Unique id for this tool execution. Stable across call/result renders for the same tool call. */
  toolCallId: string;
  /** Invalidate just this tool execution component for redraw. */
  invalidate: () => void;
  /** Previously returned component for this render slot, if any. */
  lastComponent: Component | undefined;
  /** Shared renderer state for this tool row. Initialized by tool-execution.ts. */
  state: TState;
  /** Working directory for this tool execution. */
  cwd: string;
  /** Whether the tool execution has started. */
  executionStarted: boolean;
  /** Whether the tool call arguments are complete. */
  argsComplete: boolean;
  /** Whether the tool result is partial/streaming. */
  isPartial: boolean;
  /** Whether the result view is expanded. */
  expanded: boolean;
  /** Whether inline images are currently shown in the TUI. */
  showImages: boolean;
  /** Whether the current result is an error. */
  isError: boolean;
}

/** Reusable TUI presentation for a tool definition, separate from execution. */
// oxlint-disable-next-line typescript/no-explicit-any -- TState is contravariant through renderCall; `any` keeps per-tool renderer state assignable in heterogeneous collections.
export interface ToolRenderer<TParams extends TSchema = TSchema, TDetails = unknown, TState = any> {
  renderShell?: "default" | "self";
  renderCall?: (
    args: Static<TParams>,
    theme: Theme,
    context: ToolRenderContext<TState, Static<TParams>>,
  ) => Component;
  renderResult?: (
    result: AgentToolResult<TDetails>,
    options: ToolRenderResultOptions,
    theme: Theme,
    context: ToolRenderContext<TState, Static<TParams>>,
  ) => Component;
}

/**
 * Tool definition for registerTool().
 */
/* oxlint-disable typescript/no-explicit-any -- TState bridges ToolRenderer variance into ToolDefinition; see ToolRenderer. */
export interface ToolDefinition<
  TParams extends TSchema = TSchema,
  TDetails = unknown,
  TState = any,
> extends ToolRenderer<TParams, TDetails, TState> {
  /** Tool name (used in LLM tool calls) */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** Description for LLM */
  description: string;
  /** Optional one-line snippet for the Available tools section in the default system prompt. Custom tools are omitted from that section when this is not provided. */
  promptSnippet?: string;
  /** Optional guideline bullets appended to the default system prompt Guidelines section when this tool is active. */
  promptGuidelines?: string[];
  /** Parameter schema (TypeBox) */
  parameters: TParams;
  /** Optional provider-side constrained sampling request for this tool. Set false to explicitly disable it, equivalent to leaving it undefined. */
  constrainedSampling?: false | ConstrainedSamplingConfig;
  /** Phrase shown by the live activity surface while this tool executes. */
  activity?: ActivityDeclaration;

  /** Optional compatibility shim to prepare raw tool call arguments before schema validation. Must return an object conforming to TParams. */
  prepareArguments?: (args: unknown) => Static<TParams>;

  /** Restore execution-only values after authorization without changing the audited arguments. */
  prepareExecutionArguments?(
    args: Static<TParams>,
    signal: AbortSignal | undefined,
    ctx: ExtensionContext,
  ): Static<TParams> | Promise<Static<TParams>>;

  /**
   * Per-tool execution mode override.
   * - "sequential": this tool must execute one at a time with other tool calls.
   * - "parallel": this tool can execute concurrently with other tool calls.
   *
   * If omitted, the default execution mode applies.
   */
  executionMode?: ToolExecutionMode;

  /** Execute the tool. */
  execute(
    toolCallId: string,
    params: Static<TParams>,
    signal: AbortSignal | undefined,
    onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
    ctx: ExtensionContext,
  ): Promise<AgentToolResult<TDetails>>;
}
/* oxlint-enable typescript/no-explicit-any */

// oxlint-disable-next-line typescript/no-explicit-any -- widest renderer type for heterogeneous tool arrays; concrete params break per-tool state assignability.
type AnyToolDefinition = ToolDefinition<any, any, any>;

/**
 * Preserve parameter inference for standalone tool definitions.
 *
 * Use this when assigning a tool to a variable or passing it through arrays such
 * as `customTools`, where contextual typing would otherwise widen params to
 * `unknown`.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- see ToolRenderer: TState stays `any` for renderer-state variance.
export function defineTool<TParams extends TSchema, TDetails = unknown, TState = any>(
  tool: ToolDefinition<TParams, TDetails, TState>,
): ToolDefinition<TParams, TDetails, TState> & AnyToolDefinition {
  return tool as ToolDefinition<TParams, TDetails, TState> & AnyToolDefinition;
}

/** Tool info with name, description, parameter schema, prompt guidelines, and source metadata. */
export type ToolInfo = Pick<
  ToolDefinition,
  "name" | "description" | "parameters" | "promptGuidelines"
> & {
  sourceInfo: SourceInfo;
};
