import {} from "@synthryn/sypi-coding-agent/extension-api";
import { RemoteServer } from "./server.js";
import { RemoteStore } from "./store.js";
import { normalizeMessageEndEvent } from "./message-failures.js";
let server;
function textContent(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((part) => {
      if (typeof part !== "object" || part === null) return [];
      const row = part;
      return row["type"] === "text" && typeof row["text"] === "string" ? [row["text"]] : [];
    })
    .join("\n");
}
function messageText(value) {
  if (typeof value !== "object" || value === null) return "";
  return textContent(value["content"]);
}
async function startServer(api, ctx) {
  server ??= new RemoteServer(api, ctx);
  server.bind(ctx);
  await server.start();
  return server;
}
function statusMessage(remote) {
  const address = remote.address();
  if (address === undefined) return "remote: stopped";
  const target = address.remoteUrl ?? address.localUrl;
  const network = address.remoteUrl === undefined ? "local only" : "private tailnet";
  return `remote: running at ${target} (${network})`;
}
export default function registerRemote(api) {
  api.registerCommand("remote", {
    description: "Open the private SyPi web app: /remote [status|pair|local|tailnet|stop]",
    handler: async (args, ctx) => {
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
  api.on("session_start", (event, ctx) => {
    server?.publish("session.started", {
      reason: event.reason,
      id: ctx.sessionManager.getSessionId(),
      cwd: ctx.cwd,
    });
  });
  api.on("session_info_changed", (event) => server?.publish("session.info", event));
  api.on("agent_start", (event) => server?.publish("agent.started", event));
  api.on("agent_end", (event) => server?.publish("agent.ended", event));
  api.on("turn_start", (event) => server?.publish("turn.started", event));
  api.on("message_start", (event) => server?.publish("message.started", event));
  api.on("message_update", (event) => server?.publish("message.updated", event));
  api.on("message_end", (event) => {
    server?.publish("message.ended", normalizeMessageEndEvent(event));
  });
  api.on("tool_execution_start", (event) => server?.publish("tool.started", event));
  api.on("tool_execution_update", (event) => server?.publish("tool.updated", event));
  api.on("tool_execution_end", (event) => server?.publish("tool.ended", event));
  api.on("turn_end", async (event) => {
    server?.publish("turn.ended", normalizeMessageEndEvent(event));
    const body = messageText(event.message);
    if (server !== undefined)
      await server.notifyCompletedTurn(body === "" ? "turn complete" : body);
  });
  api.on("session_shutdown", async (event) => {
    if (event.reason !== "quit" && event.reason !== "reload") return;
    await server?.stop();
    server = undefined;
  });
}
export { REMOTE_PROTOCOL_VERSION, RemoteServer } from "./server.js";
export { PairingTickets, RequestVerifier, canonicalRequest } from "./security.js";
export { RemoteEventHub } from "./events.js";
export {
  listFiles,
  projectDiff,
  readProjectFile,
  sensitivePath,
  writeProjectFile,
} from "./files.js";
