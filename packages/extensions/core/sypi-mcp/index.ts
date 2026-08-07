/**
 * sypi-mcp — one generic MCP client, surfaced to the
 * model as a single `mcp` tool (op: list|schema|call). Per-tool schemas load
 * lazily through op:schema — they ride in tool results, never the request
 * prefix — and a profile with no spawnable server registers nothing at all, so
 * MCP off costs zero prefix tokens. Servers come from the ACTIVE profile's
 * `mcp` block (read through the host's `ctx.readScopedSettings`); absent,
 * `enabled:false`, or profile-gated entries surface nothing. Native rebuilds
 * (codegraph) do NOT go through MCP. A server that fails to start, handshake,
 * or list is notified, closed, and skipped, never crashing its siblings — and
 * one that dies mid-session is retired the moment its transport closes; the
 * transport is injected (`./client.ts`) so the flow tests headless.
 */
import {
  bindTheme as boundTheme,
  getSelectListTheme,
  mountBoard,
  resolveActiveProfileName,
  type ExtensionAPI,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { McpBoardAction } from "./board.ts";
import { BOARD_HINT, createMcpBoard } from "./board.ts";
import { createHttpTransport, spawnStdioTransport } from "./client.ts";
import type { McpPromptDefinition } from "./client.ts";
import { connectServers, reconnectOne, type McpDeps } from "./connect.ts";
import { registerPromptCommands } from "./prompts.ts";
import { runAddFlow, runRemoveFlow } from "./server-flows.ts";
import type { McpState } from "./state.ts";
import { buildServerRows, renderMcpStatus } from "./status.ts";
import { registerMcpTool } from "./tool.ts";
export { activeServers, resolveServers, type McpDeps } from "./connect.ts";
export { buildServerRows, renderMcpStatus } from "./status.ts";
export { classifyServers } from "./validate.ts";
export type { ClassifiedServers } from "./validate.ts";

/**
 * Wire the extension against injected deps. Connects on the first
 * `session_start` (when a ctx exists for notifications and cwd resolution),
 * exposes `/mcp`, and closes clients on shutdown.
 */
export function activate(api: ExtensionAPI, deps: McpDeps): void {
  const state: McpState = {
    profileName: "",
    connections: [],
    inactive: [],
    failed: [],
    deferred: [],
  };
  let started = false;
  // Registered on demand (first spawnable server), at most once — SyPi exposes
  // no unregister seam, and the tool reads `state` live, so it stays correct
  // across reconnects, adds, and removals.
  let toolRegistered = false;
  const ensureTool = (): void => {
    if (toolRegistered) return;
    toolRegistered = true;
    registerMcpTool(api, state);
  };
  const registeredPromptCommands = new Set<string>();
  const onPrompts = (server: string, prompts: readonly McpPromptDefinition[]): void => {
    registerPromptCommands(api, state, registeredPromptCommands, server, prompts);
  };

  api.on("session_start", async (_event, ctx): Promise<void> => {
    if (started) return;
    started = true;
    await connectServers(ctx, deps, state, ensureTool, onPrompts);
  });

  // `/mcp` is a board: one row per configured server (active/inactive/failed).
  // Enter reconnects, `a` adds, `d` removes. Headless/non-TUI keeps the
  // flat-text status dump since the add/remove forms need an interactive UI.
  api.registerCommand("mcp", {
    description: "MCP server board: enter reconnect · a add · d remove · q/esc close",
    handler: async (_args, ctx): Promise<void> => {
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify(renderMcpStatus(state), "info");
        return;
      }
      for (;;) {
        const rows = buildServerRows(state);
        if (rows.length === 0) {
          // Empty state is never a dead-end board — go straight to the add flow.
          const profileName =
            state.profileName || resolveActiveProfileName(ctx.cwd, ctx.isProjectTrusted());
          ctx.ui.notify(`mcp: no servers in profile "${profileName}" — adding one`, "info");
          if (!(await runAddFlow(ctx, deps, state, ensureTool, onPrompts))) return;
          continue;
        }
        // A centered floating overlay wide enough for the `name · transport ·
        // status` rows and detail pane; `mountBoard` degrades to an anchored
        // mount on a host without centered-overlay support.
        const action = await mountBoard<McpBoardAction | undefined>(
          ctx,
          (done) =>
            createMcpBoard({
              rows,
              fg: boundTheme(ctx.ui.theme).fg,
              listTheme: getSelectListTheme(),
              done,
              framed: true,
            }),
          {
            height: "centered",
            title: `mcp servers · ${state.profileName || resolveActiveProfileName(ctx.cwd, ctx.isProjectTrusted())}`,
            legend: () => [BOARD_HINT],
          },
        );
        if (action === undefined) return;
        if (action.kind === "add") {
          await runAddFlow(ctx, deps, state, ensureTool, onPrompts);
          continue;
        }
        if (action.kind === "remove") {
          await runRemoveFlow(ctx, state, action.name);
          continue;
        }
        await reconnectOne(ctx, deps, state, ensureTool, onPrompts, action.name);
      }
    },
  });

  api.on("session_shutdown", (): void => {
    for (const conn of state.connections) conn.client.close();
    state.connections = [];
    state.inactive = [];
    state.failed = [];
    state.deferred = [];
    state.profileName = "";
    started = false;
  });
}

export default function (api: ExtensionAPI): void {
  activate(api, { spawn: spawnStdioTransport, spawnHttp: createHttpTransport });
}
