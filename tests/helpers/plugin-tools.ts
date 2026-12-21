import {
  realpathSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  portableContributionMode,
  type ContributionDescriptor,
  type ContributionMode,
} from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { ContributionRegistry } from "../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../packages/runtime/src/plugins/generations.ts";
import { PluginCommandDispatcher } from "../../packages/runtime/src/plugins/dispatch.ts";
import { PluginEffectLedger } from "../../packages/runtime/src/plugins/effects.ts";
import { PluginEventPublisher } from "../../packages/runtime/src/plugins/hooks.ts";
import { PluginHostReservationModel } from "../../packages/runtime/src/plugins/host-reservations.ts";
import { ProcessPluginHost } from "../../packages/runtime/src/plugins/process-host.ts";
import { activatePluginFixture, makePluginFixtureWritable } from "./plugin-activation.ts";
import { createSync } from "tar";
import { createHash } from "node:crypto";
import { createPluginRuntime } from "../../packages/runtime/src/plugins/runtime.ts";
import { activateLocalGraph } from "../../packages/runtime/src/plugins/activation.ts";
import { InstallReceiptStore } from "../../packages/runtime/src/plugins/install-receipts.ts";
import { openJournal } from "../../packages/runtime/src/storage/journal.ts";
import { createGrantService } from "../../packages/runtime/src/service/grants.ts";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";

export const toolSelector = { origin: "fixture", packageId: "route", contributionId: "inspect" };
export const toolSchema = {
  type: "object",
  properties: {
    marker: { type: "string", maxLength: 32, description: "schema-sentinel" },
    nested: { type: "boolean" },
    destination: { type: "string", maxLength: 32 },
  },
  required: [],
  additionalProperties: false,
} as const;
export async function pluginToolFixture(
  profileId = "profile",
  effects?: PluginEffectLedger,
  runtimeId = "runtime",
  customization = false,
  family: "messages" | "chat-completions" | "responses" = "messages",
  permissionMode: "declared" | "inherit-profile" = "inherit-profile",
  withHook = false,
) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-model-tool-")));
  mkdirSync(join(root, "workspace"));
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: customization
      ? ["contribution.registry.v1", "contribution.hooks.v1", "contribution.metadata.v1"]
      : ["contribution.registry.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const registry = new ContributionRegistry("tool-test", mode);
  const generations = new PluginGenerationRegistry();
  const dispatcher = new PluginCommandDispatcher(registry, generations);
  const handler = {
    id: "inspect",
    inputContract: "inspect-input",
    outputContract: "inspect-output",
  };
  const descriptor: ContributionDescriptor = {
    kind: "tool",
    contributionId: "inspect",
    description: "prompt-sentinel",
    handler,
    inputSchemaRevision: handler.inputContract,
    outputSchemaRevision: handler.outputContract,
    inputSchema: toolSchema,
    outputSchema: {
      type: "object",
      properties: { marker: { type: "string", maxLength: 32 } },
      required: ["marker"],
      additionalProperties: false,
    },
    consent: { family: "plugin", capability: "tool.invoke" },
  };
  const descriptors: ContributionDescriptor[] = [
    descriptor,
    ...(withHook
      ? [
          {
            kind: "transforming-hook" as const,
            contributionId: "hook",
            phase: "model.before_request" as const,
            handler: {
              id: "hook",
              inputContract: "hook-input-v1",
              outputContract: "hook-output-v1",
            },
          },
        ]
      : []),
    ...(customization
      ? [
          {
            kind: "loop" as const,
            contributionId: "loop",
            label: "Fixture loop",
            handler: {
              id: "loop",
              inputContract: "turn.loop.input.v1",
              outputContract: "turn.loop.output.v1",
            },
            inputContract: "turn.loop.input.v1" as const,
            outputContract: "turn.loop.output.v1" as const,
          },
          {
            kind: "provider" as const,
            contributionId: "provider",
            label: "Fixture adapter",
            family,
            capabilities: [
              { name: "text-input" as const, status: "claimed" as const },
              { name: "text-output" as const, status: "claimed" as const },
              { name: "tool-calls" as const, status: "claimed" as const },
            ],
            adapterContract: "provider.normalized.v1" as const,
            prepare: {
              id: "normalize-prepare",
              inputContract: "provider.prepare.input.v1",
              outputContract: "provider.prepare.output.v1",
            },
            complete: {
              id: "normalize-complete",
              inputContract: "provider.complete.input.v1",
              outputContract: "provider.complete.output.v1",
            },
            models: [
              {
                id: "synthetic-model",
                label: "Fixture model",
                contextTokens: 8192,
                maxOutputTokens: 4096,
                efforts: [],
              },
            ],
          },
        ]
      : []),
  ];
  const instance = {
    runtimeId,
    instanceId: "tool-instance",
    profileId,
    configRevision: "config",
    generation: "generation",
    stateNamespace: "tools",
    package: {
      origin: "fixture",
      id: "route",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  await activatePluginFixture(
    root,
    instance,
    descriptors,
    descriptors.flatMap((item) =>
      item.kind === "provider"
        ? [item.prepare, item.complete]
        : "handler" in item
          ? [item.handler]
          : [],
    ),
    generations,
  );
  const events = new PluginEventPublisher();
  let enabled = true;
  const host = await ProcessPluginHost.start({
    executable: realpathSync(process.execPath),
    argv: [
      fileURLToPath(new URL("../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
      "route",
      JSON.stringify(instance.package),
      JSON.stringify(descriptors),
      JSON.stringify(mode),
      registry.revision,
    ],
    cwd: root,
    env: {},
    stateRoot: root,
    instance,
    grants: { revision: "grants", actions: ["handler.invoke"] },
    readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
    handlers: descriptors
      .flatMap((item) =>
        item.kind === "provider"
          ? [item.prepare, item.complete]
          : "handler" in item
            ? [item.handler]
            : [],
      )
      .map((registered) => ({
        handler: registered,
        validators: { input: () => true, output: () => true },
      })),
    ledger: new PluginHostReservationModel(),
    effects:
      effects ??
      new PluginEffectLedger(
        { current: () => ({ epoch: 0, allowed: true }) },
        {
          "model.request": dispatcher.turns,
          "tool.call": dispatcher.turns,
          "child.roles": dispatcher.children,
          "child.start": dispatcher.children,
          "child.status": dispatcher.children,
          "child.await": dispatcher.children,
          "child.cancel": dispatcher.children,
          "child.worktree": dispatcher.children,
          "child.handoff": dispatcher.children,
        },
        undefined,
        mode,
      ),
    events,
    childWork: true,
    contributionMode: mode,
    generations,
    contributions: {
      registry,
      reviewed: descriptors,
      eligible: () => enabled,
      associated: () => true,
    },
    captureOccurrence: (scope, deadline) =>
      scope.operationId === "barrier"
        ? {
            instance,
            operationId: null,
            runId: null,
            permissionMode: "declared",
            requestedCapabilities: [],
            permissionCeiling: [],
            deadline,
            purpose: "initialization",
            admittedConfig: {},
            registryLease: "barrier",
          }
        : dispatcher.captureOccurrence(instance, scope, deadline, {
            permissionMode,
            requestedCapabilities: [],
          }),
    captureObservation: (_params, deadline) => ({
      instance,
      operationId: null,
      runId: null,
      permissionMode: "declared",
      requestedCapabilities: [],
      permissionCeiling: [],
      deadline,
      purpose: "observation",
      admittedConfig: {},
      registryLease: "observation",
    }),
  });
  await host.ready;
  const scope = {
    runtimeId,
    historyId: "history",
    sessionId: "session",
    profileId,
    configRevision: "config",
    generation: instance.generation,
    runId: "run",
    operationId: "barrier",
  };
  await host.invoke("barrier", scope, handler, "barrier");
  dispatcher.bind({ host, instance, eligible: () => enabled });
  return {
    root,
    instance,
    registry,
    generations,
    dispatcher,
    host,
    events,
    scope,
    setEnabled(value: boolean) {
      enabled = value;
    },
    async close() {
      await host.shutdown("failed");
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Install an executable fixture through the real runtime to qualify live lifecycle methods. */
export async function managedPluginToolFixture(
  profileId = "profile",
  family: "messages" | "chat-completions" = "messages",
) {
  const fixture = await pluginToolFixture(profileId, undefined, "runtime", true, family);
  const descriptors = fixture.registry.discover().map((item) => item.descriptor);
  await fixture.host.shutdown("drained");
  const directory = join(fixture.root, "runtime-package");
  const stateDirectory = join(fixture.root, "runtime-state");
  mkdirSync(directory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const manifest = JSON.parse(
    readFileSync(join(fixture.root, "activation-tool-instance", "plugin-manifest.json"), "utf8"),
  ) as PluginManifest;
  const executableManifest: PluginManifest = {
    ...manifest,
    permissionMode: "inherit-profile",
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify(descriptors),
        JSON.stringify(portableContributionMode),
      ],
    },
    runtimes: [{ kind: "node", range: "22.x", managed: false }],
  };
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(executableManifest));
  for (const name of ["live-peer.mjs", "customization.mjs"])
    copyFileSync(
      fileURLToPath(new URL(`../fixtures/protocol-peer/${name}`, import.meta.url)),
      join(directory, name === "live-peer.mjs" ? "peer.mjs" : name),
    );
  const artifactPath = join(directory, "fixture.tgz");
  createSync({ cwd: directory, gzip: true, file: artifactPath, portable: true }, [
    "plugin-manifest.json",
    "peer.mjs",
    "customization.mjs",
  ]);
  const review = {
    manifest: executableManifest,
    sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
  };
  const runtimeJournal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const grantService = createGrantService({
    store: runtimeJournal.grants,
    workspaceId: join(fixture.root, "workspace"),
    notify() {},
  });
  const runtime = createPluginRuntime({
    stateDirectory,
    workspaceDirectory: join(fixture.root, "workspace"),
    runtimeId: "runtime",
    purgeProfiles: () => [profileId],
    profiles: () => [
      {
        profileId,
        configRevision: "config",
        config: {},
        permissions: [],
        packages: [
          {
            origin: executableManifest.identity.origin,
            packageId: executableManifest.identity.id,
            enabled: true,
          },
        ],
      },
    ],
    consent: { enforcement: grantService.enforcement, request: async () => false },
    activate() {},
  });
  try {
    await runtime.initialize([]);
    const store = new InstallReceiptStore({
      stateDirectory,
      workspaceDirectory: join(fixture.root, "workspace"),
    });
    const activated = await activateLocalGraph(store, {
      ...runtime.host.activation,
      packages: [{ artifactPath, review, approvalReceipt: store.approve(review, "fixture-user") }],
      requested: [executableManifest.identity],
    });
    store.acknowledge(activated.transactionId);
  } catch (error) {
    await runtime.close();
    await runtimeJournal.close();
    await fixture.close();
    throw error;
  }
  return {
    ...fixture,
    management: runtime.host,
    dispatcher: runtime.dispatcher,
    generations: runtime.generations,
    scope: { ...fixture.scope, generation: runtime.generations.current().graph.revision },
    setEnabled(enabled: boolean) {
      if (enabled) throw new Error("fixture only qualifies disable");
      return runtime.host.disable("fixture", "route");
    },
    async close() {
      await runtime.close();
      await runtimeJournal.close();
      await fixture.close();
    },
  };
}
