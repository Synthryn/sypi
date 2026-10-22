import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import {
  isToolSchema,
  matchesToolSchema,
  type LoopInput,
  type ModelOptions,
  type ProviderPrepareInput,
  type ToolOffer,
  type TurnMessage,
  type PluginTurnEffectSpec,
  type PluginTurnEffectValue,
} from "../../../protocol/src/plugin-customization-contract.ts";
import { isModelOptions, isTurnMessage } from "../../../protocol/src/plugin-turn-validation.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { OpenJournal } from "../storage/journal.ts";
import type { PluginCommandDispatcher, CommandOwner } from "../plugins/dispatch.ts";
import { requestNormalized } from "../providers/normalized.ts";
import { reflectsSelectedCredential } from "../providers/safe-progress.ts";
import {
  appendAdmittedUserMessage,
  captureProviderRequestContext,
  completeConversationSubmission,
  closeStoppedConversation,
} from "../context/request-context.ts";
import { captureFileToolDescriptions } from "../context/tool-descriptions.ts";
import {
  executeFileToolBatch,
  prepareFileToolBatch,
  runSharedFileTurn,
  type CommandToolExecutor,
  type SelectedModelTool,
} from "./file-turn-core.ts";
import { toolDefinitionsWithDescriptions } from "./file-turn.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
type Transport = Omit<Parameters<typeof requestNormalized>[0], "request" | "signal">;
export async function runPluginTurn(
  input: Transport & {
    admitted: Admitted;
    journal: OpenJournal;
    dispatcher: PluginCommandDispatcher;
    tools: readonly SelectedModelTool[];
    commandExecutor?: CommandToolExecutor;
    signal?: AbortSignal;
    maxModelRequests: number;
    maxOutputTokens: number;
  },
): Promise<
  | { status: "completed"; text: string }
  | { status: "stopped" | "provider-failed" | "reconciliation-required" }
> {
  const { admitted, journal, dispatcher } = input;
  return runSharedFileTurn({
    admitted,
    journal,
    provider: input.provider,
    signature: [dispatcher, input.selection.apiKey],
    prepare: () => appendAdmittedUserMessage(journal, admitted),
    shouldSuspend: (result) => result.status === "reconciliation-required",
    suspendedResult: () => ({ status: "reconciliation-required" as const }),
    conflictResult: () => ({ status: "reconciliation-required" as const }),
    execute: async () => {
      const scope = admitted.admission.scope;
      const conversationScope = { ...scope, profileId: admitted.execution.profileId };
      const owner: CommandOwner = {
        identity: scope.identity,
        profileId: admitted.execution.profileId,
        configRevision: admitted.execution.configRevision,
        submissionId: scope.submissionId,
        clientId: scope.clientId,
        admittedConfig: admitted.admission.profile as unknown as PluginHostJson,
        permissionCeiling: [],
      };
      const bindings = admitted.customization?.bindings ?? [];
      const selectedReference = (kind: "loop" | "provider") => {
        const choice =
          kind === "loop" ? admitted.customization?.loop : admitted.customization?.provider;
        if (choice?.kind !== "extension") return undefined;
        const binding = bindings.find(
          (item) =>
            item.key.origin === choice.selector.origin &&
            item.key.packageId === choice.selector.packageId &&
            item.key.contributionId === choice.selector.contributionId,
        );
        if (!binding) throw new Error(`selected ${kind} is unavailable`);
        return { registrationId: binding.registrationId, expectedRevision: binding.revision };
      };
      const loop = selectedReference("loop"),
        provider = selectedReference("provider");
      const providerDescriptor = provider
        ? dispatcher.registry
            .discover()
            .find(
              (record) =>
                record.registrationId === provider.registrationId &&
                record.revision === provider.expectedRevision,
            )?.descriptor
        : undefined;
      if (
        provider &&
        (providerDescriptor?.kind !== "provider" ||
          providerDescriptor.family !== input.provider ||
          !providerDescriptor.models.some((model) => model.id === input.selection.model) ||
          !["text-input", "text-output"].every((name) =>
            providerDescriptor.capabilities.some(
              (capability) => capability.name === name && capability.status === "claimed",
            ),
          ))
      )
        throw new Error("selected provider does not support the admitted model/transport");
      const definitions = toolDefinitionsWithDescriptions(
        captureFileToolDescriptions(undefined, input.selection.apiKey),
        admitted.tools.write !== undefined,
        input.commandExecutor !== undefined,
        admitted.skillResources !== undefined,
        "openai",
      );
      const offers: ToolOffer[] = definitions.map((definition) => {
        const tool = definition as ControlObject;
        if (
          typeof tool["name"] !== "string" ||
          typeof tool["description"] !== "string" ||
          !isToolSchema(tool["parameters"])
        )
          throw new Error("invalid builtin tool schema");
        return {
          target: { kind: "core", id: tool["name"] },
          alias: tool["name"],
          description: tool["description"],
          inputSchema: tool["parameters"],
          schemaRevision: admitted.execution.configRevision,
        };
      });
      for (const tool of input.tools) {
        const schema = tool.entry.descriptor["inputSchema"];
        if (!isToolSchema(schema)) throw new Error("invalid selected tool schema");
        const name = tool.entry.descriptor["name"],
          description = tool.entry.descriptor["description"];
        if (
          typeof name !== "string" ||
          (description !== undefined && typeof description !== "string")
        )
          throw new Error("invalid selected tool metadata");
        offers.push({
          target:
            "plugin" in tool
              ? {
                  kind: "extension",
                  reference: {
                    registrationId: tool.plugin.registrationId,
                    expectedRevision: tool.plugin.registrationRevision,
                  },
                }
              : {
                  kind: "mcp",
                  selectionId: tool.alias,
                  toolId: name,
                },
          alias: tool.alias,
          description: description ?? "",
          inputSchema: schema,
          schemaRevision:
            "plugin" in tool ? tool.plugin.registrationRevision : admitted.execution.configRevision,
        });
      }
      const context = await captureProviderRequestContext({
        journal,
        admitted,
        requestId: "plugin-turn-context",
        provider: input.provider,
        accountBindingId: input.selection.accountId,
        apiKey: input.selection.apiKey,
        model: input.selection.model,
        ...(input.provider === "bedrock-converse"
          ? { bedrockRegion: input.selection.region, bedrockMaxOutputTokens: input.maxOutputTokens }
          : {}),
        ...(input.chat?.service ? { service: input.chat.service } : {}),
      });
      const messages: TurnMessage[] = context.cut.records.map((record) => {
        const content = record.content;
        const text =
          content !== null &&
          typeof content === "object" &&
          "text" in content &&
          typeof content["text"] === "string"
            ? content["text"]
            : JSON.stringify(content);
        return { kind: record.kind === "user-message" ? "user" : "assistant", text };
      });
      const instructions = context.fields["instructions"] ?? context.fields["system"];
      if (typeof instructions === "string" && instructions)
        messages.unshift({ kind: "system", text: instructions });
      const snapshot: LoopInput = structuredClone({
        turnId: admitted.execution.runId,
        contextRevision: context.cut.sequence,
        conversation: messages,
        tools: offers,
        model: {
          modelId: input.selection.model,
          capabilities: ["text-input", "text-output", "tool-calls"],
          options: { effort: [], maxOutputTokens: input.maxOutputTokens },
        },
        limits: { modelCalls: input.maxModelRequests, toolCalls: 128 },
      });
      const credentialFree = (value: unknown) => {
        if (reflectsSelectedCredential(JSON.stringify(value), input.selection.apiKey))
          throw new Error("credential reflected in plugin input");
      };
      credentialFree(snapshot);
      const model = async (
        effect: Extract<PluginTurnEffectSpec, { kind: "model.request" }>,
        signal: AbortSignal,
      ): Promise<PluginTurnEffectValue> => {
        const requestId = `plugin-model:${randomUUID()}`;
        let request: ProviderPrepareInput = {
          requestId,
          modelId: input.selection.model,
          messages: effect.messages,
          tools: offers.filter((offer) =>
            effect.tools.some((target) => isDeepStrictEqual(target, offer.target)),
          ),
          options: effect.options,
        };
        if (
          providerDescriptor?.kind === "provider" &&
          request.tools.length &&
          !providerDescriptor.capabilities.some(
            (capability) => capability.name === "tool-calls" && capability.status === "claimed",
          )
        )
          throw new Error("selected provider does not declare tool-call support");
        credentialFree(request);
        if (provider) {
          const prepared = await dispatcher.invokeCustomization(
            provider,
            request as unknown as PluginHostJson,
            owner,
            admitted.execution.runId,
            "prepare",
            signal,
          );
          const output =
            prepared.status === "completed"
              ? (prepared.output as Record<string, unknown>)
              : undefined;
          if (
            !output ||
            Object.keys(output).toSorted().join() !== "messages,modelId,options" ||
            output["modelId"] !== request.modelId ||
            !Array.isArray(output["messages"]) ||
            !output["messages"].every(isTurnMessage) ||
            !isModelOptions(output["options"]) ||
            (output["options"] as ModelOptions).maxOutputTokens > input.maxOutputTokens
          )
            throw new Error("invalid provider prepare output");
          request = {
            ...request,
            messages: output["messages"],
            options: output["options"] as ModelOptions,
          };
        }
        credentialFree(request);
        const intent = await journal.recordIntent(scope, requestId, {
          kind: "plugin-model",
          request: request as unknown as ControlValue,
        });
        if (!intent.created) throw new Error("model intent already exists");
        const response = await requestNormalized({ ...input, request, signal });
        await journal.recordResult(scope, requestId, "completed");
        let output = response.output;
        if (provider) {
          credentialFree(response);
          const completed = await dispatcher.invokeCustomization(
            provider,
            response as unknown as PluginHostJson,
            owner,
            admitted.execution.runId,
            "complete",
            signal,
          );
          const value =
            completed.status === "completed"
              ? (completed.output as Record<string, unknown>)
              : undefined;
          if (
            !value ||
            Object.keys(value).join() !== "output" ||
            !Array.isArray(value["output"]) ||
            !value["output"].every(isTurnMessage)
          )
            throw new Error("invalid provider complete output");
          output = value["output"];
        }
        credentialFree(output);
        return {
          requestId,
          contextRevision: snapshot.contextRevision,
          output,
          usage: { inputTokens: null, outputTokens: null },
          finish: response.finish,
        };
      };
      const tool = async (
        effect: Extract<PluginTurnEffectSpec, { kind: "tool.call" }>,
        signal: AbortSignal,
      ): Promise<PluginTurnEffectValue> => {
        const offer = offers.find((item) => isDeepStrictEqual(item.target, effect.tool));
        if (!offer || !matchesToolSchema(offer.inputSchema, effect.arguments))
          throw new Error("stale or invalid tool target");
        const batch = prepareFileToolBatch(
          [
            {
              itemId: effect.callId,
              callId: effect.callId,
              name: offer.alias,
              arguments: JSON.stringify(effect.arguments),
            },
          ],
          new Set(),
          true,
          admitted.tools.write !== undefined,
          input.commandExecutor !== undefined,
          admitted.skillResources !== undefined,
          input.tools,
        );
        if (batch.status !== "valid") throw new Error("invalid tool call");
        const opaque: ControlValue =
          input.provider === "messages"
            ? [
                {
                  type: "tool_use",
                  id: effect.callId,
                  name: offer.alias,
                  input: effect.arguments as ControlValue,
                },
              ]
            : input.provider === "responses"
              ? [
                  {
                    type: "function_call",
                    call_id: effect.callId,
                    name: offer.alias,
                    arguments: JSON.stringify(effect.arguments),
                  },
                ]
              : input.provider === "generate-content"
                ? {
                    role: "model",
                    parts: [
                      {
                        functionCall: {
                          id: effect.callId,
                          name: offer.alias,
                          args: effect.arguments as ControlValue,
                        },
                      },
                    ],
                  }
                : input.provider === "bedrock-converse"
                  ? [
                      {
                        toolUse: {
                          toolUseId: effect.callId,
                          name: offer.alias,
                          input: effect.arguments as ControlValue,
                        },
                      },
                    ]
                  : {
                      role: "assistant",
                      content: null,
                      tool_calls: [
                        {
                          id: effect.callId,
                          type: "function",
                          function: {
                            name: offer.alias,
                            arguments: JSON.stringify(effect.arguments),
                          },
                        },
                      ],
                    };
        await journal.conversation.appendRecord({
          ...conversationScope,
          recordId: `plugin-call:${effect.callId}`,
          kind: "assistant-message",
          content: { text: "" },
          provider: {
            providerId: context.providerId,
            accountBindingId: input.selection.accountId,
            opaque,
          },
        });
        const execution = await executeFileToolBatch(
          admitted,
          batch.calls,
          signal,
          input.commandExecutor,
          undefined,
          journal,
        );
        if (execution.status === "reconcile") throw new Error("tool outcome unknown");
        const value = execution.toolResults[0]?.result;
        const result = {
          status: value?.status === "completed" ? ("completed" as const) : ("refused" as const),
          text: JSON.stringify(value),
          artifacts: [],
        };
        credentialFree(result);
        await journal.conversation.appendRecord({
          ...conversationScope,
          recordId: `plugin-tool:${effect.callId}`,
          kind: "tool-result",
          effectId: effect.callId,
          content: value as ControlValue,
          provider: { providerId: context.providerId, accountBindingId: input.selection.accountId },
        });
        return { callId: effect.callId, contextRevision: snapshot.contextRevision, result };
      };
      try {
        let text: string;
        if (loop) {
          const result = await dispatcher.invokeCustomization(
            loop,
            snapshot as unknown as PluginHostJson,
            owner,
            admitted.execution.runId,
            "loop",
            input.signal,
            { snapshot, model, tool },
          );
          const output =
            result.status === "completed" ? (result.output as Record<string, unknown>) : undefined;
          if (
            !output ||
            output["status"] !== "completed" ||
            typeof output["finalText"] !== "string" ||
            Object.keys(output).toSorted().join() !== "finalText,status"
          )
            throw new Error("plugin loop did not complete");
          text = output["finalText"];
        } else {
          text = "";
          for (let round = 0; round < input.maxModelRequests; round++) {
            const response = await model(
              {
                kind: "model.request",
                turnId: snapshot.turnId,
                contextRevision: snapshot.contextRevision,
                messages,
                tools: offers.map((offer) => offer.target),
                options: { effort: null, maxOutputTokens: input.maxOutputTokens },
              },
              input.signal ?? new AbortController().signal,
            );
            if (!("output" in response)) throw new Error("invalid model response");
            messages.push(...response.output);
            const calls = response.output.filter((message) => message.kind === "tool-call");
            if (!calls.length) {
              text = response.output
                .flatMap((message) => (message.kind === "assistant" ? [message.text] : []))
                .join("");
              break;
            }
            if (round + 1 === input.maxModelRequests)
              throw new Error("model request limit reached");
            for (const call of calls) {
              const result = await tool(
                {
                  kind: "tool.call",
                  turnId: snapshot.turnId,
                  callId: call.callId,
                  tool: call.tool,
                  arguments: call.arguments,
                },
                input.signal ?? new AbortController().signal,
              );
              if (!("result" in result)) throw new Error("invalid tool result");
              messages.push({ kind: "tool-result", callId: call.callId, result: result.result });
            }
          }
        }
        credentialFree(text);
        await journal.conversation.appendRecord({
          ...conversationScope,
          recordId: "plugin-loop-final",
          kind: "assistant-message",
          content: { text },
          provider: { providerId: context.providerId, accountBindingId: input.selection.accountId },
        });
        await completeConversationSubmission(journal, admitted);
        return { status: "completed" as const, text };
      } catch {
        if (input.signal?.aborted && (await closeStoppedConversation(journal, admitted)))
          return { status: "stopped" as const };
        return { status: "reconciliation-required" as const };
      }
    },
  });
}
