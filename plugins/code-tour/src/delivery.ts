import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { root, VIEW } from "./declarations.ts";
import type { Node } from "./nodes.ts";

/** The panel publication for one session: the tree, what it needs to draw it and the text shown where it cannot. */
export function panelDelivery(
  instance: PluginHostInstance,
  scope: PluginHostScope,
  children: Node[],
  fallback: string,
  label: string,
  interactions: Node["kind"][],
): ContributionDelivery {
  return {
    kind: "panel",
    view: {
      target: {
        identity: {
          runtimeId: scope.runtimeId,
          historyId: scope.historyId,
          sessionId: scope.sessionId,
        },
        operationId: scope.operationId,
      },
      execution: {
        profileId: scope.profileId,
        runId: scope.runId,
        generation: scope.generation,
        configRevision: scope.configRevision,
      },
      scope: {
        pluginId: instance.package.id,
        pluginGeneration: instance.generation,
        viewId: VIEW,
        viewRevision: randomUUID(),
      },
      requiredInteractions: interactions,
      fallback: { kind: "text", text: fallback.slice(0, 1024) },
      root: { ...root, label, children },
    },
  };
}
