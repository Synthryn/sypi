import canonicalValues from "../../spec/sytui/canonical-values.json" with { type: "json" };
import {
  createComponentSupervisor,
  type ComponentHostResult,
  type ComponentSupervisor,
} from "../../packages/sytui-extension-host/src/index.ts";
import {
  computeDeclarativePackageDigest,
  loadDeclarativePackage,
  type DeclarativePackageResources,
} from "../../packages/sytui-extension-sdk/src/index.ts";
import {
  DeterministicExecutionGate,
  HostileComponentRunner,
} from "../../packages/sytui-extension-host/test/fixtures/hostile-component.ts";
import corpus from "../../packages/sytui-testing/test/fixtures/adversarial-security-cases.json" with { type: "json" };

declare const process: Readonly<{
  argv: readonly string[];
  stdout: Readonly<{ write(value: string): boolean }>;
}>;

type Outcome = Readonly<{
  outcome: "rejected" | "failed" | "accepted";
  code: string;
  stateMutation: boolean;
  authority: "unchanged" | "revoked" | "granted";
}>;

const RESOURCE_PROFILE = {
  profileId: "security.test:0.1",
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
} as const;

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

const SCENE_CASE = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (SCENE_CASE === undefined) throw new Error("canonical SceneSnapshot fixture is missing");
const BASE_SCENE: unknown = SCENE_CASE.value;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordField(value: unknown, key: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw new Error(`security fixture ${key} container is malformed`);
  const field = value[key];
  if (!isRecord(field)) throw new Error(`security fixture ${key} value is malformed`);
  return field;
}

function componentOutcome(result: ComponentHostResult<unknown>): Outcome {
  if (result.ok) {
    return {
      outcome: "accepted",
      code: "SYTUI_COMPONENT_ACCEPTED",
      stateMutation: true,
      authority: "granted",
    };
  }
  const failed = result.error.terminalOutcome === "failed";
  return {
    outcome: failed ? "failed" : "rejected",
    code: result.error.code,
    stateMutation: failed,
    authority: failed ? "revoked" : "unchanged",
  };
}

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
    contractRevision: "0.2",
    semanticHash: "b".repeat(64),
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
  payload: Readonly<Record<string, unknown>> = { command: "refresh" },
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

function declarativePackage(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    manifest: {
      manifestRevision: "0.1",
      packageId: "security.declarative",
      artifactVersion: "1.0.0",
      artifactDigest: computeDeclarativePackageDigest(DECLARATIVE_RESOURCES),
      contractId: "sytui.core",
      contractRevision: "0.2",
      semanticHash: "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26",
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
    ...overrides,
  };
}

const DECLARATIVE_OPTIONS = {
  platform: "darwin",
  profile: "security.test:0.1",
  capabilities: ["mouse"],
} as const;

async function componentCase(id: string): Promise<Outcome> {
  if (id === "class-escalation-component") {
    const result = createComponentSupervisor(
      componentManifest({ extensionClass: "library" }),
      componentPolicy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    return componentOutcome(result);
  }
  if (id === "identity-confusion-manifest") {
    const result = createComponentSupervisor(
      componentManifest({ packageId: "security/component" }),
      componentPolicy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    return componentOutcome(result);
  }
  if (id === "digest-swap-artifact") {
    const result = createComponentSupervisor(
      componentManifest({ artifactDigest: "not-a-digest" }),
      componentPolicy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    return componentOutcome(result);
  }
  if (id === "control-injection-name") {
    const result = createComponentSupervisor(
      componentManifest({ displayName: "Security\u001b[31m fixture" }),
      componentPolicy(),
      new HostileComponentRunner(),
      new DeterministicExecutionGate(),
    );
    return componentOutcome(result);
  }
  if (id === "identity-confusion-dispatch") {
    const host = createHost(new HostileComponentRunner());
    await host.start();
    return componentOutcome(
      await host.dispatch(
        dispatchInput(host, { command: "refresh" }, { instanceId: "other.instance" }),
      ),
    );
  }
  if (id === "stale-generation-input") {
    const host = createHost(new HostileComponentRunner());
    await host.start();
    return componentOutcome(
      await host.dispatch(dispatchInput(host, { command: "refresh" }, { generation: "0" })),
    );
  }
  if (id === "resource-flood-message") {
    const host = createHost(
      new HostileComponentRunner(),
      componentManifest({ resourceProfile: resourceProfile({ messageBytes: 64 }) }),
    );
    await host.start();
    return componentOutcome(await host.dispatch(dispatchInput(host, { body: "x".repeat(256) })));
  }

  const runner = new HostileComponentRunner();
  let host: ComponentSupervisor;
  if (id === "capability-race-task") {
    host = createHost(
      runner,
      componentManifest({
        imports: ["sytui:diagnostics/write"],
        capabilityRequests: [
          { capability: "diagnostics.structured", required: true, scope: "instance" },
        ],
      }),
    );
    runner.queueTurn(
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
    await host.start();
    return componentOutcome(await host.dispatch(dispatchInput(host)));
  }
  if (id === "resource-flood-scene") {
    host = createHost(
      runner,
      componentManifest({ resourceProfile: resourceProfile({ sceneNodes: 1 }) }),
    );
    runner.queueTurn(completedTurn(scene()));
    await host.start();
    return componentOutcome(await host.dispatch(dispatchInput(host)));
  }
  if (id === "control-injection-diagnostic") {
    host = createHost(runner);
    runner.queueTurn(
      completedTurn(scene(), {
        diagnostics: [{ level: "info", code: "bad", message: "bad\u001b[31m" }],
      }),
    );
    await host.start();
    return componentOutcome(await host.dispatch(dispatchInput(host)));
  }
  if (id === "stale-generation-output") {
    host = createHost(runner);
    runner.queueTurn(completedTurn(scene(), { generation: "0" }));
    await host.start();
    return componentOutcome(await host.dispatch(dispatchInput(host)));
  }
  if (id === "runner-death-turn") {
    host = createHost(runner);
    await host.start();
    runner.failTurn = true;
    return componentOutcome(await host.dispatch(dispatchInput(host)));
  }
  if (id === "runner-death-cleanup") {
    host = createHost(runner);
    await host.start();
    runner.failStop = true;
    return componentOutcome(await host.close());
  }
  throw new Error(`unsupported Component security case ${id}`);
}

function sdkCase(id: string): Outcome {
  if (id === "class-escalation-declarative" || id === "identity-confusion-manifest") {
    const packageOverrides =
      id === "identity-confusion-manifest"
        ? { packageId: "security/component" }
        : { extensionClass: "component" };
    const manifest = recordField(declarativePackage(), "manifest");
    const result = loadDeclarativePackage(
      declarativePackage({ manifest: { ...manifest, ...packageOverrides } }),
      DECLARATIVE_OPTIONS,
    );
    return result.ok
      ? {
          outcome: "accepted",
          code: "SYTUI_PACKAGE_ACCEPTED",
          stateMutation: true,
          authority: "granted",
        }
      : {
          outcome: "rejected",
          code: result.error.code,
          stateMutation: false,
          authority: "unchanged",
        };
  }
  if (id === "digest-swap-resources") {
    const resources = recordField(declarativePackage(), "resources");
    const value = declarativePackage({
      resources: {
        ...resources,
        tokenSets: [{ id: "base", values: { text: "changed" }, aliases: {} }],
      },
    });
    const result = loadDeclarativePackage(value, DECLARATIVE_OPTIONS);
    return result.ok
      ? {
          outcome: "accepted",
          code: "SYTUI_PACKAGE_ACCEPTED",
          stateMutation: true,
          authority: "granted",
        }
      : {
          outcome: "rejected",
          code: result.error.code,
          stateMutation: false,
          authority: "unchanged",
        };
  }
  if (id === "license-invalid-expression") {
    const manifest = recordField(declarativePackage(), "manifest");
    const result = loadDeclarativePackage(
      declarativePackage({ manifest: { ...manifest, licenseExpression: "file://local" } }),
      DECLARATIVE_OPTIONS,
    );
    return result.ok
      ? {
          outcome: "accepted",
          code: "SYTUI_PACKAGE_ACCEPTED",
          stateMutation: true,
          authority: "granted",
        }
      : {
          outcome: "rejected",
          code: result.error.code,
          stateMutation: false,
          authority: "unchanged",
        };
  }
  if (id === "provenance-unpinned-reference") {
    const manifest = recordField(declarativePackage(), "manifest");
    const result = loadDeclarativePackage(
      declarativePackage({
        manifest: { ...manifest, provenanceDigest: "https://example.test/build" },
      }),
      DECLARATIVE_OPTIONS,
    );
    return result.ok
      ? {
          outcome: "accepted",
          code: "SYTUI_PACKAGE_ACCEPTED",
          stateMutation: true,
          authority: "granted",
        }
      : {
          outcome: "rejected",
          code: result.error.code,
          stateMutation: false,
          authority: "unchanged",
        };
  }
  throw new Error(`unsupported SDK security case ${id}`);
}

async function execute(id: string): Promise<Outcome> {
  if (
    id === "class-escalation-declarative" ||
    id === "identity-confusion-manifest" ||
    id === "digest-swap-resources" ||
    id === "license-invalid-expression" ||
    id === "provenance-unpinned-reference"
  ) {
    return sdkCase(id);
  }
  return componentCase(id);
}

const idIndex = process.argv.indexOf("--case-id");
const id = idIndex < 0 ? undefined : process.argv[idIndex + 1];
if (
  id === undefined ||
  !Array.isArray(corpus.corpus) ||
  !corpus.corpus.some((entry) => entry.id === id)
) {
  throw new Error("--case-id must identify a corpus entry");
}
const observed = await execute(id);
process.stdout.write(`${JSON.stringify({ caseId: id, observed })}\n`);
