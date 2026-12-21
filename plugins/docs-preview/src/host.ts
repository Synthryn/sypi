import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { PublicView } from "@synthryn/sypi/sdk/protocol";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
/** The host calls a package makes: managed effects, and published views, one at a time. */
export class Host {
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly instance: PluginHostInstance,
    readonly request: Request,
  ) {}

  async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  /** Publications are serial: each needs the revision the last one returned. */
  publish(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    viewId: string,
    shown: Pick<PublicView, "requiredInteractions" | "root"> & { fallback: string },
  ) {
    const previous = this.queue;
    const run = (async () => {
      await previous;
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
            pluginId: this.instance.package.id,
            pluginGeneration: this.instance.generation,
            viewId,
            viewRevision: randomUUID(),
          },
          requiredInteractions: shown.requiredInteractions,
          fallback: { kind: "text", text: shown.fallback.slice(0, 1024) },
          root: shown.root,
        },
      };
      const result = await this.effect(occurrenceId, {
        kind: "presentation.publish",
        registrationId: registration.registrationId,
        expectedRevision: this.revisions.get(key) ?? registration.revision,
        delivery,
      });
      const revision = (result as { revision?: unknown } | null)?.revision;
      if (typeof revision !== "string") throw new Error("Invalid presentation response");
      this.revisions.set(key, revision);
    })();
    this.queue = run.catch(() => undefined);
    return run;
  }
}
