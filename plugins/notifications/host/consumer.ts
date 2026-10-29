import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostObserveParams,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDescriptor, ContributionDelivery } from "sypi/sdk/contributions";
import { validateNotificationPayload, type NotificationSource } from "../src/protocol.ts";
import { projectNotificationPolicy } from "./policy.ts";
import { NotificationDeliveryModel } from "./delivery-model.ts";
import {
  externalNotification,
  notificationPolicy,
  notificationPreferences,
  type NotificationPreferences,
} from "./external.ts";

export const commandHandler = {
  id: "notifications",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const observerHandler = {
  id: "notifications-observer",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
export const actionHandler = {
  id: "notifications-preferences",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const handlers = [commandHandler, observerHandler, actionHandler];
const root = {
  kind: "group" as const,
  nodeId: "notifications",
  label: "Notifications",
  children: [
    { kind: "text" as const, nodeId: "status", text: "Notifications ready" },
    {
      kind: "input" as const,
      nodeId: "preferences",
      label: "Preferences (JSON policy)",
      value: "",
      maxBytes: 4096,
    },
    { kind: "button" as const, nodeId: "save", label: "Save preferences" },
  ],
};
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "notifications",
    name: "notifications",
    description: "Notification status and preferences",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "notifications-view",
    viewId: "notifications",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "input", "button"],
    fallback: { kind: "text", text: "Use /notifications to inspect or save a JSON policy." },
    root,
    actionHandler,
  },
  {
    kind: "notification",
    contributionId: "session-status",
    severity: "info",
    fallback: { kind: "text", text: "Session notification status" },
  },
  ...(
    [
      "run.settled",
      "approval.waiting",
      "approval.resolved",
      "run.blocked",
      "compaction.waiting",
      "child.finished",
      "child.failed",
      "session.opened",
      "session.closed",
      "session.attached",
      "session.detached",
    ] as const
  ).map((phase) => ({
    kind: "observer" as const,
    contributionId: phase,
    phase,
    handler: observerHandler,
  })),
];
export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;
export class NotificationConsumer {
  private policy: NotificationPreferences;
  private revision: string | null = null;
  private status = "Ready";
  private readonly models = new Map<string, NotificationDeliveryModel>();
  // Track whether each pending approval already produced a terminal/native alert.
  private readonly pendingApprovals = new Map<string, boolean>();
  private draft: string | null = null;
  private readonly externalDeliveries = new Set<string>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly sessionStatus: { registrationId: string; revision: string },
    private readonly now = Date.now,
  ) {
    this.policy = {
      revision: "default",
      profileId: instance.profileId,
      triggers: [
        "run.completed",
        "run.failed",
        "run.blocked",
        "approval.waiting",
        "compaction.waiting",
        "child.finished",
        "child.failed",
      ],
      channels: ["terminal", "native"],
      priority: "normal",
      quietHours: null,
      externalDestinationId: null,
    };
  }
  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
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
  private async load(occurrenceId: string) {
    const value = await this.effect(occurrenceId, { kind: "state.read", key: "preferences" });
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !("revision" in value)
    )
      throw new Error("Invalid state response");
    this.revision = value.revision as string | null;
    if (this.revision !== null) this.policy = this.validate(value.value);
  }
  private validate(value: unknown): NotificationPreferences {
    return notificationPreferences(value, this.instance.profileId);
  }
  private readonly viewRevisions = new Map<string, string>();
  private async publish(occurrenceId: string, scope: PluginHostScope) {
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
          generation: this.instance.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: "notifications",
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["group", "text", "input", "button"],
        fallback: { kind: "text", text: this.status },
        root: {
          ...root,
          children: [
            {
              kind: "text",
              nodeId: "status",
              text: `${this.status}; pending approvals: ${this.pendingApprovals.size}`,
            },
            {
              kind: "text",
              nodeId: "external-warning",
              text: "Configure private destinations in Plugins → Network destinations. Preferences contain only host destination id/revision and adapter; credentials stay in the host. Each destination requires separate delivery consent.",
            },
            {
              kind: "input",
              nodeId: "preferences",
              label: "Preferences (JSON policy)",
              value: this.draft ?? JSON.stringify(this.policy),
              maxBytes: 4096,
            },
            { kind: "button", nodeId: "save", label: "Save preferences" },
          ],
        },
      },
    };
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.viewRevisions.get(key) ?? this.view.revision,
      delivery,
    });
    if (
      !result ||
      typeof result !== "object" ||
      Array.isArray(result) ||
      !("revision" in result) ||
      typeof result["revision"] !== "string"
    )
      throw new Error("Invalid presentation revision");
    this.viewRevisions.set(key, result["revision"]);
  }
  private async publishSession(params: PluginHostObserveParams) {
    if (params.event.context.kind !== "session") return;
    const { runtimeId, historyId, sessionId } = params.event.context;
    const key = JSON.stringify([runtimeId, historyId, sessionId]);
    const value = await this.effect(params.occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.sessionStatus.registrationId,
      expectedRevision: this.viewRevisions.get(key) ?? this.sessionStatus.revision,
      delivery: {
        kind: "notification",
        target: { identity: { runtimeId, historyId, sessionId }, operationId: null },
        execution: {
          profileId: params.origin.profileId,
          configRevision: params.origin.configRevision,
          generation: this.instance.generation,
          runId: null,
        },
        key: {
          origin: this.instance.package.origin,
          packageId: this.instance.package.id,
          contributionId: "session-status",
          generation: this.instance.generation,
        },
        severity: "info",
        text: this.status,
      },
    });
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !("revision" in value) ||
      typeof value["revision"] !== "string"
    )
      throw new Error("Invalid presentation revision");
    this.viewRevisions.set(key, value["revision"]);
  }
  async command(occurrenceId: string, scope: PluginHostScope, preferences?: unknown) {
    try {
      await this.load(occurrenceId);
      if (preferences !== undefined) {
        const policy = this.validate(preferences);
        const value = await this.effect(occurrenceId, {
          kind: "state.compare-exchange",
          key: "preferences",
          expectedRevision: this.revision,
          value: policy,
        });
        if (
          value === null ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          !("revision" in value) ||
          typeof value.revision !== "string"
        )
          throw new Error("Invalid state publication response");
        this.revision = value.revision;
        this.policy = policy;
        this.draft = null;
        this.status = "Preferences saved";
      }
    } catch (error) {
      this.status = String(error);
    }
    await this.publish(occurrenceId, scope);
    return {
      status: this.status,
      policy: this.policy,
      pendingApprovals: this.pendingApprovals.size,
    };
  }
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    if (params.nodeId === "preferences" && params.value.kind === "input")
      this.draft = params.value.text;
    else if (params.nodeId === "save" && params.value.kind === "press") {
      try {
        const policy = this.validate(JSON.parse(this.draft ?? JSON.stringify(this.policy)));
        const value = await this.effect(params.occurrenceId, {
          kind: "state.compare-exchange",
          key: "preferences",
          expectedRevision: this.revision,
          value: policy,
        });
        if (
          value === null ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          !("revision" in value) ||
          typeof value.revision !== "string"
        )
          throw new Error("Invalid state publication response");
        this.revision = value.revision;
        this.policy = policy;
        this.draft = null;
        this.status = "Preferences saved";
      } catch (error) {
        this.status = String(error);
      }
    } else throw new Error("Unsupported preference action");
    await this.publish(params.occurrenceId, params.scope);
    return { status: this.status };
  }
  async observe(params: PluginHostObserveParams) {
    const { event, origin } = params;
    if (
      origin.profileId !== this.instance.profileId ||
      (event.context.kind !== "operation" && event.context.kind !== "session")
    )
      return;
    const scope = event.context.kind === "operation" ? event.context.scope : undefined;
    const identity = event.context.kind === "operation" ? event.context.scope : event.context;
    if (
      event.phase === "approval.waiting" &&
      event.relatedId &&
      this.pendingApprovals.has(event.relatedId)
    )
      return;
    if (event.phase === "approval.resolved") {
      if (event.relatedId) {
        this.pendingApprovals.delete(event.relatedId);
        for (const model of this.models.values())
          model.resolveApproval(origin.profileId, event.relatedId);
      }
      this.status = "Approval resolved";
      if (scope) await this.publish(params.occurrenceId, scope);
      return;
    }
    let nativeFailure: string | undefined;
    try {
      await this.load(params.occurrenceId);
      const kind =
        event.phase === "run.settled"
          ? event.outcome === "completed"
            ? "run.completed"
            : event.outcome === "failed"
              ? "run.failed"
              : null
          : event.phase === "approval.waiting" ||
              event.phase === "run.blocked" ||
              event.phase === "compaction.waiting" ||
              event.phase === "child.finished" ||
              event.phase === "child.failed" ||
              event.phase === "session.opened" ||
              event.phase === "session.closed" ||
              event.phase === "session.attached" ||
              event.phase === "session.detached"
            ? event.phase
            : null;
      if (kind === null) return;
      if (scope && origin.submissionId === null) return;
      const source: NotificationSource = validateNotificationPayload("source", {
        eventId: event.eventId,
        revision: event.revision,
        identity: {
          runtimeId: identity.runtimeId,
          historyId: identity.historyId,
          sessionId: identity.sessionId,
        },
        origin: scope
          ? {
              kind: "run",
              execution: {
                profileId: origin.profileId,
                runId: scope.runId,
                generation: scope.generation,
                configRevision: origin.configRevision,
              },
              submissionId: origin.submissionId,
            }
          : { kind: "session", profileId: origin.profileId, configRevision: origin.configRevision },
        kind,
        relatedId: kind.startsWith("session.")
          ? null
          : kind === "run.completed" || kind === "run.failed"
            ? origin.submissionId
            : event.relatedId,
        state: event.outcome,
      });
      const projection = projectNotificationPolicy(
        source,
        notificationPolicy(this.policy),
        this.now(),
        false,
      );
      const localDuplicate =
        kind === "run.blocked" && this.pendingApprovals.get(source.relatedId ?? "") === true;
      if (kind === "approval.waiting" && source.relatedId)
        this.pendingApprovals.set(
          source.relatedId,
          projection.channels.includes("terminal") || projection.channels.includes("native"),
        );
      if (localDuplicate && !projection.channels.includes("external")) return;
      if (!localDuplicate)
        this.status =
          projection.reason === "none" ? projection.title : `Suppressed: ${projection.reason}`;
      if (!localDuplicate && projection.channels.includes("native")) {
        const modelKey = JSON.stringify([params.subscriptionId, source.identity]);
        let model = this.models.get(modelKey);
        if (!model) {
          model = new NotificationDeliveryModel([
            {
              subscriptionId: params.subscriptionId,
              identity: source.identity,
              profileId: origin.profileId,
              packageInstanceId: this.instance.instanceId,
              packageGeneration: this.instance.generation,
            },
          ]);
          this.models.set(modelKey, model);
        }
        const deliveryId = `${params.subscriptionId}:${params.sequence}`;
        const intent = {
          deliveryId,
          source,
          packageInstanceId: this.instance.instanceId,
          packageGeneration: this.instance.generation,
          policyRevision: this.policy.revision,
          channel: "native" as const,
          destinationRevision: null,
          priority: kind === "approval.waiting" ? ("high" as const) : this.policy.priority,
          title: projection.title,
          body: projection.body,
        };
        const admission = model.admit(
          params.subscriptionId,
          Number(params.sequence),
          intent,
          performance.now(),
        );
        if (admission.outcome === "accepted" && model.begin(deliveryId, performance.now(), true)) {
          try {
            await this.effect(params.occurrenceId, {
              kind: "desktop.submit",
              title: intent.title,
              body: intent.body,
            });
            model.complete(
              this.instance.generation,
              {
                instanceId: this.instance.instanceId,
                deliveryId,
                status: "submitted",
                reason: "none",
              },
              performance.now(),
            );
            this.status = `${intent.priority}: ${intent.title} (submitted, not proof of visibility)`;
          } catch (error) {
            model.complete(
              this.instance.generation,
              {
                instanceId: this.instance.instanceId,
                deliveryId,
                status: "unknown",
                reason: "transport",
              },
              performance.now(),
            );
            nativeFailure = String(error);
          }
        } else this.status = `Delivery ${admission.outcome}`;
      }
      if (projection.channels.includes("external")) {
        const destination = this.policy.destinations?.find(
          (d) => d.id === this.policy.externalDestinationId,
        );
        if (!destination) throw new Error("External destination unavailable");
        const key = JSON.stringify([
          source.identity,
          source.origin,
          source.kind === "approval.waiting" ||
          (source.kind === "run.blocked" &&
            source.relatedId !== null &&
            this.pendingApprovals.has(source.relatedId))
            ? "approval"
            : source.kind,
          source.kind.startsWith("session.") ||
          (source.kind === "run.blocked" && !this.pendingApprovals.has(source.relatedId ?? ""))
            ? source.eventId
            : source.relatedId,
          destination.id,
          destination.revision,
        ]);
        if (this.externalDeliveries.has(key)) this.status = "Delivery duplicate";
        else {
          // Mark before dispatch: ambiguous delivery must never be replayed.
          if (this.externalDeliveries.size >= 1024)
            throw new Error("External dedup capacity reached; delivery suppressed");
          this.externalDeliveries.add(key);
          const value = await this.effect(
            params.occurrenceId,
            externalNotification(destination, {
              title: projection.title,
              body: projection.body,
              priority: kind === "approval.waiting" ? "high" : this.policy.priority,
              event: kind,
              eventId: source.eventId,
            }),
          );
          if (
            !value ||
            typeof value !== "object" ||
            !("statusCode" in value) ||
            typeof value.statusCode !== "number" ||
            value.statusCode < 200 ||
            value.statusCode >= 300
          )
            throw new Error("External delivery failed (non-success HTTP response)");
          this.status = `${projection.title}: external submitted`;
        }
      }
    } catch (error) {
      this.status = String(error);
    }
    if (nativeFailure) this.status += `; native delivery failed: ${nativeFailure}`;
    if (scope) await this.publish(params.occurrenceId, scope);
    else await this.publishSession(params);
  }
  close(subscriptionId: string) {
    for (const model of this.models.values()) model.endSubscription(subscriptionId, "disposed");
    this.status = "Observation subscription closed";
  }
}
