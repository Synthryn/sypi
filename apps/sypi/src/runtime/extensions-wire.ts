import type { PluginManagementPeer } from "../../../../packages/client/src/plugins.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { peerPluginSecrets, type PluginSecretsSource } from "./plugin-secrets.ts";
import {
  peerExtensions,
  type ContributionFeed,
  type ExtensionsOptions,
} from "./extensions-peer.ts";
import { refreshDraft, type Draft } from "./draft-refresh.ts";
import { unavailableExtensions, type ExtensionsSource } from "./extensions.ts";

/** The extension manager for the connection: the runtime's installer when the plugin surface and options exist. */
export function wireExtensions(deps: {
  readonly plugins: { readonly contributions: ContributionFeed } | undefined;
  readonly client: PluginManagementPeer;
  readonly options: ExtensionsOptions | undefined;
  readonly profileId: () => string | undefined;
  /** Its profile draft is re-read after an install, enable, disable or removal. */
  readonly peer: {
    discardDraft(profileId: string): Promise<unknown>;
    loadDraft(profileId: string): Promise<Draft>;
    selectProviderBinding(
      profileId: string,
      credentialReference: string,
      modelReference: string,
      controls?: { effort?: string; thinking?: "on" | "off"; budget?: number },
    ): Promise<unknown>;
  };
  readonly request: (method: string, params: ControlObject) => Promise<unknown>;
}): { readonly extensions: ExtensionsSource; readonly pluginSecrets: PluginSecretsSource } {
  const extensions =
    deps.plugins === undefined || deps.options === undefined
      ? unavailableExtensions()
      : manager(deps.plugins, deps.options, deps);
  return { extensions, pluginSecrets: peerPluginSecrets(deps.request, extensions) };
}

function manager(
  plugins: { readonly contributions: ContributionFeed },
  options: ExtensionsOptions,
  deps: Parameters<typeof wireExtensions>[0],
): ExtensionsSource {
  return peerExtensions({
    plugins: deps.client,
    contributions: plugins.contributions,
    refresh: async () => {
      const id = deps.profileId();
      if (id === undefined) return;
      await refreshDraft(deps.peer, id);
    },
    ...options,
  });
}
