import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";
import { interactionsOf, type Node, type Tone } from "./panel.ts";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEWS = { panel: "cloud", status: "cloud-status" } as const;

/** Everything the plugin shows: its panel and its status line segment. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private readonly shown = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registrations: { readonly panel: Registration; readonly status: Registration },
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
    shown: { requiredInteractions: Node["kind"][]; fallback: string; root: Node },
  ) {
    const key = JSON.stringify([
      registration.registrationId,
      scope.sessionId,
      scope.operationId,
      scope.runId,
    ]);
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
          viewId,
          viewRevision: randomUUID(),
        },
        requiredInteractions: shown.requiredInteractions,
        fallback: { kind: "text", text: shown.fallback.slice(0, 1024) },
        root: shown.root,
      },
    };
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? registration.revision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    return this.enqueue(() =>
      this.publish(occurrenceId, scope, this.registrations.panel, VIEWS.panel, {
        requiredInteractions: interactionsOf(children),
        fallback,
        root: { kind: "group", nodeId: "cloud", label: "Cloud", children },
      }),
    );
  }

  /** Shows `text` in the status line (empty hides it), in the host's colour for `tone`; publishes only on a change. */
  status(occurrenceId: string, scope: PluginHostScope, text: string, tone: Tone) {
    return this.enqueue(async () => {
      const shown = text === "" ? "" : `${tone}|${text}`;
      if ((this.shown.get(scope.sessionId) ?? "") === shown) return;
      await this.publish(occurrenceId, scope, this.registrations.status, VIEWS.status, {
        fallback: text || "Cloud",
        ...(text === "" || tone === "neutral"
          ? { requiredInteractions: ["text"], root: { kind: "text", nodeId: "cloud", text } }
          : {
              requiredInteractions: ["badges"],
              root: { kind: "badges", nodeId: "cloud", items: [{ label: text, tone }] },
            }),
      });
      this.shown.set(scope.sessionId, shown);
    });
  }
}
