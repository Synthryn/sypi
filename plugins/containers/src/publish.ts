import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";
import { interactionsOf, type Drawn, type Node, type Tone } from "./nodes.ts";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PublicView } from "@synthryn/sypi/sdk/protocol";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export const VIEWS = { panel: "containers", status: "containers-status" } as const;
const LABEL = "Containers";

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
    shown: Pick<PublicView, "requiredInteractions" | "fallback" | "root">,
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
        ...shown,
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
        fallback: { kind: "text", text: fallback.slice(0, 1024) },
        root: { kind: "group", nodeId: "containers", label: LABEL, children },
      }),
    );
  }

  /** Shows `text` in the status line (empty hides it), toned when the client draws badges; only when it changed. */
  status(occurrenceId: string, scope: PluginHostScope, text: string, tone: Tone = "neutral") {
    return this.enqueue(async () => {
      const shown = text === "" ? "" : `${tone}|${text}`;
      if ((this.shown.get(scope.sessionId) ?? "") === shown) return;
      const toned = text !== "" && tone !== "neutral" && this.drawn.badges;
      await this.publish(occurrenceId, scope, this.registrations.status, VIEWS.status, {
        fallback: { kind: "text", text: text || LABEL },
        ...(toned
          ? {
              requiredInteractions: ["badges"],
              root: { kind: "badges", nodeId: "status", items: [{ label: text, tone }] },
            }
          : { requiredInteractions: ["text"], root: { kind: "text", nodeId: "status", text } }),
      });
      this.shown.set(scope.sessionId, shown);
    });
  }
}
