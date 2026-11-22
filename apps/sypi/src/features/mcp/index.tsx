import { createElement } from "react";
import type { McpSource } from "../../runtime/mcp.ts";
import type { Feature } from "../feature.ts";
import { createMcp } from "./model.ts";
import { McpManager, McpSheet } from "./view.tsx";

export const MCP_OPEN = "mcp.open";

/**
 * MCP server settings: the configured servers with their connection status and tools, add, edit,
 * remove, turn on or off, and a test connection. In the MCP tab of Settings (slot
 * `settings.section.mcp`) and in the palette behind `mcp.open`. The runtime keeps the files; a
 * server's secret is sent to it and never shown again.
 */
export function mcpFeature(deps: { readonly source: McpSource }): Feature {
  return {
    id: "mcp",
    install({ slots, actions, config }) {
      const mcp = createMcp(deps.source, () => config.get().mcp);
      const section = slots.register({
        slot: "settings.section.mcp",
        owner: "mcp",
        op: { kind: "add" },
        render: (() => createElement(McpManager, { mcp })) as never,
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "mcp",
        op: { kind: "add" },
        render: (() => createElement(McpSheet, { mcp })) as never,
      });
      const undo = actions.provide({ id: MCP_OPEN, title: "MCP servers", run: () => mcp.open() });
      return () => {
        undo();
        mcp.close();
        for (const result of [section, sheet]) if (result.ok) result.registration.dispose();
      };
    },
  };
}
