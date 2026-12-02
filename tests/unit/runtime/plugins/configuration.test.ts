import { expect, it } from "vitest";
import {
  decodePluginHostFrame,
  encodePluginHostFrame,
} from "../../../../packages/protocol/src/plugin-host-codec.ts";
import { type PluginHostRequest } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import type { ProfilePluginSettings } from "../../../../packages/runtime/src/profiles/plugin-packages.ts";

function profileFixture(profileId: string, hostSettings: readonly ProfilePluginSettings[]) {
  return {
    profileId,
    sections: {
      pluginConfiguration: {
        values: { hostSettings: hostSettings.map((entry) => ({ ...entry })) },
      },
    },
  };
}

function owner(): EffectOccurrenceInput {
  return {
    instance: {
      runtimeId: "runtime",
      instanceId: "instance",
      profileId: "original",
      generation: "generation",
      configRevision: "admitted-revision",
      stateNamespace: "state",
      package: {
        origin: "local:web",
        id: "web",
        digest: "reviewed",
        version: { major: 0, minor: 1, patch: 0 },
      },
    },
    configRevision: "admitted-revision",
    purpose: "invocation",
    admittedConfig: null,
    registryLease: "lease",
    operationId: "operation",
    runId: "run",
    permissionMode: "declared",
    requestedCapabilities: [],
    permissionCeiling: [],
    deadline: 100,
  };
}

it("configuration read returns only the original package snapshot and refuses stale occurrences", () => {
  let now = 0;
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: false }) },
    {},
    () => now,
  );
  const own = { destinationId: "original-destination" };
  const profile = {
    profileId: "original",
    sections: {
      authReferences: { values: { credential: "never-disclose-credential" } },
      pluginConfiguration: {
        values: {
          hostSettings: [
            { origin: "local:web", packageId: "web", value: own },
            { origin: "other:origin", packageId: "web", value: { secret: "foreign-package" } },
          ],
        },
      },
    },
  };
  try {
    const occurrenceId = ledger.issue({ ...owner(), admittedConfig: profile });
    const params = { instanceId: "instance", occurrenceId };
    own.destinationId = "later-destination";
    const first = ledger.readConfiguration(params);
    expect(first).toEqual({
      ...params,
      configRevision: "admitted-revision",
      configuration: { destinationId: "original-destination" },
    });
    if (!first.configuration || typeof first.configuration !== "object")
      throw new Error("missing package settings");
    Reflect.set(first.configuration, "destinationId", "caller-mutation");
    expect(ledger.readConfiguration(params).configuration).toEqual({
      destinationId: "original-destination",
    });
    expect(() => ledger.readConfiguration({ ...params, instanceId: "another-instance" })).toThrow(
      "stale-instance",
    );
    now = 100;
    expect(() => ledger.readConfiguration(params)).toThrow("deadline-exceeded");
    now = 0;
    ledger.close(occurrenceId);
    expect(() => ledger.readConfiguration(params)).toThrow("stale-instance");
    const current = ledger.issue({ ...owner(), admittedConfig: profile });
    ledger.fenceInstance("instance");
    expect(() =>
      ledger.readConfiguration({ instanceId: "instance", occurrenceId: current }),
    ).toThrow("stale-instance");
  } finally {
    ledger.closeAll();
  }
});

it("configuration read rejects mixed profile identity and malformed namespaces beside unconfigured control", () => {
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: false }) },
    {},
    () => 0,
  );
  const read = (admittedConfig: EffectOccurrenceInput["admittedConfig"]) => {
    const occurrenceId = ledger.issue({ ...owner(), admittedConfig });
    try {
      return ledger.readConfiguration({ instanceId: "instance", occurrenceId });
    } finally {
      ledger.close(occurrenceId);
    }
  };
  expect(read(null).configuration).toBeNull();
  const entry = { origin: "local:web", packageId: "web", value: { destinationId: "own" } };
  expect(read(profileFixture("original", [entry])).configuration).toEqual({ destinationId: "own" });
  expect(() => read(profileFixture("another-profile", [entry]))).toThrow(
    "invalid admitted plugin settings",
  );
  expect(() => read(profileFixture("original", [entry, entry]))).toThrow(
    "invalid admitted plugin settings",
  );
  expect(() =>
    read(profileFixture("original", [{ ...entry, value: { destinationId: "界".repeat(3000) } }])),
  ).toThrow("invalid admitted plugin settings");
  expect(
    read(profileFixture("original", [{ ...entry, origin: "another-origin" }])).configuration,
  ).toBeNull();
});

it("configuration channel requires negotiated support and forbids caller namespace selection", () => {
  const request: PluginHostRequest = {
    jsonrpc: "2.0",
    id: "p:read",
    method: "host.configuration.read",
    params: { instanceId: "instance", occurrenceId: "occurrence" },
  };
  const selected = {
    direction: "plugin-to-host",
    protocol: { major: 1, minor: 1 },
    features: ["host.supervision.v1", "host.configuration.v1"],
  } as const;
  const frame = encodePluginHostFrame(request, selected);
  expect(decodePluginHostFrame(frame, selected)).toEqual(request);
  expect(() =>
    decodePluginHostFrame(frame, { ...selected, features: ["host.supervision.v1"] }),
  ).toThrow("invalid plugin host frame");
  const foreign = new TextEncoder().encode(
    `${JSON.stringify({ ...request, params: { ...request.params, packageId: "foreign" } })}\n`,
  );
  expect(() => decodePluginHostFrame(foreign, selected)).toThrow("invalid plugin host frame");
});
