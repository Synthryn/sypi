import type { PluginHostScope } from "sypi/sdk/host";
import { viewDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import { interactionsOf, type Drawn, type Node } from "./nodes.ts";

export const VIEW = "local-models";
export const STATUS_VIEW = "local-models-status";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}

/** Everything the plugin shows: its panel and its status line segment. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private readonly shown = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly panelView: Registration,
    private readonly statusView: Registration,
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
    view: Registration,
    delivery: ReturnType<typeof viewDelivery>,
  ) {
    const key = JSON.stringify([view.registrationId, scope.operationId, scope.runId]);
    const result = await this.host.effect(
      occurrenceId,
      {
        kind: "presentation.publish",
        registrationId: view.registrationId,
        expectedRevision: this.revisions.get(key) ?? view.revision,
        delivery,
      },
      5000,
    );
    if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    return this.enqueue(() =>
      this.publish(
        occurrenceId,
        scope,
        this.panelView,
        viewDelivery(this.host.instance, scope, VIEW, {
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: fallback.slice(0, 1024) },
          root: { kind: "group", nodeId: "local-models", label: "Local models", children },
        } as never),
      ),
    );
  }

  /** The status line text of the session; empty hides it. Published only when it differs from the last. */
  status(occurrenceId: string, scope: PluginHostScope, text: string) {
    return this.enqueue(async () => {
      if ((this.shown.get(scope.sessionId) ?? "") === text) return;
      await this.publish(
        occurrenceId,
        scope,
        this.statusView,
        viewDelivery(this.host.instance, scope, STATUS_VIEW, {
          requiredInteractions: ["text"],
          fallback: { kind: "text", text: text || "Local models" },
          root: { kind: "text", nodeId: "running", text },
        } as never),
      );
      this.shown.set(scope.sessionId, text);
    });
  }
}
