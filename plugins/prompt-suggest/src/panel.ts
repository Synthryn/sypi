import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { IDLE, root, VIEW } from "./declarations.ts";
import { button, interactionsOf, text, type Node } from "./nodes.ts";

/** The panel: the guess with a button that puts it in the message box, or the idle line. */
export function children(suggestion: string): Node[] {
  return suggestion === ""
    ? [text("status", IDLE)]
    : [
        text("status", suggestion),
        text("payload:suggestion", suggestion),
        button("client:insert:payload:suggestion", "Use it", "arrow-right"),
      ];
}

export function panelDelivery(
  instance: PluginHostInstance,
  scope: PluginHostScope,
  suggestion: string,
): ContributionDelivery {
  const nodes = children(suggestion);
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
      requiredInteractions: interactionsOf(nodes),
      fallback: { kind: "text", text: (suggestion || IDLE).slice(0, 1024) },
      root: { ...root, children: nodes },
    },
  };
}
