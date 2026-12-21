import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { NOTICE, root, VIEW } from "./declarations.ts";
import { interactionsOf, type Node } from "./nodes.ts";

const target = (scope: PluginHostScope) => ({
  identity: {
    runtimeId: scope.runtimeId,
    historyId: scope.historyId,
    sessionId: scope.sessionId,
  },
  operationId: scope.operationId,
});

/** The panel publication for one session. */
export function panelDelivery(
  instance: PluginHostInstance,
  scope: PluginHostScope,
  children: Node[],
  fallback: string,
): ContributionDelivery {
  return {
    kind: "panel",
    view: {
      target: target(scope),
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
      requiredInteractions: interactionsOf(children),
      fallback: { kind: "text", text: fallback.slice(0, 1024) },
      root: { ...root, children },
    },
  };
}

/** A reminder: a notification the person sees and `/inbox` keeps. */
export function noticeDelivery(
  instance: PluginHostInstance,
  scope: PluginHostScope,
  text: string,
): ContributionDelivery {
  return {
    kind: "notification",
    target: target(scope),
    execution: {
      profileId: scope.profileId,
      configRevision: scope.configRevision,
      generation: instance.generation,
      runId: scope.runId,
    },
    key: {
      origin: instance.package.origin,
      packageId: instance.package.id,
      contributionId: NOTICE,
      generation: instance.generation,
    },
    severity: "warning",
    text: text.slice(0, 1024),
  };
}
