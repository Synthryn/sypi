import { expect, it } from "vitest";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";

const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1", "contribution.portable.v1", "contribution.metadata.v1"],
  interactions: ["text"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
};
const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const instance = {
  runtimeId: "runtime",
  instanceId: "instance",
  profileId: "profile",
  configRevision: "config",
  generation: "generation",
  stateNamespace: "state",
  package: {
    origin: "fixture",
    id: "presentation",
    digest: "digest",
    version: { major: 1, minor: 0, patch: 0 },
  },
};

function setup(clock: { at: number }) {
  const registry = new ContributionRegistry("hook-publish", mode);
  const descriptor: ContributionDescriptor = {
    kind: "notification",
    contributionId: "notice",
    severity: "info",
    fallback: { kind: "text", text: "Notice" },
  };
  const described = registry.describe(
    { instanceId: instance.instanceId, generation: instance.generation, package: instance.package },
    [descriptor],
    {
      instanceId: instance.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor }],
    },
  );
  if (described.status !== "described") throw new Error(described.reason);
  const record = registry.discover()[0];
  if (!record) throw new Error("missing registration");
  const backend = new PluginPresentationBackend(
    registry,
    mode,
    () => true,
    () => clock.at,
  );
  const network = {
    capMs: 1000,
    async prepare() {
      throw new Error("a hook must not reach the network");
    },
  };
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "presentation.publish": backend, "network.request": network },
    () => 0,
    mode,
  );
  let operation = 0;
  /** One hook invocation: its own operation, as every model request is. */
  const hook = () => {
    const operationId = `operation-${++operation}`;
    const occurrenceId = ledger.issue({
      instance,
      identity,
      operationId,
      runId: "run",
      permissionMode: "declared",
      requestedCapabilities: ["presentation.publish"],
      permissionCeiling: ["presentation.publish"],
      hook: true,
      deadline: 10000,
      purpose: "invocation",
      admittedConfig: {},
      registryLease: "lease",
    });
    const publish = async () => {
      const admitted = ledger.admit({
        instanceId: instance.instanceId,
        occurrenceId,
        remainingMs: 1000,
        effect: {
          kind: "presentation.publish",
          registrationId: record.registrationId,
          expectedRevision: record.revision,
          delivery: {
            kind: "notification",
            target: { identity, operationId },
            execution: {
              profileId: instance.profileId,
              generation: instance.generation,
              configRevision: instance.configRevision,
              runId: "run",
            },
            key: record.key,
            severity: "info",
            text: "Notice",
          },
        },
      });
      return ledger.execute({
        instanceId: instance.instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        actionRevision: admitted.actionRevision,
        remainingMs: 1000,
      });
    };
    const request = () =>
      ledger.admit({
        instanceId: instance.instanceId,
        occurrenceId,
        remainingMs: 1000,
        effect: {
          kind: "network.request",
          destinationId: "d",
          destinationRevision: "r",
          method: "GET",
          headers: {},
          body: "",
        } as never,
      });
    return { publish, network: request, close: () => ledger.close(occurrenceId) };
  };
  return { hook, backend };
}

it("a hook publishes, and a network request from the same hook is refused", async () => {
  const { hook, backend } = setup({ at: 0 });
  const first = hook();
  expect(await first.publish()).toMatchObject({ status: "completed", effects: "known" });
  expect(backend.snapshot()).toHaveLength(1);
  expect(first.network).toThrow("not-authorized");
});

it("a hook's publishes are rate limited per window, then allowed again", async () => {
  const clock = { at: 0 };
  const { hook } = setup(clock);
  for (let i = 0; i < 20; i++)
    expect(await hook().publish()).toMatchObject({ status: "completed" });
  expect(await hook().publish()).toMatchObject({ status: "refused", reason: "limit-exceeded" });
  clock.at = 10_001;
  expect(await hook().publish()).toMatchObject({ status: "completed" });
});

it("hooks outlast the retained notifications: the oldest delivery of the registration is replaced", async () => {
  const clock = { at: 0 };
  const { hook, backend } = setup(clock);
  for (let i = 0; i < 140; i++) {
    clock.at = i * 10_001;
    const invocation = hook();
    expect(await invocation.publish()).toMatchObject({ status: "completed" });
    invocation.close();
  }
  expect(backend.snapshot()).toHaveLength(16);
});
