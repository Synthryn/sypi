import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";

export interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}

/** Publications are serial: each one needs the revision the last one returned. */
export class Publisher {
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly host: Host) {}

  publish(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    delivery: ContributionDelivery,
  ) {
    const run = this.queue.then(() => this.send(occurrenceId, scope, registration, delivery));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async send(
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
    const { value } = result;
    if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
    const revision =
      value !== null && typeof value === "object" && "revision" in value
        ? value["revision"]
        : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
}
