import { appendAdmittedUserMessage } from "../context/request-conversation.ts";
import { createToolSurface } from "./nested-surface.ts";
import { isReadOnlySubmission, readOnlyToolDefinitions } from "../sessions/admission-ceiling.ts";
import type { RecordContributors } from "../usage/contributors.ts";
import type { RecordUsage } from "../usage/reported.ts";
import {
  captureChatCompletionsOptions,
  validateChatCompletionsOptionsForModel,
  type ChatCompletionsOptions,
  type ChatCompletionsSelection,
} from "../providers/_dialects/chat-completions.ts";
import {
  captureFileToolDescriptions,
  type FileToolDescriptions,
} from "../context/tool-descriptions.ts";

import type { OpenJournal } from "../storage/journal.ts";
import {
  assertFileTurnIdentitySecretFree,
  captureSelectedModelTools,
  runSharedFileTurn,
  type SelectedModelTool,
} from "./file-turn-core.ts";
import type { CommandToolExecutor } from "./file-tool-prepare.ts";
import {
  type AdmittedChatCompletionsFileTurnResult,
  type AdmittedSubmission,
  TOOL_DEFINITIONS,
  result,
  suspendedResult,
  toolDefinitionsWithDescriptions,
} from "./chat-completions-file-turn.ts";
import { executeTurn } from "./chat-completions-file-turn-execute.ts";
import { isObject } from "./session-tool-definitions.ts";

/** Runs one admitted Chat Completions loop through shared file, command, and MCP authority. */
export function runAdmittedChatCompletionsFileLoop(input: {
  readonly admitted: AdmittedSubmission;
  readonly selection: ChatCompletionsSelection;
  readonly service?: ChatCompletionsOptions["service"];
  readonly local?: ChatCompletionsOptions["local"];
  readonly thinking?: ChatCompletionsOptions["thinking"];
  readonly cerebras?: ChatCompletionsOptions["cerebras"];
  readonly groq?: ChatCompletionsOptions["groq"];
  readonly fireworks?: ChatCompletionsOptions["fireworks"];
  readonly openrouter?: ChatCompletionsOptions["openrouter"];
  readonly venice?: ChatCompletionsOptions["venice"];
  readonly coreweave?: ChatCompletionsOptions["coreweave"];
  readonly novita?: ChatCompletionsOptions["novita"];
  readonly moonshot?: ChatCompletionsOptions["moonshot"];
  readonly journal: OpenJournal;
  readonly recordUsage?: RecordUsage;
  readonly recordContributors?: RecordContributors;
  readonly maxModelRequests: number;
  readonly toolDescriptions?: FileToolDescriptions;
  readonly fetcher?: typeof fetch;
  readonly onProgress?: (text: string) => void;
  readonly signal?: AbortSignal;
  readonly commandExecutor?: CommandToolExecutor;
  readonly mcpTools?: readonly SelectedModelTool[];
}): Promise<AdmittedChatCompletionsFileTurnResult> {
  if (!Number.isSafeInteger(input.maxModelRequests) || input.maxModelRequests < 1) {
    throw new TypeError("maximum model requests must be a positive safe integer");
  }
  const selection = Object.freeze({
    accountId: input.selection.accountId,
    apiKey: input.selection.apiKey,
    model: input.selection.model,
  });
  assertFileTurnIdentitySecretFree(selection);
  const options = captureChatCompletionsOptions(
    {
      ...(input.service === undefined ? {} : { service: input.service }),
      ...(input.local === undefined ? {} : { local: input.local }),
      ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
      ...(input.cerebras === undefined ? {} : { cerebras: input.cerebras }),
      ...(input.groq === undefined ? {} : { groq: input.groq }),
      ...(input.fireworks === undefined ? {} : { fireworks: input.fireworks }),
      ...(input.openrouter === undefined ? {} : { openrouter: input.openrouter }),
      ...(input.venice === undefined ? {} : { venice: input.venice }),
      ...(input.coreweave === undefined ? {} : { coreweave: input.coreweave }),
      ...(input.novita === undefined ? {} : { novita: input.novita }),
      ...(input.moonshot === undefined ? {} : { moonshot: input.moonshot }),
    },
    selection.model,
  );
  validateChatCompletionsOptionsForModel(selection.model, options);
  // A keyed local server (for example vLLM with --api-key) takes a bearer key; others take none.
  if (options.service === "local" && options.local.keyed !== true && selection.apiKey !== "") {
    throw new TypeError("local Chat Completions must not use an API key");
  }
  const descriptions = captureFileToolDescriptions(
    input.toolDescriptions,
    options.service === "local" && selection.apiKey === "" ? "\0" : selection.apiKey,
  );
  const allowWrite = input.admitted.tools.write !== undefined;
  const allowCommand = input.commandExecutor !== undefined;
  const builtinToolDefinitions =
    options.service === "novita" ||
    (options.service === "local" && options.local.capabilities === "none")
      ? undefined
      : readOnlyToolDefinitions(
          input.admitted,
          toolDefinitionsWithDescriptions(
            descriptions,
            allowWrite,
            allowCommand,
            input.admitted.skillResources !== undefined,
          ),
        );
  const mcpTools = captureSelectedModelTools(
    isReadOnlySubmission(input.admitted) ? [] : input.mcpTools,
    TOOL_DEFINITIONS.flatMap((tool) => {
      if (!isObject(tool)) return [];
      const fn = tool["function"];
      return isObject(fn) && typeof fn["name"] === "string" ? [fn["name"]] : [];
    }),
    [selection.apiKey],
  );
  return runSharedFileTurn({
    admitted: input.admitted,
    journal: input.journal,
    provider: "chat-completions",
    surface: () =>
      createToolSurface({
        admitted: input.admitted,
        journal: input.journal,
        mcpTools,
        commandExecutor: input.commandExecutor,
      }),
    prepare: () => appendAdmittedUserMessage(input.journal, input.admitted),
    signature: [
      selection.accountId,
      selection.apiKey,
      selection.model,
      options.service,
      ...(options.service === "deepseek"
        ? [options.thinking.enabled, options.thinking.effort]
        : options.service === "cerebras"
          ? [options.cerebras.reasoningEffort ?? null, options.cerebras.clearThinking ?? null]
          : options.service === "groq"
            ? [
                options.groq.reasoningEffort ?? null,
                options.groq.reasoningFormat ?? null,
                options.groq.includeReasoning ?? null,
              ]
            : options.service === "fireworks"
              ? [
                  options.fireworks.reasoningEffort ?? null,
                  options.fireworks.reasoningHistory === undefined
                    ? "omitted"
                    : options.fireworks.reasoningHistory,
                ]
              : options.service === "openrouter"
                ? [
                    options.openrouter.only,
                    options.openrouter.dataCollection,
                    options.openrouter.allowFallbacks,
                  ]
                : options.service === "venice"
                  ? [options.venice.includeSystemPrompt]
                  : options.service === "coreweave"
                    ? [options.coreweave.team, options.coreweave.project]
                    : options.service === "novita"
                      ? [options.novita.maxOutputTokens]
                      : options.service === "local"
                        ? [
                            options.local.endpoint,
                            options.local.capabilities,
                            options.local.responseMode,
                          ]
                        : options.service === "moonshot"
                          ? [
                              options.moonshot.reasoningEffort ?? null,
                              options.moonshot.thinking?.type ?? null,
                              options.moonshot.thinking?.keep ?? null,
                              options.moonshot.maxCompletionTokens,
                              options.moonshot.responseMode,
                              options.moonshot.cacheWriteTtl,
                            ]
                          : "thinking" in options && options.thinking !== undefined
                            ? [options.thinking.enabled, null]
                            : [null, null]),
      descriptions.read_skill_resource,
      descriptions.read,
      descriptions.edit,
      descriptions.write,
      descriptions.search,
      descriptions.workspace_search,
      descriptions.command,
      allowWrite,
      input.commandExecutor,
      ...mcpTools.flatMap((tool) => [
        tool.alias,
        tool.entry,
        tool.catalogue,
        tool.authorizeInvocation,
        tool.execution.profileId,
        tool.execution.runId,
        tool.execution.generation,
        tool.execution.configRevision,
      ]),
      input.maxModelRequests,
    ],
    execute: (scope) =>
      executeTurn(input, selection, options, scope, builtinToolDefinitions, allowWrite, mcpTools),
    // A budget stop (continuation-required) is a clean boundary: every tool result is persisted, so Continue is safe.
    shouldSuspend: (turn) => turn.status === "reconciliation-required" && !turn.closed,
    suspendedResult,
    conflictResult: () =>
      result("reconciliation-required", {
        reason: "provider-intent",
        responses: Object.freeze([]),
        toolResults: Object.freeze([]),
      }),
  });
}
