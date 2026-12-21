import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";
import type { Node } from "./panel.ts";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PublicView } from "@synthryn/sypi/sdk/protocol";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export interface Registrations {
  readonly panel: Registration;
  readonly status: Registration;
  readonly notice: Registration;
}
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export const VIEWS = { panel: "cost-guard", status: "cost-guard-status" } as const;
export const NOTICE = "cost-guard-notice";

const PANEL_ROOT = "cost-guard";
const interactionsOf = (nodes: readonly Node[]): ("text" | "group" | "button")[] => {
  const kinds = new Set<"text" | "group" | "button">();
  const walk = (node: Node) => {
    kinds.add(node.kind);
    if (node.kind === "group") node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...kinds];
};

/** Everything the plugin shows: its panel, its status line segment and its notifications. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private readonly shown = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registrations: Registrations,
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
    delivery: ContributionDelivery,
  ) {
    const key = JSON.stringify([
      registration.registrationId,
      scope.sessionId,
      scope.operationId,
      scope.runId,
    ]);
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

  private view(
    scope: PluginHostScope,
    viewId: string,
    shown: Pick<PublicView, "requiredInteractions" | "fallback" | "root">,
  ): ContributionDelivery {
    return {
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
  }

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    return this.enqueue(() =>
      this.publish(
        occurrenceId,
        scope,
        this.registrations.panel,
        this.view(scope, VIEWS.panel, {
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: fallback.slice(0, 1024) },
          root: { kind: "group", nodeId: PANEL_ROOT, label: "Budget", children },
        }),
      ),
    );
  }

  /**
   * Shows `text` in the status line (empty hides it), drawn in the host's colour for `tone` when it
   * is not neutral; publishes only when the session's text or tone changed.
   */
  status(occurrenceId: string, scope: PluginHostScope, text: string, tone: Tone = "neutral") {
    return this.enqueue(async () => {
      const shown = text === "" ? "" : `${tone}|${text}`;
      if ((this.shown.get(scope.sessionId) ?? "") === shown) return;
      await this.publish(
        occurrenceId,
        scope,
        this.registrations.status,
        this.view(scope, VIEWS.status, {
          fallback: { kind: "text", text: text || "Budget" },
          ...(text === "" || tone === "neutral"
            ? {
                requiredInteractions: ["text"],
                root: { kind: "text", nodeId: "budget", text },
              }
            : {
                requiredInteractions: ["badges"],
                root: { kind: "badges", nodeId: "budget", items: [{ label: text, tone }] },
              }),
        }),
      );
      this.shown.set(scope.sessionId, shown);
    });
  }

  notice(
    occurrenceId: string,
    scope: PluginHostScope,
    severity: "warning" | "error",
    text: string,
  ) {
    const { instance } = this.host;
    return this.enqueue(() =>
      this.publish(occurrenceId, scope, this.registrations.notice, {
        kind: "notification",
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
          configRevision: scope.configRevision,
          generation: instance.generation,
          runId: scope.runId,
        },
        key: {
          origin: instance.package.origin,
          packageId: instance.package.id,
          contributionId: NOTICE,
          generation: instance.generation,
        },
        severity,
        text: text.slice(0, 1024),
      }),
    );
  }
}
