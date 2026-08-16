import {
  remoteAgentRegistry,
  type RemoteAgentCommand,
  type RemoteDecisionRequest as CoreRemoteDecisionRequest,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { RemoteDecisionRequest, RemoteMultiAgentAdapter } from "./capabilities.ts";
import { RemoteServer } from "./server.ts";
import { RemoteStore } from "./store.ts";
import { normalizeMessageEndEvent } from "./message-failures.ts";

let server: RemoteServer | undefined;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRemoteAgentCommand(value: unknown): value is RemoteAgentCommand {
  if (!isObject(value) || typeof value["op"] !== "string") return false;
  const op = value["op"];
  if (op === "spawn") {
    return (
      typeof value["name"] === "string" &&
      typeof value["task"] === "string" &&
      typeof value["worktree"] === "boolean" &&
      (value["ticket"] === undefined || typeof value["ticket"] === "string")
    );
  }
  if (op === "use") return typeof value["name"] === "string";
  if (op === "send")
    return typeof value["agentId"] === "string" && typeof value["text"] === "string";
  if (op === "cancel" || op === "merge" || op === "prune")
    return typeof value["agentId"] === "string";
  if (op === "rename")
    return typeof value["agentId"] === "string" && typeof value["name"] === "string";
  return (
    op === "reorder" &&
    typeof value["agentId"] === "string" &&
    (value["direction"] === -1 || value["direction"] === 1)
  );
}

function decisionRequest(request: CoreRemoteDecisionRequest): RemoteDecisionRequest {
  return {
    id: request.id,
    kind: request.kind,
    sessionId: request.sessionId,
    agentId: request.agentId,
    agentName: request.agentName,
    prompt: request.prompt,
  };
}

/** Bridges the shared CLI/TUI agent registry into the authenticated PWA surface. */
export function createRemoteMultiAgentAdapter(): RemoteMultiAgentAdapter {
  return {
    snapshots: () => remoteAgentRegistry.snapshots(),
    provider: (sessionId) => {
      const provider = remoteAgentRegistry.provider(sessionId);
      if (provider === undefined) return undefined;
      return {
        command: async (value: unknown) => {
          if (!isRemoteAgentCommand(value)) return { ok: false, reason: "invalid agent command" };
          const result = await provider.command(value);
          return {
            ok: result.ok,
            ...(result.reason === undefined ? {} : { reason: result.reason }),
            ...(result.noop === undefined ? {} : { noop: result.noop }),
          };
        },
      };
    },
    subscribe: (listener) => remoteAgentRegistry.subscribe(listener),
    registerResponder: ({ sessionId, respond }) =>
      remoteAgentRegistry.registerResponder({
        sessionId,
        respond: async (request) => respond(decisionRequest(request)),
      }),
  };
}

const remoteMultiAgentAdapter = createRemoteMultiAgentAdapter();

function textContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((part) => {
      if (typeof part !== "object" || part === null) return [];
      const row = part as Record<string, unknown>;
      return row["type"] === "text" && typeof row["text"] === "string" ? [row["text"]] : [];
    })
    .join("\n");
}

function messageText(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  return textContent((value as Record<string, unknown>)["content"]);
}

function sessionEventPayload(value: unknown, ctx: ExtensionContext): unknown {
  const sessionId = ctx.sessionManager.getSessionId();
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return { ...(value as Record<string, unknown>), sessionId };
  return { value, sessionId };
}

async function startServer(api: ExtensionAPI, ctx: ExtensionCommandContext): Promise<RemoteServer> {
  server ??= new RemoteServer(api, ctx, undefined, { multiAgent: remoteMultiAgentAdapter });
  server.bind(ctx);
  await server.start();
  return server;
}

function statusMessage(remote: RemoteServer): string {
  const address = remote.address();
  if (address === undefined) return "remote: stopped";
  const target = address.remoteUrl ?? address.localUrl;
  const network = address.remoteUrl === undefined ? "local only" : "private tailnet";
  return `remote: running at ${target} (${network})`;
}

export default function registerRemote(api: ExtensionAPI): void {
  api.registerCommand("remote", {
    description: "Open the private SyPi web app: /remote [status|pair|local|tailnet|stop]",
    handler: async (args, ctx): Promise<void> => {
      const action = args.trim().toLocaleLowerCase();
      if (action === "stop") {
        if (server === undefined) {
          ctx.ui.notify("remote: already stopped", "info");
          return;
        }
        await server.stop();
        server = undefined;
        ctx.ui.notify("remote: stopped", "info");
        return;
      }
      if (action === "status") {
        ctx.ui.notify(server === undefined ? "remote: stopped" : statusMessage(server), "info");
        return;
      }
      if (action === "local" || action === "tailnet") {
        if (server !== undefined) {
          ctx.ui.notify("remote: stop the current server before changing exposure", "warning");
          return;
        }
        const store = new RemoteStore();
        store.saveSettings({ ...store.settings(), exposure: action });
      } else if (action !== "" && action !== "pair") {
        ctx.ui.notify("usage: /remote [status|pair|local|tailnet|stop]", "warning");
        return;
      }
      try {
        const remote = await startServer(api, ctx);
        const pairUrl = action === "pair" ? remote.issuePairUrl() : remote.address()?.pairUrl;
        ctx.ui.notify(statusMessage(remote), "info");
        if (pairUrl !== undefined) ctx.ui.notify(`remote: pair this device ${pairUrl}`, "info");
        if (remote.address()?.tailscale.connected === false) {
          ctx.ui.notify(
            "remote: tailscale is unavailable; localhost remains ready, or run /remote local",
            "warning",
          );
        }
      } catch (error) {
        ctx.ui.notify(`remote: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    },
  });

  api.on("session_start", (event, ctx): void => {
    server?.publish("session.started", {
      reason: event.reason,
      id: ctx.sessionManager.getSessionId(),
      sessionId: ctx.sessionManager.getSessionId(),
      cwd: ctx.cwd,
    });
  });
  api.on("session_info_changed", (event, ctx): void =>
    server?.publish("session.info", sessionEventPayload(event, ctx)),
  );
  api.on("agent_start", (event, ctx): void =>
    server?.publish("agent.started", sessionEventPayload(event, ctx)),
  );
  api.on("agent_end", (event, ctx): void =>
    server?.publish("agent.ended", sessionEventPayload(event, ctx)),
  );
  api.on("agent_settled", (event, ctx): void =>
    server?.publish("agent.settled", sessionEventPayload(event, ctx)),
  );
  api.on("turn_start", (event, ctx): void =>
    server?.publish("turn.started", sessionEventPayload(event, ctx)),
  );
  api.on("message_start", (event, ctx): void =>
    server?.publish("message.started", sessionEventPayload(event, ctx)),
  );
  api.on("message_update", (event, ctx): void =>
    server?.publish("message.updated", sessionEventPayload(event, ctx)),
  );
  api.on("message_end", (event, ctx): void => {
    server?.publish("message.ended", sessionEventPayload(normalizeMessageEndEvent(event), ctx));
  });
  api.on("tool_execution_start", (event, ctx): void =>
    server?.publish("tool.started", sessionEventPayload(event, ctx)),
  );
  api.on("tool_execution_update", (event, ctx): void =>
    server?.publish("tool.updated", sessionEventPayload(event, ctx)),
  );
  api.on("tool_execution_end", (event, ctx): void =>
    server?.publish("tool.ended", sessionEventPayload(event, ctx)),
  );
  api.on("turn_end", async (event, ctx): Promise<void> => {
    server?.publish("turn.ended", sessionEventPayload(normalizeMessageEndEvent(event), ctx));
    const body = messageText(event.message);
    if (server !== undefined)
      await server.notifyCompletedTurn(body === "" ? "turn complete" : body);
  });
  api.on("session_shutdown", async (event): Promise<void> => {
    if (event.reason !== "quit" && event.reason !== "reload") return;
    await server?.stop();
    server = undefined;
  });
}

export { REMOTE_PROTOCOL_VERSION, RemoteServer } from "./server.ts";
export { PairingTickets, RequestVerifier, canonicalRequest } from "./security.ts";
export { RemoteEventHub } from "./events.ts";
export {
  listFiles,
  projectDiff,
  readProjectFile,
  sensitivePath,
  writeProjectFile,
} from "./files.ts";
