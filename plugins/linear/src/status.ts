import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Tone } from "./config.ts";
import { viewDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import { record } from "./models.ts";

export const STATUS_VIEW = "linear-status";

/**
 * The status line text of the linked issue, published as a view on the host's status surface
 * (`running-work`): empty text hides it. A tone other than neutral draws it as a coloured chip.
 * Each session has its own latest text, so a session's status line shows that session's link only.
 */
export class Status {
  private readonly shown = new Map<string, string>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  /** Shows `text` for the session; publishes only when its text or tone differs from the last one. */
  show(occurrenceId: string, scope: PluginHostScope, text: string, tone: Tone = "neutral") {
    const run = this.queue.then(() => this.publish(occurrenceId, scope, text, tone));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publish(occurrenceId: string, scope: PluginHostScope, text: string, tone: Tone) {
    const key = text === "" ? "" : `${tone}|${text}`;
    if ((this.shown.get(scope.sessionId) ?? "") === key) return;
    const plain = text === "" || tone === "neutral";
    const delivery = viewDelivery(this.host.instance, scope, STATUS_VIEW, {
      fallback: { kind: "text", text: text || "Linear" },
      ...(plain
        ? { requiredInteractions: ["text"], root: { kind: "text", nodeId: "linked", text } }
        : {
            requiredInteractions: ["badges"],
            root: { kind: "badges", nodeId: "linked", items: [{ label: text, tone }] },
          }),
    });
    const revisionKey = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(revisionKey) ?? this.view.revision,
      delivery,
    });
    if (result.status !== "completed") throw new Error(`status: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(revisionKey, revision);
    this.shown.set(scope.sessionId, key);
  }
}
