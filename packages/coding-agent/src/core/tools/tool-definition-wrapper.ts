import type { AgentTool } from "@synthryn/sypi-agent-core";
import type { Static, TSchema } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { checkToolArguments, healToolArguments } from "../json-heal.ts";

function prepareToolArguments<TParams extends TSchema>(
  definition: Pick<ToolDefinition<TParams>, "name" | "parameters" | "prepareArguments">,
): (args: unknown) => Static<TParams> {
  return (args) => {
    const healed = healToolArguments(args, definition.parameters);
    const prepared = definition.prepareArguments?.(healed) ?? (healed as Static<TParams>);
    const check = checkToolArguments(definition.name, prepared, definition.parameters);
    if (!check.ok) throw new Error(check.message);
    return prepared;
  };
}

/** Wrap a ToolDefinition into an AgentTool for the core runtime. */
export function wrapToolDefinition<TParams extends TSchema, TDetails = unknown>(
  definition: ToolDefinition<TParams, TDetails>,
  ctxFactory?: () => ExtensionContext,
): AgentTool<TParams, TDetails> {
  const prepareExecutionArguments = definition.prepareExecutionArguments;
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    ...(definition.constrainedSampling === undefined
      ? {}
      : { constrainedSampling: definition.constrainedSampling }),
    prepareArguments: prepareToolArguments(definition),
    ...(prepareExecutionArguments === undefined
      ? {}
      : {
          prepareExecutionArguments: (args, signal) =>
            prepareExecutionArguments(args, signal, ctxFactory?.() as ExtensionContext),
        }),
    ...(definition.executionMode === undefined ? {} : { executionMode: definition.executionMode }),
    execute: (toolCallId, params, signal, onUpdate, ctx?: ExtensionContext) =>
      definition.execute(
        toolCallId,
        params,
        signal,
        onUpdate,
        ctx ?? (ctxFactory?.() as ExtensionContext),
      ),
  };
}

/** Wrap multiple ToolDefinitions into AgentTools for the core runtime. */
export function wrapToolDefinitions<TParams extends TSchema, TDetails = unknown>(
  definitions: ToolDefinition<TParams, TDetails>[],
  ctxFactory?: () => ExtensionContext,
): AgentTool<TParams, TDetails>[] {
  return definitions.map((definition) => wrapToolDefinition(definition, ctxFactory));
}

/**
 * Synthesize a minimal ToolDefinition from an AgentTool.
 *
 * This keeps AgentSession's internal registry definition-first even when a caller
 * provides plain AgentTool overrides that do not include prompt metadata or renderers.
 */
export function createToolDefinitionFromAgentTool<TParams extends TSchema>(
  tool: AgentTool<TParams>,
): ToolDefinition<TParams, unknown> {
  const prepareExecutionArguments = tool.prepareExecutionArguments;
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters,
    ...(tool.constrainedSampling === undefined
      ? {}
      : { constrainedSampling: tool.constrainedSampling }),
    ...(tool.prepareArguments === undefined ? {} : { prepareArguments: tool.prepareArguments }),
    ...(prepareExecutionArguments === undefined
      ? {}
      : {
          prepareExecutionArguments: (args, signal) => prepareExecutionArguments(args, signal),
        }),
    ...(tool.executionMode === undefined ? {} : { executionMode: tool.executionMode }),
    execute: async (toolCallId, params, signal, onUpdate) =>
      tool.execute(toolCallId, params, signal, onUpdate),
  };
}
