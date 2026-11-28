import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import type { CommandOwner, PluginCommandDispatcher } from "./dispatch.ts";

/** Longest result text a handed-off tool puts in the transcript. */
const MAX_TEXT = 16384;

/**
 * Runs a package's own model tool for one of its commands, inside an already admitted run. The tool
 * goes through the same registry, consent, schema, deadline and child-limit checks as a model call;
 * only the model turn is missing. Returns the tool's `text` output.
 */
export async function handoffTool(input: {
  readonly dispatcher: PluginCommandDispatcher;
  readonly caller: { readonly origin: string; readonly packageId: string };
  readonly tool: string;
  readonly input: PluginHostJson;
  readonly owner: CommandOwner;
  readonly runId: string;
  readonly signal: AbortSignal;
}): Promise<string> {
  const record = input.dispatcher
    .discover(input.owner.profileId)
    .find(
      ({ descriptor, key }) =>
        descriptor.kind === "tool" &&
        key.origin === input.caller.origin &&
        key.packageId === input.caller.packageId &&
        key.contributionId === input.tool,
    );
  if (!record) throw new Error(`The package's tool ${input.tool} is not available`);
  const result = await input.dispatcher.invokeTool(
    { registrationId: record.registrationId, expectedRevision: record.revision },
    input.input,
    input.owner,
    input.runId,
    input.signal,
  );
  const text = (result.output as { text?: unknown } | null | undefined)?.text;
  if (result.status !== "completed" || typeof text !== "string")
    throw new Error(
      `The tool ${input.tool} ${result.status}${result.reason ? `: ${result.reason}` : ""}`,
    );
  return text.slice(0, MAX_TEXT);
}
