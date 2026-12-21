import { randomUUID } from "node:crypto";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { record, type CheckState, type PullDetail } from "./models.ts";
import type { Request } from "./network.ts";

export const STATUS_VIEW = "pr";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export interface PrStatus {
  readonly text: string;
  readonly tone: Tone;
}

const CHECKS: Record<CheckState, PrStatus> = {
  success: { text: "checks passing", tone: "success" },
  pending: { text: "checks pending", tone: "warning" },
  warning: { text: "checks warning", tone: "warning" },
  failure: { text: "checks failing", tone: "danger" },
};

/** The one-line state of a pull request: its number, then merged, closed, draft or how its checks stand. */
export function prStatus(
  pull: Pick<PullDetail, "number" | "state">,
  checks: CheckState | null,
): PrStatus {
  const lead = `PR #${pull.number}`;
  if (pull.state === "merged") return { text: `${lead} merged`, tone: "info" };
  if (pull.state === "closed" || pull.state === "draft")
    return { text: `${lead} ${pull.state}`, tone: "neutral" };
  const found = checks === null ? undefined : CHECKS[checks];
  return found === undefined
    ? { text: `${lead} open`, tone: "neutral" }
    : { text: `${lead} ${found.text}`, tone: found.tone };
}

/**
 * Publishes the pull request state as a view on the host's status surface (`running-work`); empty
 * text hides it. Each session keeps its own latest text, and only a change is published.
 */
export class Status {
  private readonly shown = new Map<string, string>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly request: Request,
    private readonly instance: PluginHostInstance,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  show(occurrenceId: string, scope: PluginHostScope, next: PrStatus | undefined): Promise<void> {
    const run = this.queue.then(() => this.publish(occurrenceId, scope, next));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    next: PrStatus | undefined,
  ): Promise<void> {
    const text = next?.text ?? "";
    const tone = next?.tone ?? "neutral";
    const key = text === "" ? "" : `${tone}|${text}`;
    if ((this.shown.get(scope.sessionId) ?? "") === key) return;
    const plain = text === "" || tone === "neutral";
    const revisionKey = JSON.stringify([scope.operationId, scope.runId]);
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect: {
        kind: "presentation.publish",
        registrationId: this.view.registrationId,
        expectedRevision: this.revisions.get(revisionKey) ?? this.view.revision,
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
              pluginId: this.instance.package.id,
              pluginGeneration: this.instance.generation,
              viewId: STATUS_VIEW,
              viewRevision: randomUUID(),
            },
            fallback: { kind: "text", text: text || "Pull request" },
            ...(plain
              ? { requiredInteractions: ["text"], root: { kind: "text", nodeId: "state", text } }
              : {
                  requiredInteractions: ["badges"],
                  root: { kind: "badges", nodeId: "state", items: [{ label: text, tone }] },
                }),
          },
        },
      },
    } as never);
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed") throw new Error(`status: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(revisionKey, revision);
    this.shown.set(scope.sessionId, key);
  }
}
