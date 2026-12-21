import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { interactionsOf, type Node } from "./rewrite-panel.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What one of the package's session panels publishes through: its registration and the revision each run last made. */
export interface PanelTarget {
  readonly instance: PluginHostInstance;
  readonly request: Request;
  readonly view: { readonly registrationId: string; readonly revision: string };
  readonly revisions: Map<string, string>;
}

/** Publishes `children` as the panel `viewId`. Callers serialize: each publication needs the revision the last one made. */
export async function publishPanel(
  { instance, request, view, revisions }: PanelTarget,
  occurrenceId: string,
  scope: PluginHostScope,
  viewId: string,
  root: Extract<Node, { kind: "group" }>,
  children: Node[],
  fallback: string,
): Promise<void> {
  const key = JSON.stringify([scope.operationId, scope.runId]);
  const delivery: ContributionDelivery = {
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
      requiredInteractions: interactionsOf(children),
      fallback: { kind: "text", text: fallback.slice(0, 1024) },
      root: { ...root, children },
    },
  };
  const admitted = await request("host.effect.admit", {
    instanceId: instance.instanceId,
    occurrenceId,
    remainingMs: 5000,
    effect: {
      kind: "presentation.publish",
      registrationId: view.registrationId,
      expectedRevision: revisions.get(key) ?? view.revision,
      delivery,
    },
  });
  const result = await request("host.effect.execute", {
    instanceId: instance.instanceId,
    occurrenceId,
    actionId: admitted.actionId,
    actionRevision: admitted.actionRevision,
    remainingMs: admitted.remainingMs,
  });
  if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
  const revision = (result.value as { revision?: unknown } | null)?.revision;
  if (typeof revision !== "string") throw new Error("Invalid presentation response");
  revisions.set(key, revision);
}
