import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";

type View = Extract<ContributionDelivery, { kind: "panel" }>["view"];

/** A panel publication of `viewId` for the session of `scope`; each carries a fresh view revision. */
export function viewDelivery(
  instance: PluginHostInstance,
  scope: PluginHostScope,
  viewId: string,
  shown: Pick<View, "requiredInteractions" | "fallback" | "root">,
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
      ...shown,
    },
  };
}
