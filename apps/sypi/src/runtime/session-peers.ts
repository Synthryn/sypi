import type { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { peerMcpContext } from "./mcp-context-peer.ts";
import { peerMcp } from "./mcp-peer.ts";
import { peerModels } from "./models-peer.ts";
import type { ModelsSource } from "./models.ts";
import { peerProfileAdmin, type ProfileAdmin } from "./profile-admin.ts";
import type { McpSource } from "./mcp.ts";
import type { McpContextSource } from "./mcp-context.ts";
import { peerPluginProfile, type PluginProfileSource } from "./plugin-profile.ts";
import { noPluginViews, type PluginViews } from "./plugin-views.ts";

/** What the profile-bound surfaces (models, profile admin, MCP, plugins) need of the active profile, over the private peer. */
export function profilePeers(
  peer: ReturnType<typeof createRemoteProfilePeer>,
  profile: () => string | undefined,
  views: PluginViews | undefined,
): {
  readonly models: ModelsSource;
  readonly admin: ProfileAdmin;
  readonly mcp: McpSource;
  readonly mcpContext: McpContextSource;
  readonly pluginProfile: PluginProfileSource;
  readonly pluginViews: PluginViews;
} {
  return {
    models: peerModels(peer, profile),
    admin: peerProfileAdmin(peer, profile),
    mcp: peerMcp(peer, profile),
    mcpContext: peerMcpContext(peer, profile),
    pluginProfile: peerPluginProfile(peer, profile),
    pluginViews: views ?? noPluginViews,
  };
}
