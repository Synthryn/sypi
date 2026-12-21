import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { digest } from "./context-consent.ts";

const MAX_DESCRIBE_BYTES = 16_384;
const MAX_SUMMARY = 160;
const ACTIONS = ["list", "describe", "call"] as const;

const isObject = (value: unknown): value is ControlObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const published = (member: SelectedMcpTool): boolean =>
  member.catalogue.entries?.includes(member.entry) === true;

/** The tools as they are, or the one tool a server of more than `threshold` tools is folded into; 0 never folds. */
export function foldLargeMcpServer(input: {
  readonly serverId: string;
  readonly members: readonly SelectedMcpTool[];
  readonly threshold: number;
  readonly authorize: NonNullable<SelectedMcpTool["authorizeInvocation"]>;
}): readonly SelectedMcpTool[] {
  return input.threshold > 0 && input.members.length > input.threshold
    ? [foldMcpServer({ ...input, authorizeList: input.authorize })]
    : input.members;
}

/**
 * The one tool a large server is folded into: `list` names its tools, `describe` returns one
 * tool's schema, `call` runs one. A call goes through that tool's own binding (`members`), so a
 * consented member asks and is granted as if the model had called it directly.
 */
export function foldMcpServer(input: {
  readonly serverId: string;
  readonly members: readonly SelectedMcpTool[];
  readonly authorizeList: NonNullable<SelectedMcpTool["authorizeInvocation"]>;
}): SelectedMcpTool {
  const [first] = input.members;
  if (!first) throw new TypeError("a folded MCP server needs tools");
  const name = `mcp_${input.serverId.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 19)}`;
  const entry: SelectedMcpTool["entry"] = {
    provenance: { ...first.entry.provenance, name },
    descriptor: {
      name,
      description: `The ${input.members.length} tools of MCP server "${input.serverId}" behind one tool. action "list": every tool name with a short summary. action "describe" with tool: that tool's input schema. action "call" with tool and arguments: run it.`,
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...ACTIONS] },
          tool: { type: "string", minLength: 1, maxLength: 256 },
          arguments: { type: "object" },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  };
  return dispatchFolded(
    {
      alias: `${name}_${digest([input.serverId, "folded"]).slice(0, 40)}`,
      publication: "always",
      entry,
      execution: first.execution,
      ...(first.envEcho ? { envEcho: first.envEcho } : {}),
      catalogue: { entries: [], invokeTool: async () => ({ status: "denied" }) },
    },
    input.members,
    input.authorizeList,
  );
}

/** Re-binds a folded tool to other bindings of the same tools, such as the consented ones. */
export function dispatchFolded(
  base: SelectedMcpTool,
  members: readonly SelectedMcpTool[],
  authorizeList: NonNullable<SelectedMcpTool["authorizeInvocation"]>,
): SelectedMcpTool {
  const find = (tool: unknown) =>
    typeof tool === "string"
      ? members.find((member) => member.entry.provenance.name === tool && published(member))
      : undefined;
  const entry = base.entry;
  const request = (
    args: ControlObject,
  ):
    | { readonly action: "list" }
    | { readonly action: "describe"; readonly tool: string }
    | { readonly action: "call"; readonly tool: string; readonly nested: ControlObject }
    | undefined => {
    const keys = Object.keys(args);
    const { action, tool, arguments: nested } = args;
    if (action === "list") return keys.length === 1 ? { action } : undefined;
    if (typeof tool !== "string") return undefined;
    if (action === "describe") return keys.length === 2 ? { action, tool } : undefined;
    if (action === "call" && keys.length === 3 && isObject(nested)) return { action, tool, nested };
    return undefined;
  };
  return {
    ...base,
    folded: { members, authorizeList },
    authorizeInvocation: (input) => {
      const call = request(input.arguments);
      if (!call) return false;
      if (call.action !== "call")
        return members.some((member) =>
          authorizeList({ ...input, entry: member.entry, arguments: {} }),
        );
      const member = find(call.tool);
      return (
        member?.authorizeInvocation?.({ ...input, entry: member.entry, arguments: call.nested }) ===
        true
      );
    },
    catalogue: {
      get entries() {
        return members.some(published) ? [entry] : [];
      },
      async invokeTool(input) {
        const call = request(input.arguments);
        if (!call || input.entry !== entry || input.signal?.aborted || !members.some(published))
          return { status: "denied" };
        if (call.action === "list")
          return {
            status: "completed",
            value: {
              tools: members.filter(published).map((member) => {
                const description = member.entry.descriptor["description"];
                return {
                  name: member.entry.provenance.name,
                  ...(typeof description === "string"
                    ? { summary: description.split("\n")[0]?.slice(0, MAX_SUMMARY) ?? "" }
                    : {}),
                };
              }),
            },
          };
        const member = find(call.tool);
        if (!member) return { status: "completed", value: { found: false } };
        if (call.action === "describe") {
          const value = { name: member.entry.provenance.name, descriptor: member.entry.descriptor };
          return Buffer.byteLength(JSON.stringify(value)) > MAX_DESCRIBE_BYTES
            ? { status: "completed", value: { found: false, reason: "description exceeds bound" } }
            : { status: "completed", value };
        }
        return member.catalogue.invokeTool({
          ...input,
          entry: member.entry,
          arguments: call.nested,
          authorizeInvocation: () => input.authorizeInvocation?.() === true,
        });
      },
    },
  };
}
