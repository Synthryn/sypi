import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
  PluginHostJson,
} from "sypi/sdk/host";
import type { ContributionDescriptor, ContributionDelivery } from "sypi/sdk/contributions";
import { captureGoalEnvelope, isGoalText, type EnvelopeV1 } from "../src/protocol.ts";
import { reduceGoal } from "./workflow-model.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;
export const commandHandler = { id: "goal", inputContract: "json-v1", outputContract: "json-v1" };
export const checkpointHandler = {
  id: "goal-checkpoint",
  inputContract: "goal-checkpoint-input-v1",
  outputContract: "goal-checkpoint-output-v1",
};
export const handlers = [commandHandler, checkpointHandler];
export const checkpointTool = {
  kind: "tool",
  contributionId: "goal-checkpoint",
  description:
    "Persist a progress note for this session's goal. Unknown effects block resume; this tool never replays work.",
  handler: checkpointHandler,
  inputSchemaRevision: "goal-checkpoint-input-v1",
  outputSchemaRevision: "goal-checkpoint-output-v1",
  inputSchema: {
    type: "object",
    properties: {
      progressNote: { type: "string", maxLength: 2048 },
      outcome: { type: "string", enum: ["checkpoint", "unknown"] },
    },
    required: ["progressNote", "outcome"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["checkpointed"] },
      goalText: { type: "string", maxLength: 8192 },
      progressNote: { type: "string", maxLength: 2048 },
      phase: { type: "string", enum: ["running", "unknown"] },
    },
    required: ["status", "goalText", "progressNote", "phase"],
    additionalProperties: false,
  },
  consent: { family: "plugin", capability: "tool.invoke" },
} as const satisfies ContributionDescriptor;
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "goal",
    name: "goal",
    description: "Start a durable goal or resume its checkpoint",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "goal-progress",
    viewId: "goal-progress",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Use /goal <text> or /goal resume." },
    root: { kind: "text", nodeId: "progress", text: "No goal loaded" },
    actionHandler: null,
  },
  checkpointTool,
];

export class GoalConsumer {
  private readonly viewRevisions = new Map<string, string>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
  ) {}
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
    if (result.status !== "completed" || result.effects === "unknown")
      throw new Error(
        `${effect.kind}: ${result.status}; outcome may require reconciliation; not retried`,
      );
    return result.value;
  }
  private key(scope: PluginHostScope) {
    return `goal-${scope.sessionId}`;
  }
  private async load(occurrenceId: string, scope: PluginHostScope) {
    const state = await this.effect(occurrenceId, { kind: "state.read", key: this.key(scope) });
    if (
      !state ||
      typeof state !== "object" ||
      Array.isArray(state) ||
      !("revision" in state) ||
      !("value" in state) ||
      !(state.revision === null || typeof state.revision === "string")
    )
      throw new Error("Invalid goal state response");
    if (state.revision === null) return { revision: null, envelope: null };
    const envelope = captureGoalEnvelope(state.value);
    const original = envelope.original.scope;
    if (
      envelope.namespace !== this.instance.stateNamespace ||
      envelope.package.origin !== this.instance.package.origin ||
      envelope.package.id !== this.instance.package.id ||
      original.profileId !== scope.profileId ||
      original.historyId !== scope.historyId ||
      original.sessionId !== scope.sessionId
    )
      throw new Error("Goal checkpoint identity mismatch");
    return { revision: state.revision, envelope };
  }
  private async save(
    occurrenceId: string,
    scope: PluginHostScope,
    revision: string | null,
    envelope: EnvelopeV1,
  ) {
    const value = captureGoalEnvelope(envelope);
    const result = await this.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: this.key(scope),
      expectedRevision: revision,
      value: value as unknown as PluginHostJson,
    });
    if (
      !result ||
      typeof result !== "object" ||
      Array.isArray(result) ||
      !("revision" in result) ||
      typeof result.revision !== "string"
    )
      throw new Error("Goal checkpoint was not confirmed; not retried");
  }
  private async publish(occurrenceId: string, scope: PluginHostScope, envelope: EnvelopeV1) {
    const text = `Goal: ${envelope.payload.goalText}\nProgress: ${envelope.payload.progressNote}\nWorkflow: ${envelope.payload.phase}\nManual continuation only. Unknown effects must be reconciled, never replayed.`;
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
          viewId: "goal-progress",
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["text"],
        fallback: { kind: "text", text },
        root: { kind: "text", nodeId: "progress", text },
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
      typeof result.revision !== "string"
    )
      throw new Error("Goal view publication unconfirmed");
    this.viewRevisions.set(key, result.revision);
  }
  async command(occurrenceId: string, scope: PluginHostScope, input: unknown) {
    const args = (input as { arguments?: { text?: unknown } } | null)?.arguments;
    const text = args?.text;
    if (!isGoalText(text, 8192) || !text.trim())
      throw new Error("Use /goal <text> or /goal resume");
    const state = await this.load(occurrenceId, scope);
    let envelope = state.envelope;
    if (text.trim() === "resume") {
      if (!envelope) throw new Error("No goal checkpoint in this session");
      if (envelope.payload.phase === "unknown")
        throw new Error("Unknown effects: reconcile before continuing; no work replayed");
      if (envelope.payload.phase === "completed") throw new Error("Goal already completed");
    } else {
      if (envelope)
        throw new Error("This session already has a goal; use /goal resume or start a new session");
      const id = randomUUID();
      envelope = captureGoalEnvelope({
        formatVersion: 1,
        workflowId: id,
        revision: randomUUID(),
        namespace: this.instance.stateNamespace,
        package: this.instance.package,
        original: { scope, snapshotRef: scope.configRevision, historyCutRef: scope.operationId },
        currentWorkId: null,
        lastResume: null,
        retainedReferences: [],
        payload: {
          schemaVersion: 1,
          goalText: text.trim(),
          progressNote: "Goal started; awaiting explicit work and checkpoints",
          phase: "running",
          checkpointId: id,
          receiptCursorRef: scope.operationId,
        },
      });
      await this.save(occurrenceId, scope, null, envelope);
    }
    await this.publish(occurrenceId, scope, envelope);
    return {
      status: text.trim() === "resume" ? "resumed" : "started",
      goalText: envelope.payload.goalText,
      progressNote: envelope.payload.progressNote,
      continuation:
        "Submit the next message through SyPi. Review existing results first; never replay unknown effects. Select the goal-checkpoint tool to save progress with per-tool consent.",
    };
  }
  async checkpoint(occurrenceId: string, scope: PluginHostScope, input: unknown) {
    const value = input as { progressNote?: unknown; outcome?: unknown } | null;
    if (
      !value ||
      !isGoalText(value.progressNote, 2048) ||
      !["checkpoint", "unknown"].includes(String(value.outcome))
    )
      throw new Error("Invalid goal checkpoint");
    const state = await this.load(occurrenceId, scope);
    const envelope = state.envelope;
    if (!envelope) throw new Error("Start a goal with /goal <text> first");
    const projection = reduceGoal(envelope, {
      kind: value.outcome === "unknown" ? "uncertain" : "progress",
      workflowId: envelope.workflowId,
      sourceRevision: envelope.revision,
      workId: envelope.currentWorkId,
      progressNote: value.progressNote,
    });
    if (projection.status !== "proposed")
      throw new Error(`Goal checkpoint refused: ${projection.reason}`);
    const updated = captureGoalEnvelope({
      ...envelope,
      revision: randomUUID(),
      payload: {
        ...envelope.payload,
        progressNote: projection.progressNote,
        phase: projection.projectedPhase,
        checkpointId: randomUUID(),
        receiptCursorRef: scope.operationId,
      },
    });
    await this.save(occurrenceId, scope, state.revision, updated);
    await this.publish(occurrenceId, scope, updated);
    return {
      status: "checkpointed",
      goalText: updated.payload.goalText,
      progressNote: updated.payload.progressNote,
      phase: updated.payload.phase,
    };
  }
}
