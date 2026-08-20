import { createSemanticHost, type SemanticHost } from "@sytui/core";

import {
  COMPONENT_WORLD_REVISION,
  componentFailure,
  componentSuccess,
  type ComponentCloseReceipt,
  type ComponentExecutionGate,
  type ComponentFailurePlaceholder,
  type ComponentHostAdmission,
  type ComponentHostError,
  type ComponentHostResult,
  type ComponentPresentation,
  type ComponentRestartReceipt,
  type ComponentRunner,
  type ComponentRunnerStopRequest,
  type ComponentStartReceipt,
  type ComponentSupervisorPhase,
  type ComponentSupervisorSnapshot,
  type ComponentTaskReceipt,
  type ComponentTaskRequest,
  type ComponentTurnReceipt,
} from "./contracts.ts";
import { admitComponentHost, runnerBudget } from "./policy.ts";
import {
  dispatchByteLength,
  measureScene,
  parseDispatchInput,
  parseStartResult,
  parseTaskSettlement,
  parseTurnResult,
  sceneRevision,
  type RunnerUsage,
} from "./protocol.ts";

const EMPTY_PRESENTATION: ComponentPresentation = Object.freeze({ kind: "empty" });

export interface ComponentSupervisor {
  readonly snapshot: ComponentSupervisorSnapshot;
  start(): Promise<ComponentHostResult<ComponentStartReceipt>>;
  dispatch(value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>>;
  completeTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  cancelTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>>;
  close(): Promise<ComponentHostResult<ComponentCloseReceipt>>;
}

export function createComponentSupervisor(
  manifest: unknown,
  policy: unknown,
  runner: ComponentRunner,
  executionGate: ComponentExecutionGate,
): ComponentHostResult<ComponentSupervisor> {
  const admission = admitComponentHost(manifest, policy);
  if (!admission.ok) return admission;
  return componentSuccess(new SupervisedComponent(admission.value, runner, executionGate));
}

class SupervisedComponent implements ComponentSupervisor {
  readonly #admission: ComponentHostAdmission;
  readonly #runner: ComponentRunner;
  readonly #executionGate: ComponentExecutionGate;
  #semanticHost: SemanticHost;
  #phase: ComponentSupervisorPhase = "stopped";
  #generation = 1n;
  #presentation: ComponentPresentation = EMPTY_PRESENTATION;
  #pendingTasks = new Map<string, ComponentTaskRequest>();
  #terminalTasks = new Map<string, ComponentTaskReceipt["outcome"]>();
  #automaticTaskOutcomes: readonly ComponentTaskReceipt[] = Object.freeze([]);
  #terminalTaskRevision: string | null = null;
  #restartAttempts = 0;
  #runnerActive = false;
  #cleanupFailed = false;

  constructor(
    admission: ComponentHostAdmission,
    runner: ComponentRunner,
    executionGate: ComponentExecutionGate,
  ) {
    this.#admission = admission;
    this.#runner = runner;
    this.#executionGate = executionGate;
    this.#semanticHost = createSemanticHost(this.#generation);
  }

  get snapshot(): ComponentSupervisorSnapshot {
    return Object.freeze({
      phase: this.#phase,
      instanceId: this.#admission.manifest.instanceId,
      generation: this.#generation.toString(),
      committedRevision: this.#semanticHost.state.committedRevision?.toString() ?? null,
      pendingTasks: this.#pendingTasks.size,
      terminalTasks: Object.freeze([
        ...this.#automaticTaskOutcomes,
        ...[...this.#terminalTasks].map(([taskId, outcome]) => Object.freeze({ taskId, outcome })),
      ]),
      restartAttempts: this.#restartAttempts,
      cleanupFailed: this.#cleanupFailed,
      grantedCapabilities: this.#admission.grant.capabilities,
      presentation: this.#presentation,
    });
  }

  async start(): Promise<ComponentHostResult<ComponentStartReceipt>> {
    if (this.#phase === "closed") return this.#closedFailure("component.start");
    if (this.#phase === "breaker-open") return this.#breakerFailure("component.start");
    if (this.#phase !== "stopped") {
      return this.#stateFailure("component.start", "stopped");
    }
    return await this.#startRunner();
  }

  async dispatch(value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>> {
    if (this.#phase === "closed") return this.#closedFailure("component.turn");
    if (this.#phase !== "running") return this.#stateFailure("component.turn", "running");
    const input = parseDispatchInput(value);
    if (!input.ok) return input;
    const freshness = this.#validateFreshness(
      input.value.instanceId,
      input.value.generation,
      input.value.expectedRevision,
      "component.turn",
    );
    if (!freshness.ok) return freshness;
    const messageBytes = dispatchByteLength(input.value);
    const profile = this.#admission.manifest.resourceProfile;
    if (messageBytes > profile.messageBytes) {
      return componentFailure(
        "SYTUI_COMPONENT_RESOURCE_LIMIT",
        "resource-limit",
        "component.turn",
        [`messageBytes no greater than ${profile.messageBytes}`],
        [`messageBytes:${messageBytes}`],
        "reduce the normalized Component input",
        this.#context(),
      );
    }
    const gated = await this.#runGate(profile.executionMicros, () =>
      this.#runner.turn({
        instanceId: input.value.instanceId,
        generation: input.value.generation,
        expectedRevision: input.value.expectedRevision,
        payload: input.value.payload,
        budget: runnerBudget(profile),
      }),
    );
    if (!gated.ok) return await this.#fail(gated.error);
    const parsed = parseTurnResult(gated.value, profile.outputBytes);
    if (!parsed.ok) return await this.#fail(parsed.error);
    if (parsed.value.kind === "trap") {
      return await this.#fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_TRAP",
            "host-failure",
            "component.turn",
            ["a completed Component turn"],
            [`trap:${parsed.value.trapCode}`],
            "inspect the bounded diagnostic and restart only within the circuit breaker",
            this.#context(),
            "bounded",
            "failed",
          ),
        ),
      );
    }
    if (
      parsed.value.instanceId !== this.#admission.manifest.instanceId ||
      parsed.value.generation !== this.#generation.toString()
    ) {
      return await this.#fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_STALE",
            "stale-generation",
            "component.turn",
            [this.#identityLabel()],
            [`${parsed.value.instanceId}@${parsed.value.generation}`],
            "discard stale runner output and restart the supervised instance",
            this.#context(),
            "bounded",
            "failed",
          ),
        ),
      );
    }
    const outputAuthority = this.#validateOutputAuthority(
      parsed.value.tasks,
      parsed.value.diagnostics.length,
    );
    if (!outputAuthority.ok) return await this.#fail(outputAuthority.error);
    const usage = this.#validateUsage(
      parsed.value.usage,
      parsed.value.outputBytes,
      parsed.value.diagnostics.length,
    );
    if (!usage.ok) return await this.#fail(usage.error);
    const sceneMetrics = measureScene(parsed.value.scene);
    if (sceneMetrics.nodes > profile.sceneNodes || sceneMetrics.depth > profile.sceneDepth) {
      return await this.#fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_RESOURCE_LIMIT",
            "resource-limit",
            "component.scene",
            [`sceneNodes<=${profile.sceneNodes}`, `sceneDepth<=${profile.sceneDepth}`],
            [`sceneNodes:${sceneMetrics.nodes}`, `sceneDepth:${sceneMetrics.depth}`],
            "reduce the complete candidate scene before retrying",
            this.#context(),
            "bounded",
            "failed",
          ),
        ),
      );
    }
    const candidateRevision = sceneRevision(parsed.value.scene);
    if (candidateRevision === null) {
      return await this.#fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_PROTOCOL_VIOLATION",
            "protocol-violation",
            "component.scene",
            ["a complete scene with a canonical revision"],
            ["invalid revision"],
            "send one current complete scene candidate",
            this.#context(),
            "bounded",
            "failed",
          ),
        ),
      );
    }
    const tasks = this.#validateTasks(parsed.value.tasks, candidateRevision);
    if (!tasks.ok) return await this.#fail(tasks.error);
    const admitted = this.#semanticHost.replaceScene(parsed.value.scene);
    if (!admitted.ok) {
      const stale =
        admitted.error.code === "SYTUI_STALE_GENERATION" ||
        admitted.error.code === "SYTUI_BASE_REVISION_MISMATCH";
      return await this.#fail(
        failureError(
          componentFailure(
            stale ? "SYTUI_COMPONENT_STALE" : "SYTUI_COMPONENT_PROTOCOL_VIOLATION",
            stale ? "stale-generation" : "protocol-violation",
            "component.scene",
            admitted.error.expected,
            admitted.error.received,
            "send one current complete scene candidate that satisfies the SyTUI contract",
            this.#context(),
            "bounded",
            "failed",
          ),
        ),
      );
    }
    const revision = admitted.value.revision.toString();
    this.#cancelPendingForRevisionChange(revision);
    for (const task of tasks.value) this.#pendingTasks.set(task.taskId, task);
    this.#presentation = Object.freeze({
      kind: "scene",
      revision,
      scene: admitted.value.value,
    });
    return componentSuccess(
      Object.freeze({
        generation: this.#generation.toString(),
        revision,
        sceneNodes: sceneMetrics.nodes,
        sceneDepth: sceneMetrics.depth,
        diagnostics: parsed.value.diagnostics,
        tasks: tasks.value,
      }),
    );
  }

  completeTask(value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return this.#settleTask(value, "completed");
  }

  cancelTask(value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return this.#settleTask(value, "cancelled");
  }

  async restart(): Promise<ComponentHostResult<ComponentRestartReceipt>> {
    if (this.#phase === "closed") return this.#closedFailure("component.restart");
    if (this.#phase === "breaker-open") return this.#breakerFailure("component.restart");
    if (this.#phase !== "failed") return this.#stateFailure("component.restart", "failed");
    const limit = this.#admission.manifest.resourceProfile.restartsPerMinute;
    if (this.#restartAttempts >= limit) {
      this.#openBreaker();
      return this.#breakerFailure("component.restart");
    }
    this.#restartAttempts += 1;
    await this.#stopRunner("restart");
    this.#generation += 1n;
    this.#semanticHost = createSemanticHost(this.#generation);
    this.#clearTasks(false);
    this.#presentation = EMPTY_PRESENTATION;
    this.#phase = "stopped";
    const started = await this.#startRunner();
    if (!started.ok) return started;
    return componentSuccess(
      Object.freeze({
        generation: this.#generation.toString(),
        restartAttempts: this.#restartAttempts,
      }),
    );
  }

  async close(): Promise<ComponentHostResult<ComponentCloseReceipt>> {
    if (this.#phase === "closed") {
      return componentSuccess(
        Object.freeze({ alreadyClosed: true, cleanupFailed: this.#cleanupFailed }),
      );
    }
    this.#clearTasks(true);
    const cleanupSucceeded = await this.#stopRunner("close");
    this.#phase = "closed";
    this.#presentation = EMPTY_PRESENTATION;
    if (!cleanupSucceeded) {
      return componentFailure(
        "SYTUI_COMPONENT_RUNNER_DIED",
        "host-failure",
        "component.close",
        ["runner cleanup acknowledgment"],
        ["cleanup failed"],
        "discard the isolated runner process and preserve the closed host state",
        this.#context(),
        "never",
        "failed",
      );
    }
    return componentSuccess(Object.freeze({ alreadyClosed: false, cleanupFailed: false }));
  }

  async #startRunner(): Promise<ComponentHostResult<ComponentStartReceipt>> {
    const profile = this.#admission.manifest.resourceProfile;
    this.#runnerActive = true;
    const gated = await this.#runGate(profile.hostCallMicros, () =>
      this.#runner.start({
        worldRevision: COMPONENT_WORLD_REVISION,
        packageId: this.#admission.manifest.packageId,
        installationId: this.#admission.manifest.installationId,
        instanceId: this.#admission.manifest.instanceId,
        generation: this.#generation.toString(),
        imports: this.#admission.grant.imports,
        capabilities: this.#admission.grant.capabilities,
        budget: runnerBudget(profile),
      }),
    );
    if (!gated.ok) return await this.#fail(gated.error);
    const parsed = parseStartResult(gated.value);
    if (!parsed.ok) return await this.#fail(parsed.error);
    if (parsed.value.kind === "trap") {
      return await this.#fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_TRAP",
            "host-failure",
            "component.start",
            ["a ready value-only Component instance"],
            [`trap:${parsed.value.trapCode}`],
            "repair the Component startup and restart within the circuit breaker",
            this.#context(),
            "bounded",
            "failed",
          ),
        ),
      );
    }
    if (!sameStringSet(parsed.value.imports, this.#admission.grant.imports)) {
      return await this.#fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_IMPORT_DENIED",
            "security-refusal",
            "component.start",
            ["actual runner imports equal the admitted manifest imports"],
            [`actualImports:${parsed.value.imports.length}`],
            "refuse the artifact and inspect its actual Component imports",
            this.#context(),
            "never",
            "failed",
          ),
        ),
      );
    }
    if (parsed.value.memoryBytes > profile.memoryBytes) {
      return await this.#fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_RESOURCE_LIMIT",
            "resource-limit",
            "component.start",
            [`memoryBytes no greater than ${profile.memoryBytes}`],
            [`memoryBytes:${parsed.value.memoryBytes}`],
            "instantiate within the declared immutable resource profile",
            this.#context(),
            "bounded",
            "failed",
          ),
        ),
      );
    }
    this.#phase = "running";
    this.#presentation = EMPTY_PRESENTATION;
    return componentSuccess(
      Object.freeze({
        generation: this.#generation.toString(),
        grantedCapabilities: this.#admission.grant.capabilities,
        imports: this.#admission.grant.imports,
      }),
    );
  }

  async #runGate(
    limitMicros: number,
    operation: () => Promise<unknown>,
  ): Promise<ComponentHostResult<unknown>> {
    try {
      const result = await this.#executionGate.run(limitMicros, operation);
      if (result.kind === "deadline") {
        return componentFailure(
          "SYTUI_COMPONENT_DEADLINE",
          "host-failure",
          "component.execute",
          [`completion within ${limitMicros} microseconds`],
          ["deadline"],
          "stop the runner and restart only within the circuit breaker",
          this.#context(),
          "bounded",
          "failed",
        );
      }
      return componentSuccess(result.value);
    } catch {
      return componentFailure(
        "SYTUI_COMPONENT_RUNNER_DIED",
        "host-failure",
        "component.execute",
        ["one supervised runner outcome"],
        ["runner failure"],
        "replace the isolated runner and restart only within the circuit breaker",
        this.#context(),
        "bounded",
        "failed",
      );
    }
  }

  #validateUsage(
    usage: RunnerUsage,
    outputBytes: number,
    diagnosticEvents: number,
  ): ComponentHostResult<null> {
    const profile = this.#admission.manifest.resourceProfile;
    const checks: ReadonlyArray<readonly [string, number, number]> = [
      ["memoryBytes", usage.memoryBytes, profile.memoryBytes],
      ["executionMicros", usage.executionMicros, profile.executionMicros],
      ["hostCallMicros", usage.hostCallMicros, profile.hostCallMicros],
      ["eventsPerSecond", Math.max(usage.events, diagnosticEvents), profile.eventsPerSecond],
      ["outputBytes", outputBytes, profile.outputBytes],
    ];
    const exceeded = checks.find(([, actual, limit]) => actual > limit);
    if (exceeded === undefined) return componentSuccess(null);
    return componentFailure(
      "SYTUI_COMPONENT_RESOURCE_LIMIT",
      "resource-limit",
      "component.turn",
      [`${exceeded[0]} no greater than ${exceeded[2]}`],
      [`${exceeded[0]}:${exceeded[1]}`],
      "terminate the turn and reduce the Component resource use",
      this.#context(),
      "bounded",
      "failed",
    );
  }

  #validateOutputAuthority(
    tasks: readonly ComponentTaskRequest[],
    diagnosticEvents: number,
  ): ComponentHostResult<null> {
    const required: ReadonlyArray<
      Readonly<{ readonly capability: string; readonly scope: string }>
    > = [
      ...(tasks.length === 0 ? [] : [{ capability: "task.timer", scope: "instance" }]),
      ...(diagnosticEvents === 0
        ? []
        : [{ capability: "diagnostics.structured", scope: "instance" }]),
    ];
    const denied = required.find(
      (requiredScope) =>
        !this.#admission.grant.capabilityScopes.some(
          (grantedScope) =>
            grantedScope.capability === requiredScope.capability &&
            grantedScope.scope === requiredScope.scope,
        ),
    );
    if (denied === undefined) return componentSuccess(null);
    return componentFailure(
      "SYTUI_COMPONENT_CAPABILITY_DENIED",
      "security-refusal",
      "component.turn.output",
      [`current effective capability ${denied.capability} at scope ${denied.scope}`],
      ["ungranted Component output"],
      "remove the output or admit its exact capability at every policy layer",
      this.#context(),
      "never",
      "failed",
    );
  }

  #validateTasks(
    tasks: readonly ComponentTaskRequest[],
    revision: string,
  ): ComponentHostResult<readonly ComponentTaskRequest[]> {
    const profile = this.#admission.manifest.resourceProfile;
    if (tasks.length > profile.pendingTasks) {
      return componentFailure(
        "SYTUI_COMPONENT_RESOURCE_LIMIT",
        "resource-limit",
        "component.tasks",
        [`pendingTasks no greater than ${profile.pendingTasks}`],
        [`pendingTasks:${tasks.length}`],
        "reduce task requests in the complete turn output",
        this.#context(),
        "bounded",
        "failed",
      );
    }
    const ids: string[] = [];
    for (const task of tasks) {
      if (
        task.instanceId !== this.#admission.manifest.instanceId ||
        task.generation !== this.#generation.toString() ||
        task.expectedRevision !== revision ||
        ids.includes(task.taskId)
      ) {
        return componentFailure(
          "SYTUI_COMPONENT_STALE",
          "stale-generation",
          "component.tasks",
          [`unique current task identity at revision ${revision}`],
          [`task:${task.taskId}`],
          "discard stale or duplicate task requests",
          this.#context(),
          "bounded",
          "failed",
        );
      }
      ids.push(task.taskId);
    }
    return componentSuccess(tasks);
  }

  #validateFreshness(
    instanceId: string,
    generation: string,
    expectedRevision: string | null,
    operation: string,
  ): ComponentHostResult<null> {
    const currentRevision = this.#semanticHost.state.committedRevision?.toString() ?? null;
    if (
      instanceId === this.#admission.manifest.instanceId &&
      generation === this.#generation.toString() &&
      expectedRevision === currentRevision
    ) {
      return componentSuccess(null);
    }
    return componentFailure(
      "SYTUI_COMPONENT_STALE",
      "stale-generation",
      operation,
      [this.#identityLabel(), `revision ${currentRevision ?? "null"}`],
      [`${instanceId}@${generation}`, `revision ${expectedRevision ?? "null"}`],
      "refresh the host-owned identity and committed revision before retrying",
      this.#context(),
    );
  }

  #settleTask(
    value: unknown,
    outcome: ComponentTaskReceipt["outcome"],
  ): ComponentHostResult<ComponentTaskReceipt> {
    if (this.#phase === "closed") return this.#closedFailure("component.task");
    if (this.#phase !== "running") return this.#stateFailure("component.task", "running");
    const input = parseTaskSettlement(value);
    if (!input.ok) return input;
    const freshness = this.#validateFreshness(
      input.value.instanceId,
      input.value.generation,
      input.value.expectedRevision,
      "component.task",
    );
    if (!freshness.ok) return freshness;
    if (this.#terminalTasks.has(input.value.taskId)) {
      return componentFailure(
        "SYTUI_COMPONENT_TASK_TERMINAL",
        "invalid-state",
        "component.task",
        ["a pending task"],
        [`terminal task ${input.value.taskId}`],
        "observe the existing terminal outcome instead of resolving twice",
        this.#context(),
        "never",
      );
    }
    if (!this.#pendingTasks.has(input.value.taskId)) {
      return componentFailure(
        "SYTUI_COMPONENT_INVALID_INPUT",
        "invalid-input",
        "component.task",
        ["a current pending task ID"],
        [`unknown task ${input.value.taskId}`],
        "settle only a host-admitted pending task",
        this.#context(),
      );
    }
    this.#pendingTasks.delete(input.value.taskId);
    this.#terminalTasks.set(input.value.taskId, outcome);
    return componentSuccess(Object.freeze({ taskId: input.value.taskId, outcome }));
  }

  async #fail<Value>(error: ComponentHostError): Promise<ComponentHostResult<Value>> {
    this.#clearTasks(true);
    await this.#stopRunner("failure");
    const restartLimit = this.#admission.manifest.resourceProfile.restartsPerMinute;
    const breakerOpen = this.#restartAttempts >= restartLimit;
    this.#phase = breakerOpen ? "breaker-open" : "failed";
    this.#presentation = failurePlaceholder(
      this.#admission.manifest.instanceId,
      this.#generation.toString(),
      error.code,
      breakerOpen,
    );
    return Object.freeze({ ok: false, error });
  }

  async #stopRunner(reason: ComponentRunnerStopRequest["reason"]): Promise<boolean> {
    if (!this.#runnerActive) return true;
    this.#runnerActive = false;
    try {
      await this.#runner.stop({
        instanceId: this.#admission.manifest.instanceId,
        generation: this.#generation.toString(),
        reason,
      });
      return true;
    } catch {
      this.#cleanupFailed = true;
      return false;
    }
  }

  #cancelPendingForRevisionChange(revision: string): void {
    this.#automaticTaskOutcomes = Object.freeze(
      [...this.#pendingTasks.keys()].map((taskId) =>
        Object.freeze({ taskId, outcome: "cancelled" as const }),
      ),
    );
    this.#pendingTasks.clear();
    if (this.#terminalTaskRevision !== revision) {
      this.#terminalTasks.clear();
      this.#terminalTaskRevision = revision;
    }
  }

  #clearTasks(recordCancellation: boolean): void {
    this.#automaticTaskOutcomes = recordCancellation
      ? Object.freeze(
          [...this.#pendingTasks.keys()].map((taskId) =>
            Object.freeze({ taskId, outcome: "cancelled" as const }),
          ),
        )
      : Object.freeze([]);
    this.#pendingTasks.clear();
    this.#terminalTasks.clear();
    this.#terminalTaskRevision = null;
  }

  #openBreaker(): void {
    this.#phase = "breaker-open";
    this.#presentation = failurePlaceholder(
      this.#admission.manifest.instanceId,
      this.#generation.toString(),
      "SYTUI_COMPONENT_BREAKER_OPEN",
      true,
    );
  }

  #stateFailure<Value>(operation: string, expected: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_INVALID_STATE",
      "invalid-state",
      operation,
      [expected],
      [this.#phase],
      "complete or recover the current lifecycle transition first",
      this.#context(),
    );
  }

  #closedFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_CLOSED",
      "invalid-state",
      operation,
      ["an open Component supervisor"],
      ["closed"],
      "create a new supervised instance",
      this.#context(),
      "never",
    );
  }

  #breakerFailure<Value>(operation: string): ComponentHostResult<Value> {
    return componentFailure(
      "SYTUI_COMPONENT_BREAKER_OPEN",
      "host-failure",
      operation,
      ["restart budget available"],
      [`restartAttempts:${this.#restartAttempts}`],
      "leave the host-owned failure placeholder and require an owner reset",
      this.#context(),
      "never",
      "failed",
    );
  }

  #identityLabel(): string {
    return `${this.#admission.manifest.instanceId}@${this.#generation.toString()}`;
  }

  #context(): Readonly<{ readonly instanceId: string; readonly generation: string }> {
    return Object.freeze({
      instanceId: this.#admission.manifest.instanceId,
      generation: this.#generation.toString(),
    });
  }
}

function failurePlaceholder(
  instanceId: string,
  generation: string,
  code: ComponentHostError["code"],
  breakerOpen: boolean,
): ComponentFailurePlaceholder {
  return Object.freeze({
    kind: "component-failure-placeholder",
    owner: "host",
    instanceId,
    generation,
    code,
    message: "component unavailable",
    restart: breakerOpen ? "breaker-open" : "available",
  });
}

function failureError(result: ComponentHostResult<never>): ComponentHostError {
  if (result.ok) throw new Error("failure helper returned success");
  return result.error;
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value) => right.includes(value));
}
