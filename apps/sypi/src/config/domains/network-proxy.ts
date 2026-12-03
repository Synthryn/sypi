import { sensitive, textSetting, type SettingDefinition } from "../registry.ts";

const networkProxy = sensitive(
  textSetting({
    id: "network.proxy",
    default: "",
    empty: true,
    pattern: /^(?:off|(?:https?:\/\/)?[^\s/?#]+\/?)$/iu,
    expect: 'empty, "off" or a proxy address such as http://proxy.example:3128',
    description:
      'Send provider, web, plugin and MCP requests through this HTTP or HTTPS proxy (https goes through a CONNECT tunnel). Empty uses HTTPS_PROXY, HTTP_PROXY and NO_PROXY from the environment (lower case wins); "off" ignores them. NO_PROXY applies to a proxy set here too, and loopback addresses never use a proxy. A user name and password in the address are sent to the proxy only and never shown in messages. Read when the runtime starts.',
    ui: { tab: "Runtime", group: "Network", label: "Proxy" },
    scopes: ["global"],
    hot: false,
  }),
);

export const NETWORK_PROXY_SETTINGS = [networkProxy] as const;

/** The proxy choice the runtime is launched with, as its `--tuning` argument reads it. */
export function networkProxyTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Record<string, unknown> {
  return { networkProxy: get(networkProxy) };
}
