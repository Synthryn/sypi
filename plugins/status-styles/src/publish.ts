import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "sypi/sdk/host";
import type { SegmentId } from "./config.ts";
import type { Tone } from "./format.ts";
import type { Host } from "./host.ts";
import type { Node } from "./panel.ts";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
export interface Registrations {
  readonly panel: Registration;
  readonly segments: Readonly<Record<SegmentId, Registration>>;
}
export const PANEL_VIEW = "status-style";
const PANEL_ROOT = "status-style";

const kindsOf = (nodes: readonly Node[]): ("text" | "group" | "button")[] => {
  const kinds = new Set<"text" | "group" | "button">();
  const walk = (node: Node) => {
    kinds.add(node.kind);
    if (node.kind === "group") node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...kinds];
};

/** Everything the plugin shows: its panel and one status line segment per id. */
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
    viewId: string,
    shown: { requiredInteractions: string[]; fallback: unknown; root: unknown },
  ) {
    const key = JSON.stringify([registration.registrationId, scope.sessionId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? registration.revision,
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
            viewId,
            viewRevision: randomUUID(),
          },
          ...shown,
        },
      },
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  panel(occurrenceId: string, scope: PluginHostScope, children: Node[], fallback: string) {
    return this.enqueue(() =>
      this.publish(occurrenceId, scope, this.registrations.panel, PANEL_VIEW, {
        requiredInteractions: kindsOf(children),
        fallback: { kind: "text", text: fallback.slice(0, 1024) },
        root: {
          kind: "group",
          nodeId: PANEL_ROOT,
          label: "Status styles",
          children,
        },
      }),
    );
  }

  /**
   * Shows `text` as the segment (empty hides it), toned when not neutral; publishes only when it
   * changed. A `template` is published as the segment's text (with `text` as the fallback), so the
   * host keeps it current between publications.
   */
  status(
    occurrenceId: string,
    scope: PluginHostScope,
    id: SegmentId,
    text: string,
    tone: Tone = "neutral",
    template?: string,
  ) {
    return this.enqueue(async () => {
      const drawn = template ?? text;
      const state = text === "" ? "" : `${tone}|${drawn}`;
      const key = `${scope.sessionId}|${id}`;
      if ((this.shown.get(key) ?? "") === state) return;
      await this.publish(occurrenceId, scope, this.registrations.segments[id], id, {
        fallback: { kind: "text", text: text || id },
        ...(text === "" || tone === "neutral"
          ? {
              requiredInteractions: ["text"],
              root: { kind: "text", nodeId: id, text: drawn },
            }
          : {
              requiredInteractions: ["badges"],
              root: {
                kind: "badges",
                nodeId: id,
                items: [{ label: drawn, tone }],
              },
            }),
      });
      this.shown.set(key, state);
    });
  }
}
