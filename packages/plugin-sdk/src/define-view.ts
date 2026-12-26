import { randomUUID } from "node:crypto";
import type { ContributionDescriptor } from "../../protocol/src/plugin-contribution-contract.ts";
import type {
  PluginHostInstance,
  PluginHostScope,
} from "../../protocol/src/plugin-host-contract.ts";
import type {
  PublicClientInteraction,
  PublicNode,
} from "../../protocol/src/public-session-nodes.ts";
import type { HostRequest } from "./effects.ts";

type View = Extract<ContributionDescriptor, { kind: "view" }>;
interface Registered {
  readonly viewId: string;
  readonly registrationId: string;
  readonly revision: string;
}

/** A view must list exactly the node kinds its tree uses. */
function kinds(node: PublicNode, into = new Set<PublicClientInteraction>()) {
  into.add(node.kind);
  if (node.kind === "group") for (const child of node.children) kinds(child, into);
  return into;
}

/** Publishes the declared views: each publication needs the revision the last one returned. */
export function viewPublisher(request: HostRequest) {
  const views = new Map<string, Registered>();
  const revisions = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();

  const publish = async (
    instance: PluginHostInstance,
    occurrenceId: string,
    scope: PluginHostScope,
    contributionId: string,
    root: PublicNode,
    fallback: string,
  ): Promise<void> => {
    const view = views.get(contributionId);
    if (!view) throw new Error(`No declared view ${contributionId}`);
    const key = JSON.stringify([contributionId, scope.sessionId, scope.operationId, scope.runId]);
    const admitted = await request("host.effect.admit", {
      instanceId: instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect: {
        kind: "presentation.publish",
        registrationId: view.registrationId,
        expectedRevision: revisions.get(key) ?? view.revision,
        delivery: {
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
              viewId: view.viewId,
              viewRevision: randomUUID(),
            },
            requiredInteractions: [...kinds(root)],
            fallback: { kind: "text", text: fallback.slice(0, 1024) },
            root,
          },
        },
      },
    });
    const result = await request("host.effect.execute", {
      instanceId: instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    const value: unknown = result.status === "completed" ? result.value : null;
    const revision =
      typeof value === "object" && value !== null && "revision" in value ? value.revision : null;
    if (typeof revision !== "string")
      throw new Error(`Could not publish ${contributionId}: ${result.status}`);
    revisions.set(key, revision);
  };

  return {
    add(declaration: View, registration: { registrationId: string; revision: string }) {
      views.set(declaration.contributionId, { viewId: declaration.viewId, ...registration });
    },
    publish(...args: Parameters<typeof publish>): Promise<void> {
      const run = queue.then(() => publish(...args));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
