import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";

/** Text published as a view (the word vocabulary or the status segment); empty text withdraws it. */
export function textDelivery(
  instance: PluginHostInstance,
  scope: PluginHostScope,
  suggestion: string,
  viewId: string,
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
        viewId,
        viewRevision: randomUUID(),
      },
      requiredInteractions: ["text"],
      fallback: { kind: "text", text: suggestion.slice(0, 1024) },
      root: { kind: "text", nodeId: "text", text: suggestion },
    },
  };
}
