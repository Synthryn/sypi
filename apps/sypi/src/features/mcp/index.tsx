import { createElement } from "react";
import type { McpContextSource } from "../../runtime/mcp-context.ts";
import type { McpSource } from "../../runtime/mcp.ts";
import type { Feature } from "../feature.ts";
import { createMcpContext } from "./context.ts";
import { McpContextSheet } from "./context-view.tsx";
import { createMcp } from "./model.ts";
import { createMcpPrompts } from "./prompts.ts";
import { McpManager, McpSheet } from "./view.tsx";

export const MCP_OPEN = "mcp.open";

/**
 * MCP server settings: the configured servers with their connection status and tools, add, edit,
 * remove, turn on or off, and a test connection. In the MCP tab of Settings (slot
 * `settings.section.mcp`) and in the palette behind `mcp.open`. The runtime keeps the files; a
 * server's secret is sent to it and never shown again.
 *
 * With `context` it also browses what a server advertises (reading needs a consent of its own and
 * the output is stored, never sent to the model) and offers the mapped prompts as slash commands.
 */
export function mcpFeature(deps: {
  readonly source: McpSource;
  readonly context?: McpContextSource;
  /** Called when a runtime is attached: the first one after a slow start, or another workspace's. */
  readonly onAttach?: (listener: () => void) => () => void;
}): Feature {
  return {
    id: "mcp",
    install({ slots, actions, config, client, app }) {
      const mcp = createMcp(deps.source, () => config.get().mcp);
      const context =
        deps.context === undefined
          ? undefined
          : createMcpContext({
              source: deps.context,
              config: () => config.get().mcpContext,
              insert: (text) => client.setDraft(client.get().activeSessionId ?? "", text),
            });
      const prompts =
        deps.context === undefined || context === undefined
          ? undefined
          : createMcpPrompts({
              source: deps.context,
              context,
              actions,
              config: () => config.get().mcpContext,
              slashPrefix: () => config.get().composer.slashPrefix,
            });
      const section = slots.register({
        slot: "settings.section.mcp",
        owner: "mcp",
        op: { kind: "add" },
        render: () => createElement(McpManager, { mcp, ...(context ? { context } : {}) }),
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "mcp",
        op: { kind: "add" },
        render: () => createElement(McpSheet, { mcp, ...(context ? { context } : {}) }),
      });
      const contextSheet =
        context === undefined
          ? undefined
          : slots.register({
              slot: "palette",
              owner: "mcp-context",
              op: { kind: "add" },
              render: () => createElement(McpContextSheet, { context }),
            });
      const undo = actions.provide({
        id: MCP_OPEN,
        // `/mcp <server>` opens that server's form.
        run: async (argument) => {
          await mcp.open();
          const id = argument?.trim();
          if (id === undefined || id === "") return { ok: true };
          if (!mcp.state.get().servers.some((server) => server.id === id))
            return { ok: false, reason: `No MCP server "${id}"` };
          mcp.startEdit(id);
          return { ok: true };
        },
      });
      const unguard = prompts?.guardSend();
      void prompts?.reload();
      // A server turned on, off, added or removed changes which prompts are mapped.
      let known = mcp.state.get().servers;
      const stop = mcp.state.subscribe(() => {
        const { servers } = mcp.state.get();
        const connected = servers.filter((s) => s.status === "connected").map((s) => s.name);
        app.set((state) =>
          state.mcpConnected?.join("\0") === connected.join("\0")
            ? state
            : { ...state, mcpConnected: connected },
        );
        if (servers === known) return;
        known = servers;
        void prompts?.reload();
      });
      // Enabled servers connect on launch, which is what the minimal home announces.
      const connectAll = async (refresh: boolean): Promise<void> => {
        if (refresh) await mcp.refresh();
        for (const server of mcp.state.get().servers)
          if (server.enabled && server.status !== "connected") await mcp.test(server.id);
      };
      void connectAll(true);
      // A list the starting runtime could not give is read again from the one now attached.
      const stopAttach =
        deps.onAttach?.(() => {
          void connectAll(mcp.state.get().status === "failed");
        }) ?? (() => undefined);
      return () => {
        stopAttach();
        stop();
        unguard?.();
        prompts?.dispose();
        undo();
        mcp.close();
        context?.close();
        for (const result of [section, sheet, contextSheet])
          if (result?.ok) result.registration.dispose();
      };
    },
  };
}
