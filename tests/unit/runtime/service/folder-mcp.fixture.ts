import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { Window } from "./folder-runs.fixture.ts";

// Window steps the folder MCP tests share: saving, connecting and listing servers.

export const profileOf = (window: Window) =>
  (window.opened["profile"] as ControlObject)["id"] as string;

/** Opens the session `window` shows, so the connection owns it the way an ACP `session/load` would. */
export async function ownSession(window: Window): Promise<Window> {
  const frame = JSON.parse(window.opened["frame"] as string) as { identity: { sessionId: string } };
  await window.rpc("client.session.open", { sessionId: frame.identity.sessionId });
  return window;
}

/** Saves a project server named `serverId` from `window` and connects it there. */
export async function connectIn(
  window: Window,
  serverId: string,
  endpoint: string,
  scope: "project" | "profile" = "project",
  protocolVersion?: "2024-11-05",
) {
  const profileId = profileOf(window);
  const { revision } = await window.rpc("client.mcp.settings.get", { profileId });
  await window.rpc("client.mcp.settings.set", {
    profileId,
    scope,
    expectedRevision: revision,
    server: {
      id: serverId,
      name: serverId,
      enabled: true,
      transport: { kind: "remote", url: endpoint, ...(protocolVersion && { protocolVersion }) },
    },
  });
  const rows = await window.rpc("client.mcp.connection.connect", { profileId, serverId });
  // Saving a server moves the profile's revision; the window's next run must name the new one.
  Object.assign(window.opened, await window.rpc("client.runtime.open"));
  return rows;
}

/** Sets the runtime's MCP client choices, changing only `mcpClient` from the defaults. */
export const mcpPolicy = (window: Window, mcpClient: ControlObject) =>
  window.rpc("client.runtime.policy.set", {
    resumeJitterSeconds: 15,
    redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
    mcpClient: {
      injectInstructions: false,
      roots: "ask",
      readProjectFile: "off",
      elicitation: true,
      elicitationSeconds: 120,
      idleStopMinutes: 5,
      notifications: true,
      notificationDebounceMs: 500,
      shared: false,
      namespaceThreshold: 0,
      ...mcpClient,
    },
  });

export const methodOf = (message: unknown) =>
  typeof message === "object" && message !== null && "method" in message
    ? message.method
    : undefined;

export const initializations = (messages: readonly unknown[]) =>
  messages.filter((message) => methodOf(message) === "initialize").length;

export const listed = async (window: Window) =>
  (await window.rpc("client.mcp.connection.list", {
    profileId: profileOf(window),
  })) as unknown as ControlObject[];

/** The connection status `window` lists for `serverId`. */
export const statusOf = async (window: Window, serverId: string) =>
  (await listed(window)).find((row) => row["serverId"] === serverId)?.["status"];
