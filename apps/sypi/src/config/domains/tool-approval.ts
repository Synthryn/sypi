import { sensitive, textSetting, type SettingDefinition } from "../registry.ts";

const ENTRY = "[^,=\\u0000-\\u001f\\s][^,=\\u0000-\\u001f]*=(?:allow|ask|deny)";

// Sensitive like the other lists that narrow what the agent may do: a project file could otherwise
// drop a deny, so only the trusted layers set it.
const approval = sensitive(
  textSetting({
    id: "tools.approval",
    default: "",
    empty: true,
    pattern: new RegExp(`^${ENTRY}(?:,${ENTRY})*$`, "u"),
    expect: "comma-separated glob=allow|ask|deny entries, such as command=ask,mcp.*=deny",
    description:
      "Per-tool rule: a tool-name glob set to allow, ask or deny. deny refuses the call and tells the model why; ask has you approve each call, even for a tool that would not ask; allow changes nothing, so a safety refusal or an approval the call already needs still applies. Names: a built-in tool by its name (command, read, write), an MCP tool as mcp.<server>.<tool>, a plugin tool as <package>.<tool>. * and ? are wildcards; the rule with the most literal characters wins, and a tie goes to the later entry. Entries are separated by commas. Read when the runtime starts.",
    ui: { tab: "Permissions", group: "Path rules", label: "Tool approval rules" },
    scopes: ["global"],
    hot: false,
  }),
);

export const TOOL_APPROVAL_SETTINGS = [approval] as const;

/** The tool rules the runtime is launched with, as its `--tuning` argument reads it. */
export function toolApprovalTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Record<string, unknown> {
  return {
    toolApproval: get(approval)
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ""),
  };
}
