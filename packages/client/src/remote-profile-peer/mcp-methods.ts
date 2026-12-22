import { parseMcpOAuthChallenge, parseMcpOAuthView } from "../mcp-oauth.ts";
import { mcpProjectFile } from "./mcp-project-file-wire.ts";
import { mcpConnections, mcpSettings, mcpMutation } from "./mcp-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

const INVALID_ATTACH = "private runtime returned an invalid ACP MCP attach result";

export function mcpMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "attachAcpMcp"
  | "detachAcpMcp"
  | "listMcpConnections"
  | "connectMcpServer"
  | "disconnectMcpServer"
  | "refreshMcpTools"
  | "getMcpSettings"
  | "setMcpSettings"
  | "clearMcpSettings"
  | "setMcpBearerToken"
  | "clearMcpCredential"
  | "getMcpCredentialStatus"
  | "beginMcpOAuth"
  | "completeMcpOAuth"
  | "getMcpOAuthStatus"
  | "cancelMcpOAuth"
  | "signOutMcpOAuth"
  | "setMcpEnvValue"
  | "clearMcpEnvValue"
  | "getMcpEnvStatus"
  | "listMcpProjectFile"
  | "approveMcpProjectFile"
  | "setMcpHeaderValue"
  | "clearMcpHeaderValue"
  | "getMcpHeaderStatus"
> {
  const { call } = ctx;
  return {
    async attachAcpMcp(profileId, sessionId, servers, stdioApproved) {
      const result = await call("client.acp.mcp.attach", {
        profileId,
        sessionId,
        servers,
        stdioApproved,
      });
      const connected = isRecord(result) ? result["connected"] : undefined;
      const failed = isRecord(result) ? result["failed"] : undefined;
      if (!Array.isArray(connected) || !connected.every((n) => typeof n === "string"))
        throw new Error(INVALID_ATTACH);
      if (!Array.isArray(failed)) throw new Error(INVALID_ATTACH);
      return {
        connected: connected.map(String),
        failed: failed.map((item) => {
          if (
            !isRecord(item) ||
            typeof item["name"] !== "string" ||
            typeof item["error"] !== "string"
          )
            throw new Error(INVALID_ATTACH);
          return { name: item["name"], error: item["error"] };
        }),
      };
    },
    async detachAcpMcp(sessionId) {
      await call("client.acp.mcp.detach", { sessionId });
    },
    async listMcpConnections(profileId) {
      return mcpConnections(await call("client.mcp.connection.list", { profileId }), profileId);
    },
    async connectMcpServer(profileId, serverId) {
      return mcpConnections(
        await call("client.mcp.connection.connect", { profileId, serverId }),
        profileId,
      );
    },
    async disconnectMcpServer(profileId, serverId) {
      return mcpConnections(
        await call("client.mcp.connection.disconnect", { profileId, serverId }),
        profileId,
      );
    },
    async refreshMcpTools(profileId, serverId) {
      return mcpConnections(
        await call("client.mcp.connection.refresh", { profileId, serverId }),
        profileId,
      );
    },
    async getMcpSettings(profileId) {
      return mcpSettings(await call("client.mcp.settings.get", { profileId }));
    },
    async setMcpSettings(profileId, scope, expectedRevision, server) {
      return mcpMutation(
        await call("client.mcp.settings.set", { profileId, scope, expectedRevision, server }),
      );
    },
    async clearMcpSettings(profileId, scope, expectedRevision, serverId) {
      return mcpMutation(
        await call("client.mcp.settings.clear", { profileId, scope, expectedRevision, serverId }),
      );
    },
    async setMcpBearerToken(profileId, serverId, token, expectedOrigin) {
      await call("client.mcp.credential.set", { profileId, serverId, token, expectedOrigin });
    },
    async clearMcpCredential(profileId, serverId) {
      await call("client.mcp.credential.clear", { profileId, serverId });
    },
    async getMcpCredentialStatus(profileId, serverId) {
      const result = await call("client.mcp.credential.status", { profileId, serverId });
      if (!isRecord(result) || typeof result["stored"] !== "boolean")
        throw new Error("private runtime returned an invalid MCP credential status");
      return result["stored"];
    },
    async beginMcpOAuth(profileId, serverId) {
      return parseMcpOAuthChallenge(await call("client.mcp.oauth.begin", { profileId, serverId }));
    },
    async completeMcpOAuth(profileId, serverId, pasted) {
      return parseMcpOAuthView(
        await call("client.mcp.oauth.complete", { profileId, serverId, pasted }),
      );
    },
    async getMcpOAuthStatus(profileId, serverId) {
      return parseMcpOAuthView(await call("client.mcp.oauth.status", { profileId, serverId }));
    },
    async cancelMcpOAuth(profileId, serverId) {
      return parseMcpOAuthView(await call("client.mcp.oauth.cancel", { profileId, serverId }));
    },
    async signOutMcpOAuth(profileId, serverId) {
      return parseMcpOAuthView(await call("client.mcp.oauth.signout", { profileId, serverId }));
    },
    async setMcpEnvValue(profileId, serverId, name, value) {
      await call("client.mcp.env.set", { profileId, serverId, name, value });
    },
    async clearMcpEnvValue(profileId, serverId, name) {
      await call("client.mcp.env.clear", { profileId, serverId, name });
    },
    async getMcpEnvStatus(profileId, serverId, name) {
      const result = await call("client.mcp.env.status", { profileId, serverId, name });
      if (!isRecord(result) || typeof result["stored"] !== "boolean")
        throw new Error("private runtime returned an invalid MCP env status");
      return result["stored"];
    },
    async listMcpProjectFile(profileId) {
      return mcpProjectFile(await call("client.mcp.projectFile.list", { profileId }));
    },
    async approveMcpProjectFile(profileId, id, digest) {
      await call("client.mcp.projectFile.approve", { profileId, id, digest });
    },
    async setMcpHeaderValue(profileId, serverId, name, value) {
      await call("client.mcp.header.set", { profileId, serverId, name, value });
    },
    async clearMcpHeaderValue(profileId, serverId, name) {
      await call("client.mcp.header.clear", { profileId, serverId, name });
    },
    async getMcpHeaderStatus(profileId, serverId, name) {
      const result = await call("client.mcp.header.status", { profileId, serverId, name });
      if (!isRecord(result) || typeof result["stored"] !== "boolean")
        throw new Error("private runtime returned an invalid MCP header status");
      return result["stored"];
    },
  };
}
