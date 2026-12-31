import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { askInFull } from "../tools/ask-in-full.ts";
import type { McpClientPolicy } from "./client-policy.ts";
import type { McpClientContext, McpClientFeature, McpClientHandlers } from "./client-requests.ts";
import { elicitationFeature } from "./elicitation.ts";
import type { McpServerSetting } from "./settings.ts";
import { rootsFeature } from "./roots.ts";

/** What the runtime lends the client side of every MCP connection. */
export interface McpClientServices {
  readonly policy: () => McpClientPolicy;
  /** The workspace and the folders added to it, as absolute paths. */
  readonly folders: () => Promise<readonly string[]>;
  /** Asks in the session the person has open; the card names the server by `serverId`. */
  readonly dialog: (
    serverId: string,
    spec: PluginHostDialogAsk,
    signal: AbortSignal,
  ) => Promise<PluginHostDialogValue | "cancelled">;
  /** Who was told the folders and who was refused, by profile and server as launched (a changed command asks again). */
  readonly rootsConsent: Map<string, boolean>;
}

/** The client side of one server's connection, shaped by the user's settings as they are now. */
export function createMcpClientHandlers(
  profileId: string,
  server: Pick<McpServerSetting, "id" | "name" | "transport">,
  services: McpClientServices,
): McpClientHandlers {
  const context: McpClientContext = {
    server,
    policy: services.policy,
    dialog: (spec, signal) => askInFull(spec, (card) => services.dialog(server.id, card, signal)),
  };
  const consentKey = JSON.stringify([profileId, server.id, server.transport]);
  const policy = services.policy();
  const roots = rootsFeature(context, services.folders, {
    get: () => services.rootsConsent.get(consentKey),
    set: (allowed) => services.rootsConsent.set(consentKey, allowed),
  });
  const features: McpClientFeature[] = [
    ...(policy.roots === "off" ? [] : [roots]),
    ...(policy.elicitation ? [elicitationFeature(context)] : []),
  ];
  return {
    capabilities: Object.assign(
      {},
      ...features.map((feature) => feature.capability),
    ) as ControlObject,
    sharesRoots: () => roots.shared(),
    async handle(method, params, signal) {
      for (const feature of features) {
        const answer = await feature.handle(method, params, signal);
        if (answer) return answer;
      }
      return undefined;
    },
  };
}
