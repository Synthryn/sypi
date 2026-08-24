import { createSemanticHost, type SemanticHost } from "@sytui/core";

import {
  componentFailure,
  componentSuccess,
  type ComponentFailurePlaceholder,
  type ComponentHostAdmission,
  type ComponentHostError,
  type ComponentHostResult,
  type ComponentPresentation,
  type ComponentRunner,
  type ComponentRunnerStopRequest,
  type ComponentSupervisorPhase,
  type ComponentSupervisorSnapshot,
  type ComponentTaskReceipt,
  type ComponentTaskRequest,
  type ComponentExecutionGate,
} from "./contracts.ts";
import { parseTaskSettlement } from "./protocol.ts";

export const EMPTY_PRESENTATION: ComponentPresentation = Object.freeze({ kind: "empty" });

export interface LifecycleToken {
  readonly id: number;
  readonly epoch: number;
}

export class SupervisedComponentBase {
  protected readonly admission: ComponentHostAdmission;
  protected readonly runner: ComponentRunner;
  protected readonly executionGate: ComponentExecutionGate;
  protected semanticHost: SemanticHost;
  protected phase: ComponentSupervisorPhase = "stopped";
  protected generation = 1n;
  protected presentation: ComponentPresentation = EMPTY_PRESENTATION;
  protected pendingTasks = new Map<string, ComponentTaskRequest>();
  protected terminalTasks = new Map<string, ComponentTaskReceipt["outcome"]>();
  protected automaticTaskOutcomes: readonly ComponentTaskReceipt[] = Object.freeze([]);
  protected terminalTaskRevision: string | null = null;
  protected restartAttempts = 0;
  protected runnerActive = false;
  protected cleanupFailed = false;
  protected lifecycleTail: Promise<void> = Promise.resolve();
  protected nextLifecycleId = 0;
  protected lifecycleEpoch = 0;
  protected activeLifecycleId: number | null = null;
  protected queuedLifecycleCount = 0;
  protected closeRequested = false;

  constructor(
    admission: ComponentHostAdmission,
    runner: ComponentRunner,
    executionGate: ComponentExecutionGate,
  ) {
    this.admission = admission;
    this.runner = runner;
    this.executionGate = executionGate;
    this.semanticHost = createSemanticHost(this.generation);
  }

  get snapshot(): ComponentSupervisorSnapshot {
    return Object.freeze({
      phase: this.phase,
      instanceId: this.admission.manifest.instanceId,
      generation: this.generation.toString(),
      committedRevision: this.semanticHost.state.committedRevision?.toString() ?? null,
      pendingTasks: this.pendingTasks.size,
      terminalTasks: Object.freeze([
        ...this.automaticTaskOutcomes,
        ...[...this.terminalTasks].map(([taskId, outcome]) => Object.freeze({ taskId, outcome })),
      ]),
      restartAttempts: this.restartAttempts,
      cleanupFailed: this.cleanupFailed,
      grantedCapabilities: this.admission.grant.capabilities,
      presentation: this.presentation,
    });
  }

  validateFreshness(
    instanceId: string,
    generation: string,
    expectedRevision: string | null,
    operation: string,
  ): ComponentHostResult<null> {
    const currentRevision = this.semanticHost.state.committedRevision?.toString() ?? null;
    if (
      instanceId === this.admission.manifest.instanceId &&
      generation === this.generation.toString() &&
      expectedRevision === currentRevision
    ) {
      return componentSuccess(null);
    }
    return componentFailure(
      "SYTUI_COMPONENT_STALE",
      "stale-generation",
      operation,
      [this.identityLabel(), `revision ${currentRevision ?? "null"}`],
      [`${instanceId}@${generation}`, `revision ${expectedRevision ?? "null"}`],
      "refresh the host-owned identity and committed revision before retrying",
      this.context(),
    );
  }

  settleTask(
    value: unknown,
    outcome: ComponentTaskReceipt["outcome"],
  ): ComponentHostResult<ComponentTaskReceipt> {
    if (this.queuedLifecycleCount !== 0) {
      return this.stateFailure("component.task", "no active lifecycle transition");
    }
    if (this.phase === "closed") return this.closedFailure("component.task");
    if (this.closeRequested) return this.closePendingFailure("component.task");
    if (this.phase !== "running") return this.stateFailure("component.task", "running");
    const input = parseTaskSettlement(value);
    if (!input.ok) return input;
    const freshness = this.validateFreshness(
      input.value.instanceId,
      input.value.generation,
      input.value.expectedRevision,
      "component.task",
    );
    if (!freshness.ok) return freshness;
    if (this.terminalTasks.has(input.value.taskId)) {
      return componentFailure(
        "SYTUI_COMPONENT_TASK_TERMINAL",
        "invalid-state",
        "component.task",
        ["a pending task"],
        [`terminal task ${input.value.taskId}`],
        "observe the existing terminal outcome instead of resolving twice",
        this.context(),
        "never",
      );
    }
    if (!this.pendingTasks.has(input.value.taskId)) {
      return componentFailure(
        "SYTUI_COMPONENT_INVALID_INPUT",
        "invalid-input",
        "component.task",
        ["a current pending task ID"],
        [`unknown task ${input.value.taskId}`],
        "settle only a host-admitted pending task",
        this.context(),
      );
    }
    this.pendingTasks.delete(input.value.taskId);
    this.terminalTasks.set(input.value.taskId, outcome);
    return componentSuccess(Object.freeze({ taskId: input.value.taskId, outcome }));
  }

  async fail<Value>(
    error: ComponentHostError,
    token: LifecycleToken,
  ): Promise<ComponentHostResult<Value>> {
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.execute");
    this.clearTasks(true);
    await this.stopRunner("failure");
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.execute");
    const restartLimit = this.admission.manifest.resourceProfile.restartsPerMinute;
    const breakerOpen = this.restartAttempts >= restartLimit;
    this.phase = breakerOpen ? "breaker-open" : "failed";
    this.presentation = failurePlaceholder(
      this.admission.manifest.instanceId,
      this.generation.toString(),
      error.code,
      breakerOpen,
    );
    return Object.freeze({ ok: false, error });
  }

  async stopRunner(reason: ComponentRunnerStopRequest["reason"]): Promise<boolean> {
    if (!this.runnerActive) return true;
    const request = Object.freeze({
      instanceId: this.admission.manifest.instanceId,
      generation: this.generation.toString(),
      reason,
    });
    try {
      const result = await this.executionGate.run(
        this.admission.manifest.resourceProfile.hostCallMicros,
        () => this.runner.stop(request),
      );
      if (result.kind === "deadline") return this.forceDispose(request);
      this.runnerActive = false;
      return true;
    } catch {
      this.cleanupFailed = true;
      // A rejected stop cannot be treated as proof that guest execution ended.
      // Ask the isolated runner to dispose as a best-effort containment step,
      // but keep cleanup pending until a later stop receives an acknowledgement.
      if (!this.bestEffortForceDispose(request)) this.cleanupFailed = true;
      return false;
    }
  }

  bestEffortForceDispose(request: ComponentRunnerStopRequest): boolean {
    try {
      this.runner.forceDispose(request);
      return true;
    } catch {
      return false;
    }
  }

  forceDispose(request: ComponentRunnerStopRequest): boolean {
    this.cleanupFailed = true;
    try {
      this.runner.forceDispose(request);
      this.runnerActive = false;
      return true;
    } catch {
      return false;
    }
  }

  cancelPendingForRevisionChange(revision: string): void {
    this.automaticTaskOutcomes = Object.freeze(
      [...this.pendingTasks.keys()].map((taskId) =>
        Object.freeze({ taskId, outcome: "cancelled" as const }),
      ),
    );
    this.pendingTasks.clear();
    if (this.terminalTaskRevision !== revision) {
      this.terminalTasks.clear();
      this.terminalTaskRevision = revision;
    }
  }

  clearTasks(recordCancellation: boolean): void {
    if (recordCancellation) {
      const newCancellations = [...this.pendingTasks.keys()]
        .filter(
          (taskId) => !this.automaticTaskOutcomes.some((outcome) => outcome.taskId === taskId),
        )
        .map((taskId) => Object.freeze({ taskId, outcome: "cancelled" as const }));
      this.automaticTaskOutcomes = Object.freeze([
        ...this.automaticTaskOutcomes,
        ...newCancellations,
      ]);
    } else {
      this.automaticTaskOutcomes = Object.freeze([]);
    }
    this.pendingTasks.clear();
    this.terminalTasks.clear();
    this.terminalTaskRevision = null;
  }

  openBreaker(): void {
    this.phase = "breaker-open";
    this.presentation = failurePlaceholder(
      this.admission.manifest.instanceId,
      this.generation.toString(),
      "SYTUI_COMPONENT_BREAKER_OPEN",
      true,
    );
  }

  stateFailure<Value>(operation: string, expected: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_INVALID_STATE",
      "invalid-state",
      operation,
      [expected],
      [this.phase],
      "complete or recover the current lifecycle transition first",
      this.context(),
    );
  }

  cancelled<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_CANCELLED",
      "cancelled",
      operation,
      ["the current lifecycle operation"],
      ["superseded lifecycle operation"],
      "retry after the active lifecycle transition completes",
      this.context(),
      "after-correction",
      "cancelled",
    );
  }

  isCurrentLifecycle(token: LifecycleToken): boolean {
    return this.activeLifecycleId === token.id && this.lifecycleEpoch === token.epoch;
  }

  enqueueLifecycle<Value>(
    operation: (token: LifecycleToken) => Promise<ComponentHostResult<Value>>,
  ): Promise<ComponentHostResult<Value>> {
    this.queuedLifecycleCount += 1;
    const token = Object.freeze({
      id: ++this.nextLifecycleId,
      epoch: this.lifecycleEpoch,
    });
    const execute = async (): Promise<ComponentHostResult<Value>> => {
      this.activeLifecycleId = token.id;
      try {
        return await operation(token);
      } finally {
        this.queuedLifecycleCount -= 1;
        if (this.activeLifecycleId === token.id) this.activeLifecycleId = null;
      }
    };
    const result = this.lifecycleTail.then(execute, execute);
    this.lifecycleTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  closedFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_CLOSED",
      "invalid-state",
      operation,
      ["an open Component supervisor"],
      ["closed"],
      "create a new supervised instance",
      this.context(),
      "never",
    );
  }

  closePendingFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_INVALID_STATE",
      "invalid-state",
      operation,
      ["a supervisor without a pending close"],
      ["close cleanup pending"],
      "retry component.close until runner cleanup is acknowledged",
      this.context(),
      "after-correction",
      "failed",
    );
  }

  breakerFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_BREAKER_OPEN",
      "host-failure",
      operation,
      ["restart budget available"],
      [`restartAttempts:${this.restartAttempts}`],
      "leave the host-owned failure placeholder and require an owner reset",
      this.context(),
      "never",
      "failed",
    );
  }

  identityLabel(): string {
    return `${this.admission.manifest.instanceId}@${this.generation.toString()}`;
  }

  context(): Readonly<{ readonly instanceId: string; readonly generation: string }> {
    return Object.freeze({
      instanceId: this.admission.manifest.instanceId,
      generation: this.generation.toString(),
    });
  }
}

export function failurePlaceholder(
  instanceId: string,
  generation: string,
  code: ComponentHostError["code"],
  breakerOpen: boolean,
  closePending = false,
): ComponentFailurePlaceholder {
  return Object.freeze({
    kind: "component-failure-placeholder",
    owner: "host",
    instanceId,
    generation,
    code,
    message: "component unavailable",
    restart: closePending ? "close-pending" : breakerOpen ? "breaker-open" : "available",
  });
}

export function failureError(result: ComponentHostResult<never>): ComponentHostError {
  if (result.ok) throw new Error("failure helper returned success");
  return result.error;
}

export function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value) => right.includes(value));
}
