import { WORKSPACE_SEARCH_DEFINITION } from "../tools/workspace-search.ts";
import { GLOB_DEFINITION } from "../tools/glob.ts";
import { registerBuiltinToolDefinitions } from "../usage/contributors.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ChatCompletionsResult } from "../providers/_dialects/chat-completions.ts";
import type { FileToolDescriptions } from "../context/tool-descriptions.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import {
  freezeFileTurnValue,
  type FileTurnToolResult,
  withSessionTools,
} from "./file-turn-core.ts";
import {
  isObject,
  FILE_TOOLS,
  SEARCH_TOOL,
  STRICT_COMMAND_TOOL,
  fileToolDescription,
} from "./session-tool-definitions.ts";

export type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

export type AdmittedChatCompletionsFileTurnResult =
  | {
      readonly status: "completed";
      readonly text: string;
      readonly responses: readonly ChatCompletionsResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "stopped";
      readonly responses: readonly ChatCompletionsResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "provider-failed";
      readonly responses: readonly ChatCompletionsResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "invalid-tool-batch";
      readonly reason: "malformed-call" | "duplicate-call" | "unsupported-tool";
      readonly responses: readonly ChatCompletionsResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "continuation-required";
      readonly responses: readonly ChatCompletionsResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "context-unavailable" | "context-overflow";
      readonly responses: readonly ChatCompletionsResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "reconciliation-required";
      readonly reason:
        | "provider-intent"
        | "provider-outcome"
        | "tool-outcome"
        | "session-suspended";
      /** The submission was closed, so only the request's own outcome is unknown. */
      readonly closed?: true;
      readonly responses: readonly ChatCompletionsResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    };

export const LOOP_REQUEST_PREFIX = "__sypi_chat_completions_file_loop_round_";

export const TOOL_DEFINITIONS = freezeFileTurnValue(
  withSessionTools(
    "chat-completions",
    [
      ...FILE_TOOLS,
      SEARCH_TOOL,
      STRICT_COMMAND_TOOL,
      WORKSPACE_SEARCH_DEFINITION,
      GLOB_DEFINITION,
    ].map(({ name, description, parameters }) => ({
      type: "function",
      function: { name, description, parameters, strict: true },
    })) satisfies ControlValue[],
  ),
);

export function toolDefinitionsWithDescriptions(
  descriptions: FileToolDescriptions,
  allowWrite: boolean,
  allowCommand: boolean,
  allowSkillResources: boolean,
): readonly ControlValue[] {
  if (
    descriptions.read_skill_resource === undefined &&
    allowSkillResources &&
    descriptions.read === undefined &&
    descriptions.edit === undefined &&
    descriptions.write === undefined &&
    descriptions.search === undefined &&
    descriptions.workspace_search === undefined &&
    descriptions.command === undefined &&
    allowWrite &&
    allowCommand
  ) {
    return registerBuiltinToolDefinitions("chat-completions", TOOL_DEFINITIONS);
  }
  const definitions = freezeFileTurnValue(
    TOOL_DEFINITIONS.filter((tool) => {
      if (!isObject(tool)) return true;
      const fn = tool["function"];
      if (!isObject(fn)) return true;
      return (
        (allowWrite || fn["name"] !== "write") &&
        (allowCommand || fn["name"] !== "command") &&
        (allowSkillResources || fn["name"] !== "read_skill_resource")
      );
    }).map((tool) => {
      if (!isObject(tool)) return tool;
      const fn = tool["function"];
      if (!isObject(fn)) return tool;
      const description = fileToolDescription(descriptions, fn["name"]);
      return description === undefined ? tool : { ...tool, function: { ...fn, description } };
    }),
  );
  return registerBuiltinToolDefinitions("chat-completions", definitions);
}

export function result(
  status: AdmittedChatCompletionsFileTurnResult["status"],
  details: Record<string, unknown>,
): AdmittedChatCompletionsFileTurnResult {
  return Object.freeze({ status, ...details }) as AdmittedChatCompletionsFileTurnResult;
}

export function suspendedResult(): AdmittedChatCompletionsFileTurnResult {
  return result("reconciliation-required", {
    reason: "session-suspended",
    responses: Object.freeze([]),
    toolResults: Object.freeze([]),
  });
}
