import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "sypi/sdk/host";
import type { Host } from "./host.ts";
import { interactionsOf, type Drawn, type Node } from "./nodes.ts";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEWS = { panel: "licenses" } as const;
const LABEL = "Licenses";

/** Everything the plugin shows: its panel. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registrations: { readonly panel: Registration },
    /** The node kinds the client draws (negotiated). */
    readonly drawn: Drawn,
  ) {}

  /** Publications are serial: each one needs the revision the last one returned. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    viewId: string,
    shown: object,
  ) {
    const key = JSON.stringify([
      registration.registrationId,
      scope.sessionId,
      scope.operationId,
      scope.runId,
    ]);
    const delivery = {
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
          viewId,
          viewRevision: randomUUID(),
        },
        ...shown,
      },
    };
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? registration.revision,
      delivery,
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    return this.enqueue(() =>
      this.publish(occurrenceId, scope, this.registrations.panel, VIEWS.panel, {
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: fallback.slice(0, 1024) },
        root: { kind: "group", nodeId: "licenses", label: LABEL, children },
      }),
    );
  }
}
