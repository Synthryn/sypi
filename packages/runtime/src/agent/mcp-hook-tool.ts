import {
  MAX_HOOK_ARGUMENT_CHARS,
  type PluginHookTool,
} from "../../../protocol/src/plugin-hooks-contract.ts";
import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { SelectedModelTool } from "../plugins/tools.ts";

function redactValue(value: ControlValue, redact: (text: string) => string): PluginHostJson {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, redact));
  if (value !== null && typeof value === "object") {
    const copy: Record<string, PluginHostJson> = {};
    for (const [key, child] of Object.entries(value))
      if (child !== undefined) copy[key] = redactValue(child, redact);
    return copy;
  }
  return value;
}

/** MCP tools declare it in their annotations; plugin tools in the manifest's consent. */
function readOnlyTool(tool: SelectedModelTool): boolean {
  if ("plugin" in tool) return tool.plugin.consent.readOnly === true;
  const annotations = tool.entry.descriptor["annotations"];
  return (
    annotations !== null &&
    typeof annotations === "object" &&
    !Array.isArray(annotations) &&
    (annotations as ControlObject)["readOnlyHint"] === true
  );
}

/** What a request hook is told about an MCP or plugin call: who, which tool, redacted arguments. */
export function mcpHookTool(
  call: {
    readonly callId: string;
    readonly binding: SelectedModelTool;
    readonly arguments: { readonly [key: string]: ControlValue | undefined };
  },
  redact: (text: string) => string,
): PluginHookTool {
  const { binding } = call;
  const redacted = redactValue(call.arguments as ControlValue, redact) as {
    readonly [key: string]: PluginHostJson;
  };
  return {
    kind: "mcp-tool",
    callId: call.callId,
    ...("plugin" in binding
      ? { source: "plugin" as const, owner: binding.plugin.key.packageId }
      : { source: "mcp" as const, owner: binding.entry.provenance.serverIdentity ?? "" }),
    alias: binding.alias,
    // Too large to hand to a hook; the call is still held or refused by what remains.
    arguments: JSON.stringify(redacted).length <= MAX_HOOK_ARGUMENT_CHARS ? redacted : null,
    readOnly: readOnlyTool(binding),
  };
}
