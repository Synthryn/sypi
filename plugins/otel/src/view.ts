import { randomUUID } from "node:crypto";
import type { PluginHostMethodMap, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { VIEW } from "./declarations.ts";
import type { Host } from "./host.ts";
import type { Otel } from "./otel.ts";
import { IDLE, interactionsOf, panelChildren, statusLines } from "./panel.ts";

type Action = PluginHostMethodMap["plugin.view.action"]["params"];

/** The panel: status lines, Test connection and Refresh. */
export class View {
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly host: Host,
    private readonly registration: { registrationId: string; revision: string },
    private readonly otel: Otel,
  ) {}

  private publish(occurrenceId: string, scope: PluginHostScope, notice: string) {
    const run = async () => {
      const config = await this.host.settings(occurrenceId, scope);
      const pipeline = this.otel.pipeline(scope.profileId);
      const children = panelChildren(
        statusLines(config, pipeline.exporter, pipeline.metrics),
        notice,
        config.destination !== null,
      );
      const key = JSON.stringify([scope.operationId, scope.runId]);
      const result = await this.host.effect(occurrenceId, {
        kind: "presentation.publish",
        registrationId: this.registration.registrationId,
        expectedRevision: this.revisions.get(key) ?? this.registration.revision,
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
              viewId: VIEW,
              viewRevision: randomUUID(),
            },
            requiredInteractions: interactionsOf(children),
            fallback: { kind: "text", text: notice === "" ? IDLE : notice.slice(0, 1024) },
            root: { kind: "group", nodeId: "otel", label: "OpenTelemetry", children },
          },
        },
      });
      const { value } = result;
      const revision =
        typeof value === "object" && value !== null && "revision" in value
          ? value["revision"]
          : undefined;
      if (typeof revision !== "string") throw new Error("Invalid presentation response");
      this.revisions.set(key, revision);
    };
    // Publications are serial: each one needs the revision the last one returned.
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** `/otel`: draws the panel. */
  async show(occurrenceId: string, scope: PluginHostScope) {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    await this.publish(occurrenceId, scope, "");
    return { status: "shown" };
  }

  /** A press in the panel. */
  async action(params: Action) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    let notice = "";
    if (value.kind === "press" && nodeId === "test")
      notice = await this.otel.test(occurrenceId, scope);
    else if (value.kind !== "press" || nodeId !== "refresh")
      notice = "That action is no longer available.";
    await this.publish(occurrenceId, scope, notice);
    return { status: (notice === "" ? "Shown." : notice).slice(0, 256) };
  }
}
