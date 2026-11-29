import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "mcp-market";
export const IDLE =
  "Use /mcp-market to browse MCP servers, /mcp-market <search> to look for one, /mcp-market installed to manage the ones you added.";
export const ACTION = {
  id: "mcp-market-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMAND = "mcp-market";
export const TOOL = "mcp_market_search";
export const root = {
  kind: "group" as const,
  nodeId: "mcp-market",
  label: "MCP servers",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  ...manifest.commands.map(
    (command, position): ContributionDescriptor => ({
      kind: "command",
      contributionId: command.id,
      name: command.name,
      description: command.description,
      handler: { id: command.id, inputContract: "json-v1", outputContract: "json-v1" },
      placement: { surface: "command-palette", position },
    }),
  ),
  {
    kind: "view",
    contributionId: "mcp-market-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
