import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { SYTUI_CORE_REVISION } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import {
  componentFailure,
  createComponentSupervisor,
  type ComponentExecutionGate,
  type ComponentHostError,
  type ComponentHostResult,
  type ComponentSupervisor,
  type ComponentTaskRequest,
} from "../src/index.ts";
import {
  DeterministicExecutionGate,
  DeferredComponentRunner,
  HostileComponentRunner,
  StopDeadlineExecutionGate,
} from "./fixtures/hostile-component.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("canonical SceneSnapshot fixture is missing");
const BASE_SCENE: unknown = sceneCase.value;

function resourceProfile(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    profileId: "component.test:0.1",
    revision: "0.1",
    memoryBytes: 4096,
    stackBytes: 1024,
    executionMicros: 1000,
    hostCallMicros: 500,
    messageBytes: 4096,
    sceneNodes: 8,
    sceneDepth: 8,
    pendingTasks: 2,
    eventsPerSecond: 8,
    outputBytes: 100_000,
    terminalOperations: 0,
    writeBoundaries: 0,
    persistentStateBytes: 0,
    restartsPerMinute: 2,
    ...overrides,
  };
}

function manifest(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    manifestRevision: "0.1",
    packageId: "example.component",
    artifactVersion: "1.0.0",
    artifactDigest: "a".repeat(64),
    contractId: "sytui.core",
    contractRevision: SYTUI_CORE_REVISION,
    semanticHash: "b".repeat(64),
    extensionApi: ">=0.4 <0.5",
    contributionId: "example.surface",
    installationId: "install.test",
    instanceId: "instance.test",
    displayName: "Example component",
    extensionClass: "component",
    imports: ["sytui:diagnostics/write", "sytui:task/timer"],
    capabilityRequests: [
      { capability: "diagnostics.structured", required: true, scope: "instance" },
      { capability: "task.timer", required: true, scope: "instance" },
    ],
    resourceProfile: resourceProfile(),
    stateSchemaRevision: "0",
    platforms: ["universal"],
    licenseExpression: "MIT",
    publisher: { name: "Example", source: "https://example.test/sytui" },
    provenanceDigest: null,
    ...overrides,
  };
}

function manifestWithoutExtensionApi(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  const candidate = manifest(overrides);
  if (!isRecord(candidate)) throw new Error("manifest fixture is malformed");
  return Object.fromEntries(Object.entries(candidate).filter(([key]) => key !== "extensionApi"));
}

function policy(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    importAllowlist: [
      { importId: "sytui:diagnostics/write", capability: "diagnostics.structured" },
      { importId: "sytui:task/timer", capability: "task.timer" },
    ],
    supportedCapabilities: ["diagnostics.structured", "task.timer"],
    applicationCapabilities: ["diagnostics.structured", "task.timer"],
    userCapabilities: ["diagnostics.structured", "task.timer"],
    resourceLimits: resourceProfile({
      memoryBytes: 8192,
      stackBytes: 2048,
      executionMicros: 2000,
      hostCallMicros: 1000,
      messageBytes: 8192,
      sceneNodes: 16,
      sceneDepth: 16,
      pendingTasks: 4,
      eventsPerSecond: 16,
      outputBytes: 200_000,
      restartsPerMinute: 4,
    }),
    ...overrides,
  };
}

function createHost(
  runner: HostileComponentRunner | DeferredComponentRunner,
  gate: ComponentExecutionGate = new DeterministicExecutionGate(),
  manifestValue: unknown = manifest(),
  policyValue: unknown = policy(),
): ComponentSupervisor {
  return requireSuccess(createComponentSupervisor(manifestValue, policyValue, runner, gate));
}

function requireSuccess<Value>(result: ComponentHostResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected Component failure: ${result.error.code}`);
  return result.value;
}

function requireFailure(result: ComponentHostResult<unknown>): ComponentHostError {
  if (result.ok) throw new Error("expected Component failure");
  return result.error;
}

function scene(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  if (!isRecord(BASE_SCENE)) throw new Error("canonical SceneSnapshot fixture is malformed");
  return { ...BASE_SCENE, ...overrides };
}

function task(
  generation = "1",
  expectedRevision = "1",
  taskId = "timer.one",
): ComponentTaskRequest {
  return {
    taskId,
    kind: "timer",
    delayMicros: 100,
    instanceId: "instance.test",
    generation,
    expectedRevision,
  };
}

function completedTurn(
  sceneValue: unknown,
  options: Readonly<{
    readonly generation?: string;
    readonly tasks?: readonly ComponentTaskRequest[];
    readonly usage?: Readonly<Record<string, number>>;
    readonly diagnostics?: readonly unknown[];
  }> = {},
): unknown {
  return {
    kind: "completed",
    instanceId: "instance.test",
    generation: options.generation ?? "1",
    scene: sceneValue,
    tasks: options.tasks ?? [],
    diagnostics: options.diagnostics ?? [
      { level: "info", code: "component.ready", message: "ready" },
    ],
    usage: options.usage ?? {
      memoryBytes: 128,
      executionMicros: 100,
      hostCallMicros: 10,
      events: 1,
    },
  };
}

function dispatchInput(
  host: ComponentSupervisor,
  payload: unknown = { command: "refresh" },
  overrides: Readonly<Record<string, unknown>> = {},
): unknown {
  return {
    instanceId: host.snapshot.instanceId,
    generation: host.snapshot.generation,
    expectedRevision: host.snapshot.committedRevision,
    payload,
    ...overrides,
  };
}

function taskSettlement(host: ComponentSupervisor, taskId = "timer.one"): unknown {
  return {
    taskId,
    instanceId: host.snapshot.instanceId,
    generation: host.snapshot.generation,
    expectedRevision: host.snapshot.committedRevision,
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function flushLifecycle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("SyTUI supervised Component test host", () => {
  it("linearizes concurrent starts without duplicating runner startup", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);

    const first = host.start();
    const second = host.start();
    await flushLifecycle();

    expect(runner.starts).toHaveLength(1);
    runner.resolveStart();

    expect(requireSuccess(await first).generation).toBe("1");
    expect(requireFailure(await second)).toMatchObject({
      code: "SYTUI_COMPONENT_INVALID_STATE",
      operation: "component.start",
      received: ["running"],
    });
    expect(host.snapshot.phase).toBe("running");
  });

  it("keeps concurrent close requests idempotent while stopping once", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    requireSuccess(await host.start());

    const first = host.close();
    const second = host.close();

    expect(await first).toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: false },
    });
    expect(await second).toEqual({
      ok: true,
      value: { alreadyClosed: true, cleanupFailed: false },
    });
    expect(runner.stops).toHaveLength(1);
    expect(host.snapshot.phase).toBe("closed");
  });

  it("discards a deferred start result when close supersedes it", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);

    const starting = host.start();
    await flushLifecycle();
    const closing = host.close();
    runner.resolveStart();

    expect(requireFailure(await starting)).toMatchObject({
      code: "SYTUI_COMPONENT_CANCELLED",
      operation: "component.start",
      terminalOutcome: "cancelled",
    });
    expect(requireSuccess(await closing)).toEqual({
      alreadyClosed: false,
      cleanupFailed: false,
    });
    expect(runner.stops).toHaveLength(1);
    expect(host.snapshot.phase).toBe("closed");
  });

  it("discards a deferred turn result when close supersedes it", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);
    const starting = host.start();
    await flushLifecycle();
    runner.resolveStart();
    requireSuccess(await starting);

    const turning = host.dispatch(dispatchInput(host));
    await flushLifecycle();
    expect(runner.turns).toHaveLength(1);
    const closing = host.close();
    runner.resolveTurn(completedTurn(scene()));

    expect(requireFailure(await turning)).toMatchObject({
      code: "SYTUI_COMPONENT_CANCELLED",
      operation: "component.turn",
      terminalOutcome: "cancelled",
    });
    expect(requireSuccess(await closing)).toEqual({
      alreadyClosed: false,
      cleanupFailed: false,
    });
    expect(host.snapshot).toMatchObject({ phase: "closed", committedRevision: null });
  });

  it("serializes dispatches and rejects the queued stale input before a second runner call", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);
    const starting = host.start();
    await flushLifecycle();
    runner.resolveStart();
    requireSuccess(await starting);

    const input = dispatchInput(host);
    const first = host.dispatch(input);
    const second = host.dispatch(input);
    await flushLifecycle();
    expect(runner.turns).toHaveLength(1);
    runner.resolveTurn(completedTurn(scene()));

    expect(requireSuccess(await first).revision).toBe("1");
    expect(requireFailure(await second)).toMatchObject({
      code: "SYTUI_COMPONENT_STALE",
      operation: "component.turn",
    });
    expect(runner.turns).toHaveLength(1);
    expect(host.snapshot).toMatchObject({ phase: "running", committedRevision: "1" });
  });

  it("does not invoke queued dispatches after a close supersedes the active turn", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);
    const starting = host.start();
    await flushLifecycle();
    runner.resolveStart();
    requireSuccess(await starting);

    const input = dispatchInput(host);
    const first = host.dispatch(input);
    const second = host.dispatch(input);
    await flushLifecycle();
    expect(runner.turns).toHaveLength(1);
    const closing = host.close();
    runner.resolveTurn(completedTurn(scene()));

    expect(requireFailure(await first).code).toBe("SYTUI_COMPONENT_CANCELLED");
    expect(requireFailure(await second).code).toBe("SYTUI_COMPONENT_CANCELLED");
    expect(requireSuccess(await closing).alreadyClosed).toBe(false);
    expect(runner.turns).toHaveLength(1);
    expect(host.snapshot.phase).toBe("closed");
  });

  it("does not let close race a restart back into a running phase", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);
    const starting = host.start();
    await flushLifecycle();
    runner.resolveStart();
    requireSuccess(await starting);

    const turning = host.dispatch(dispatchInput(host));
    await flushLifecycle();
    runner.resolveTurn({ kind: "trap", trapCode: "guest.race" });
    expect(requireFailure(await turning).code).toBe("SYTUI_COMPONENT_TRAP");

    const restarting = host.restart();
    await flushLifecycle();
    expect(runner.starts).toHaveLength(2);
    const closing = host.close();
    runner.resolveStart();

    expect(requireFailure(await restarting)).toMatchObject({
      code: "SYTUI_COMPONENT_CANCELLED",
      operation: "component.start",
      terminalOutcome: "cancelled",
    });
    expect(requireSuccess(await closing)).toEqual({
      alreadyClosed: false,
      cleanupFailed: false,
    });
    expect(host.snapshot).toMatchObject({ phase: "closed", generation: "2" });
    expect(runner.stops).toHaveLength(2);
  });

  it("returns bounded redacted typed errors", () => {
    const failure = requireFailure(
      componentFailure(
        "SYTUI_COMPONENT_INVALID_INPUT",
        "invalid-input",
        "component.test",
        ["safe\u0000text"],
        ["access_token=do-not-expose"],
        "remove the invalid field",
      ),
    );

    expect(failure).toMatchObject({
      code: "SYTUI_COMPONENT_INVALID_INPUT",
      class: "invalid-input",
      expected: ["safe�text"],
      received: ["<redacted>"],
      redacted: true,
      terminalOutcome: "rejected",
    });
  });

  it("admits only the exact capability intersection and passes bounded startup authority", async () => {
    const runner = new HostileComponentRunner();
    const gate = new DeterministicExecutionGate();
    const host = createHost(runner, gate);

    const receipt = requireSuccess(await host.start());

    expect(receipt).toEqual({
      generation: "1",
      grantedCapabilities: ["diagnostics.structured", "task.timer"],
      imports: ["sytui:diagnostics/write", "sytui:task/timer"],
    });
    expect(runner.starts[0]).toMatchObject({
      worldRevision: "0.1",
      instanceId: "instance.test",
      generation: "1",
      budget: { memoryBytes: 4096 },
    });
    expect(runner.starts[0]?.budget).not.toHaveProperty("terminalOperations");
    expect(gate.limits).toEqual([500]);
  });

  it("denies broad WASI imports before runner startup", () => {
    const runner = new HostileComponentRunner();
    const result = createComponentSupervisor(
      manifest({ imports: ["wasi:filesystem/read"] }),
      policy(),
      runner,
      new DeterministicExecutionGate(),
    );

    expect(requireFailure(result)).toMatchObject({
      code: "SYTUI_COMPONENT_IMPORT_DENIED",
      class: "security-refusal",
      terminalOutcome: "rejected",
    });
    expect(runner.starts).toHaveLength(0);
  });

  it("denies a required capability missing from any policy layer", () => {
    const runner = new HostileComponentRunner();
    const result = createComponentSupervisor(
      manifest(),
      policy({ userCapabilities: ["diagnostics.structured"] }),
      runner,
      new DeterministicExecutionGate(),
    );

    expect(requireFailure(result)).toMatchObject({
      code: "SYTUI_COMPONENT_CAPABILITY_DENIED",
      class: "unavailable-capability",
      terminalOutcome: "unavailable",
    });
  });

  it("denies unknown manifest capabilities before runner startup", () => {
    const unknown = "unknown.power";
    const result = createComponentSupervisor(
      manifest({
        imports: [],
        capabilityRequests: [{ capability: unknown, required: true, scope: "instance" }],
      }),
      policy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );

    expect(requireFailure(result)).toMatchObject({
      code: "SYTUI_COMPONENT_CAPABILITY_DENIED",
      class: "security-refusal",
    });
  });

  it("refuses missing, malformed, and incompatible extension API declarations", () => {
    const missing = createComponentSupervisor(
      manifestWithoutExtensionApi(),
      policy({ requireExtensionApi: false }),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    expect(requireFailure(missing)).toMatchObject({
      code: "SYTUI_COMPONENT_API_RANGE_MISSING",
      class: "contract-mismatch",
      remedy: "publish the Component with an extensionApi range before loading it",
    });

    const malformed = createComponentSupervisor(
      manifest({ extensionApi: "~0.4" }),
      policy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    expect(requireFailure(malformed)).toMatchObject({
      code: "SYTUI_COMPONENT_API_RANGE_INVALID",
      class: "invalid-input",
    });

    const malformedType = createComponentSupervisor(
      manifest({ extensionApi: null }),
      policy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    expect(requireFailure(malformedType)).toMatchObject({
      code: "SYTUI_COMPONENT_API_RANGE_INVALID",
      operation: "component.compatibility",
    });

    const incompatible = createComponentSupervisor(
      manifest({ extensionApi: ">=0.5 <0.6" }),
      policy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    expect(requireFailure(incompatible)).toMatchObject({
      code: "SYTUI_COMPONENT_API_UNSUPPORTED",
      class: "contract-mismatch",
      remedy:
        "publish the Component for this host API range or select a compatible SyTUI host build",
    });
  });

  it("allows a missing range only inside an explicit legacy compatibility window", () => {
    const host = createComponentSupervisor(
      manifestWithoutExtensionApi(),
      policy({
        legacyExtensionApiCompatibility: { expiresAt: "2099-01-01T00:00:00.000Z" },
      }),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
      { nowEpochMs: Date.parse("2025-01-01T00:00:00.000Z") },
    );

    expect(requireSuccess(host)).toBeDefined();
  });

  it("rejects a legacy compatibility window after its explicit expiry", () => {
    const result = createComponentSupervisor(
      manifestWithoutExtensionApi(),
      policy({
        legacyExtensionApiCompatibility: { expiresAt: "2025-01-01T00:00:00.000Z" },
      }),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
      { nowEpochMs: Date.parse("2025-01-02T00:00:00.000Z") },
    );

    expect(requireFailure(result)).toMatchObject({
      code: "SYTUI_COMPONENT_API_RANGE_MISSING",
      remedy:
        "publish the Component with an extensionApi range before the legacy compatibility window expires",
    });
  });

  it("rejects malformed legacy compatibility policy values", () => {
    const result = createComponentSupervisor(
      manifestWithoutExtensionApi(),
      policy({ legacyExtensionApiCompatibility: { expiresAt: "tomorrow" } }),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );

    expect(requireFailure(result)).toMatchObject({
      code: "SYTUI_COMPONENT_INVALID_INPUT",
      operation: "component.policy",
    });
  });

  it("admits a Component only when its API range includes the host version", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(
      runner,
      new DeterministicExecutionGate(),
      manifest({ extensionApi: ">=0.4 <0.5" }),
      policy({ requireExtensionApi: true }),
    );

    expect(requireSuccess(await host.start())).toMatchObject({ generation: "1" });
  });

  it("does not let a valid scope satisfy a required capability at another scope", () => {
    const result = createComponentSupervisor(
      manifest({
        imports: [],
        capabilityRequests: [
          { capability: "task.timer", required: true, scope: "global" },
          { capability: "task.timer", required: false, scope: "instance" },
        ],
      }),
      policy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );

    expect(requireFailure(result)).toMatchObject({
      code: "SYTUI_COMPONENT_CAPABILITY_DENIED",
      class: "unavailable-capability",
      expected: ["task.timer"],
    });
  });

  it("refuses built-in imports requested outside their instance scope", () => {
    const runner = new HostileComponentRunner();
    const result = createComponentSupervisor(
      manifest({
        capabilityRequests: [{ capability: "task.timer", required: true, scope: "global" }],
        imports: ["sytui:task/timer"],
      }),
      policy(),
      runner,
      new DeterministicExecutionGate(),
    );

    expect(requireFailure(result)).toMatchObject({
      code: "SYTUI_COMPONENT_CAPABILITY_DENIED",
      class: "security-refusal",
    });
    expect(runner.starts).toHaveLength(0);
  });

  it("rechecks actual runner imports against the admitted manifest", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    runner.queueStart({
      kind: "ready",
      memoryBytes: 64,
      imports: ["sytui:diagnostics/write", "wasi:filesystem/read"],
    });

    const failure = requireFailure(await host.start());

    expect(failure).toMatchObject({
      code: "SYTUI_COMPONENT_IMPORT_DENIED",
      class: "security-refusal",
      terminalOutcome: "failed",
    });
    expect(runner.stops).toEqual([
      { instanceId: "instance.test", generation: "1", reason: "failure" },
    ]);
  });

  it("rejects profiles that request persistence, terminal authority, or excessive resources", () => {
    const terminalResult = createComponentSupervisor(
      manifest({ resourceProfile: resourceProfile({ terminalOperations: 1 }) }),
      policy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    const memoryResult = createComponentSupervisor(
      manifest({ resourceProfile: resourceProfile({ memoryBytes: 16_384 }) }),
      policy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );

    expect(requireFailure(terminalResult).code).toBe("SYTUI_COMPONENT_INVALID_INPUT");
    expect(requireFailure(memoryResult).code).toBe("SYTUI_COMPONENT_RESOURCE_LIMIT");
  });

  it("commits one complete scene and admits bounded timer tasks and diagnostics", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    runner.queueTurn(completedTurn(scene(), { tasks: [task()] }));
    requireSuccess(await host.start());

    const receipt = requireSuccess(await host.dispatch(dispatchInput(host)));

    expect(receipt).toMatchObject({
      generation: "1",
      revision: "1",
      sceneNodes: 5,
      sceneDepth: 3,
      diagnostics: [{ level: "info", code: "component.ready", message: "ready" }],
      tasks: [{ taskId: "timer.one", expectedRevision: "1" }],
    });
    expect(host.snapshot).toMatchObject({
      phase: "running",
      committedRevision: "1",
      pendingTasks: 1,
      presentation: { kind: "scene", revision: "1" },
    });
  });

  it("rejects task or diagnostic output without its current effective capability", async () => {
    const diagnosticRunner = new HostileComponentRunner();
    const diagnosticHost = createHost(
      diagnosticRunner,
      new DeterministicExecutionGate(),
      manifest({
        imports: ["sytui:task/timer"],
        capabilityRequests: [{ capability: "task.timer", required: true, scope: "instance" }],
      }),
    );
    diagnosticRunner.queueTurn(completedTurn(scene()));
    requireSuccess(await diagnosticHost.start());

    const diagnosticFailure = requireFailure(
      await diagnosticHost.dispatch(dispatchInput(diagnosticHost)),
    );

    const taskRunner = new HostileComponentRunner();
    const taskHost = createHost(
      taskRunner,
      new DeterministicExecutionGate(),
      manifest({
        imports: ["sytui:diagnostics/write"],
        capabilityRequests: [
          { capability: "diagnostics.structured", required: true, scope: "instance" },
        ],
      }),
    );
    taskRunner.queueTurn(completedTurn(scene(), { tasks: [task()], diagnostics: [] }));
    requireSuccess(await taskHost.start());

    const taskFailure = requireFailure(await taskHost.dispatch(dispatchInput(taskHost)));

    expect(diagnosticFailure).toMatchObject({
      code: "SYTUI_COMPONENT_CAPABILITY_DENIED",
      class: "security-refusal",
    });
    expect(taskFailure).toMatchObject({
      code: "SYTUI_COMPONENT_CAPABILITY_DENIED",
      class: "security-refusal",
    });
  });

  it("gives every task exactly one terminal cancellation or completion", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    runner.queueTurn(completedTurn(scene(), { tasks: [task()] }));
    requireSuccess(await host.start());
    requireSuccess(await host.dispatch(dispatchInput(host)));

    const cancelled = requireSuccess(host.cancelTask(taskSettlement(host)));
    const repeated = requireFailure(host.completeTask(taskSettlement(host)));

    expect(cancelled).toEqual({ taskId: "timer.one", outcome: "cancelled" });
    expect(repeated.code).toBe("SYTUI_COMPONENT_TASK_TERMINAL");
    expect(host.snapshot.pendingTasks).toBe(0);
    expect(host.snapshot.terminalTasks).toEqual([{ taskId: "timer.one", outcome: "cancelled" }]);
  });

  it("rejects stale input without invoking or failing the current runner", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    runner.queueTurn(completedTurn(scene()));
    requireSuccess(await host.start());
    requireSuccess(await host.dispatch(dispatchInput(host)));

    const stale = requireFailure(
      await host.dispatch(dispatchInput(host, {}, { expectedRevision: null })),
    );

    expect(stale.code).toBe("SYTUI_COMPONENT_STALE");
    expect(runner.turns).toHaveLength(1);
    expect(host.snapshot).toMatchObject({ phase: "running", committedRevision: "1" });
  });

  it("rejects stale runner output and replaces guest interaction with a host placeholder", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    runner.queueTurn(completedTurn(scene({ sessionGeneration: "2" })));
    requireSuccess(await host.start());

    const stale = requireFailure(await host.dispatch(dispatchInput(host)));

    expect(stale.code).toBe("SYTUI_COMPONENT_STALE");
    expect(host.snapshot).toMatchObject({
      phase: "failed",
      presentation: {
        kind: "component-failure-placeholder",
        owner: "host",
        message: "component unavailable",
        restart: "available",
      },
    });
    expect(runner.stops).toEqual([
      { instanceId: "instance.test", generation: "1", reason: "failure" },
    ]);
  });

  it("rejects oversized input before execution and leaves the instance running", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(
      runner,
      new DeterministicExecutionGate(),
      manifest({ resourceProfile: resourceProfile({ messageBytes: 128 }) }),
    );
    requireSuccess(await host.start());

    const failure = requireFailure(
      await host.dispatch(dispatchInput(host, { body: "x".repeat(512) })),
    );

    expect(failure.code).toBe("SYTUI_COMPONENT_RESOURCE_LIMIT");
    expect(runner.turns).toHaveLength(0);
    expect(host.snapshot.phase).toBe("running");
  });

  it("turns traps into typed failure and a host-owned placeholder", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    runner.queueTurn(completedTurn(scene(), { tasks: [task()] }));
    runner.queueTurn({ kind: "trap", trapCode: "guest.unreachable" });
    requireSuccess(await host.start());
    requireSuccess(await host.dispatch(dispatchInput(host)));

    const failure = requireFailure(await host.dispatch(dispatchInput(host)));

    expect(failure).toMatchObject({ code: "SYTUI_COMPONENT_TRAP", terminalOutcome: "failed" });
    expect(host.snapshot.presentation).toMatchObject({
      kind: "component-failure-placeholder",
      code: "SYTUI_COMPONENT_TRAP",
    });
    expect(host.snapshot.terminalTasks).toEqual([{ taskId: "timer.one", outcome: "cancelled" }]);
  });

  it("rejects scene and task floods before committing failed guest state", async () => {
    const sceneRunner = new HostileComponentRunner();
    const sceneHost = createHost(
      sceneRunner,
      new DeterministicExecutionGate(),
      manifest({ resourceProfile: resourceProfile({ sceneNodes: 4 }) }),
    );
    sceneRunner.queueTurn(completedTurn(scene()));
    requireSuccess(await sceneHost.start());
    const sceneFailure = requireFailure(await sceneHost.dispatch(dispatchInput(sceneHost)));

    const taskRunner = new HostileComponentRunner();
    const taskHost = createHost(
      taskRunner,
      new DeterministicExecutionGate(),
      manifest({ resourceProfile: resourceProfile({ pendingTasks: 1 }) }),
    );
    taskRunner.queueTurn(completedTurn(scene(), { tasks: [task(), task("1", "1", "timer.two")] }));
    requireSuccess(await taskHost.start());
    const taskFailure = requireFailure(await taskHost.dispatch(dispatchInput(taskHost)));

    expect(sceneFailure.code).toBe("SYTUI_COMPONENT_RESOURCE_LIMIT");
    expect(sceneHost.snapshot.committedRevision).toBeNull();
    expect(taskFailure.code).toBe("SYTUI_COMPONENT_RESOURCE_LIMIT");
    expect(taskHost.snapshot.committedRevision).toBeNull();
  });

  it("enforces injected deadlines without ambient time or running the overdue turn", async () => {
    const runner = new HostileComponentRunner();
    const gate = new DeterministicExecutionGate([false, true]);
    const host = createHost(runner, gate);
    requireSuccess(await host.start());

    const failure = requireFailure(await host.dispatch(dispatchInput(host)));

    expect(failure.code).toBe("SYTUI_COMPONENT_DEADLINE");
    expect(gate.limits).toEqual([500, 1000, 500]);
    expect(runner.turns).toHaveLength(0);
    expect(host.snapshot.phase).toBe("failed");
  });

  it("turns runner death into a typed failure and host-owned placeholder", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    requireSuccess(await host.start());
    runner.failTurn = true;

    const failure = requireFailure(await host.dispatch(dispatchInput(host)));

    expect(failure).toMatchObject({
      code: "SYTUI_COMPONENT_RUNNER_DIED",
      class: "host-failure",
      terminalOutcome: "failed",
    });
    expect(host.snapshot).toMatchObject({
      phase: "failed",
      presentation: { kind: "component-failure-placeholder", owner: "host" },
    });
  });

  it("rejects hostile accessor output without invoking guest getters", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    let getterInvoked = false;
    const hostile = {};
    Object.defineProperty(hostile, "kind", {
      enumerable: true,
      get: () => {
        getterInvoked = true;
        return "completed";
      },
    });
    runner.queueTurn(hostile);
    requireSuccess(await host.start());

    const failure = requireFailure(await host.dispatch(dispatchInput(host)));

    expect(failure.code).toBe("SYTUI_COMPONENT_INVALID_INPUT");
    expect(getterInvoked).toBe(false);
    expect(host.snapshot.presentation).toMatchObject({ owner: "host" });
  });

  it("terminates measured resource floods and opens the breaker after bounded restarts", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(
      runner,
      new DeterministicExecutionGate(),
      manifest({ resourceProfile: resourceProfile({ restartsPerMinute: 1 }) }),
    );
    runner.queueTurn(
      completedTurn(scene(), {
        usage: { memoryBytes: 8192, executionMicros: 100, hostCallMicros: 10, events: 1 },
      }),
    );
    requireSuccess(await host.start());
    const firstFailure = requireFailure(await host.dispatch(dispatchInput(host)));
    const restarted = requireSuccess(await host.restart());
    runner.queueTurn({ kind: "trap", trapCode: "guest.repeated" });
    const secondFailure = requireFailure(await host.dispatch(dispatchInput(host)));
    const deniedRestart = requireFailure(await host.restart());

    expect(firstFailure.code).toBe("SYTUI_COMPONENT_RESOURCE_LIMIT");
    expect(restarted).toEqual({ generation: "2", restartAttempts: 1 });
    expect(secondFailure.code).toBe("SYTUI_COMPONENT_TRAP");
    expect(deniedRestart.code).toBe("SYTUI_COMPONENT_BREAKER_OPEN");
    expect(host.snapshot).toMatchObject({
      phase: "breaker-open",
      generation: "2",
      restartAttempts: 1,
      presentation: { restart: "breaker-open" },
    });
  });

  it("retries failed close cleanup before entering the closed terminal state", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    requireSuccess(await host.start());
    runner.failStop = true;

    const failure = requireFailure(await host.close());
    const repeatedFailure = requireFailure(await host.close());

    expect(failure.code).toBe("SYTUI_COMPONENT_RUNNER_DIED");
    expect(repeatedFailure.code).toBe("SYTUI_COMPONENT_RUNNER_DIED");
    expect(runner.stops).toHaveLength(2);
    expect(runner.forcedDisposals).toEqual(runner.stops);
    expect(host.snapshot).toMatchObject({ phase: "failed", cleanupFailed: true });

    runner.failStop = false;
    const recovered = requireSuccess(await host.close());

    expect(recovered).toEqual({ alreadyClosed: false, cleanupFailed: true });
    expect(runner.stops).toHaveLength(3);
    expect(host.snapshot).toMatchObject({ phase: "closed", cleanupFailed: true });
    expect(requireSuccess(await host.close())).toEqual({
      alreadyClosed: true,
      cleanupFailed: true,
    });
  });

  it("forces disposal when runner stop misses its cleanup deadline", async () => {
    const runner = new HostileComponentRunner();
    const gate = new StopDeadlineExecutionGate();
    const host = createHost(runner, gate);
    requireSuccess(await host.start());
    runner.neverStop = true;

    const closed = requireSuccess(await host.close());

    expect(closed).toEqual({ alreadyClosed: false, cleanupFailed: true });
    expect(runner.stops).toHaveLength(1);
    expect(runner.forcedDisposals).toEqual(runner.stops);
    expect(gate.limits).toEqual([500, 500]);
    expect(host.snapshot).toMatchObject({ phase: "closed", cleanupFailed: true });
  });

  it("preserves automatic task cancellation receipts across failed close retries", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    runner.queueTurn(completedTurn(scene(), { tasks: [task()] }));
    requireSuccess(await host.start());
    requireSuccess(await host.dispatch(dispatchInput(host)));
    runner.failStop = true;

    const firstFailure = requireFailure(await host.close());
    const repeatedFailure = requireFailure(await host.close());

    expect(firstFailure.code).toBe("SYTUI_COMPONENT_RUNNER_DIED");
    expect(repeatedFailure.code).toBe("SYTUI_COMPONENT_RUNNER_DIED");
    expect(host.snapshot).toMatchObject({
      phase: "failed",
      pendingTasks: 0,
      terminalTasks: [{ taskId: "timer.one", outcome: "cancelled" }],
      presentation: { restart: "close-pending" },
    });

    runner.failStop = false;
    requireSuccess(await host.close());
    expect(host.snapshot.terminalTasks).toEqual([{ taskId: "timer.one", outcome: "cancelled" }]);
  });

  it("does not report clean close after failure cleanup fails", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    requireSuccess(await host.start());
    runner.failTurn = true;
    runner.failStop = true;

    const executionFailure = requireFailure(await host.dispatch(dispatchInput(host)));
    const closingFailure = requireFailure(await host.close());

    expect(executionFailure.code).toBe("SYTUI_COMPONENT_RUNNER_DIED");
    expect(host.snapshot).toMatchObject({ phase: "failed", cleanupFailed: true });
    expect(closingFailure).toMatchObject({
      code: "SYTUI_COMPONENT_RUNNER_DIED",
      operation: "component.close",
      terminalOutcome: "failed",
    });
    expect(runner.stops).toHaveLength(2);

    runner.failStop = false;
    expect(await host.close()).toEqual({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: true },
    });
    expect(host.snapshot.phase).toBe("closed");
  });
});
