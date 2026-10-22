import { pluginManagementMethods } from "../../../client/src/plugins.ts";
import { createHash } from "node:crypto";
import { c } from "tar";
import { createPluginRuntime, portableContributionMode } from "../plugins/runtime.ts";
import { PrivatePluginManagement } from "./plugin-management.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type {
  ContributionMode,
  ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PublicParams } from "../../../protocol/src/public-session-contract.ts";
import { ContributionRegistry } from "../plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../plugins/generations.ts";
import { PluginCommandDispatcher, PluginPresentationBackend } from "../plugins/dispatch.ts";
import { PluginHostReservationModel } from "../plugins/host-state.ts";
import { PluginEffectLedger } from "../plugins/effects.ts";
import { ProcessPluginHost } from "../plugins/process-host.ts";
import { PluginEventPublisher } from "../plugins/hooks.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../../tests/helpers/plugin-activation.ts";
import { AttachmentContributions } from "./plugin-contributions.ts";

it("portable action consumes current attachment binding and fences replaced view", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-portable-action-")));
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1", "contribution.portable.v1"],
    interactions: ["button"],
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
      id: "portable",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  const handler = { id: "action", inputContract: "json-v1", outputContract: "json-v1" };
  const descriptor: ContributionDescriptor = {
    kind: "view",
    contributionId: "preferences",
    viewId: "preferences",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["button"],
    fallback: { kind: "text", text: "Preferences" },
    root: { kind: "button", nodeId: "save", label: "Save" },
    actionHandler: handler,
  };
  const generations = new PluginGenerationRegistry();
  const registry = new ContributionRegistry("portable", mode);
  const dispatcher = new PluginCommandDispatcher(registry, generations);
  const presentation = new PluginPresentationBackend(registry, mode, () => true);
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "presentation.publish": presentation },
    () => 0,
    mode,
  );
  const joiner = new AttachmentContributions(dispatcher, presentation, mode);
  const scope = {
    ...identity,
    profileId: "profile",
    configRevision: "config",
    generation: "generation",
    operationId: "operation",
    runId: "run",
  };
  let host: ProcessPluginHost | undefined;
  try {
    await activatePluginFixture(root, instance, [descriptor], [handler], generations);
    scope.generation = instance.generation;
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(
          new URL("../../../../tests/fixtures/protocol-peer/live-peer.mjs", import.meta.url),
        ),
        "route",
        JSON.stringify(instance.package),
        JSON.stringify([descriptor]),
        JSON.stringify({ ...mode, interactions: [] }),
        registry.revision,
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance,
      ledger: new PluginHostReservationModel(),
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      effects: ledger,
      events: new PluginEventPublisher(),
      generations,
      contributionMode: { ...mode, interactions: [] },
      contributions: {
        registry,
        reviewed: [descriptor],
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (_scope, deadline) => ({
        instance,
        identity,
        operationId: "operation",
        runId: "run",
        deadline,
        purpose: "invocation",
        admittedConfig: {},
        permissionMode: "declared",
        permissionCeiling: ["presentation.publish"],
        requestedCapabilities: ["presentation.publish"],
        registryLease: "fixture",
      }),
      captureObservation: (_params, deadline) => ({
        instance,
        identity,
        operationId: "operation",
        runId: "run",
        deadline,
        purpose: "observation",
        admittedConfig: {},
        permissionMode: "declared",
        permissionCeiling: ["presentation.publish"],
        requestedCapabilities: ["presentation.publish"],
        registryLease: "fixture",
      }),
    });
    dispatcher.bind({ host, instance, eligible: () => true });
    await host.ready;
    await host.invoke("barrier", scope, handler, "barrier");
    const record = registry.discover()[0];
    if (!record) throw new Error("live peer did not register its view");
    const occurrenceId = ledger.issue({
      instance,
      identity,
      operationId: "operation",
      runId: "run",
      deadline: 10000,
      purpose: "invocation",
      admittedConfig: {},
      permissionCeiling: ["presentation.publish"],
      requestedCapabilities: ["presentation.publish"],
      permissionMode: "declared",
      registryLease: "lease",
    });
    const publish = async (expectedRevision: string) => {
      const admitted = ledger.admit({
        instanceId: instance.instanceId,
        occurrenceId,
        remainingMs: 1000,
        effect: {
          kind: "presentation.publish",
          registrationId: record.registrationId,
          expectedRevision,
          delivery: {
            kind: "panel",
            view: {
              target: { identity, operationId: "operation" },
              execution: {
                profileId: "profile",
                configRevision: "config",
                generation: instance.generation,
                runId: "run",
              },
              scope: {
                pluginId: "portable",
                pluginGeneration: instance.generation,
                viewId: "preferences",
                viewRevision: "template",
              },
              requiredInteractions: ["button"],
              fallback: descriptor.fallback,
              root: descriptor.root,
            },
          },
        },
      });
      expect(
        await ledger.execute({
          instanceId: instance.instanceId,
          occurrenceId,
          actionId: admitted.actionId,
          actionRevision: admitted.actionRevision,
          remainingMs: 1000,
        }),
      ).toMatchObject({ status: "completed" });
    };
    await publish(record.revision);
    joiner.attach("connection", "attachment", identity, "profile", () => true);
    const actionFor = (): PublicParams<"client.view.action"> => {
      const {
        viewBindings: [binding],
      } = joiner.snapshot("connection", "attachment");
      if (!binding) throw new Error("missing attachment binding");
      const handle = binding.actions[0]?.handle;
      if (!handle) throw new Error("missing live action handle");
      return {
        attachmentId: "attachment",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId: "save",
        ...handle,
        value: { kind: "press" },
      };
    };
    const action = actionFor();
    await expect(joiner.action("foreign", action)).rejects.toThrow("not authorized");
    expect(await joiner.action("connection", action)).toMatchObject({ status: "accepted" });
    await expect(joiner.action("connection", action)).rejects.toThrow("nonce-mismatch");
    const replaced = actionFor();
    const previous = presentation.snapshot()[0];
    if (!previous) throw new Error("missing published view");
    await publish(previous.revision);
    await expect(joiner.action("connection", replaced)).rejects.toThrow("stale-target");
    expect(await joiner.action("connection", actionFor())).toMatchObject({ status: "accepted" });
    registry.detachOwner({
      instanceId: instance.instanceId,
      generation: instance.generation,
      package: instance.package,
    });
    expect(joiner.snapshot("connection", "attachment").snapshot.records).toEqual([]);
  } catch (error) {
    const result = await host?.shutdown("failed");
    throw new Error(
      `portable action failed: ${error instanceof Error ? error.stack : String(error)}; peer stderr=${result?.stderr.toString()}`,
      { cause: error },
    );
  } finally {
    joiner.dispose();
    if (host) await host.shutdown("failed");
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);

async function managedFixture(
  check: (fixture: {
    management: PrivatePluginManagement;
    runtime: {
      dispatcher: PluginCommandDispatcher;
      events: PluginEventPublisher;
      contributions: { presentation: PluginPresentationBackend };
      close(): Promise<void>;
    };
    artifactPath: string;
    sha256: string;
    replacement(this: void): { artifactPath: string; sha256: string };
  }) => Promise<void>,
  inheritProfile = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-management-")));
  const workspace = join(root, "workspace");
  const source = join(root, "source");
  mkdirSync(workspace);
  mkdirSync(source);
  const command: ContributionDescriptor = {
    kind: "command",
    contributionId: "status",
    name: "status",
    description: "Status",
    placement: { surface: "command-palette", position: 0 },
    handler: { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
  };
  const contributions: ContributionDescriptor[] = [
    command,
    {
      kind: "view",
      contributionId: "status-view",
      viewId: "status",
      placement: { surface: "session-panel", position: 0 },
      requiredInteractions: ["text"],
      fallback: { kind: "text", text: "Status" },
      root: { kind: "text", nodeId: "status", text: "Status" },
      actionHandler: null,
    },
    {
      kind: "observer",
      contributionId: "settled",
      phase: "run.settled",
      handler: { id: "settled", inputContract: "observer-v1", outputContract: "observed-v1" },
    },
  ];
  const manifest = JSON.parse(
    readFileSync(
      new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
      "utf8",
    ),
  ) as PluginManifest;
  const reviewed: PluginManifest = {
    ...manifest,
    ...(inheritProfile
      ? { permissionMode: "inherit-profile" as const, requestedCapabilities: [] }
      : {}),
    identity: { ...manifest.identity, origin: "fixture", id: "managed" },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify(contributions),
        JSON.stringify(portableContributionMode),
      ],
    },
    commands: [{ id: "status", name: "status", description: "Status" }],
    hooks: [{ event: "run.settled", activation: "on-demand" }],
  };
  writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(reviewed));
  writeFileSync(
    join(source, "peer.mjs"),
    readFileSync(
      new URL("../../../../tests/fixtures/protocol-peer/live-peer.mjs", import.meta.url),
    ),
  );
  const artifactPath = join(root, "managed.tgz");
  c({ cwd: source, gzip: true, sync: true, file: artifactPath }, [
    "plugin-manifest.json",
    "peer.mjs",
  ]);
  const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
  const runtime = createPluginRuntime({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    runtimeId: "runtime",
    profiles: () => [
      { profileId: "profile", configRevision: "config", config: {}, permissions: [] },
    ],
    activate() {},
  });
  const management = new PrivatePluginManagement({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    host: runtime.host,
  });
  try {
    await check({
      management,
      runtime,
      artifactPath,
      sha256,
      replacement() {
        writeFileSync(
          join(source, "plugin-manifest.json"),
          JSON.stringify({
            ...reviewed,
            identity: { ...reviewed.identity, version: "0.1.1" },
          }),
        );
        const next = join(root, "replacement.tgz");
        c({ cwd: source, gzip: true, sync: true, file: next }, [
          "plugin-manifest.json",
          "peer.mjs",
        ]);
        return {
          artifactPath: next,
          sha256: `sha256:${createHash("sha256").update(readFileSync(next)).digest("hex")}`,
        };
      },
    });
  } finally {
    await runtime.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}

it("install review approval activates once and new admissions use the new generation", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    expect(runtime.dispatcher.discover("profile")).toEqual([]);
    const review = await management.review("user", artifactPath, sha256);
    expect(runtime.dispatcher.discover("profile")).toEqual([]);
    await management.approve("user", review.reviewId);
    const record = runtime.dispatcher
      .discover("profile")
      .find(({ descriptor }) => descriptor.kind === "command");
    if (!record) throw new Error("installed command missing");
    const invoke = (submissionId: string) =>
      runtime.dispatcher.invoke(
        {
          registrationId: record.registrationId,
          expectedRevision: record.revision,
        },
        {},
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "config",
          submissionId,
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: ["state.read"],
        },
      );
    expect(await invoke("first").completed).toMatchObject({
      status: "completed",
      output: { scope: { generation: management.list().generation } },
    });
    await expect(management.approve("user", review.reviewId)).rejects.toThrow("review unavailable");
    expect(runtime.dispatcher.discover("profile")).toHaveLength(3);
  });
});

async function commandBarrier(dispatcher: PluginCommandDispatcher) {
  const record = dispatcher
    .discover("profile")
    .find(({ descriptor }) => descriptor.kind === "command");
  if (!record) throw new Error("command missing");
  expect(
    await dispatcher.invoke(
      { registrationId: record.registrationId, expectedRevision: record.revision },
      {},
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        submissionId: "barrier",
        clientId: "user",
        admittedConfig: {},
        permissionCeiling: [],
      },
    ).completed,
  ).toMatchObject({ status: "completed" });
}

it("disable withdraws commands views and observers before acknowledgement", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    await commandBarrier(runtime.dispatcher);
    expect(runtime.dispatcher.discover("profile").map(({ descriptor }) => descriptor.kind)).toEqual(
      ["observer", "command", "view"],
    );
    expect(runtime.events.hasConsumers).toBe(true);
    const acknowledgement = management.setEnabled("fixture", "managed", "project", false);
    expect(runtime.dispatcher.discover("profile")).toEqual([]);
    expect(runtime.dispatcher.registry.discover()).toEqual([]);
    expect(runtime.contributions.presentation.snapshot()).toEqual([]);
    expect(runtime.events.hasConsumers).toBe(false);
    expect((await acknowledgement).packages[0]?.enabled).toBe(false);
  });
});

it.each(["drain", "cancel"] as const)(
  "remove through management drains or cancels and reports removed (%s)",
  async (mode) => {
    await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      await commandBarrier(runtime.dispatcher);
      expect(runtime.dispatcher.discover("profile")).toHaveLength(3);
      const result = management.remove("fixture", "managed", mode);
      expect(runtime.dispatcher.discover("profile")).toEqual([]);
      expect(runtime.events.hasConsumers, JSON.stringify(await result)).toBe(false);
      expect(await result).toEqual({ status: "removed", remaining: [] });
      expect(management.list().packages).toEqual([]);
      expect(runtime.dispatcher.registry.discover()).toEqual([]);
    });
  },
);

it("inherit-profile effects explicitly report approval support pending beside a declared control", async () => {
  for (const inheritProfile of [false, true]) {
    await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      await commandBarrier(runtime.dispatcher);
      const record = runtime.dispatcher
        .discover("profile")
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!record) throw new Error("command missing");
      const invocation = runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {
          request: {
            method: "host.effect.admit",
            params: { remainingMs: 1000, effect: { kind: "state.read", key: "control" } },
          },
        },
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "config",
          submissionId: "effect",
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: ["state.read"],
        },
      );
      const result = await invocation.completed;
      const issued = { instanceId: expect.any(String), actionId: expect.any(String) };
      expect(result, JSON.stringify(result)).toMatchObject(
        inheritProfile
          ? { status: "completed", output: { error: "approval support pending" } }
          : {
              status: "completed",
              output: { result: issued },
            },
      );
    }, inheritProfile);
  }
});

it("replacement digest requires fresh approval and truthful live state follows enablement", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, replacement }) => {
    const first = await management.review("user", artifactPath, sha256);
    const installed = await management.approve("user", first.reviewId);
    expect(installed.packages[0]).toMatchObject({ state: "active", remaining: [] });
    const next = replacement();
    const review = await management.review("user", next.artifactPath, next.sha256);
    expect(management.list().generation).toBe(installed.generation);
    expect(management.list().packages[0]?.binding.sha256).toBe(sha256);
    await expect(management.approve("other", review.reviewId)).rejects.toThrow(
      "review unavailable",
    );
    const updated = await management.approve("user", review.reviewId);
    expect(updated.generation).not.toBe(installed.generation);
    expect(updated.packages[0]?.binding.sha256).toBe(next.sha256);
    expect(
      (await management.setEnabled("fixture", "managed", "project", false)).packages[0],
    ).toMatchObject({ state: "disabled", enabled: false, remaining: [] });
    expect(runtime.dispatcher.discover("profile")).toEqual([]);
    expect(
      (await management.setEnabled("fixture", "managed", "project", true)).packages[0],
    ).toMatchObject({ state: "active", enabled: true, remaining: [] });
  });
});

it("removal without uninstall retains bytes for explicit subsequent uninstall", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    expect(await management.remove("fixture", "managed", "drain", false)).toEqual({
      status: "removed",
      remaining: [],
    });
    expect(management.list().packages[0]).toMatchObject({ state: "disabled", enabled: false });
    expect(await management.remove("fixture", "managed", "cancel", true)).toEqual({
      status: "removed",
      remaining: [],
    });
    expect(management.list().packages).toEqual([]);
  });
});

it("client validates actual review and approval receipts without trusting injected fields", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    let response: unknown = review;
    const client = pluginManagementMethods(async () => response);
    expect(await client.updatePlugin(artifactPath, sha256)).toEqual(review);
    response = { ...review, impact: { ...review.impact, authorizesInstallation: true } };
    await expect(client.reviewPlugin(artifactPath, sha256)).rejects.toThrow(
      "invalid plugin impact graph",
    );
    response = await management.approve("user", review.reviewId);
    expect(await client.listPlugins()).toEqual(response);
  });
});

it("incomplete removal remains listed with retained resources and retries without restart", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    const installed = await management.approve("user", review.reviewId);
    const lease = runtime.dispatcher.generations.acquire(
      installed.generation,
      "queued-work",
      "retained command",
    );
    try {
      const result = await management.remove("fixture", "managed", "cancel", true);
      expect(result.status).toBe("removal-incomplete");
      expect(result.remaining.length).toBeGreaterThan(0);
      expect(management.list().packages[0]).toMatchObject({
        state: "removal-incomplete",
        remaining: result.remaining,
      });
      await expect(management.review("user", artifactPath, sha256)).rejects.toThrow(
        "finish package removal",
      );
    } finally {
      lease.release();
    }
    expect(await management.remove("fixture", "managed", "cancel", true)).toEqual({
      status: "removed",
      remaining: [],
    });
    expect(management.list().packages).toEqual([]);
  });
});

it("lost live host is reported failed rather than enabled preference being reported active", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    expect((await management.approve("user", review.reviewId)).packages[0]?.state).toBe("active");
    await runtime.close();
    const selected = management.list().packages[0];
    expect(selected).toMatchObject({ enabled: true, state: "failed" });
    expect(selected?.remaining.length).toBeGreaterThan(0);
  });
});
