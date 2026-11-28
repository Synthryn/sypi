import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "sypi/sdk/host";
import type { Host } from "./host.ts";
import type { Node } from "./panel.ts";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export interface Registrations {
  readonly panel: Registration;
  readonly status: Registration;
}
export const VIEWS = { panel: "output-styles", status: "output-styles-status" } as const;

const PANEL_ROOT = "output-styles";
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
    delivery: unknown,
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
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  private view(
    scope: PluginHostScope,
    viewId: string,
    shown: {
      requiredInteractions: string[];
      fallback: { kind: "text"; text: string };
      root: unknown;
    },
  ) {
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
          root: { kind: "group", nodeId: PANEL_ROOT, label: "Response style", children },
        }),
      ),
    );
  }

  /** Shows `text` in the status line (empty hides it); publishes only when the session's text changed. */
  status(occurrenceId: string, scope: PluginHostScope, text: string) {
    return this.enqueue(async () => {
      if ((this.shown.get(scope.sessionId) ?? "") === text) return;
      await this.publish(
        occurrenceId,
        scope,
        this.registrations.status,
        this.view(scope, VIEWS.status, {
          requiredInteractions: ["text"],
          fallback: { kind: "text", text: text || "Style" },
          root: { kind: "text", nodeId: "style", text },
        }),
      );
      this.shown.set(scope.sessionId, text);
    });
  }
}
