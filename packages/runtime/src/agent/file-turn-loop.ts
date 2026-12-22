import { appendAdmittedUserMessage } from "../context/request-conversation.ts";
import { createToolSurface } from "./nested-surface.ts";
import { isReadOnlySubmission, readOnlyToolDefinitions } from "../sessions/admission-ceiling.ts";
import type { RecordContributors } from "../usage/contributors.ts";
import type { RecordUsage } from "../usage/reported.ts";
import {
  captureAzureResponsesResourceHost,
  captureMetaResponsesOptions,
  type ResponsesSelection,
} from "../providers/_dialects/responses.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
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
  type AdmittedResponsesFileTurnResult,
  type AdmittedSubmission,
  type FileTurnMode,
  TOOL_DEFINITIONS,
  result,
  suspendedResult,
  toolDefinitionsWithDescriptions,
} from "./file-turn.ts";
import { executeTurn } from "./file-turn-execute.ts";
import { isObject } from "./session-tool-definitions.ts";

/** Runs one admitted message, one complete file-tool batch and one provider continuation. */
export function runAdmittedResponsesFileTurn(input: {
  readonly admitted: AdmittedSubmission;
  readonly selection: ResponsesSelection;
  readonly journal: OpenJournal;
  readonly recordUsage?: RecordUsage;
  readonly recordContributors?: RecordContributors;
  readonly toolDescriptions?: FileToolDescriptions;
  readonly fetcher?: typeof fetch;
  readonly mcpTools?: readonly SelectedModelTool[];
}): Promise<AdmittedResponsesFileTurnResult> {
  return runFileTurn(input, "bounded", 2);
}

/** Runs admitted file-tool batches until a final reply or the trusted request ceiling. */
export function runAdmittedResponsesFileLoop(input: {
  readonly admitted: AdmittedSubmission;
  readonly selection: ResponsesSelection;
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
}): Promise<AdmittedResponsesFileTurnResult> {
  const maxModelRequests = input.maxModelRequests;
  if (!Number.isSafeInteger(maxModelRequests) || maxModelRequests < 1) {
    throw new TypeError("maximum model requests must be a positive safe integer");
  }
  return runFileTurn(input, "loop", maxModelRequests);
}

function runFileTurn(
  input: {
    readonly admitted: AdmittedSubmission;
    readonly selection: ResponsesSelection;
    readonly journal: OpenJournal;
    readonly recordUsage?: RecordUsage;
    readonly recordContributors?: RecordContributors;
    readonly toolDescriptions?: FileToolDescriptions;
    readonly fetcher?: typeof fetch;
    readonly onProgress?: (text: string) => void;
    readonly signal?: AbortSignal;
    readonly commandExecutor?: CommandToolExecutor;
    readonly mcpTools?: readonly SelectedModelTool[];
  },
  mode: FileTurnMode,
  maxModelRequests: number,
): Promise<AdmittedResponsesFileTurnResult> {
  const admitted = input.admitted;
  const journal = input.journal;
  const fetcher = input.fetcher;
  const onProgress = input.onProgress;
  const signal = input.signal;
  const commandExecutor = input.commandExecutor;
  const service = input.selection.service ?? "openai";
  if (service !== "openai" && service !== "xai" && service !== "meta" && service !== "azure") {
    throw new TypeError("Responses service is unsupported");
  }
  const metaOptions = captureMetaResponsesOptions(input.selection.metaOptions);
  if (service !== "meta" && metaOptions !== undefined) {
    throw new TypeError("Meta Responses options require the Meta service");
  }
  const azureResourceHost =
    input.selection.azureResourceHost === undefined
      ? undefined
      : captureAzureResponsesResourceHost(input.selection.azureResourceHost);
  if ((service === "azure") !== (azureResourceHost !== undefined)) {
    throw new TypeError("Azure Responses requires its explicit resource host only");
  }
  if (
    azureResourceHost !== undefined &&
    reflectsSelectedCredential(azureResourceHost, input.selection.apiKey)
  ) {
    throw new TypeError("Azure Responses resource host must not contain credential bytes");
  }
  const selection = Object.freeze({
    accountId: input.selection.accountId,
    apiKey: input.selection.apiKey,
    model: input.selection.model,
    service,
    ...(azureResourceHost === undefined ? {} : { azureResourceHost }),
    ...(metaOptions === undefined ? {} : { metaOptions }),
  });
  assertFileTurnIdentitySecretFree(selection);
  const descriptions = captureFileToolDescriptions(input.toolDescriptions, selection.apiKey);
  const allowWrite = input.admitted.tools.write !== undefined;
  const allowCommand = commandExecutor !== undefined;
  const builtinDefinitions = readOnlyToolDefinitions(
    admitted,
    toolDefinitionsWithDescriptions(
      descriptions,
      allowWrite,
      allowCommand,
      admitted.skillResources !== undefined,
      service,
    ),
  );
  const mcpTools = captureSelectedModelTools(
    isReadOnlySubmission(admitted) ? [] : input.mcpTools,
    TOOL_DEFINITIONS.flatMap((tool) =>
      isObject(tool) && typeof tool["name"] === "string" ? [tool["name"]] : [],
    ),
    [selection.apiKey],
  );
  return runSharedFileTurn({
    admitted,
    journal,
    provider: "responses",
    surface: () => createToolSurface({ admitted, journal, mcpTools, commandExecutor }),
    prepare: () => appendAdmittedUserMessage(journal, admitted),
    signature: [
      selection.accountId,
      selection.apiKey,
      selection.model,
      selection.service,
      selection.azureResourceHost ?? null,
      selection.metaOptions?.reasoning?.effort ?? null,
      selection.metaOptions?.maxOutputTokens ?? null,
      selection.metaOptions?.promptCacheRetention ?? null,
      descriptions.read_skill_resource,
      descriptions.read,
      descriptions.edit,
      descriptions.write,
      descriptions.search,
      descriptions.workspace_search,
      descriptions.command,
      allowWrite,
      commandExecutor,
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
      mode,
      maxModelRequests,
    ],
    execute: (scope) =>
      executeTurn(
        admitted,
        selection,
        journal,
        fetcher,
        mode,
        maxModelRequests,
        scope,
        onProgress,
        builtinDefinitions,
        allowWrite,
        commandExecutor,
        signal,
        input.recordUsage,
        input.recordContributors,
        mcpTools,
      ),
    // A budget stop (continuation-required) is a clean boundary: every tool result is persisted, so Continue is safe.
    shouldSuspend: (turn) => turn.status === "reconciliation-required" && !turn.closed,
    suspendedResult,
    conflictResult: ({ sameProvider, previous }) => {
      const prior = sameProvider ? (previous as AdmittedResponsesFileTurnResult) : undefined;
      return result("reconciliation-required", {
        reason: "provider-intent",
        responses: prior?.responses ?? Object.freeze([]),
        toolResults: prior?.toolResults ?? Object.freeze([]),
      });
    },
  });
}
