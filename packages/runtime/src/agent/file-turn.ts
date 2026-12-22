import { WORKSPACE_SEARCH_DEFINITION } from "../tools/workspace-search.ts";
import { GLOB_DEFINITION } from "../tools/glob.ts";
import { registerBuiltinToolDefinitions } from "../usage/contributors.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ResponsesResult } from "../providers/_dialects/responses.ts";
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

export type AdmittedResponsesFileTurnResult =
  | {
      readonly status: "completed";
      readonly text: string;
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "stopped";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "provider-failed";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "invalid-tool-batch";
      readonly reason: "malformed-call" | "duplicate-call" | "unsupported-tool";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "continuation-required";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "context-unavailable" | "context-overflow";
      readonly responses: readonly ResponsesResult[];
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
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    };

export const INITIAL_REQUEST_ID = "__sypi_file_turn_provider_initial__";
export const CONTINUATION_REQUEST_ID = "__sypi_file_turn_provider_continuation__";
export const LOOP_REQUEST_PREFIX = "__sypi_file_loop_provider_round_";

export const TOOL_DEFINITIONS = freezeFileTurnValue(
  withSessionTools("responses", [
    ...[...FILE_TOOLS, SEARCH_TOOL, STRICT_COMMAND_TOOL].map((tool) => ({
      type: "function",
      ...tool,
      strict: true,
    })),
    WORKSPACE_SEARCH_DEFINITION,
    GLOB_DEFINITION,
  ] satisfies ControlValue[]),
);

export type FileTurnMode = "bounded" | "loop";

export function toolDefinitionsWithDescriptions(
  descriptions: FileToolDescriptions,
  allowWrite: boolean,
  allowCommand: boolean,
  allowSkillResources: boolean,
  service: "openai" | "xai" | "meta" | "azure",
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
    allowCommand &&
    service !== "xai"
  ) {
    return registerBuiltinToolDefinitions("responses", TOOL_DEFINITIONS);
  }
  const definitions = freezeFileTurnValue(
    TOOL_DEFINITIONS.filter(
      (tool) =>
        !isObject(tool) ||
        ((allowWrite || tool["name"] !== "write") &&
          (allowCommand || tool["name"] !== "command") &&
          (allowSkillResources || tool["name"] !== "read_skill_resource")),
    ).map((tool) => {
      if (!isObject(tool)) return tool;
      const compatible: ControlObject =
        service === "xai"
          ? Object.fromEntries(Object.entries(tool).filter(([key]) => key !== "strict"))
          : tool;
      const name = tool["name"];
      const description = fileToolDescription(descriptions, name);
      return description === undefined ? compatible : { ...compatible, description };
    }),
  );
  return registerBuiltinToolDefinitions("responses", definitions);
}

export function result(
  status: AdmittedResponsesFileTurnResult["status"],
  details: Record<string, unknown>,
): AdmittedResponsesFileTurnResult {
  return Object.freeze({ status, ...details }) as AdmittedResponsesFileTurnResult;
}

export function suspendedResult(): AdmittedResponsesFileTurnResult {
  return result("reconciliation-required", {
    reason: "session-suspended",
    responses: Object.freeze([]),
    toolResults: Object.freeze([]),
  });
}
