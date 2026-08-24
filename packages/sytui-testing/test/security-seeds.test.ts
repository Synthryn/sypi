import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION } from "@sytui/spec";

import {
  createComponentSupervisor,
  type ComponentHostError,
  type ComponentHostResult,
  type ComponentSupervisor,
} from "../../sytui-extension-host/src/index.ts";
import {
  computeDeclarativePackageDigest,
  loadDeclarativePackage,
  type DeclarativeLoaderOptions,
  type DeclarativePackageResources,
} from "../../sytui-extension-sdk/src/index.ts";
import {
  DeterministicExecutionGate,
  HostileComponentRunner,
} from "../../sytui-extension-host/test/fixtures/hostile-component.ts";
import corpus from "./fixtures/adversarial-security-cases.json" with { type: "json" };

const REQUIRED_CLASSES = [
  "capability-race",
  "class-escalation",
  "control-injection",
  "digest-swap",
  "identity-confusion",
  "install-script",
  "license-notice",
  "provenance-mismatch",
  "resource-flood",
  "runner-death",
  "sbom-mismatch",
  "stale-generation",
] as const;
const SEMANTIC_HASH = "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26";
const SCENE_CASE = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (SCENE_CASE === undefined) throw new Error("canonical SceneSnapshot fixture is missing");
const BASE_SCENE: unknown = SCENE_CASE.value;

const RESOURCE_PROFILE = {
  profileId: "security.test:0.1",
  revision: "0.1" as const,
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
};

const DECLARATIVE_RESOURCES: DeclarativePackageResources = {
  themes: [
    {
      id: "default",
      mode: "adaptive",
      tokenSetId: "base",
      recipeIds: ["surface"],
      iconSetId: null,
      keymapId: null,
    },
  ],
  tokenSets: [{ id: "base", values: { text: "text" }, aliases: {} }],
  keymaps: [],
  recipes: [{ id: "surface", base: { background: "surface" }, variants: [] }],
  iconSets: [],
  sceneTemplates: [
    {
      id: "shell",
      root: {
        id: "root",
        kind: "view",
        text: null,
        label: "Shell",
        value: null,
        recipeId: "surface",
        children: [],
      },
    },
  ],
};

function resourceProfile(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return { ...RESOURCE_PROFILE, ...overrides };
}

function componentManifest(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    manifestRevision: "0.1",
    packageId: "security.component",
    artifactVersion: "1.0.0",
    artifactDigest: "a".repeat(64),
    contractId: "sytui.core",
    contractRevision: SYTUI_CORE_REVISION,
    semanticHash: "b".repeat(64),
    extensionApi: ">=0.4 <0.5",
    contributionId: "security.surface",
    installationId: "security.install",
    instanceId: "security.instance",
    displayName: "Security fixture",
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
    publisher: { name: "SyTUI security fixture", source: "https://example.test/sytui" },
    provenanceDigest: null,
    ...overrides,
  };
}

function componentPolicy(overrides: Readonly<Record<string, unknown>> = {}): unknown {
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
  runner: HostileComponentRunner,
  manifestValue: unknown = componentManifest(),
  policyValue: unknown = componentPolicy(),
): ComponentSupervisor {
  const result = createComponentSupervisor(
    manifestValue,
    policyValue,
    runner,
    new DeterministicExecutionGate(),
  );
  if (!result.ok) throw new Error(`unexpected admission failure: ${result.error.code}`);
  return result.value;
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

function completedTurn(
  sceneValue: unknown,
  options: Readonly<Record<string, unknown>> = {},
): unknown {
  return {
    kind: "completed",
    instanceId: "security.instance",
    generation: "1",
    scene: sceneValue,
    tasks: [],
    diagnostics: [{ level: "info", code: "security.ready", message: "ready" }],
    usage: { memoryBytes: 128, executionMicros: 100, hostCallMicros: 10, events: 1 },
    ...options,
  };
}

function dispatchInput(
  host: ComponentSupervisor,
  payload: unknown = { command: "refresh" },
): Readonly<Record<string, unknown>> {
  return {
    instanceId: host.snapshot.instanceId,
    generation: host.snapshot.generation,
    expectedRevision: host.snapshot.committedRevision,
    payload,
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectContractFailure(
  result: ReturnType<typeof loadDeclarativePackage>,
  codes: readonly string[],
): void {
  if (result.ok) throw new Error("expected a declarative boundary failure");
  expect(codes).toContain(result.error.code);
}

describe("SyTUI P4-03 adversarial security corpus", () => {
  it("keeps every required threat class and a closed deterministic seed shape", () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.contractRevision).toBe("0.1");
    expect(corpus.corpus.length).toBeGreaterThanOrEqual(REQUIRED_CLASSES.length);
    const ids = corpus.corpus.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    const classes = new Set(corpus.corpus.map((entry) => entry.class));
    for (const required of REQUIRED_CLASSES) expect(classes.has(required)).toBe(true);
    for (const seed of corpus.corpus) {
      expect(seed.id).toMatch(/^[a-z0-9-]+$/u);
      expect(seed.boundary).toMatch(/^[a-z0-9.-]+$/u);
      expect(seed.threat.length).toBeGreaterThan(0);
      expect(typeof seed.expected.stateMutation).toBe("boolean");
      expect(seed.expected.authority).toMatch(/^(?:unchanged|revoked)$/u);
    }
  });

  it("refuses Component class escalation, broad imports, and unpinned provenance", () => {
    const runner = new HostileComponentRunner();
    const escalated = requireFailure(
      createComponentSupervisor(
        componentManifest({ extensionClass: "library" }),
        componentPolicy(),
        runner,
        new DeterministicExecutionGate(),
      ),
    );
    expect(escalated.code).toBe("SYTUI_COMPONENT_INVALID_INPUT");

    const wasi = requireFailure(
      createComponentSupervisor(
        componentManifest({ imports: ["wasi:filesystem/read"] }),
        componentPolicy(),
        runner,
        new DeterministicExecutionGate(),
      ),
    );
    expect(wasi.code).toBe("SYTUI_COMPONENT_IMPORT_DENIED");

    const provenance = requireFailure(
      createComponentSupervisor(
        componentManifest({ provenanceDigest: "https://example.test/build" }),
        componentPolicy(),
        runner,
        new DeterministicExecutionGate(),
      ),
    );
    expect(provenance.code).toBe("SYTUI_COMPONENT_INVALID_INPUT");
    expect(runner.starts).toHaveLength(0);
  });

  it("rejects identity confusion and message floods before runner execution", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(
      runner,
      componentManifest({ resourceProfile: resourceProfile({ messageBytes: 64 }) }),
    );
    requireSuccess(await host.start());

    const stale = requireFailure(
      await host.dispatch({ ...dispatchInput(host), instanceId: "other.instance" }),
    );
    expect(stale.code).toBe("SYTUI_COMPONENT_STALE");
    const flooded = requireFailure(
      await host.dispatch(dispatchInput(host, { body: "x".repeat(256) })),
    );
    expect(flooded.code).toBe("SYTUI_COMPONENT_RESOURCE_LIMIT");
    expect(runner.turns).toHaveLength(0);
    expect(host.snapshot.phase).toBe("running");
  });

  it("revokes authority for capability races, control injection, and runner death", async () => {
    const capabilityRunner = new HostileComponentRunner();
    const capabilityHost = createHost(
      capabilityRunner,
      componentManifest({
        imports: ["sytui:diagnostics/write"],
        capabilityRequests: [
          { capability: "diagnostics.structured", required: true, scope: "instance" },
        ],
      }),
    );
    capabilityRunner.queueTurn(
      completedTurn(scene(), {
        tasks: [
          {
            taskId: "timer.race",
            kind: "timer",
            delayMicros: 1,
            instanceId: "security.instance",
            generation: "1",
            expectedRevision: "1",
          },
        ],
      }),
    );
    requireSuccess(await capabilityHost.start());
    const race = requireFailure(await capabilityHost.dispatch(dispatchInput(capabilityHost)));
    expect(race).toMatchObject({
      code: "SYTUI_COMPONENT_CAPABILITY_DENIED",
      class: "security-refusal",
      terminalOutcome: "failed",
    });
    expect(capabilityHost.snapshot.presentation).toMatchObject({ owner: "host" });

    const controlRunner = new HostileComponentRunner();
    const controlHost = createHost(controlRunner);
    controlRunner.queueTurn(
      completedTurn(scene(), {
        diagnostics: [{ level: "info", code: "bad", message: "bad\u001b[31m" }],
      }),
    );
    requireSuccess(await controlHost.start());
    const control = requireFailure(await controlHost.dispatch(dispatchInput(controlHost)));
    expect(control.code).toBe("SYTUI_COMPONENT_PROTOCOL_VIOLATION");
    expect(controlHost.snapshot.presentation).toMatchObject({ owner: "host" });

    const deadRunner = new HostileComponentRunner();
    const deadHost = createHost(deadRunner);
    requireSuccess(await deadHost.start());
    deadRunner.failTurn = true;
    const dead = requireFailure(await deadHost.dispatch(dispatchInput(deadHost)));
    expect(dead.code).toBe("SYTUI_COMPONENT_RUNNER_DIED");
    expect(deadHost.snapshot.presentation).toMatchObject({ owner: "host" });
  });

  it("rejects declarative class, digest, capability, license, and provenance swaps", () => {
    const packageValue = {
      manifest: {
        manifestRevision: "0.1",
        packageId: "security.declarative",
        artifactVersion: "1.0.0",
        artifactDigest: computeDeclarativePackageDigest(DECLARATIVE_RESOURCES),
        contractId: "sytui.core",
        contractRevision: SYTUI_CORE_REVISION,
        semanticHash: SEMANTIC_HASH,
        contributionId: "security.theme",
        displayName: "Security theme",
        extensionClass: "declarative",
        capabilityRequests: [{ capability: "mouse", required: true, scope: "input" }],
        resourceProfile: RESOURCE_PROFILE,
        stateSchemaRevision: "0",
        platforms: ["universal"],
        licenseExpression: "MIT",
        publisher: { name: "SyTUI security fixture", source: "https://example.test/sytui" },
        provenanceDigest: null,
      },
      source: { kind: "bundled" },
      resources: DECLARATIVE_RESOURCES,
    };
    const options: DeclarativeLoaderOptions = {
      platform: "darwin",
      profile: "security.test:0.1",
      capabilities: ["mouse"],
    };

    expect(
      loadDeclarativePackage(
        { ...packageValue, manifest: { ...packageValue.manifest, extensionClass: "component" } },
        options,
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        {
          ...packageValue,
          resources: {
            ...DECLARATIVE_RESOURCES,
            tokenSets: [{ id: "base", values: { text: "changed" }, aliases: {} }],
          },
        },
        options,
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
    expect(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: { ...packageValue.manifest, licenseExpression: "file://local" },
        },
        options,
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    const provenanceResult = loadDeclarativePackage(
      {
        ...packageValue,
        manifest: { ...packageValue.manifest, provenanceDigest: "https://example.test/build" },
      },
      options,
    );
    expectContractFailure(provenanceResult, [
      "SYTUI_MANIFEST_MALFORMED",
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    ]);
    const capabilityResult = loadDeclarativePackage(
      {
        ...packageValue,
        manifest: {
          ...packageValue.manifest,
          capabilityRequests: [
            { capability: "mouse", required: true, scope: "input" },
            { capability: "mouse", required: false, scope: "input" },
          ],
        },
      },
      options,
    );
    expectContractFailure(capabilityResult, [
      "SYTUI_MANIFEST_MALFORMED",
      "SYTUI_CROSS_REFERENCE_INVALID",
    ]);
  });
});
