import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";
import { interactionsOf, type Node } from "./panel.ts";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEW = "screenshot";

/** Publishes the panel; each publication needs the revision the last one returned, so they run in turn. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registration: Registration,
    /** Whether the client draws picture nodes (negotiated). */
    readonly imageDrawn: boolean,
  ) {}

  panel(
    occurrenceId: string,
    scope: PluginHostScope,
    shown: { title: string; children: Node[]; fallback: string },
  ) {
    const run = this.queue.then(() => this.publish(occurrenceId, scope, shown));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    { title, children, fallback }: { title: string; children: Node[]; fallback: string },
  ) {
    const key = JSON.stringify([scope.sessionId, scope.operationId, scope.runId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.registration.revision,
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
            pluginId: this.host.instance.package.id,
            pluginGeneration: this.host.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: fallback.slice(0, 1024) },
          root: { kind: "group", nodeId: "screenshot", label: title, children },
        },
      },
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
}
