import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { IDLE, root, VIEW } from "./declarations.ts";
import { interactionsOf, panelChildren, type View } from "./panel.ts";
import type { Effect } from "./registry.ts";
import type { Scan } from "./scan.ts";

/** What each session's panel shows, and how it is drawn through the host. */
export class Panels {
  /** Sessions whose person opened /deps, with what they chose: the panel follows the tool calls. */
  readonly views = new Map<string, View>();
  private readonly revisions = new Map<string, string>();

  constructor(
    private readonly instance: PluginHostInstance,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly effect: (
      occurrenceId: string,
      spec: Parameters<Effect>[0],
    ) => Promise<unknown>,
  ) {}

  viewOf(session: string): View {
    const known = this.views.get(session);
    if (known) return known;
    const fresh: View = {
      ecosystem: "",
      jump: "",
      security: false,
      filter: "",
      offset: 0,
      mode: "outdated",
      floor: "low",
      report: undefined,
      error: "",
    };
    this.views.set(session, fresh);
    return fresh;
  }

  async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    scan: Scan | undefined,
    notice: string,
  ) {
    const children = panelChildren({
      scan,
      view: this.viewOf(scope.sessionId),
      config,
      workspace: this.workspace,
      notice,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const text = (notice === "" ? IDLE : notice).slice(0, 1024);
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
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text },
        root: { ...root, children },
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
}
