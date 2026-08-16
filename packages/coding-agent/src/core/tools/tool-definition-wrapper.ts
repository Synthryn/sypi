import type { AgentTool } from "@synthryn/sypi-agent-core";
import type { Static, TSchema } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { checkToolArguments, healToolArguments } from "../json-heal.ts";

/** Model-written intent property added to tool-call schemas in model-intent mode. */
const WORKING_INTENT_PROPERTY = "i";

export type WorkingIndicatorMode = "derived" | "model-intent";

/**
 * Return a shallow copy of a parameters schema with an optional model-written
 * intent string, so the model can label each tool call in model-intent mode.
 * The property is optional (never added to `required`), which leaves
 * single-required-property grammar sampling and JSON-schema strict sampling
 * untouched. Schemas without a `properties` map pass through unchanged.
 */
function withWorkingIntentSchema(parameters: TSchema): TSchema {
  if (typeof parameters !== "object" || parameters === null) return parameters;
  const record = parameters as Record<string, unknown>;
  const properties = record["properties"];
  if (typeof properties !== "object" || properties === null) return parameters;
  return {
    ...record,
    properties: {
      ...(properties as Record<string, unknown>),
      [WORKING_INTENT_PROPERTY]: { type: "string", description: "concise intent" },
    },
  } as TSchema;
}

/**
 * Extend a tool definition with the intent property in model-intent mode only.
 * Constrained-sampling tools are exempt because strict/grammar sampling assumes
 * an exact schema shape; the pristine definition is returned otherwise.
 */
export function applyWorkingIntent<TDefinition extends ToolDefinition>(
  definition: TDefinition,
  mode: WorkingIndicatorMode,
): TDefinition {
  if (mode !== "model-intent") return definition;
  if (definition.constrainedSampling !== undefined && definition.constrainedSampling !== false) {
    return definition;
  }
  return { ...definition, parameters: withWorkingIntentSchema(definition.parameters) };
}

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
  // oxlint-disable-next-line typescript/unbound-method -- tool definition methods are closure-based and never use `this`; the wrapper re-invokes them through an arrow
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

/**
 * Synthesize a minimal ToolDefinition from an AgentTool.
 *
 * This keeps AgentSession's internal registry definition-first even when a caller
 * provides plain AgentTool overrides that do not include prompt metadata or renderers.
 */
export function createToolDefinitionFromAgentTool<TParams extends TSchema>(
  tool: AgentTool<TParams>,
): ToolDefinition<TParams> {
  // oxlint-disable-next-line typescript/unbound-method -- tool definition methods are closure-based and never use `this`; the wrapper re-invokes them through an arrow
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
