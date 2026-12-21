import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { Host } from "./host.ts";
import type { Node } from "./panel.ts";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEW = "autoresearch";
export const VIEW_CONTRIBUTION = "autoresearch-view";

/** Publishes the dashboard panel; each publication needs the revision the last one returned. */
export class Publisher {
  private revision: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registration: Registration,
  ) {}

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    const run = this.queue.then(async () => {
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
            pluginId: this.host.instance.package.id,
            pluginGeneration: this.host.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: ["group", "text"],
          fallback: { kind: "text", text: fallback.slice(0, 1024) },
          root: { kind: "group", nodeId: "autoresearch", label: "Autoresearch", children },
        },
      };
      const result = await this.host.effect(
        occurrenceId,
        {
          kind: "presentation.publish",
          registrationId: this.registration.registrationId,
          expectedRevision: this.revision ?? this.registration.revision,
          delivery,
        },
        10_000,
      );
      if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
      const revision = (result.value as { revision?: unknown } | null)?.revision;
      if (typeof revision !== "string") throw new Error("Invalid presentation response");
      this.revision = revision;
      return revision;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
