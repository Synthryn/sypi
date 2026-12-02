import { realpathSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import type {
  ContributionMode,
  ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";
import { pluginToolFixture } from "../../../helpers/plugin-tools.ts";

it("declared command dispatch preserves owner while stale and undeclared calls refuse", async () => {
  const root = realpathSync(await mkdtemp(join(realpathSync(tmpdir()), "sypi-dispatch-")));
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const registry = new ContributionRegistry("dispatch", mode);
  const generations = new PluginGenerationRegistry();
  const dispatcher = new PluginCommandDispatcher(registry, generations);
  const handler = { id: "command", inputContract: "command-v1", outputContract: "json-v1" };
  const command: ContributionDescriptor = {
    kind: "command",
    contributionId: "declared",
    name: "declared",
    description: "Declared command",
    handler,
    placement: { surface: "command-palette", position: 0 },
  };
  const instance = {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "original",
    configRevision: "config",
    generation: "one",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: "route",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  await activatePluginFixture(root, instance, [command], [handler], generations);
  let selectedProfile = "original";
  let entered!: (owner: EffectOccurrenceInput) => void;
  // The project targets ES2022, without Promise.withResolvers.
  const callbackEntered = new Promise<EffectOccurrenceInput>((resolve) => {
    entered = resolve;
  });
  let effects = 0;
  const state = new PrivateEffectState(join(root, "private"), join(root, "workspace"));
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "state.read": {
        capMs: 10000,
        async prepare(effect, context) {
          const slot = await state.prepare(effect, context);
          return {
            async dispatch() {
              const value = await slot.dispatch();
              effects++;
              entered(context.occurrence);
              return value;
            },
            release: () => slot.release(),
          };
        },
      },
    },
    undefined,
    mode,
  );
  const scope = {
    runtimeId: "runtime",
    historyId: "history",
    sessionId: "session",
    profileId: "original",
    configRevision: "config",
    generation: instance.generation,
    runId: "control",
    operationId: "control",
  };
  const capture = (deadline: number): EffectOccurrenceInput => ({
    instance,
    operationId: null,
    runId: null,
    permissionMode: "declared",
    requestedCapabilities: [],
    permissionCeiling: [],
    deadline,
    purpose: "initialization",
    admittedConfig: {},
    registryLease: "control",
  });
  let host: ProcessPluginHost | undefined;
  try {
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
        "route",
        JSON.stringify(instance.package),
        JSON.stringify([command]),
        JSON.stringify(mode),
        registry.revision,
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance,
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      ledger: new PluginHostReservationModel(),
      effects: ledger,
      events: new PluginEventPublisher(),
      contributionMode: mode,
      generations,
      contributions: {
        registry,
        reviewed: [command],
        eligible: () => selectedProfile === "original",
        associated: () => true,
      },
      captureOccurrence: (operationScope, deadline) =>
        operationScope.operationId === "control"
          ? capture(deadline)
          : dispatcher.captureOccurrence(instance, operationScope, deadline, {
              permissionMode: "declared",
              requestedCapabilities: ["state.read"],
            }),
      captureObservation: (_params, deadline) => ({ ...capture(deadline), purpose: "observation" }),
    });
    await host.ready;
    await host.invoke("barrier", scope, handler, "barrier");
    dispatcher.bind({ host, instance, eligible: () => selectedProfile === "original" });
    const record = registry.discover()[0];
    if (!record) throw new Error("declared command did not register");
    const owner = {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      profileId: "original",
      configRevision: "config",
      clientId: "client",
      submissionId: "submission",
      admittedConfig: { frozen: true },
      permissionCeiling: ["state.read" as const],
    };
    expect(() =>
      dispatcher.invoke({ registrationId: "missing", expectedRevision: "missing" }, {}, owner),
    ).toThrow("undeclared-contribution");
    expect(() =>
      dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: "stale" },
        {},
        owner,
      ),
    ).toThrow("revision-conflict");
    const admitted = dispatcher.invoke(
      { registrationId: record.registrationId, expectedRevision: record.revision },
      { hold: true },
      owner,
    );
    const original = await callbackEntered;
    expect(original.instance.profileId).toBe("original");
    expect(original.admittedConfig).toEqual({ frozen: true });
    selectedProfile = "replacement";
    const next = { revision: "two", packages: [] };
    generations.commit(next, [], () => next);
    expect(generations.drainStatus(instance.generation).references["invocation"]).toBeGreaterThan(
      0,
    );
    expect(() =>
      dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {},
        { ...owner, submissionId: "next", profileId: selectedProfile },
      ),
    ).toThrow("revision-conflict");
    await host.invoke("release", scope, handler, "release");
    const result = await admitted.completed;
    expect(result).toMatchObject({
      status: "completed",
      output: {
        scope: {
          profileId: "original",
          generation: instance.generation,
          operationId: admitted.operationId,
        },
      },
    });
    expect(effects).toBe(1);
    expect(generations.drainStatus(instance.generation).references["invocation"]).toBe(0);
  } finally {
    const cleanup = host ? (await host.shutdown("failed")).cleanup.status : "not_started";
    expect(["complete", "not_started"]).toContain(cleanup);
    expect(generations.drainStatus(instance.generation).drained).toBe(true);
    makePluginFixtureWritable(root);
    await rm(root, { recursive: true, force: true });
  }
}, 10000);

it.each([
  ["historyId", "run"],
  ["sessionId", "run"],
  ["historyId", "session"],
  ["sessionId", "session"],
] as const)(
  "presentation refuses a different %s beside the authenticated %s target",
  async (field, owner) => {
    const mode: ContributionMode = {
      protocol: { major: 1, minor: 1 },
      features: [
        "contribution.registry.v1",
        "contribution.portable.v1",
        "contribution.metadata.v1",
      ],
      interactions: ["text"],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
    };
    const registry = new ContributionRegistry("presentation", mode);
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
    const descriptor: ContributionDescriptor = {
      kind: "notification",
      contributionId: "notice",
      severity: "info",
      fallback: { kind: "text", text: "Notice" },
    };
    const described = registry.describe(
      {
        instanceId: instance.instanceId,
        generation: instance.generation,
        package: instance.package,
      },
      [descriptor],
      {
        instanceId: instance.instanceId,
        expectedRegistryRevision: registry.revision,
        mutations: [{ kind: "add", descriptor }],
      },
    );
    if (described.status !== "described") throw new Error(described.reason);
    const record = registry.discover()[0];
    if (!record) throw new Error("missing presentation registration");
    const backend = new PluginPresentationBackend(registry, mode, () => true);
    const ledger = new PluginEffectLedger(
      { current: () => ({ epoch: 0, allowed: true }) },
      { "presentation.publish": backend },
      () => 0,
      mode,
    );
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const occurrenceId = ledger.issue({
      instance,
      identity,
      operationId: owner === "run" ? "operation" : null,
      runId: owner === "run" ? "run" : null,
      permissionMode: "declared",
      requestedCapabilities: ["presentation.publish"],
      permissionCeiling: ["presentation.publish"],
      deadline: 10000,
      purpose: "invocation",
      admittedConfig: {},
      registryLease: "lease",
    });
    const publish = async (target: typeof identity, expectedRevision = record.revision) => {
      const admitted = ledger.admit({
        instanceId: instance.instanceId,
        occurrenceId,
        remainingMs: 1000,
        effect: {
          kind: "presentation.publish",
          registrationId: record.registrationId,
          expectedRevision,
          delivery: {
            kind: "notification",
            target: { identity: target, operationId: owner === "run" ? "operation" : null },
            execution: {
              profileId: instance.profileId,
              generation: instance.generation,
              configRevision: instance.configRevision,
              runId: owner === "run" ? "run" : null,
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
    expect(await publish({ ...identity, [field]: "another" })).toMatchObject({
      status: "refused",
      effects: "none",
      reason: "stale-scope",
    });
    expect(backend.snapshot()).toEqual([]);
    const first = await publish(identity);
    expect(first).toMatchObject({
      status: "completed",
      effects: "known",
      value: { status: "accepted", revision: expect.any(String), deliveryId: expect.any(String) },
    });
    const value = first.value;
    if (
      !value ||
      typeof value !== "object" ||
      !("revision" in value) ||
      typeof value["revision"] !== "string"
    )
      throw new Error("missing issued view revision");
    const second = await publish(identity, value["revision"]);
    expect(second).toMatchObject({ status: "completed", effects: "known" });
    expect(second.value).not.toEqual(first.value);
    expect(await publish(identity, value["revision"])).toMatchObject({
      status: "refused",
      reason: "revision-conflict",
      effects: "none",
    });
    expect(backend.snapshot()).toHaveLength(1);
  },
);

it("presentation releases withdrawn owners beyond capacity and notifies subscribers", async () => {
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1", "contribution.portable.v1"],
    interactions: ["text"],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const registry = new ContributionRegistry("retirement", mode);
  let eligible = true;
  const backend = new PluginPresentationBackend(registry, mode, () => eligible);
  let changes = 0;
  backend.subscribe(() => changes++);
  const descriptor: ContributionDescriptor = {
    kind: "notification",
    contributionId: "notice",
    severity: "info",
    fallback: { kind: "text", text: "Notice" },
  };
  for (let cycle = 0; cycle < 130; cycle++) {
    eligible = true;
    const instance = {
      runtimeId: "runtime",
      instanceId: `instance-${cycle}`,
      profileId: "profile",
      configRevision: "config",
      generation: `generation-${cycle}`,
      stateNamespace: "state",
      package: {
        origin: "fixture",
        id: "presentation",
        digest: "digest",
        version: { major: 1, minor: 0, patch: 0 },
      },
    };
    const owner = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      package: instance.package,
    };
    expect(
      registry.describe(owner, [descriptor], {
        instanceId: instance.instanceId,
        expectedRegistryRevision: registry.revision,
        mutations: [{ kind: "add", descriptor }],
      }).status,
    ).toBe("described");
    const record = registry.discover()[0];
    if (!record) throw new Error("missing registration");
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const slot = await backend.prepare(
      {
        kind: "presentation.publish",
        registrationId: record.registrationId,
        expectedRevision: record.revision,
        delivery: {
          kind: "notification",
          target: { identity, operationId: null },
          execution: {
            profileId: "profile",
            configRevision: "config",
            generation: instance.generation,
            runId: null,
          },
          key: record.key,
          severity: "info",
          text: "Notice",
        },
      },
      {
        occurrence: {
          instance,
          identity,
          operationId: null,
          runId: null,
          permissionMode: "declared",
          requestedCapabilities: ["presentation.publish"],
          permissionCeiling: ["presentation.publish"],
          deadline: 10000,
          purpose: "invocation",
          admittedConfig: {},
          registryLease: "lease",
        },
        occurrenceId: "occurrence",
        actionId: "action",
        actionRevision: "revision",
        signal: new AbortController().signal,
        deadline: 10000,
        assertCurrent() {},
      },
    );
    expect(await slot.dispatch()).toMatchObject({ status: "accepted" });
    await Promise.resolve();
    expect(backend.snapshot()).toHaveLength(1);
    const before = changes;
    const withdrawal = cycle % 5;
    if (withdrawal === 0) registry.detachOwner(owner);
    else if (withdrawal === 4) {
      eligible = false;
      backend.retire();
    } else {
      const replacement = { ...descriptor, fallback: { kind: "text" as const, text: "Replaced" } };
      const kind = withdrawal === 1 ? "remove" : withdrawal === 2 ? "dispose" : "replace";
      const result = registry.describe(owner, [replacement], {
        instanceId: instance.instanceId,
        expectedRegistryRevision: registry.revision,
        mutations: [
          {
            kind,
            registrationId: record.registrationId,
            expectedRevision: record.revision,
            ...(kind === "replace" ? { descriptor: replacement } : {}),
          },
        ],
      });
      if (result.status !== "described") throw new Error(result.reason);
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(changes).toBeGreaterThan(before);
    expect(backend.snapshot()).toEqual([]);
    await expect(slot.dispatch()).rejects.toThrow(
      withdrawal === 3 ? "revision-conflict" : "not-authorized",
    );
    registry.detachOwner(owner);
    slot.release();
  }
});

it.each(["undeclared command", "handler contract", "generation label"] as const)(
  "dispatch refuses forged %s beside a committed installer control",
  async (forgery) => {
    const root = realpathSync(await mkdtemp(join(realpathSync(tmpdir()), "sypi-dispatch-graph-")));
    const mode: ContributionMode = {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1"],
      interactions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
    };
    const registry = new ContributionRegistry("graph", mode);
    const handler = { id: "command", inputContract: "command-v1", outputContract: "json-v1" };
    const command = {
      kind: "command" as const,
      contributionId: "declared",
      name: "declared",
      description: "Declared command",
      handler,
      placement: { surface: "command-palette" as const, position: 0 },
    };
    const instance = {
      runtimeId: "runtime",
      instanceId: "instance",
      profileId: "profile",
      configRevision: "config",
      generation: "uncommitted",
      stateNamespace: "state",
      package: {
        origin: "fixture",
        id: "graph",
        digest: "uncommitted",
        version: { major: 1, minor: 0, patch: 0 },
      },
    };
    try {
      const generations = await activatePluginFixture(root, instance, [command], [handler]);
      const invoke = vi.fn<ProcessPluginHost["invoke"]>(async () => ({
        status: "completed",
        output: "permitted",
      }));
      const dispatcher = new PluginCommandDispatcher(registry, generations);
      dispatcher.bind({
        host: { invoke } as unknown as ProcessPluginHost,
        instance,
        eligible: () => true,
      });
      const owner = {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        clientId: "client",
        submissionId: "control",
        admittedConfig: {},
        permissionCeiling: [],
      };
      const describe = (descriptor: ContributionDescriptor) => {
        const prior = registry
          .discover()
          .find((item) => item.descriptor.contributionId === descriptor.contributionId);
        const result = registry.describe(
          {
            instanceId: instance.instanceId,
            generation: instance.generation,
            package: instance.package,
          },
          [descriptor],
          {
            instanceId: instance.instanceId,
            expectedRegistryRevision: registry.revision,
            mutations: [
              prior
                ? {
                    kind: "replace",
                    registrationId: prior.registrationId,
                    expectedRevision: prior.revision,
                    descriptor,
                  }
                : { kind: "add", descriptor },
            ],
          },
        );
        if (result.status !== "described") throw new Error(result.reason);
        const record = registry
          .discover()
          .find((item) => item.descriptor.contributionId === descriptor.contributionId);
        if (!record) throw new Error("missing registration");
        return { registrationId: record.registrationId, expectedRevision: record.revision };
      };
      const control = describe(command);
      await expect(dispatcher.invoke(control, {}, owner).completed).resolves.toEqual({
        status: "completed",
        output: "permitted",
      });
      const forged = structuredClone(command);
      if (forgery === "undeclared command") {
        forged.contributionId = "undeclared";
        forged.name = "undeclared";
      } else if (forgery === "handler contract") forged.handler.inputContract = "forged-v1";
      else instance.stateNamespace = "forged-state";
      const reference = describe(forged);
      expect(() => dispatcher.invoke(reference, {}, { ...owner, submissionId: "forged" })).toThrow(
        "not-authorized",
      );
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      makePluginFixtureWritable(root);
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("a pending child start cannot resume after its loop invocation settles", async () => {
  const f = await pluginToolFixture("profile", undefined, "runtime", true);
  let finish!: () => void;
  let resume!: () => void;
  let entered!: () => void;
  const settled = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const arbitration = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let pending: Promise<unknown> | undefined;
  let launched = 0;
  let effectsAllowed = true;
  let captured: ReturnType<typeof f.dispatcher.captureOccurrence> | undefined;
  const ledger = new PluginEffectLedger(
    {
      current: (occurrence) => ({ epoch: 0, allowed: f.dispatcher.allowsEffects(occurrence) }),
    },
    {
      "child.start": {
        capMs: 10000,
        async prepare(_effect, context) {
          return {
            async dispatch() {
              entered();
              await arbitration;
              context.assertCurrent();
              launched++;
              return null;
            },
            release() {},
          };
        },
      },
    },
  );
  const invoke = vi.spyOn(f.host, "invoke").mockImplementation(async (_id, scope) => {
    const occurrence = f.dispatcher.captureOccurrence(
      f.instance,
      scope,
      performance.now() + 10000,
      {
        permissionMode: "inherit-profile",
        requestedCapabilities: [],
      },
    );
    expect(f.dispatcher.allowsEffects(occurrence)).toBe(true);
    captured = occurrence;
    const occurrenceId = ledger.issue(occurrence);
    pending = ledger.execute(
      ledger.admit({
        instanceId: f.instance.instanceId,
        occurrenceId,
        remainingMs: 10000,
        effect: {
          kind: "child.start",
          parentRunId: scope.runId,
          expectedContextRevision: "context",
          delegationKey: "pending",
          roleId: "review",
          expectedRoleBindingRevision: "role",
          task: "Review",
          context: [],
        },
      }),
    );
    await settled;
    return { status: "completed", output: { status: "completed", finalText: "done" } };
  });
  try {
    const loop = f.registry.discover().find((record) => record.descriptor.kind === "loop");
    if (!loop) throw new Error("missing loop");
    const invocation = f.dispatcher.invokeCustomization(
      {
        registrationId: loop.registrationId,
        expectedRevision: loop.revision,
      },
      {},
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        clientId: "client",
        submissionId: "submission",
        admittedConfig: {},
        permissionCeiling: ["child.start"],
      },
      "run",
      "loop",
      undefined,
      {
        snapshot: {
          turnId: "turn",
          contextRevision: "context",
          conversation: [],
          tools: [],
          model: {
            modelId: "model",
            capabilities: [],
            options: { effort: [], maxOutputTokens: 32 },
          },
          limits: { modelCalls: 1, toolCalls: 1 },
        },
        model: async () => {
          throw new Error("unexpected model");
        },
        tool: async () => {
          throw new Error("unexpected tool");
        },
        effectsAllowed: () => effectsAllowed,
      },
    );
    await waiting;
    effectsAllowed = false;
    finish();
    await invocation;
    resume();
    expect(await pending).toMatchObject({ status: "refused", effects: "none" });
    expect(launched).toBe(0);
    if (!captured) throw new Error("missing loop occurrence");
    expect(f.dispatcher.allowsEffects(captured)).toBe(false);
    // A separate core occurrence has no dispatcher-issued identity.
    const { dispatcherOccurrenceId: _dispatcherOccurrenceId, ...core } = captured;
    expect(
      f.dispatcher.allowsEffects({ ...core, operationId: "core-observation-submission" }),
    ).toBe(true);
  } finally {
    finish();
    resume();
    await pending;
    invoke.mockRestore();
    await f.close();
  }
});

it.each(["churn", "operation reuse", "core observations"] as const)(
  "retired callback occurrences stay fenced across %s",
  async (scenario) => {
    const root = realpathSync(await mkdtemp(join(realpathSync(tmpdir()), "sypi-callback-fence-")));
    const mode: ContributionMode = {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1", "contribution.portable.v1"],
      interactions: ["button"],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
    };
    const registry = new ContributionRegistry("callback-fence", mode);
    const generations = new PluginGenerationRegistry();
    const dispatcher = new PluginCommandDispatcher(registry, generations);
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
        id: "route",
        digest: "digest",
        version: { major: 1, minor: 0, patch: 0 },
      },
    };
    const handler = { id: "action", inputContract: "json-v1", outputContract: "json-v1" };
    const descriptor: ContributionDescriptor = {
      kind: "view",
      contributionId: "status",
      viewId: "status",
      placement: { surface: "session-panel", position: 0 },
      requiredInteractions: ["button"],
      fallback: { kind: "text", text: "Status" },
      root: { kind: "button", nodeId: "save", label: "Save" },
      actionHandler: handler,
    };
    const observation = (operationId: string): EffectOccurrenceInput => ({
      instance,
      identity,
      operationId,
      runId: "run",
      deadline: performance.now() + 120000,
      purpose: "observation",
      permissionMode: "declared",
      requestedCapabilities: ["state.read"],
      permissionCeiling: ["state.read"],
      admittedConfig: {},
      registryLease: "observation",
    });
    let reads = 0;
    const ledger = new PluginEffectLedger(
      { current: (occurrence) => ({ epoch: 0, allowed: dispatcher.allowsEffects(occurrence) }) },
      {
        "state.read": {
          capMs: 10000,
          async prepare() {
            return {
              async dispatch() {
                reads++;
                return null;
              },
              release() {},
            };
          },
        },
      },
    );
    const read = async (occurrence: EffectOccurrenceInput) => {
      const occurrenceId = ledger.issue(occurrence);
      return ledger.execute(
        ledger.admit({
          instanceId: instance.instanceId,
          occurrenceId,
          remainingMs: 10000,
          effect: { kind: "state.read", key: "status" },
        }),
      );
    };
    let host: ProcessPluginHost | undefined;
    try {
      await activatePluginFixture(root, instance, [descriptor], [handler], generations);
      host = await ProcessPluginHost.start({
        executable: realpathSync(process.execPath),
        argv: [
          fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
          "route",
          JSON.stringify(instance.package),
          JSON.stringify([descriptor]),
          JSON.stringify(mode),
          registry.revision,
        ],
        cwd: root,
        env: {},
        stateRoot: root,
        instance,
        ledger: new PluginHostReservationModel(),
        effects: ledger,
        events: new PluginEventPublisher(),
        grants: { revision: "grants", actions: ["handler.invoke"] },
        readiness: {
          packageCompatible: true,
          currentAuthority: true,
          registrationValidators: true,
        },
        handlers: [{ handler, validators: { input: () => true, output: () => true } }],
        generations,
        contributionMode: mode,
        contributions: {
          registry,
          reviewed: [descriptor],
          eligible: () => true,
          associated: () => true,
        },
        captureOccurrence: (scope, deadline) =>
          scope.operationId === "barrier"
            ? { ...observation("barrier"), deadline }
            : dispatcher.captureOccurrence(instance, scope, deadline, {
                permissionMode: "declared",
                requestedCapabilities: ["state.read"],
              }),
        captureObservation: (_params, deadline) => ({ ...observation("submission"), deadline }),
      });
      await host.ready;
      await host.invoke(
        "barrier",
        {
          ...identity,
          profileId: "profile",
          configRevision: "config",
          generation: instance.generation,
          operationId: "barrier",
          runId: "run",
        },
        handler,
        "barrier",
      );
      dispatcher.bind({ host, instance, eligible: () => true });
      const record = registry.discover()[0];
      if (!record) throw new Error("missing view");
      let first: EffectOccurrenceInput | undefined;
      let current: EffectOccurrenceInput | undefined;
      vi.spyOn(host, "viewAction").mockImplementation(async ({ scope, invocationId }) => {
        current = dispatcher.captureOccurrence(instance, scope, performance.now() + 120000, {
          permissionMode: "declared",
          requestedCapabilities: ["state.read"],
        });
        expect(dispatcher.allowsEffects(current)).toBe(true);
        expect(first ? dispatcher.allowsEffects(first) : false).toBe(false);
        return { instanceId: instance.instanceId, invocationId, status: "completed", output: null };
      });
      const callback = (operationId: string) => {
        const scope = {
          pluginId: "route",
          pluginGeneration: instance.generation,
          viewId: "status",
          viewRevision: "template",
        };
        return dispatcher.viewAction(
          {
            deliveryId: "delivery",
            registrationId: record.registrationId,
            revision: record.revision,
            occurrence: observation(operationId),
            delivery: {
              kind: "panel",
              view: {
                target: { identity, operationId },
                execution: {
                  profileId: "profile",
                  configRevision: "config",
                  generation: instance.generation,
                  runId: "run",
                },
                scope,
                requiredInteractions: ["button"],
                fallback: descriptor.fallback,
                root: descriptor.root,
              },
            },
          },
          {
            attachmentId: "attachment",
            actionId: "action",
            actionNonce: "nonce",
            target: { identity, operationId },
            execution: {
              profileId: "profile",
              configRevision: "config",
              generation: instance.generation,
              runId: "run",
            },
            scope,
            nodeId: "save",
            value: { kind: "press" },
          },
        );
      };
      expect(await read(observation("submission"))).toMatchObject({ status: "completed" });
      await callback("submission");
      if (!current) throw new Error("missing callback occurrence");
      first = current;
      expect(dispatcher.allowsEffects(first)).toBe(false);
      const laterCallbacks = scenario === "churn" ? 4097 : scenario === "operation reuse" ? 1 : 0;
      for (let index = 0; index < laterCallbacks; index++) {
        await callback(scenario === "operation reuse" ? "submission" : `later-${index}`);
      }
      expect(first.deadline).toBeGreaterThan(performance.now());
      expect(dispatcher.allowsEffects(first)).toBe(false);
      expect(dispatcher.allowsEffects(current)).toBe(false);
      await expect(read(first)).rejects.toThrow("not-authorized");
      expect(await read(observation("submission"))).toMatchObject({ status: "completed" });
      expect(reads).toBe(2);
    } finally {
      const cleanup = host ? (await host.shutdown("failed")).cleanup.status : "not_started";
      expect(["complete", "not_started"]).toContain(cleanup);
      makePluginFixtureWritable(root);
      await rm(root, { recursive: true, force: true });
    }
  },
);

const refusedBackend = (kind: string) => ({
  capMs: 1000,
  async prepare() {
    throw new Error(`${kind} must not run from a hook`);
  },
});

it("a request hook may publish and nothing else: every other effect stays refused", async () => {
  const f = await pluginToolFixture(
    "profile",
    undefined,
    "runtime",
    true,
    "messages",
    "inherit-profile",
    true,
  );
  const published: unknown[] = [];
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "presentation.publish": {
        capMs: 1000,
        async prepare(effect: PluginHostEffectSpec) {
          return {
            async dispatch() {
              published.push(effect.kind);
              return { status: "accepted" };
            },
            release() {},
          };
        },
      },
      "network.request": refusedBackend("network"),
      "workspace.write": refusedBackend("file"),
      "child.start": refusedBackend("child"),
    },
  );
  let outcome: unknown;
  const invoke = vi.spyOn(f.host, "invoke").mockImplementation(async (_id, scope) => {
    const occurrence = f.dispatcher.captureOccurrence(
      f.instance,
      scope,
      performance.now() + 10000,
      { permissionMode: "inherit-profile", requestedCapabilities: [] },
    );
    const occurrenceId = ledger.issue(occurrence);
    const run = (effect: PluginHostEffectSpec) => {
      try {
        return ledger.admit({
          instanceId: f.instance.instanceId,
          occurrenceId,
          remainingMs: 1000,
          effect,
        });
      } catch (error) {
        return String(error);
      }
    };
    outcome = {
      ceiling: occurrence.permissionCeiling,
      hook: occurrence.hook,
      network: run({
        kind: "network.request",
        destinationId: "d",
        destinationRevision: "r",
        method: "GET",
        headers: {},
        body: "",
      }),
      file: run({ kind: "workspace.write", path: "a", expectedDigest: null, newText: "x" }),
      child: run({
        kind: "child.start",
        parentRunId: scope.runId,
        expectedContextRevision: "context",
        delegationKey: "k",
        roleId: "review",
        expectedRoleBindingRevision: "role",
        task: "Review",
        context: [],
      }),
    };
    return { status: "completed", output: { status: "unchanged" } };
  });
  try {
    const hook = f.registry
      .discover()
      .find((record) => record.descriptor.kind === "transforming-hook");
    if (!hook) throw new Error("missing hook");
    await f.dispatcher.invokeCustomization(
      { registrationId: hook.registrationId, expectedRevision: hook.revision },
      {},
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        clientId: "client",
        submissionId: "submission",
        admittedConfig: {},
        // The caller asks for more than a hook may have; the dispatcher narrows it.
        permissionCeiling: ["presentation.publish", "network.request", "child.start"],
      },
      "run",
      "transform",
    );
    expect(outcome).toMatchObject({ ceiling: ["presentation.publish"], hook: true });
    for (const kind of ["network", "file", "child"])
      expect((outcome as Record<string, unknown>)[kind]).toMatch(/not-authorized/);
    expect(published).toEqual([]);
  } finally {
    invoke.mockRestore();
    await f.close();
  }
});
