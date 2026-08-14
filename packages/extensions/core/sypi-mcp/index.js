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
} from "@synthryn/sypi-coding-agent/extension-api";
import { BOARD_HINT, createMcpBoard } from "./board.js";
import { createHttpTransport, spawnStdioTransport } from "./client.js";
import { connectServers, reconnectOne } from "./connect.js";
import { registerPromptCommands } from "./prompts.js";
import { runAddFlow, runRemoveFlow } from "./server-flows.js";
import { buildServerRows, renderMcpStatus } from "./status.js";
import { registerMcpTool } from "./tool.js";
export { activeServers, resolveServers } from "./connect.js";
export { buildServerRows, renderMcpStatus } from "./status.js";
export { classifyServers } from "./validate.js";
/**
 * Wire the extension against injected deps. Connects on the first
 * `session_start` (when a ctx exists for notifications and cwd resolution),
 * exposes `/mcp`, and closes clients on shutdown.
 */
export function activate(api, deps) {
  const state = {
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
  const ensureTool = () => {
    if (toolRegistered) return;
    toolRegistered = true;
    registerMcpTool(api, state);
  };
  const registeredPromptCommands = new Set();
  const onPrompts = (server, prompts) => {
    registerPromptCommands(api, state, registeredPromptCommands, server, prompts);
  };
  api.on("session_start", async (_event, ctx) => {
    if (started) return;
    started = true;
    await connectServers(ctx, deps, state, ensureTool, onPrompts);
  });
  // `/mcp` is a board: one row per configured server (active/inactive/failed).
  // Enter reconnects, `a` adds, `d` removes. Headless/non-TUI keeps the
  // flat-text status dump since the add/remove forms need an interactive UI.
  api.registerCommand("mcp", {
    description:
      "MCP server board: arrows/wheel move · enter/click reconnect · a add · d remove · q/esc close",
    handler: async (_args, ctx) => {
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
        const action = await mountBoard(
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
  api.on("session_shutdown", () => {
    for (const conn of state.connections) conn.client.close();
    state.connections = [];
    state.inactive = [];
    state.failed = [];
    state.deferred = [];
    state.profileName = "";
    started = false;
  });
}
export default function (api) {
  activate(api, { spawn: spawnStdioTransport, spawnHttp: createHttpTransport });
}
