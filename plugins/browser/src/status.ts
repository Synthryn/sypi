import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Request } from "./consumer.ts";
import type { RelayLink } from "./relay-link.ts";
import type { BrowserSession } from "./session.ts";

export const STATUS_VIEW = "browser-relay";
/** The status line text: what is attached, or why not; empty when the relay is off. */
export function statusText(
  enabled: boolean,
  link: RelayLink,
  session: Pick<BrowserSession, "runningAs" | "list">,
): string {
  if (!enabled) return "";
  const why = link.lastDetached ? ` (${link.lastDetached})` : "";
  if (!link.relay.connected) return `Chrome relay: extension not connected${why}`;
  const count = session.runningAs("relay") ? session.list().length : 0;
  return count
    ? `Chrome relay: ${count} tab${count === 1 ? "" : "s"} attached`
    : `Chrome relay: no tab attached${why}`;
}

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}

/** The Chrome relay's segment of the status line: what is attached, and why a tab was detached. */
export class StatusLine {
  private readonly revisions = new Map<string, string>();
  private readonly shown = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly request: Request,
    private readonly instanceId: string,
    private readonly registration: Registration,
    private readonly plugin: { id: string; generation: string },
  ) {}
  /** Shows `text` (empty hides it); publishes only on a change. Publications are serial: each needs the last revision. */
  show(occurrenceId: string, scope: PluginHostScope, text: string): Promise<void> {
    const run = this.queue.then(async () => {
      if ((this.shown.get(scope.sessionId) ?? "") === text) return undefined;
      const key = JSON.stringify([scope.sessionId, scope.operationId, scope.runId]);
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
            pluginId: this.plugin.id,
            pluginGeneration: this.plugin.generation,
            viewId: STATUS_VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: ["text"],
          fallback: { kind: "text", text: text.slice(0, 1024) || "Chrome relay" },
          root: { kind: "text", nodeId: "relay", text },
        },
      };
      const admitted = await this.request("host.effect.admit", {
        instanceId: this.instanceId,
        occurrenceId,
        remainingMs: 5000,
        effect: {
          kind: "presentation.publish",
          registrationId: this.registration.registrationId,
          expectedRevision: this.revisions.get(key) ?? this.registration.revision,
          delivery,
        },
      });
      const result = await this.request("host.effect.execute", {
        instanceId: this.instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        actionRevision: admitted.actionRevision,
        remainingMs: admitted.remainingMs,
      });
      if (result.status !== "completed") throw new Error(`Status line: ${result.status}`);
      const revision = Reflect.get(Object(result.value), "revision");
      if (typeof revision !== "string") throw new Error("Invalid presentation response");
      this.revisions.set(key, revision);
      this.shown.set(scope.sessionId, text);
      return undefined;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
