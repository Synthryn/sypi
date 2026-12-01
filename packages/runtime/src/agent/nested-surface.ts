import type { PluginHostToolNestedValue } from "../../../protocol/src/plugin-host-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { captureFileToolDescriptions } from "../context/tool-descriptions.ts";
import type { ToolSurface } from "../plugins/nested-tools.ts";
import { isReadOnlySubmission, readOnlyToolDefinitions } from "../sessions/admission-ceiling.ts";
import { filterCurrentModelTools, type SelectedModelTool } from "./file-turn-core.ts";
import { executeFileToolBatch } from "./file-tool-execute.ts";
import { prepareFileToolBatch, type CommandToolExecutor } from "./file-tool-prepare.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import { pluginOfferSchema } from "./session-tool-definitions.ts";
import type { Journal } from "../storage/journal.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

/** Largest result text one nested call hands back; a bigger one asks the program to narrow the call. */
const MAX_RESULT_BYTES = 48_000;
const MAX_SCHEMA_CHARS = 3_000;

interface Entry {
  readonly name: string;
  readonly description: string;
  readonly schema: ControlObject;
  readonly plugin?: { readonly origin: string; readonly packageId: string };
}

const own = (entry: Entry, caller: { origin: string; packageId: string }) =>
  entry.plugin?.origin === caller.origin && entry.plugin.packageId === caller.packageId;
const reasonText = (reason: ControlValue): string =>
  typeof reason === "string" ? reason : JSON.stringify(reason);

/**
 * The tools of one run as a package may use them from inside a tool call: the same set the model is
 * offered, each call prepared, approved and recorded by the same code the model's own calls run
 * through, so nothing a program does is easier than the model doing it directly.
 */
export function createToolSurface(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: Journal;
  readonly mcpTools: readonly SelectedModelTool[];
  readonly commandExecutor: CommandToolExecutor | undefined;
}): ToolSurface {
  const { admitted, journal, commandExecutor } = input;
  const allowWrite = admitted.tools.write !== undefined;
  const allowSkills = admitted.skillResources !== undefined;

  const entries = async (): Promise<readonly Entry[]> => {
    // Imported on use: the loop module itself is what imports this one.
    const { toolDefinitionsWithDescriptions } = await import("./file-turn.ts");
    const builtin = readOnlyToolDefinitions(
      admitted,
      toolDefinitionsWithDescriptions(
        captureFileToolDescriptions(undefined, "\0"),
        allowWrite,
        commandExecutor !== undefined,
        allowSkills,
        "openai",
      ),
    ).flatMap((definition): Entry[] => {
      const tool = definition as ControlObject;
      if (typeof tool["name"] !== "string" || typeof tool["parameters"] !== "object") return [];
      return [
        {
          name: tool["name"],
          description: typeof tool["description"] === "string" ? tool["description"] : "",
          schema: pluginOfferSchema(tool["name"], tool["parameters"] as ControlObject),
        },
      ];
    });
    const offered = isReadOnlySubmission(admitted) ? [] : filterCurrentModelTools(input.mcpTools);
    return [
      ...builtin,
      ...offered.map((tool): Entry => {
        const descriptor = tool.entry.descriptor;
        return {
          name: tool.alias,
          description:
            typeof descriptor["description"] === "string" ? descriptor["description"] : "",
          schema: descriptor["inputSchema"] as ControlObject,
          ...("plugin" in tool
            ? { plugin: { origin: tool.plugin.key.origin, packageId: tool.plugin.key.packageId } }
            : {}),
        };
      }),
    ];
  };
  return {
    async catalog(caller) {
      const all = await entries();
      return {
        selected: all.some((entry) => own(entry, caller)),
        tools: all
          .filter((entry) => !own(entry, caller))
          .map((entry) => {
            const schema = JSON.stringify(entry.schema);
            return {
              name: entry.name,
              description: entry.description.slice(0, 600),
              schema: schema.length <= MAX_SCHEMA_CHARS ? schema : "",
            };
          }),
      };
    },
    async call({
      caller,
      name,
      argumentsJson,
      callId,
      signal,
    }): Promise<PluginHostToolNestedValue> {
      const entry = (await entries()).find((candidate) => candidate.name === name);
      if (!entry || own(entry, caller))
        return { status: "invalid", text: `Tool "${name}" is not available to a program` };
      const batch = prepareFileToolBatch(
        [{ itemId: callId, callId, name, arguments: argumentsJson }],
        new Set(),
        true,
        allowWrite,
        commandExecutor !== undefined,
        allowSkills,
        input.mcpTools,
        filterCurrentModelTools(input.mcpTools),
      );
      if (batch.status !== "valid")
        return { status: "invalid", text: "The arguments do not fit the tool's input" };
      const execution = await executeFileToolBatch(
        admitted,
        batch.calls,
        signal,
        commandExecutor,
        `nested:${admitted.execution.runId}:${callId}`,
        journal,
      );
      const result = execution.toolResults[0]?.result as ControlObject | undefined;
      if (execution.status === "reconcile")
        return { status: "unknown", text: "The outcome of this call is unknown" };
      if (!result || execution.status === "stopped")
        return { status: "cancelled", text: "Stopped" };
      if (result["status"] === "denied")
        return {
          status: "denied",
          text: `Not allowed (${reasonText(result["reason"] ?? "policy")})`,
        };
      if (result["status"] !== "completed")
        return {
          status: "failed",
          text: reasonText(result["reason"] ?? result["status"] ?? "failed"),
        };
      const payload: ControlValue = "value" in result ? (result["value"] ?? null) : result;
      const text = JSON.stringify(payload);
      return Buffer.byteLength(text) > MAX_RESULT_BYTES
        ? {
            status: "failed",
            text: `The result is larger than ${MAX_RESULT_BYTES} bytes; narrow the call`,
          }
        : { status: "completed", text };
    },
  };
}
