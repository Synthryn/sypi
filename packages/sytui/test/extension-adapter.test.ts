import { describe, expect, it } from "vitest";

import {
  createSytuiExtensionAdapter,
  type SytuiAdapterResult,
  type SytuiExtensionAdapter,
  type SytuiExtensionAdapterOptions,
} from "../src/index.ts";

const RESOURCE_PROFILE = Object.freeze({
  profileId: "sytui.extension-test:0.1",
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
});

function manifest(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    manifestRevision: "0.1",
    packageId: "sytui.extension-test",
    artifactVersion: "1.0.0",
    artifactDigest: "a".repeat(64),
    contractId: "sytui.core",
    contractRevision: "0.8",
    semanticHash: "b".repeat(64),
    extensionApi: ">=0.4 <0.5",
    contributionId: "sytui.extension-test.surface",
    installationId: "sytui.extension-test.install",
    instanceId: "sytui.extension-test.instance",
    displayName: "SyTUI extension test",
    extensionClass: "component",
    imports: [],
    capabilityRequests: [],
    resourceProfile: RESOURCE_PROFILE,
    stateSchemaRevision: "0",
    platforms: ["universal"],
    licenseExpression: "MIT",
    publisher: { name: "SyTUI test", source: "https://example.test/sytui" },
    provenanceDigest: null,
    ...overrides,
  };
}

function policy(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    importAllowlist: [],
    supportedCapabilities: [],
    applicationCapabilities: [],
    userCapabilities: [],
    resourceLimits: RESOURCE_PROFILE,
    extensionApiVersion: "0.4",
    ...overrides,
  };
}

function runtime(): Pick<SytuiExtensionAdapterOptions, "runner" | "executionGate"> & {
  readonly starts: number;
} {
  let starts = 0;
  return {
    get starts(): number {
      return starts;
    },
    runner: {
      start: async () => {
        starts += 1;
        return Promise.resolve({ kind: "ready", memoryBytes: 1, imports: [] });
      },
      turn: () => Promise.resolve({ kind: "trap", trapCode: "unused" }),
      stop: () => Promise.resolve(undefined),
      forceDispose: () => undefined,
    },
    executionGate: {
      run: async (_limitMicros, operation) => ({
        kind: "completed" as const,
        value: await operation(),
      }),
    },
  };
}

function requireAdapter(result: SytuiAdapterResult<SytuiExtensionAdapter>): SytuiExtensionAdapter {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("public extension takeover adapter", () => {
  it("refuses malformed admission before starting an extension", () => {
    const host = runtime();
    const result = createSytuiExtensionAdapter({
      manifest: null,
      policy: null,
      ...host,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_INVALID_INPUT", redacted: true },
    });
    expect(host.starts).toBe(0);
  });

  it("refuses incompatible APIs and unavailable required capabilities", () => {
    const incompatible = createSytuiExtensionAdapter({
      manifest: manifest({ extensionApi: ">=0.5 <0.6" }),
      policy: policy(),
      ...runtime(),
    });
    expect(incompatible).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_API_UNSUPPORTED", redacted: true },
    });

    const unavailable = createSytuiExtensionAdapter({
      manifest: manifest({
        capabilityRequests: [{ capability: "task.timer", required: true, scope: "instance" }],
      }),
      policy: policy(),
      ...runtime(),
    });
    expect(unavailable).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_CAPABILITY_DENIED", redacted: true },
    });
  });

  it("serializes lifecycle ownership and refuses calls after close", async () => {
    const host = runtime();
    const result = createSytuiExtensionAdapter({
      manifest: manifest(),
      policy: policy(),
      ...host,
    });
    const adapter = requireAdapter(result);

    expect((await adapter.start()).ok).toBe(true);
    expect(host.starts).toBe(1);
    expect((await adapter.close()).ok).toBe(true);
    expect(adapter.snapshot.phase).toBe("closed");
    const afterClose = await adapter.dispatch({
      instanceId: "sytui.extension-test.instance",
      generation: "1",
      expectedRevision: null,
      payload: { command: "ignored" },
    });
    expect(afterClose).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    });
    expect((await adapter.close()).ok).toBe(true);
  });

  it("closes on the caller-owned abort signal", async () => {
    const controller = new AbortController();
    const result = createSytuiExtensionAdapter({
      manifest: manifest(),
      policy: policy(),
      signal: controller.signal,
      ...runtime(),
    });
    const adapter = requireAdapter(result);

    controller.abort();
    await adapter.close();
    expect(adapter.snapshot.phase).toBe("closed");
  });
});
