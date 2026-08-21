import { createSemanticHost } from "@sytui/core";

import {
  COMPONENT_WORLD_REVISION,
  componentFailure,
  componentSuccess,
  type ComponentCloseReceipt,
  type ComponentHostResult,
  type ComponentRestartReceipt,
  type ComponentStartReceipt,
  type ComponentTaskReceipt,
  type ComponentTaskRequest,
  type ComponentTurnReceipt,
} from "./contracts.ts";
import {
  dispatchByteLength,
  measureScene,
  parseDispatchInput,
  parseStartResult,
  parseTurnResult,
  sceneRevision,
  type RunnerUsage,
} from "./protocol.ts";
import {
  failureError,
  failurePlaceholder,
  sameStringSet,
  EMPTY_PRESENTATION,
  SupervisedComponentBase,
  type LifecycleToken,
} from "./supervisor-base.ts";
import { runnerBudget } from "./policy.ts";

export class SupervisedComponent extends SupervisedComponentBase {
  start(): Promise<ComponentHostResult<ComponentStartReceipt>> {
    return this.enqueueLifecycle((token) => this.startOperation(token));
  }

  dispatch(value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>> {
    return this.enqueueLifecycle((token) => this.dispatchOperation(token, value));
  }

  async startOperation(token: LifecycleToken): Promise<ComponentHostResult<ComponentStartReceipt>> {
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.start");
    if (this.phase === "closed") return this.closedFailure("component.start");
    if (this.closeRequested) return this.closePendingFailure("component.start");
    if (this.phase === "breaker-open") return this.breakerFailure("component.start");
    if (this.phase !== "stopped") {
      return this.stateFailure("component.start", "stopped");
    }
    return await this.startRunner(token);
  }

  async dispatchOperation(
    token: LifecycleToken,
    value: unknown,
  ): Promise<ComponentHostResult<ComponentTurnReceipt>> {
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.turn");
    if (this.phase === "closed") return this.closedFailure("component.turn");
    if (this.closeRequested) return this.closePendingFailure("component.turn");
    if (this.phase !== "running") return this.stateFailure("component.turn", "running");
    const input = parseDispatchInput(value);
    if (!input.ok) return input;
    const freshness = this.validateFreshness(
      input.value.instanceId,
      input.value.generation,
      input.value.expectedRevision,
      "component.turn",
    );
    if (!freshness.ok) return freshness;
    const messageBytes = dispatchByteLength(input.value);
    const profile = this.admission.manifest.resourceProfile;
    if (messageBytes > profile.messageBytes) {
      return componentFailure(
        "SYTUI_COMPONENT_RESOURCE_LIMIT",
        "resource-limit",
        "component.turn",
        [`messageBytes no greater than ${profile.messageBytes}`],
        [`messageBytes:${messageBytes}`],
        "reduce the normalized Component input",
        this.context(),
      );
    }
    const gated = await this.runGate(profile.executionMicros, () =>
      this.runner.turn({
        instanceId: input.value.instanceId,
        generation: input.value.generation,
        expectedRevision: input.value.expectedRevision,
        payload: input.value.payload,
        budget: runnerBudget(profile),
      }),
    );
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.turn");
    if (!gated.ok) return await this.fail(gated.error, token);
    const parsed = parseTurnResult(gated.value, profile.outputBytes);
    if (!parsed.ok) return await this.fail(parsed.error, token);
    if (parsed.value.kind === "trap") {
      return await this.fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_TRAP",
            "host-failure",
            "component.turn",
            ["a completed Component turn"],
            [`trap:${parsed.value.trapCode}`],
            "inspect the bounded diagnostic and restart only within the circuit breaker",
            this.context(),
            "bounded",
            "failed",
          ),
        ),
        token,
      );
    }
    if (
      parsed.value.instanceId !== this.admission.manifest.instanceId ||
      parsed.value.generation !== this.generation.toString()
    ) {
      return await this.fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_STALE",
            "stale-generation",
            "component.turn",
            [this.identityLabel()],
            [`${parsed.value.instanceId}@${parsed.value.generation}`],
            "discard stale runner output and restart the supervised instance",
            this.context(),
            "bounded",
            "failed",
          ),
        ),
        token,
      );
    }
    const outputAuthority = this.validateOutputAuthority(
      parsed.value.tasks,
      parsed.value.diagnostics.length,
    );
    if (!outputAuthority.ok) return await this.fail(outputAuthority.error, token);
    const usage = this.validateUsage(
      parsed.value.usage,
      parsed.value.outputBytes,
      parsed.value.diagnostics.length,
    );
    if (!usage.ok) return await this.fail(usage.error, token);
    const sceneMetrics = measureScene(parsed.value.scene);
    if (sceneMetrics.nodes > profile.sceneNodes || sceneMetrics.depth > profile.sceneDepth) {
      return await this.fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_RESOURCE_LIMIT",
            "resource-limit",
            "component.scene",
            [`sceneNodes<=${profile.sceneNodes}`, `sceneDepth<=${profile.sceneDepth}`],
            [`sceneNodes:${sceneMetrics.nodes}`, `sceneDepth:${sceneMetrics.depth}`],
            "reduce the complete candidate scene before retrying",
            this.context(),
            "bounded",
            "failed",
          ),
        ),
        token,
      );
    }
    const candidateRevision = sceneRevision(parsed.value.scene);
    if (candidateRevision === null) {
      return await this.fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_PROTOCOL_VIOLATION",
            "protocol-violation",
            "component.scene",
            ["a complete scene with a canonical revision"],
            ["invalid revision"],
            "send one current complete scene candidate",
            this.context(),
            "bounded",
            "failed",
          ),
        ),
        token,
      );
    }
    const tasks = this.validateTasks(parsed.value.tasks, candidateRevision);
    if (!tasks.ok) return await this.fail(tasks.error, token);
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.turn");
    const admitted = this.semanticHost.replaceScene(parsed.value.scene);
    if (!admitted.ok) {
      const stale =
        admitted.error.code === "SYTUI_STALE_GENERATION" ||
        admitted.error.code === "SYTUI_BASE_REVISION_MISMATCH";
      return await this.fail(
        failureError(
          componentFailure(
            stale ? "SYTUI_COMPONENT_STALE" : "SYTUI_COMPONENT_PROTOCOL_VIOLATION",
            stale ? "stale-generation" : "protocol-violation",
            "component.scene",
            admitted.error.expected,
            admitted.error.received,
            "send one current complete scene candidate that satisfies the SyTUI contract",
            this.context(),
            "bounded",
            "failed",
          ),
        ),
        token,
      );
    }
    const revision = admitted.value.revision.toString();
    this.cancelPendingForRevisionChange(revision);
    for (const task of tasks.value) this.pendingTasks.set(task.taskId, task);
    this.presentation = Object.freeze({
      kind: "scene",
      revision,
      scene: admitted.value.value,
    });
    return componentSuccess(
      Object.freeze({
        generation: this.generation.toString(),
        revision,
        sceneNodes: sceneMetrics.nodes,
        sceneDepth: sceneMetrics.depth,
        diagnostics: parsed.value.diagnostics,
        tasks: tasks.value,
      }),
    );
  }

  completeTask(value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return this.settleTask(value, "completed");
  }

  cancelTask(value: unknown): ComponentHostResult<ComponentTaskReceipt> {
    return this.settleTask(value, "cancelled");
  }

  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>> {
    return this.enqueueLifecycle((token) => this.restartOperation(token));
  }

  async restartOperation(
    token: LifecycleToken,
  ): Promise<ComponentHostResult<ComponentRestartReceipt>> {
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.restart");
    if (this.phase === "closed") return this.closedFailure("component.restart");
    if (this.closeRequested) return this.closePendingFailure("component.restart");
    if (this.phase === "breaker-open") return this.breakerFailure("component.restart");
    if (this.phase !== "failed") return this.stateFailure("component.restart", "failed");
    const limit = this.admission.manifest.resourceProfile.restartsPerMinute;
    if (this.restartAttempts >= limit) {
      this.openBreaker();
      return this.breakerFailure("component.restart");
    }
    this.restartAttempts += 1;
    const cleanupSucceeded = await this.stopRunner("restart");
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.restart");
    if (!cleanupSucceeded) {
      return componentFailure(
        "SYTUI_COMPONENT_RUNNER_DIED",
        "host-failure",
        "component.restart",
        ["runner cleanup acknowledgment"],
        ["cleanup failed"],
        "discard the isolated runner process and preserve the failed host state",
        this.context(),
        "never",
        "failed",
      );
    }
    this.generation += 1n;
    this.semanticHost = createSemanticHost(this.generation);
    this.clearTasks(false);
    this.presentation = EMPTY_PRESENTATION;
    this.phase = "stopped";
    const started = await this.startRunner(token);
    if (!started.ok) return started;
    return componentSuccess(
      Object.freeze({
        generation: this.generation.toString(),
        restartAttempts: this.restartAttempts,
      }),
    );
  }

  close(): Promise<ComponentHostResult<ComponentCloseReceipt>> {
    if (!this.closeRequested) {
      this.closeRequested = true;
      this.lifecycleEpoch += 1;
    }
    return this.enqueueLifecycle((token) => this.closeOperation(token));
  }

  async closeOperation(token: LifecycleToken): Promise<ComponentHostResult<ComponentCloseReceipt>> {
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.close");
    if (this.phase === "closed" && !this.runnerActive) {
      return componentSuccess(
        Object.freeze({ alreadyClosed: true, cleanupFailed: this.cleanupFailed }),
      );
    }
    this.clearTasks(true);
    const cleanupSucceeded = await this.stopRunner("close");
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.close");
    if (!cleanupSucceeded) {
      const breakerOpen = this.phase === "breaker-open";
      this.phase = breakerOpen ? "breaker-open" : "failed";
      this.presentation = failurePlaceholder(
        this.admission.manifest.instanceId,
        this.generation.toString(),
        "SYTUI_COMPONENT_RUNNER_DIED",
        breakerOpen,
        true,
      );
      return componentFailure(
        "SYTUI_COMPONENT_RUNNER_DIED",
        "host-failure",
        "component.close",
        ["runner cleanup acknowledgment"],
        ["cleanup failed"],
        "retry component.close after the isolated runner acknowledges cleanup",
        this.context(),
        "after-correction",
        "failed",
      );
    }
    this.phase = "closed";
    this.presentation = EMPTY_PRESENTATION;
    return componentSuccess(
      Object.freeze({ alreadyClosed: false, cleanupFailed: this.cleanupFailed }),
    );
  }

  async startRunner(token: LifecycleToken): Promise<ComponentHostResult<ComponentStartReceipt>> {
    const profile = this.admission.manifest.resourceProfile;
    this.runnerActive = true;
    const gated = await this.runGate(profile.hostCallMicros, () =>
      this.runner.start({
        worldRevision: COMPONENT_WORLD_REVISION,
        packageId: this.admission.manifest.packageId,
        installationId: this.admission.manifest.installationId,
        instanceId: this.admission.manifest.instanceId,
        generation: this.generation.toString(),
        imports: this.admission.grant.imports,
        capabilities: this.admission.grant.capabilities,
        budget: runnerBudget(profile),
      }),
    );
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.start");
    if (!gated.ok) return await this.fail(gated.error, token);
    const parsed = parseStartResult(gated.value, profile.outputBytes);
    if (!parsed.ok) return await this.fail(parsed.error, token);
    if (parsed.value.kind === "trap") {
      return await this.fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_TRAP",
            "host-failure",
            "component.start",
            ["a ready value-only Component instance"],
            [`trap:${parsed.value.trapCode}`],
            "repair the Component startup and restart within the circuit breaker",
            this.context(),
            "bounded",
            "failed",
          ),
        ),
        token,
      );
    }
    if (!sameStringSet(parsed.value.imports, this.admission.grant.imports)) {
      return await this.fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_IMPORT_DENIED",
            "security-refusal",
            "component.start",
            ["actual runner imports equal the admitted manifest imports"],
            [`actualImports:${parsed.value.imports.length}`],
            "refuse the artifact and inspect its actual Component imports",
            this.context(),
            "never",
            "failed",
          ),
        ),
        token,
      );
    }
    if (parsed.value.memoryBytes > profile.memoryBytes) {
      return await this.fail(
        failureError(
          componentFailure(
            "SYTUI_COMPONENT_RESOURCE_LIMIT",
            "resource-limit",
            "component.start",
            [`memoryBytes no greater than ${profile.memoryBytes}`],
            [`memoryBytes:${parsed.value.memoryBytes}`],
            "instantiate within the declared immutable resource profile",
            this.context(),
            "bounded",
            "failed",
          ),
        ),
        token,
      );
    }
    if (!this.isCurrentLifecycle(token)) return this.cancelled("component.start");
    this.phase = "running";
    this.presentation = EMPTY_PRESENTATION;
    return componentSuccess(
      Object.freeze({
        generation: this.generation.toString(),
        grantedCapabilities: this.admission.grant.capabilities,
        imports: this.admission.grant.imports,
      }),
    );
  }

  async runGate(
    limitMicros: number,
    operation: () => Promise<unknown>,
  ): Promise<ComponentHostResult<unknown>> {
    try {
      const result = await this.executionGate.run(limitMicros, operation);
      if (result.kind === "deadline") {
        return componentFailure(
          "SYTUI_COMPONENT_DEADLINE",
          "host-failure",
          "component.execute",
          [`completion within ${limitMicros} microseconds`],
          ["deadline"],
          "stop the runner and restart only within the circuit breaker",
          this.context(),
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
        this.context(),
        "bounded",
        "failed",
      );
    }
  }

  validateUsage(
    usage: RunnerUsage,
    outputBytes: number,
    diagnosticEvents: number,
  ): ComponentHostResult<null> {
    const profile = this.admission.manifest.resourceProfile;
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
      this.context(),
      "bounded",
      "failed",
    );
  }

  validateOutputAuthority(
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
        !this.admission.grant.capabilityScopes.some(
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
      this.context(),
      "never",
      "failed",
    );
  }

  validateTasks(
    tasks: readonly ComponentTaskRequest[],
    revision: string,
  ): ComponentHostResult<readonly ComponentTaskRequest[]> {
    const profile = this.admission.manifest.resourceProfile;
    if (tasks.length > profile.pendingTasks) {
      return componentFailure(
        "SYTUI_COMPONENT_RESOURCE_LIMIT",
        "resource-limit",
        "component.tasks",
        [`pendingTasks no greater than ${profile.pendingTasks}`],
        [`pendingTasks:${tasks.length}`],
        "reduce task requests in the complete turn output",
        this.context(),
        "bounded",
        "failed",
      );
    }
    const ids: string[] = [];
    for (const task of tasks) {
      if (
        task.instanceId !== this.admission.manifest.instanceId ||
        task.generation !== this.generation.toString() ||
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
          this.context(),
          "bounded",
          "failed",
        );
      }
      ids.push(task.taskId);
    }
    return componentSuccess(tasks);
  }
}
