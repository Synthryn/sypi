import type { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { peerMcpContext } from "./mcp-context-peer.ts";
import { peerMcp } from "./mcp-peer.ts";
import type { McpSource } from "./mcp.ts";
import type { McpContextSource } from "./mcp-context.ts";
import { peerPluginProfile, type PluginProfileSource } from "./plugin-profile.ts";
import { noPluginViews, type PluginViews } from "./plugin-views.ts";

/** What the MCP and plugin surfaces need of the active profile, over the private peer. */
export function pluginPeers(
  peer: ReturnType<typeof createRemoteProfilePeer>,
  profile: () => string | undefined,
  views: PluginViews | undefined,
): {
  readonly mcp: McpSource;
  readonly mcpContext: McpContextSource;
  readonly pluginProfile: PluginProfileSource;
  readonly pluginViews: PluginViews;
} {
  return {
    mcp: peerMcp(peer, profile),
    mcpContext: peerMcpContext(peer, profile),
    pluginProfile: peerPluginProfile(peer, profile),
    pluginViews: views ?? noPluginViews,
  };
}
