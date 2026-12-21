import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { VIEW } from "./declarations.ts";

/** The suggestion as the view the message box draws dimmed; empty text withdraws it. */
export function ghostDelivery(
  instance: PluginHostInstance,
  scope: PluginHostScope,
  suggestion: string,
  viewId: string = VIEW,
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
      root: { kind: "text", nodeId: "suggestion", text: suggestion },
    },
  };
}
