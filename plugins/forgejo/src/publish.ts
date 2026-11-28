import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "sypi/sdk/host";
import type { Host } from "./host.ts";
import { record } from "./models.ts";
import { bounded, interactionsOf, text, type Drawn, type Node, type Tone } from "./nodes.ts";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEWS = { panel: "forgejo", status: "forgejo-status" } as const;
export const LABEL = "Forgejo";
export const IDLE = "Use /forge to see this repository's pull requests, issues and Actions runs.";
/** What one published view may weigh: the host takes frames of 64 KiB. */
const FRAME_BUDGET = 56000;

/** Everything the plugin shows: its panel and its status line segment. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private readonly shown = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registrations: { readonly panel: Registration; readonly status: Registration },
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
    if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    const kept = bounded(children, FRAME_BUDGET);
    return this.enqueue(() =>
      this.publish(occurrenceId, scope, this.registrations.panel, VIEWS.panel, {
        requiredInteractions: interactionsOf(kept),
        fallback: { kind: "text", text: fallback.slice(0, 1024) },
        root: { kind: "group", nodeId: "forgejo", label: LABEL, children: kept },
      }),
    );
  }

  /** The text last shown in the session's status line ("" when hidden). */
  statusOf(sessionId: string): string {
    return this.shown.get(sessionId)?.split("|").slice(1).join("|") ?? "";
  }

  /** Shows `label` in the status line (empty hides it), toned when the client draws badges; only when it changed. */
  status(occurrenceId: string, scope: PluginHostScope, label: string, tone: Tone = "neutral") {
    return this.enqueue(async () => {
      const shown = label === "" ? "" : `${tone}|${label}`;
      if ((this.shown.get(scope.sessionId) ?? "") === shown) return;
      const toned = label !== "" && tone !== "neutral" && this.drawn.badges;
      await this.publish(occurrenceId, scope, this.registrations.status, VIEWS.status, {
        fallback: { kind: "text", text: label || LABEL },
        ...(toned
          ? {
              requiredInteractions: ["badges"],
              root: { kind: "badges", nodeId: "status", items: [{ label, tone }] },
            }
          : { requiredInteractions: ["text"], root: text("status", label) }),
      });
      this.shown.set(scope.sessionId, shown);
    });
  }
}
