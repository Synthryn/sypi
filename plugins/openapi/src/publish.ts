import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";
import { interactionsOf, type Drawn, type Node } from "./nodes.ts";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEW = "openapi";
const LABEL = "API";

/** Everything the plugin shows: its panel. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registration: Registration,
    /** The node kinds the client draws (negotiated). */
    readonly drawn: Drawn,
  ) {}

  /** Publications are serial: each one needs the revision the last one returned. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    return this.enqueue(async () => {
      const key = JSON.stringify([scope.sessionId, scope.operationId, scope.runId]);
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
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: fallback.slice(0, 1024) },
          root: { kind: "group", nodeId: "openapi", label: LABEL, children },
        },
      };
      const result = await this.host.effect(occurrenceId, {
        kind: "presentation.publish",
        registrationId: this.registration.registrationId,
        expectedRevision: this.revisions.get(key) ?? this.registration.revision,
        delivery,
      });
      const revision = (result as { revision?: unknown } | null)?.revision;
      if (typeof revision !== "string") throw new Error("Invalid presentation response");
      this.revisions.set(key, revision);
    });
  }
}
