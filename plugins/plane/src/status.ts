import type { PluginHostScope } from "sypi/sdk/host";
import { viewDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import { record } from "./models.ts";

export const STATUS_VIEW = "plane-status";

/**
 * The status line text of the linked item, published as a view on the host's status surface
 * (`running-work`): empty text hides it. Each session has its own latest text, so the status line
 * of a session shows that session's link and no other's.
 */
export class Status {
  private readonly shown = new Map<string, string>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  /** Shows `text` for the session; publishes only when it differs from what the session last showed. */
  show(occurrenceId: string, scope: PluginHostScope, text: string): Promise<void> {
    const run = this.queue.then(() => this.publish(occurrenceId, scope, text));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publish(occurrenceId: string, scope: PluginHostScope, text: string) {
    if ((this.shown.get(scope.sessionId) ?? "") === text) return;
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery = viewDelivery(this.host.instance, scope, STATUS_VIEW, {
      requiredInteractions: ["text"],
      fallback: { kind: "text", text: text || "Plane" },
      root: { kind: "text", nodeId: "linked", text },
    });
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    if (result.status !== "completed") throw new Error(`status: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
    this.shown.set(scope.sessionId, text);
  }
}
