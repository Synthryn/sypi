import { EventEmitter, once } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import { confirmReadConsent } from "../../../../tests/fixtures/private-read-consent.ts";
import * as installationPlan from "../plugins/install-plan.ts";
import { pluginManagementMethods } from "../../../client/src/plugins.ts";
import {
  parsePluginApproval,
  createRemoteProfilePeer,
} from "../../../client/src/remote-profile-peer.ts";
import { createHash } from "node:crypto";
import { c } from "tar";
import { createPluginRuntime, portableContributionMode } from "../plugins/runtime.ts";
import { PrivatePluginManagement } from "./plugin-management.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  existsSync,
  renameSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  watch,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import type {
  ContributionMode,
  ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import {
  encodePublicResult,
  parsePublicRequest,
  parsePublicNotification,
  type PublicParams,
  type PublicResult,
} from "../../../protocol/src/public-session-contract.ts";
import { ContributionRegistry } from "../plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../plugins/generations.ts";
import {
  PluginCommandDispatcher,
  PluginPresentationBackend,
  type PluginConsentTarget,
} from "../plugins/dispatch.ts";
import { PluginHostReservationModel } from "../plugins/host-state.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectCapability,
} from "../plugins/effects.ts";
import { ProcessPluginHost } from "../plugins/process-host.ts";
import { pluginStateWriterIdentity } from "../plugins/state-migration.ts";
import { InstallReceiptStore } from "../plugins/install-receipts.ts";
import { PluginEventPublisher, type CommittedPluginEvent } from "../plugins/hooks.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../../tests/helpers/plugin-activation.ts";
import { AttachmentContributions } from "./plugin-contributions.ts";
import { openJournal, type QueueJournal } from "../storage/journal.ts";
import * as journalStorage from "../storage/journal.ts";
import type { GrantStore } from "../permissions/grants.ts";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import { createGrantService, type GrantService } from "./grants.ts";

import { startPrivateRuntimeApplication, type PrivateRuntimeSnapshot } from "./application.ts";
import { connectPrivateLocalService } from "../../../client/src/local-connection.ts";
import { createPluginClient } from "../../../client/src/plugin-client.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../protocol/src/event-contract.ts";
import { openPrivateProfileStore, PrivateProfileStore } from "../profiles/private-store.ts";
import { workspaceProfileSelection } from "../profiles/workspace-selection.ts";
import { selectPluginTools } from "../plugins/tools.ts";
import { notification } from "../../../../tests/helpers/service-provider-rpc.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { openPrivateSubdirectory, writePrivateJsonAtomic } from "../storage/private-files.ts";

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
    rich: { kind: "table", columns: ["Setting"], rows: [["Preferences"]] },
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
  const joiner = new AttachmentContributions(dispatcher, presentation, mode, () => "config");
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
      identity: { ...scope },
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
              ...(descriptor.rich ? { rich: descriptor.rich } : {}),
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
    const send = vi.fn<(frame: Uint8Array) => boolean>(() => true);
    joiner.attach("connection", "attachment", identity, "profile", send);
    expect(() => joiner.attach("connection", "attachment", identity, "other", () => true)).toThrow(
      "attachment identity changed",
    );
    const richSend = vi.fn<(frame: Uint8Array) => boolean>(() => true);
    joiner.attach("second", "rich-attachment", identity, "profile", richSend);
    const context = {
      protocol: { major: 1, minor: 1 },
      features: ["plugin.contributions.v1"],
      contributionMode: mode,
    };
    const clientFor = (connectionId: string, kinds: readonly "table"[]) =>
      createPluginClient(
        {
          async sendFrame(frame) {
            const request = parsePublicRequest(frame, undefined, context);
            if (request.method === "client.contributions.snapshot")
              return encodePublicResult(
                request.method,
                request.id,
                joiner.snapshot(
                  connectionId,
                  request.params.attachmentId,
                  request.params.richKinds,
                ),
                undefined,
                context,
              );
            if (request.method === "client.view.action")
              return encodePublicResult(
                request.method,
                request.id,
                await joiner.action(connectionId, request.params),
                undefined,
                context,
              );
            throw new Error("unsupported fixture request");
          },
          onFrame: () => () => {},
          async close() {},
        },
        mode,
        kinds,
      );
    const richClient = clientFor("second", ["table"]);
    const portableClient = clientFor("connection", []);
    const richSnapshot = await richClient.contributionSnapshot("rich-attachment");
    const portableSnapshot = await portableClient.contributionSnapshot("attachment");
    expect(richSnapshot.snapshot.deliveries[0]?.delivery).toMatchObject({
      view: { rich: descriptor.rich },
    });
    expect(portableSnapshot.snapshot.deliveries[0]?.delivery).not.toHaveProperty("view.rich");
    expect(portableSnapshot.snapshot.records[0]?.descriptor).not.toHaveProperty("rich");
    const richBinding = richSnapshot.viewBindings[0];
    const richHandle = richBinding?.actions[0]?.handle;
    if (!richBinding || !richHandle) throw new Error("missing rich action binding");
    const richAction: PublicParams<"client.view.action"> = {
      attachmentId: "rich-attachment",
      target: richBinding.target,
      execution: richBinding.execution,
      scope: richBinding.scope,
      nodeId: "save",
      ...richHandle,
      value: { kind: "press" },
    };
    await expect(joiner.action("connection", richAction)).rejects.toThrow("not authorized");
    expect(await richClient.pluginViewAction(richAction)).toMatchObject({ status: "accepted" });
    await expect(richClient.pluginViewAction(richAction)).rejects.toThrow("nonce-mismatch");
    joiner.subscribe("connection", "attachment");
    joiner.subscribe("second", "rich-attachment");
    joiner.changed();
    const portableNotice = send.mock.calls.at(-1)?.[0];
    const richNotice = richSend.mock.calls.at(-1)?.[0];
    if (!portableNotice || !richNotice) throw new Error("missing contribution replacements");
    const richReplacement = parsePublicNotification(richNotice, undefined, context);
    const portableReplacement = parsePublicNotification(portableNotice, undefined, context);
    expect(richReplacement.method).toBe("runtime.contributions.changed");
    expect(portableReplacement.method).toBe("runtime.contributions.changed");
    if (
      richReplacement.method !== "runtime.contributions.changed" ||
      portableReplacement.method !== "runtime.contributions.changed"
    )
      throw new Error("unexpected repair");
    expect(richReplacement.params.snapshot.deliveries[0]?.delivery).toHaveProperty("view.rich");
    expect(portableReplacement.params.snapshot.deliveries[0]?.delivery).not.toHaveProperty(
      "view.rich",
    );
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
    expect(await portableClient.pluginViewAction(action)).toMatchObject({ status: "accepted" });
    await expect(joiner.action("connection", action)).rejects.toThrow("nonce-mismatch");
    const replaced = actionFor();
    const previous = presentation.snapshot()[0];
    if (!previous) throw new Error("missing published view");
    await publish(previous.revision);
    await expect(joiner.action("connection", replaced)).rejects.toThrow("stale-target");
    expect(await joiner.action("connection", actionFor())).toMatchObject({ status: "accepted" });
    const withdrawn = actionFor();
    joiner.subscribe("connection", "attachment");
    const noticesBeforeWithdrawal = send.mock.calls.length;
    registry.detachOwner({
      instanceId: instance.instanceId,
      generation: instance.generation,
      package: instance.package,
    });
    expect(joiner.snapshot("connection", "attachment").snapshot.records).toEqual([]);
    expect(presentation.snapshot()).toEqual([]);
    await expect(joiner.action("connection", withdrawn)).rejects.toThrow("stale-target");
    await Promise.resolve();
    expect(send.mock.calls.length).toBeGreaterThan(noticesBeforeWithdrawal);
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
      generations: PluginGenerationRegistry;
      permissions(profileId: string): readonly EffectCapability[];
      contributions: { presentation: PluginPresentationBackend };
      close(): Promise<void>;
      refresh(options?: { retainUnchangedHosts?: boolean }): Promise<void>;
    };
    journal: QueueJournal & { grants: GrantStore };
    consent: GrantService;
    consentRequests: { target: PluginConsentTarget; settle(allowed: boolean): void }[];
    workspace: string;
    stateDirectory: string;
    profiles: {
      profileId: string;
      configRevision: string;
      config: {};
      permissions?: "state.read"[];
      packages: { origin: string; packageId: string; enabled: boolean }[];
    }[];
    artifactPath: string;
    sha256: string;
    replacement(
      this: void,
      packageId?: string,
      state?: PluginManifest["state"],
      version?: string,
    ): { artifactPath: string; sha256: string };
  }) => Promise<void>,
  inheritProfile = false,
  lifecycleObservers = false,
  consentEffects = false,
  modelTools = false,
  profileEnablement = false,
  retainedInteraction = false,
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
  const loop: Extract<ContributionDescriptor, { kind: "loop" }> = {
    kind: "loop",
    contributionId: "retained-loop",
    label: "Retained loop",
    inputContract: "turn.loop.input.v1",
    outputContract: "turn.loop.output.v1",
    handler: {
      id: "retained-loop",
      inputContract: "turn.loop.input.v1",
      outputContract: "turn.loop.output.v1",
    },
  };
  if (retainedInteraction) {
    contributions.push(loop);
    contributions[1] = {
      kind: "view",
      contributionId: "status-view",
      viewId: "status",
      placement: { surface: "session-panel", position: 0 },
      requiredInteractions: ["button"],
      fallback: { kind: "text", text: "Continue" },
      root: { kind: "button", nodeId: "continue", label: "Continue" },
      actionHandler: { id: "continue", inputContract: "json-v1", outputContract: "json-v1" },
    };
  }
  const tool: Extract<ContributionDescriptor, { kind: "tool" }> = {
    kind: "tool",
    contributionId: "inspect",
    description: "Inspect",
    handler: { id: "inspect", inputContract: "inspect-input", outputContract: "inspect-output" },
    inputSchemaRevision: "inspect-input",
    outputSchemaRevision: "inspect-output",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: {
      type: "object",
      properties: { marker: { type: "string" } },
      required: ["marker"],
      additionalProperties: false,
    },
    consent: { family: "plugin", capability: "tool.invoke" },
  };
  if (modelTools) contributions.push(tool);
  if (consentEffects)
    contributions.push({
      kind: "observer",
      contributionId: "configuration",
      phase: "config.changed",
      handler: { id: "configuration", inputContract: "observer-v1", outputContract: "observed-v1" },
    });
  if (lifecycleObservers)
    for (const phase of ["plugin.activated", "plugin.deactivated"] as const)
      contributions.push({
        kind: "observer",
        contributionId: phase,
        phase,
        handler: { id: phase, inputContract: "observer-v1", outputContract: "observed-v1" },
      });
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
    ...(modelTools ? { tools: [tool] } : {}),
    ...(retainedInteraction ? { loops: [loop] } : {}),
    hooks: [
      { event: "run.settled", activation: "on-demand" },
      ...(consentEffects ? [{ event: "config.changed", activation: "on-demand" as const }] : []),
      ...(lifecycleObservers
        ? (["plugin.activated", "plugin.deactivated"] as const).map((event) => ({
            event,
            activation: "on-demand" as const,
          }))
        : []),
    ],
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
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const journal = await openJournal(join(root, "state", "journal.sqlite"));
  const profiles = [
    {
      profileId: "profile",
      configRevision: "config",
      config: {},
      packages: [{ origin: "fixture", packageId: "managed", enabled: true }],
    },
    {
      profileId: "other",
      configRevision: "other-config",
      config: {},
      packages: [{ origin: "fixture", packageId: "managed", enabled: true }],
    },
  ];
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const consentRequests: { target: PluginConsentTarget; settle(allowed: boolean): void }[] = [];
  const runtime = createPluginRuntime({
    stateDirectory: join(root, "state"),
    workspaceDirectory: workspace,
    runtimeId: "runtime",
    grants: journal.grants,
    consent: {
      enforcement: consent.enforcement,
      request: (target) => new Promise((settle) => consentRequests.push({ target, settle })),
    },
    profiles: () => profiles,
    ...(profileEnablement
      ? {
          enableProfile: (
            profileId: string,
            origin: string,
            packageId: string,
            captureRestore: (restore: () => void) => void,
          ) => {
            const profile = profiles.find((item) => item.profileId === profileId);
            if (!profile) throw new Error("profile missing");
            const previous = profile.packages;
            captureRestore(() => {
              profile.packages = previous;
            });
            profile.packages = [
              ...previous.filter((item) => item.origin !== origin || item.packageId !== packageId),
              { origin, packageId, enabled: true },
            ];
          },
        }
      : {}),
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
      journal,
      consent,
      consentRequests,
      workspace,
      stateDirectory: join(root, "state"),
      profiles,
      artifactPath,
      sha256,
      replacement(packageId = "managed", state = reviewed.state, version = "0.1.1") {
        writeFileSync(
          join(source, "plugin-manifest.json"),
          JSON.stringify({
            ...reviewed,
            state,
            identity: { ...reviewed.identity, id: packageId, version },
          }),
        );
        const next = join(root, `${packageId}-replacement.tgz`);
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
    try {
      await runtime.close();
    } finally {
      await journal.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    }
  }
}

it("unrelated enablement retains a non-concurrent executable and its lifetime writer", async () => {
  await managedFixture(async ({ management, runtime, profiles, replacement }) => {
    profiles.splice(1);
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    const started = vi.spyOn(ProcessPluginHost, "start");
    const observations = vi.spyOn(ProcessPluginHost.prototype, "observe");
    try {
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      await management.approve("user", review.reviewId, profile.profileId);
      const original = runtime.generations.current().bindings[0]?.instance;
      const record = runtime.dispatcher
        .discover("profile")
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!original || !record) throw new Error("original host missing");
      expect(runtime.generations.drainStatus(original.generation).leases).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ owner: original.instanceId, purpose: "state-writer" }),
        ]),
      );
      const unrelated = replacement("memory");
      const next = await management.review("user", unrelated.artifactPath, unrelated.sha256);
      await management.approve("user", next.reviewId, profile.profileId);
      expect(started).toHaveBeenCalledTimes(1);
      const memoryBinding = { origin: "fixture", packageId: "memory", enabled: true };
      profiles.push({
        profileId: "other",
        configRevision: "other-config",
        config: {},
        packages: [memoryBinding],
      });
      await runtime.refresh();
      expect(started).toHaveBeenCalledTimes(2);
      expect(
        runtime.dispatcher
          .discover("profile")
          .filter(({ descriptor }) => descriptor.kind === "command"),
      ).toHaveLength(1);
      expect(
        runtime.dispatcher
          .discover("other")
          .filter(({ descriptor }) => descriptor.kind === "command"),
      ).toHaveLength(1);
      const result = await runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {},
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "saved-bindings",
          submissionId: "retained-host",
          clientId: "user",
          admittedConfig: { saved: true },
          permissionCeiling: ["state.read"],
        },
      ).completed;
      expect(result).toMatchObject({
        status: "completed",
        output: { scope: { generation: original.generation, configRevision: "saved-bindings" } },
      });
      const graphRevision = runtime.generations.current().graph.revision;
      expect(graphRevision).not.toBe(original.generation);
      runtime.events.publish({
        origin: {
          profileId: "profile",
          configRevision: "saved-bindings",
          submissionId: "fresh-run",
        },
        admittedConfig: { saved: true },
        event: {
          eventId: "after-explicit-refresh",
          revision: "1",
          phase: "run.settled",
          outcome: "completed",
          relatedId: null,
          subject: { kind: "none" },
          context: {
            kind: "operation",
            scope: {
              runtimeId: "runtime",
              historyId: "history",
              sessionId: "session",
              profileId: "profile",
              configRevision: "saved-bindings",
              generation: graphRevision,
              runId: "fresh-run",
              operationId: "fresh-run",
            },
          },
        },
      });
      await runtime.events.settleConnection(original.instanceId);
      expect(observations.mock.calls.map(([params]) => params)).toEqual([
        expect.objectContaining({
          instanceId: original.instanceId,
          event: expect.objectContaining({ eventId: "after-explicit-refresh" }),
        }),
      ]);
      memoryBinding.enabled = false;
      await runtime.refresh({ retainUnchangedHosts: true });
      memoryBinding.enabled = true;
      profile.configRevision = "saved-bindings";
      await runtime.refresh({ retainUnchangedHosts: true });
      await management.setEnabled("fixture", "memory", "project", true);
      expect(started).toHaveBeenCalledTimes(3);
      expect(runtime.generations.current().bindings).toEqual(
        expect.arrayContaining([expect.objectContaining({ instance: original })]),
      );
    } finally {
      started.mockRestore();
      observations.mockRestore();
    }
  });
}, 15000);

it("a retained writer withdrawn during readiness cannot start an unfenced replacement", async () => {
  await managedFixture(async ({ management, runtime, profiles, replacement }) => {
    profiles.splice(1);
    const started = vi.spyOn(ProcessPluginHost, "start");
    try {
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      await management.approve("user", review.reviewId, "profile");
      const originalHost = await started.mock.results[0]?.value;
      if (!originalHost) throw new Error("original host missing");
      const generation = runtime.generations.current().graph.revision;
      // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
      const prepare = InstallReceiptStore.prototype.prepare;
      const preparing = vi
        .spyOn(InstallReceiptStore.prototype, "prepare")
        .mockImplementation(function (this: InstallReceiptStore, ...args) {
          const result = prepare.call(this, ...args);
          queueMicrotask(() => originalHost.fence());
          return result;
        });
      try {
        await expect(runtime.refresh()).rejects.toThrow(
          "retained writer became unavailable before readiness",
        );
        expect(started).toHaveBeenCalledTimes(1);
        expect(runtime.generations.current().graph.revision).toBe(generation);
      } finally {
        preparing.mockRestore();
      }
    } finally {
      started.mockRestore();
    }
  });
});
it.each(["drain", "cancel"] as const)(
  "public client controls a draining non-concurrent update (%s)",
  async (mode) => {
    await managedFixture(
      async ({ management, runtime, artifactPath, sha256, replacement, profiles }) => {
        profiles.splice(1);
        const peer = pluginManagementMethods(async (method, params) => {
          if (method === "client.plugins.list") return management.list();
          if (method === "client.plugins.review")
            return management.review(
              "user",
              params["artifactPath"] as string,
              params["sha256"] as string,
            );
          if (method === "client.plugins.approve")
            return management.approve("user", params["reviewId"] as string, "profile");
          if (method === "client.plugins.update.settle")
            return management.settleUpdate(
              params["origin"] as string,
              params["packageId"] as string,
              params["mode"] as "drain" | "cancel",
              "user",
              "profile",
            );
          throw new Error(`unexpected method ${method}`);
        });
        const initial = await peer.reviewPlugin(artifactPath, sha256);
        await peer.approvePlugin(initial.reviewId);
        const record = runtime.dispatcher
          .discover("profile")
          .find(({ descriptor }) => descriptor.kind === "command");
        if (!record) throw new Error("command missing");
        const started = vi.spyOn(ProcessPluginHost.prototype, "invoke");
        const invoke = (
          arguments_: Parameters<PluginCommandDispatcher["invoke"]>[1],
          submissionId: string,
        ) =>
          runtime.dispatcher.invoke(
            { registrationId: record.registrationId, expectedRevision: record.revision },
            arguments_,
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId,
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: ["state.write"],
            },
          ).completed;
        const work = invoke(
          {
            request: {
              method: "host.effect.admit",
              holdEffect: "update",
              params: {
                remainingMs: 10000,
                effect: {
                  kind: "state.compare-exchange",
                  key: "update",
                  expectedRevision: null,
                  value: "late",
                },
              },
            },
          },
          "held",
        );
        await Promise.race([
          invoke({ effectBarrier: "update" }, "barrier"),
          work.then((result) => {
            throw new Error(`held operation settled before barrier: ${JSON.stringify(result)}`);
          }),
        ]);
        const scope = started.mock.calls[0]?.[1];
        const oldHost = started.mock.contexts[0] as ProcessPluginHost | undefined;
        if (!scope || !oldHost) throw new Error("held host missing");
        const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
        let activationFinished = false;
        const review = await peer.updatePlugin(artifact.artifactPath, artifact.sha256);
        expect((await peer.listPlugins()).packages[0]?.update?.state).toBe("staged");
        let activated = false;
        const approval = peer
          .approvePlugin(review.reviewId)
          .then((result) => {
            activated = true;
            return result;
          })
          .finally(() => {
            activationFinished = true;
          });
        try {
          await vi.waitFor(async () =>
            expect((await peer.listPlugins()).packages[0]?.update).toMatchObject({
              state: "draining",
              runs: 1,
              writers: 1,
            }),
          );
          expect((await peer.listPlugins()).packages[0]?.update?.runs).toBe(1);
          await expect(
            management.settleUpdate("fixture", "managed", "cancel", "other", "profile"),
          ).rejects.toThrow("attachment");
          await expect(
            management.settleUpdate("fixture", "managed", "cancel", "user", "other"),
          ).rejects.toThrow("profile");
          const staged = await management.review("other", artifact.artifactPath, artifact.sha256);
          expect(staged.reviewId).toBeTypeOf("string");
          expect(management.list().packages[0]?.update?.state).toBe("draining");
          expect(activated).toBe(false);
          let settled = false;
          const settling = peer.settlePluginUpdate("fixture", "managed", mode).then(() => {
            settled = true;
            return undefined;
          });
          await Promise.resolve();
          expect(mode === "drain" && settled).toBe(false);
          if (mode === "drain") {
            await oldHost.invoke(
              "release-update",
              scope,
              { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
              { arguments: { releaseEffect: "update" } },
            );
          }
          await vi.waitFor(
            () =>
              expect(
                activationFinished,
                "replacement activation after retained effect leases expire",
              ).toBe(true),
            {
              timeout: 12000,
            },
          );
          await settling;
          const result = await approval;
          expect(result.packages[0]).toMatchObject({
            binding: { sha256: artifact.sha256 },
            state: "active",
            update: { state: "done", runs: 0, writers: 0 },
          });
          expect(await work).toMatchObject({
            status: mode === "drain" ? "completed" : "cancelled",
          });
        } finally {
          started.mockRestore();
        }
      },
    );
  },
  15000,
);

it("staging another review cannot hide a draining update", async () => {
  await managedFixture(async ({ management, profiles, artifactPath, sha256, replacement }) => {
    profiles.splice(1);
    const first = await management.review("user", artifactPath, sha256);
    await management.approve("user", first.reviewId, "profile");
    const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
    const review = await management.review("user", artifact.artifactPath, artifact.sha256);
    const barrier = new EventEmitter();
    const released = once(barrier, "release");
    const shutdown = Object.getOwnPropertyDescriptor(ProcessPluginHost.prototype, "shutdown")
      ?.value as ProcessPluginHost["shutdown"];
    const stopping = vi
      .spyOn(ProcessPluginHost.prototype, "shutdown")
      .mockImplementation(async function (this: ProcessPluginHost, ...args) {
        barrier.emit("entered");
        await released;
        return shutdown.apply(this, args);
      });
    const entered = once(barrier, "entered");
    const approval = management.approve("user", review.reviewId, "profile");
    await entered;
    try {
      await management.review("other", artifact.artifactPath, artifact.sha256);
      expect(management.list().packages[0]?.update?.state).toBe("draining");
    } finally {
      barrier.emit("release");
      await approval;
      stopping.mockRestore();
    }
  });
});

it.each(["archive", "readiness"] as const)(
  "post-drain %s refusal preserves the selected revision and restores usable bindings",
  async (failure) => {
    await managedFixture(
      async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
        profiles.splice(1);
        const first = await management.review("user", artifactPath, sha256);
        await management.approve("user", first.reviewId, "profile");
        await management.setEnabled("fixture", "managed", "project", true);
        const original = runtime.generations.current().bindings[0];
        if (!original) throw new Error("original binding missing");
        const generation = management.list().generation;
        const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
        const review = await management.review("user", artifact.artifactPath, artifact.sha256);
        const start = ProcessPluginHost.start.bind(ProcessPluginHost);
        const startup = vi
          .spyOn(ProcessPluginHost, "start")
          .mockImplementation((input) =>
            input.instance.package.digest === artifact.sha256
              ? Promise.reject(new Error("replacement readiness refused"))
              : start(input),
          );
        if (failure === "archive") writeFileSync(artifact.artifactPath, "tampered");
        const profile = profiles[0];
        if (!profile) throw new Error("profile missing");
        profile.configRevision = "later-config";
        profile.config = { later: true };
        try {
          await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
            failure === "archive" ? "artifact digest mismatch" : "replacement readiness refused",
          );
          expect(management.list().generation).toBe(generation);
          expect(runtime.generations.current().graph.revision).toBe(generation);
          expect(runtime.generations.current().bindings[0]).toMatchObject({
            config: original.config,
            instance: {
              profileId: original.instance.profileId,
              configRevision: original.instance.configRevision,
            },
          });
          expect(management.list().packages[0]).toMatchObject({
            binding: { sha256 },
            state: "active",
            update: { state: "refused" },
          });
          expect(runtime.dispatcher.discover("profile")).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ descriptor: expect.objectContaining({ kind: "command" }) }),
            ]),
          );
        } finally {
          startup.mockRestore();
        }
      },
    );
  },
);

it("published update cleanup failure stays committed without restoration", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      profiles.splice(1);
      const first = await management.review("user", artifactPath, sha256);
      await management.approve("user", first.reviewId, "profile");
      const before = management.list().generation;
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      const commit = Object.getOwnPropertyDescriptor(InstallReceiptStore.prototype, "commit")
        ?.value as InstallReceiptStore["commit"];
      const publication = vi
        .spyOn(InstallReceiptStore.prototype, "commit")
        .mockImplementation(function (this: InstallReceiptStore, ...args) {
          commit.apply(this, args);
          throw new Error("committed cleanup failure");
        });
      try {
        await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
          "cleanup",
        );
        expect(management.list().generation).not.toBe(before);
        expect(management.list().packages[0]).toMatchObject({
          binding: { sha256: artifact.sha256 },
          state: "active",
          update: { state: "done", reason: "committed cleanup failure" },
        });
        expect(runtime.generations.current().graph.revision).toBe(management.list().generation);
        const peer = pluginManagementMethods(async () => management.list());
        expect((await peer.listPlugins()).packages[0]?.update).toMatchObject({
          state: "done",
          reason: "committed cleanup failure",
        });
      } finally {
        publication.mockRestore();
      }
    },
  );
});

it("pre-drain preserves standalone observer writes and already queued deliveries", async () => {
  await managedFixture(
    async ({
      management,
      runtime,
      profiles,
      artifactPath,
      sha256,
      replacement,
      stateDirectory,
      workspace,
    }) => {
      profiles.splice(1);
      const first = await management.review("user", artifactPath, sha256);
      await management.approve("user", first.reviewId, "profile");
      const barrier = new EventEmitter();
      const released = once(barrier, "release");
      const observe = Object.getOwnPropertyDescriptor(ProcessPluginHost.prototype, "observe")
        ?.value as ProcessPluginHost["observe"];
      const observation = vi
        .spyOn(ProcessPluginHost.prototype, "observe")
        .mockImplementation(async function (this: ProcessPluginHost, ...args) {
          barrier.emit("entered");
          await released;
          return observe.call(this, { ...args[0], remainingMs: 1000 }, args[1]);
        });
      const entered = once(barrier, "entered");
      for (const eventId of ["first-write", "queued-write"])
        runtime.events.publish({
          origin: { profileId: "profile", configRevision: "config", submissionId: null },
          admittedConfig: {},
          event: {
            phase: "config.changed",
            eventId,
            revision: "1",
            outcome: "completed",
            relatedId: "consent-write",
            subject: { kind: "none" },
            context: {
              kind: "configuration",
              runtimeId: "runtime",
              profileId: "profile",
              configRevision: "config",
            },
          },
        });
      await entered;
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      const approval = management.approve("user", review.reviewId, "profile");
      try {
        await vi.waitFor(() =>
          expect(management.list().packages[0]?.update?.state).toBe("draining"),
        );
        expect(runtime.dispatcher.discover("profile")).toEqual([]);
        let settled = false;
        const settling = management
          .settleUpdate("fixture", "managed", "cancel", "user", "profile")
          .then(() => {
            settled = true;
            return undefined;
          });
        // Flush the settlement promise chain while the observer remains explicitly held.
        await nextTurn();
        expect(settled).toBe(false);
        barrier.emit("release");
        await approval;
        await settling;
        expect(settled).toBe(true);
        expect(observation).toHaveBeenCalledTimes(2);
        const state = new PrivateEffectState(stateDirectory, workspace);
        const values = state
          .packageData("fixture", "managed")
          .files.map(({ path }) => JSON.parse(readFileSync(path, "utf8")).value);
        expect(values).toEqual(["observed", "observed"]);
      } finally {
        barrier.emit("release");
        await approval.catch(() => {});
        observation.mockRestore();
      }
    },
    false,
    false,
    true,
  );
});

it.each(["readiness", "receipt", "refusal cleanup"] as const)(
  "fences migration admissions and preserves authority and warning after %s failure",
  async (failure) => {
    await managedFixture(
      async ({
        management,
        runtime,
        artifactPath,
        sha256,
        replacement,
        stateDirectory,
        workspace,
        profiles,
      }) => {
        const started: { host: ProcessPluginHost; profileId: string }[] = [];
        const start = ProcessPluginHost.start.bind(ProcessPluginHost);
        const startup = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
          const host = await start(input);
          started.push({ host, profileId: input.instance.profileId });
          return host;
        });
        try {
          const initial = await management.review("user", artifactPath, sha256);
          await management.approve("user", initial.reviewId, "profile");
          const oldGeneration = management.list().generation;
          const directory = started.find(({ profileId }) => profileId === "profile")?.host
            .stateDirectory;
          if (!directory) throw new Error("authorized state directory missing");
          const inactiveDirectory = join(
            stateDirectory,
            createHash("sha256")
              .update(JSON.stringify(["runtime", "inactive", "fixture", "managed", "managed"]))
              .digest("hex"),
          );
          mkdirSync(inactiveDirectory, { mode: 0o700 });
          const directories = [
            ...started.map(({ host }) => host.stateDirectory),
            inactiveDirectory,
          ];
          for (const path of directories) writeFileSync(join(path, "migration-input.txt"), "old");
          profiles.push({
            profileId: "inactive",
            configRevision: "inactive",
            config: {},
            packages: [{ origin: "fixture", packageId: "managed", enabled: false }],
          });
          const documents = ["profile", "other", "inactive"].map((profileId) => {
            const owner = [profileId, "fixture", "managed", "managed", "data"];
            const path = join(
              openPrivateSubdirectory(stateDirectory, workspace, "plugin-effects"),
              `${createHash("sha256").update(JSON.stringify(owner)).digest("hex")}.json`,
            );
            writePrivateJsonAtomic(path, { owner, revision: "old", value: profileId }, 4096);
            return path;
          });
          const unrelatedOwner = ["profile", "fixture", "another-plugin", "another-plugin", "data"];
          const unrelated = join(
            openPrivateSubdirectory(stateDirectory, workspace, "plugin-effects"),
            `${createHash("sha256").update(JSON.stringify(unrelatedOwner)).digest("hex")}.json`,
          );
          writePrivateJsonAtomic(unrelated, { owner: unrelatedOwner, value: "unrelated" }, 4096);
          const update = replacement("managed", {
            schema: 2,
            concurrentGenerationWrites: true,
            migrateFrom: [1],
            migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate-held"] },
          });
          const review = await management.review("user", update.artifactPath, update.sha256);
          const barrier = new EventEmitter();
          const ready = once(barrier, "ready");
          const watcher = watch(directory, () => {
            if (existsSync(join(directory, "migration-ready"))) barrier.emit("ready");
          });
          const commit = Object.getOwnPropertyDescriptor(InstallReceiptStore.prototype, "commit")
            ?.value as InstallReceiptStore["commit"];
          const receipt = vi
            .spyOn(InstallReceiptStore.prototype, "commit")
            .mockImplementation(function (this: InstallReceiptStore, ...args) {
              if (failure !== "readiness") throw new Error("receipt publication refused");
              return commit.apply(this, args);
            });
          startup.mockImplementation(async (input) => {
            if (failure === "readiness") throw new Error("candidate readiness refused");
            return start(input);
          });
          const shutdown = Object.getOwnPropertyDescriptor(ProcessPluginHost.prototype, "shutdown")
            ?.value as ProcessPluginHost["shutdown"];
          const cleanup = vi
            .spyOn(ProcessPluginHost.prototype, "shutdown")
            .mockImplementation(function (this: ProcessPluginHost, ...args) {
              if (failure === "refusal cleanup" && args[0] === "failed")
                throw new Error("candidate refusal cleanup failed");
              return shutdown.apply(this, args);
            });
          const approval = management
            .approve("user", review.reviewId, "profile")
            .catch((error: unknown) => error);
          try {
            await Promise.race([
              ready,
              approval.then((error: unknown) => {
                throw error;
              }),
            ]);
            expect(documents.map((path) => JSON.parse(readFileSync(path, "utf8")))).toMatchObject([
              { value: "migrated: profile" },
              { value: "other" },
              { value: "inactive" },
            ]);
            expect(readFileSync(unrelated, "utf8")).not.toContain("migrated:");
            await expect(
              management.setEnabled("fixture", "managed", "project", true),
            ).rejects.toThrow("activation in progress");
            await expect(runtime.refresh()).rejects.toThrow("activation in progress");
            expect(management.list().generation).toBe(oldGeneration);
          } finally {
            watcher.close();
            writeFileSync(join(directory, "migration-release"), "release");
          }
          const error = await approval;
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toContain("Data was migrated and not rolled back");
          expect((error as Error).message).toContain(
            failure === "refusal cleanup" ? "candidate refusal cleanup failed" : "refused",
          );
          expect(management.list().packages[0]?.update).toMatchObject({
            state: "refused",
            reason: expect.stringContaining("Data was migrated and not rolled back"),
          });
          expect(runtime.dispatcher.discover("profile")).toEqual([]);
          receipt.mockRestore();
          cleanup.mockRestore();
          startup.mockRestore();
          const refreshFailure = await runtime.refresh().then(
            () => undefined,
            (refreshError: unknown) =>
              refreshError instanceof Error ? refreshError.message : String(refreshError),
          );
          expect(refreshFailure?.includes("Data was migrated and not rolled back")).toBe(
            failure === "refusal cleanup" ? true : undefined,
          );
          expect(runtime.dispatcher.discover("profile")).toEqual([]);
          expect(management.list().packages[0]?.remaining.join(" ")).toContain(
            "Previous-version hosts remain stopped",
          );
        } finally {
          vi.restoreAllMocks();
        }
      },
    );
  },
);

it.each([
  { schema: 1, concurrentGenerationWrites: false, refusal: null, migration: undefined },
  {
    schema: 2,
    concurrentGenerationWrites: true,
    refusal: "plugin state schema change 1 -> 2",
    migration: undefined,
  },
  { schema: 1, concurrentGenerationWrites: true, refusal: null, migration: undefined },
  { schema: 2, concurrentGenerationWrites: true, refusal: null, migration: "migrate" },
  {
    schema: 2,
    concurrentGenerationWrites: true,
    refusal: "plugin state migration failed",
    migration: "migrate-fail",
  },
])(
  "managed replacement preserves a held old write with state $schema/$concurrentGenerationWrites/$migration",
  async ({ schema, concurrentGenerationWrites, refusal, migration }) => {
    const hosts: ProcessPluginHost[] = [];
    const start = ProcessPluginHost.start.bind(ProcessPluginHost);
    const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
      const host = await start(input);
      hosts.push(host);
      return host;
    });
    try {
      await managedFixture(
        async ({
          management,
          runtime,
          artifactPath,
          sha256,
          replacement,
          stateDirectory,
          workspace,
          profiles,
        }) => {
          const review = await management.review("user", artifactPath, sha256);
          await management.approve("user", review.reviewId, "profile");
          const oldGeneration = management.list().generation;
          const oldHost = hosts[0];
          const record = runtime.dispatcher
            .discover("profile")
            .find(({ descriptor }) => descriptor.kind === "command");
          if (!oldHost || !record) throw new Error("old command missing");
          const migrationDirectories: string[] = [];
          if (migration) {
            const inactive = "inactive";
            profiles.push({
              profileId: inactive,
              configRevision: "inactive-config",
              config: {},
              packages: [{ origin: "fixture", packageId: "managed", enabled: false }],
            });
            const inactiveDirectory = join(
              stateDirectory,
              createHash("sha256")
                .update(JSON.stringify(["runtime", inactive, "fixture", "managed", "managed"]))
                .digest("hex"),
            );
            mkdirSync(inactiveDirectory, { mode: 0o700 });
            migrationDirectories.push(
              ...hosts.map((host) => host.stateDirectory),
              inactiveDirectory,
            );
            for (const path of migrationDirectories)
              writeFileSync(join(path, "migration-input.txt"), "old executable state");
          }
          const invoked = vi.spyOn(oldHost, "invoke");
          let serial = 0;
          const invoke = (input: Parameters<PluginCommandDispatcher["invoke"]>[1]) =>
            runtime.dispatcher.invoke(
              { registrationId: record.registrationId, expectedRevision: record.revision },
              input,
              {
                identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
                profileId: "profile",
                configRevision: "config",
                submissionId: `state-${++serial}`,
                clientId: "user",
                admittedConfig: {},
                permissionCeiling: ["state.read", "state.write"],
              },
            ).completed;
          const late = invoke({
            request: {
              method: "host.effect.admit",
              holdEffect: "late",
              params: {
                remainingMs: 10000,
                effect: {
                  kind: "state.compare-exchange",
                  key: "late",
                  expectedRevision: null,
                  value: "old late write",
                },
              },
            },
          });
          const barrier = await invoke({ effectBarrier: "late" });
          expect(barrier).toMatchObject({
            status: "completed",
            output: { actionId: expect.any(String) },
          });
          const originalScope = invoked.mock.calls[0]?.[1];
          if (!originalScope) throw new Error("held invocation scope missing");
          const artifact = replacement("managed", {
            schema,
            concurrentGenerationWrites,
            ...(migration
              ? {
                  migrateFrom: [1],
                  migration: {
                    kind: "process" as const,
                    command: "node",
                    args: ["peer.mjs", migration],
                  },
                }
              : {}),
          });
          const update = await management.review("user", artifact.artifactPath, artifact.sha256);
          expect(
            update.label.includes(
              "this update changes the plugin's stored data format; your data will be migrated by the plugin",
            ),
          ).toBe(Boolean(migration));
          try {
            const approving = management.approve("user", update.reviewId, "profile");
            if (!concurrentGenerationWrites || migration) {
              await vi.waitFor(() => {
                if (management.list().packages[0]?.update?.state !== "draining")
                  throw new Error("update not draining");
              });
              await oldHost.invoke(
                "release-before-drain",
                originalScope,
                { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
                { arguments: { releaseEffect: "late" } },
              );
              await late;
            }
            const outcome = await approving.then(
              () => null,
              (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
            expect(outcome === null).toBe(refusal === null);
            expect(outcome ?? "").toContain(refusal ?? "");
            expect(management.list().generation === oldGeneration).toBe(refusal !== null);
            expect(hosts).toHaveLength(migration ? (refusal ? 2 : 3) : refusal ? 2 : 4);
            expect(management.list().packages[0]?.update?.state).toBe(
              refusal ? "refused" : concurrentGenerationWrites && !migration ? "draining" : "done",
            );
            expect(
              migrationDirectories.map((path) =>
                readFileSync(join(path, "migration-input.txt"), "utf8"),
              ),
            ).toEqual(
              migration
                ? [
                    refusal ? "old executable state" : "migrated: old executable state",
                    "old executable state",
                    "old executable state",
                  ]
                : [],
            );
            if (migration && refusal) {
              return;
            }
            // Old executables retain writable directories, even during compatible overlap.
            const quiescence = runtime.generations
              .quiesceWriters(
                oldGeneration,
                pluginStateWriterIdentity(stateDirectory, { origin: "fixture", id: "managed" }),
                0,
              )
              .then((release) => {
                release();
                return null;
              });
            await expect(quiescence).rejects.toThrow("state migration blocked by lease");
          } finally {
            if (concurrentGenerationWrites && !migration) {
              await oldHost.invoke(
                "release-late",
                originalScope,
                { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
                { arguments: { releaseEffect: "late" } },
              );
              await late;
            }
          }
          expect(await late).toMatchObject({
            status: "completed",
            output: { result: { status: "completed", effects: "known" } },
          });
          const readRecord = runtime.dispatcher
            .discover("profile")
            .find(({ descriptor }) => descriptor.kind === "command");
          if (!readRecord) throw new Error("selected command missing");
          const read = await runtime.dispatcher.invoke(
            { registrationId: readRecord.registrationId, expectedRevision: readRecord.revision },
            {},
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId: "read-late",
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: ["state.read"],
            },
          ).completed;
          expect(read).toMatchObject({ status: "completed" });
          const state = new PrivateEffectState(stateDirectory, workspace);
          const file = state.packageData("fixture", "managed").files[0];
          if (!file) throw new Error("late state document missing");
          expect(JSON.parse(readFileSync(file.path, "utf8"))).toMatchObject({
            value: migration === "migrate" ? "migrated: old late write" : "old late write",
            mutation: { generation: oldGeneration },
          });
        },
      );
    } finally {
      started.mockRestore();
    }
  },
  15000,
);

it.each(["readiness", "second capability", "publication"] as const)(
  "refused approval leaves permissions and profile enablement unchanged after %s failure",
  async (failure) => {
    await managedFixture(
      async ({ management, journal, profiles, artifactPath, sha256 }) => {
        const profile = profiles[0];
        if (!profile) throw new Error("profile missing");
        const configured = profile.packages[0];
        if (!configured) throw new Error("profile package missing");
        configured.enabled = false;
        const previousPackages = structuredClone(profile.packages);
        const previousAuthority = await journal.grants.read(profile.profileId);
        const review = await management.review("user", artifactPath, sha256);
        const generation = management.list().generation;
        const approve = journal.grants.approve.bind(journal.grants);
        const batch = vi.spyOn(journal.grants, "approve");
        const publication = vi.spyOn(InstallReceiptStore.prototype, "commit");
        if (failure === "publication")
          publication.mockImplementation(() => {
            throw new Error("publication injection");
          });
        const start = ProcessPluginHost.start.bind(ProcessPluginHost);
        let started = 0;
        const hosts = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
          if (failure === "readiness" && ++started === 2) throw new Error("readiness injection");
          return start(input);
        });
        if (failure === "second capability")
          batch.mockImplementation((offers, createdAt) => {
            const second = offers[1];
            if (!second) throw new Error("second capability missing");
            return approve(
              offers.map((offer, index) => (index === 1 ? { ...second, grantId: "" } : offer)),
              createdAt,
            );
          });
        try {
          await expect(
            management.approve("user", review.reviewId, profile.profileId),
          ).rejects.toThrow(
            failure === "second capability"
              ? "invalid grant authority record"
              : `${failure} injection`,
          );
          const authority = await journal.grants.read(profile.profileId);
          expect(authority.grants.filter((grant) => grant.status === "active")).toEqual(
            previousAuthority.grants,
          );
          expect(authority.grants).toHaveLength(
            failure === "publication" ? (batch.mock.calls[0]?.[0].length ?? -1) : 0,
          );
          expect(authority.epoch).toBe(
            failure === "publication" ? authority.grants.length * 2 : previousAuthority.epoch,
          );
          expect(authority.incarnation).toBe(previousAuthority.incarnation);
          expect(profile.packages).toEqual(previousPackages);
          expect(management.list().generation).toBe(generation);
          expect(batch).toHaveBeenCalledTimes(failure === "readiness" ? 0 : 1);
        } finally {
          publication.mockRestore();
          batch.mockRestore();
          hosts.mockRestore();
        }
      },
      false,
      false,
      false,
      false,
      true,
    );
  },
);
it.each(["publication cleanup", "restoration", "profile lock cleanup"] as const)(
  "production approval preserves durable enablement authority after %s failure",
  async (failure) => {
    await managedFixture(async ({ artifactPath, sha256, workspace, stateDirectory }) => {
      const appState = join(stateDirectory, "compensation-runtime");
      mkdirSync(appState, { mode: 0o700 });
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      let profileId = "";
      let persistedEnablement = false;
      let saves = 0;
      // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
      const save = PrivateProfileStore.prototype.save;
      const persistence = vi
        .spyOn(PrivateProfileStore.prototype, "save")
        .mockImplementation(function (this: PrivateProfileStore, profile, revisions) {
          if (profile.id !== profileId) return save.call(this, profile, revisions);
          saves++;
          if (failure === "restoration" && saves === 2) throw new Error("restoration injection");
          const result = save.call(this, profile, revisions);
          if (saves === 1 && result.length === 0) {
            const saved = openPrivateProfileStore({
              stateDirectory: appState,
              workspaceDirectory: workspace,
            }).loadProfile(profileId);
            expect(saved).toMatchObject({
              status: "available",
              definition: {
                sections: {
                  pluginConfiguration: {
                    local: {
                      hostPackages: [{ origin: "fixture", packageId: "managed", enabled: true }],
                    },
                  },
                },
              },
            });
            persistedEnablement = true;
            if (failure === "profile lock cleanup")
              throw new Error("profile lock cleanup injection");
          }
          return result;
        });
      const cleanup = vi.spyOn(ProfileDraftCatalog.prototype, "rebaseUnchangedDrafts");
      if (failure !== "profile lock cleanup")
        cleanup.mockImplementationOnce(() => {
          throw new Error("publication cleanup injection");
        });
      let rejection: unknown;
      try {
        if (!peer.reviewPlugin || !peer.approvePlugin || !peer.listPlugins)
          throw new Error("plugin management unavailable");
        profileId = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(artifactPath, sha256);
        try {
          await peer.approvePlugin(review.reviewId);
        } catch (error) {
          rejection = error;
        }
        expect(rejection).toBeInstanceOf(Error);
        expect(persistedEnablement).toBe(true);
        expect((await peer.listPlugins()).packages).toEqual([]);
      } finally {
        persistence.mockRestore();
        cleanup.mockRestore();
        await connection.close();
        await app.close();
      }
      const saved = openPrivateProfileStore({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      }).loadProfile(profileId);
      if (saved?.status !== "available") throw new Error("saved profile missing");
      const enabled = saved.definition.sections.pluginConfiguration?.local?.["hostPackages"];
      const persisted = await openJournal(join(appState, "journal.sqlite"));
      try {
        const grants = (await persisted.grants.read(profileId)).grants.filter(
          (grant) => grant.status === "active",
        );
        expect(enabled).toEqual(
          failure === "restoration"
            ? [{ origin: "fixture", packageId: "managed", enabled: true }]
            : undefined,
        );
        expect(grants.length > 0).toBe(failure === "restoration");
        expect(grants.every((grant) => grant.selector.family === "plugin")).toBe(true);
      } finally {
        await persisted.close();
      }
      const genericFailureMessage = expect.any(String);
      expect(rejection).toMatchObject({
        message:
          failure === "restoration"
            ? "profile restoration uncertain; approval grants retained"
            : genericFailureMessage,
      });
    });
  },
);
it.each(["ordinary", "guarded"] as const)(
  "%s profile Save reports persisted bindings when host reconciliation fails",
  async (mode) => {
    await managedFixture(async ({ artifactPath, sha256, workspace, stateDirectory }) => {
      const appState = join(stateDirectory, "save-failure-runtime");
      mkdirSync(appState, { mode: 0o700 });
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      const start = vi.spyOn(ProcessPluginHost, "start");
      try {
        if (!peer.reviewPlugin || !peer.approvePlugin || !peer.setPluginEnabled)
          throw new Error("plugin management unavailable");
        const original = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(artifactPath, sha256);
        await peer.approvePlugin(review.reviewId);
        const created = await peer.createProfile("New binding");
        if (created.status !== "created") throw new Error("profile missing");
        const profileId = created.profile.id;
        await peer.selectProfile(profileId);
        await peer.setPluginConfigurationFollowSource(profileId, original);
        await peer.openProfileEditor(profileId);
        const guard = peer.getProfileEditorState(profileId)?.guard;
        if (!guard) throw new Error("profile guard missing");
        start.mockClear().mockRejectedValueOnce(new Error("readiness injection"));
        await expect(
          mode === "ordinary"
            ? peer.saveDraft(profileId)
            : peer.saveProfileEditor(profileId, guard),
        ).rejects.toThrow("Profile changes were saved, but plugin reconciliation failed");
        const saved = openPrivateProfileStore({
          stateDirectory: appState,
          workspaceDirectory: workspace,
        }).loadProfile(profileId);
        expect(saved).toMatchObject({
          status: "available",
          definition: {
            sections: {
              pluginConfiguration: { source: { kind: "follow", profileId: original } },
            },
          },
        });
        expect(start).toHaveBeenCalledTimes(1);
        start.mockRestore();
        expect(
          (await peer.setPluginEnabled("fixture", "managed", "profile", true)).packages[0],
        ).toMatchObject({ enabled: true, state: "active" });
      } finally {
        start.mockRestore();
        await connection.close();
        await app.close();
      }
    });
  },
);

it("three sequential installs and repeated enable save refreshes retire drained hosts within capacity", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, profiles, replacement }) => {
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profiles.splice(1);
      const started = vi.spyOn(ProcessPluginHost, "start");
      try {
        for (const packageId of ["managed", "memory", "plan"]) {
          if (packageId !== "managed")
            profile.packages.push({ origin: "fixture", packageId, enabled: true });
          const artifact =
            packageId === "managed" ? { artifactPath, sha256 } : replacement(packageId);
          const review = await management.review("user", artifact.artifactPath, artifact.sha256);
          await management.approve("user", review.reviewId, profile.profileId);
          expect(
            runtime.dispatcher
              .discover("profile")
              .filter(({ descriptor }) => descriptor.kind === "command"),
          ).toHaveLength(profile.packages.length);
        }
        const generation = runtime.generations.current().graph.revision;
        const retained = runtime.generations.acquire(generation, "invocation", "held work");
        try {
          await runtime.refresh();
          expect(runtime.generations.drainStatus(generation).retired).toBe(false);
          expect(started.mock.calls[0]?.[0].ledger.snapshot().instances).toBe(6);
        } finally {
          retained.release();
        }
        await vi.waitFor(() =>
          expect(runtime.generations.drainStatus(generation).retired).toBe(true),
        );
        for (let index = 0; index < 3; index++) {
          await management.setEnabled("fixture", "plan", "project", true);
          profile.configRevision = `saved-${index}`;
          await runtime.refresh();
          expect(started.mock.calls[0]?.[0].ledger.snapshot().instances).toBe(3);
        }
      } finally {
        started.mockRestore();
      }
    },
  );
}, 15000);

it("profile host capacity refuses a fifth package without replacing the selected graph", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, profiles, replacement }) => {
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profiles.splice(1);
      for (const packageId of ["managed", "memory", "plan", "goal"]) {
        if (packageId !== "managed")
          profile.packages.push({ origin: "fixture", packageId, enabled: true });
        const artifact =
          packageId === "managed" ? { artifactPath, sha256 } : replacement(packageId);
        const review = await management.review("user", artifact.artifactPath, artifact.sha256);
        await management.approve("user", review.reviewId, profile.profileId);
      }
      const generation = runtime.generations.current().graph.revision;
      profile.packages.push({ origin: "fixture", packageId: "extra", enabled: true });
      const artifact = replacement("extra");
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      await expect(management.approve("user", review.reviewId, profile.profileId)).rejects.toThrow(
        "selected profile instance capacity unavailable",
      );
      expect(runtime.generations.current().graph.revision).toBe(generation);
      expect(
        runtime.dispatcher
          .discover("profile")
          .filter(({ descriptor }) => descriptor.kind === "command"),
      ).toHaveLength(4);
    },
  );
}, 10000);

it("install review approval activates once and new admissions use the new generation", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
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
    const other = runtime.dispatcher.discover("other");
    expect(other).toHaveLength(3);
    expect(other.map((item) => item.registrationId)).not.toContain(record.registrationId);
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    profile.configRevision = "config-edited";
    const next = runtime.dispatcher.invoke(
      { registrationId: record.registrationId, expectedRevision: record.revision },
      {},
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config-edited",
        submissionId: "after-edit",
        clientId: "user",
        admittedConfig: { edited: true },
        permissionCeiling: ["state.read"],
      },
    );
    expect(await next.completed).toMatchObject({
      status: "completed",
      output: { scope: { configRevision: "config-edited" } },
    });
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

it("same-digest reapproval cannot cancel work admitted afterward", async () => {
  await managedFixture(async ({ management, runtime, profiles, artifactPath, sha256 }) => {
    profiles.splice(1);
    for (let approval = 0; approval < 2; approval++) {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
    }
    const record = runtime.dispatcher
      .discover("profile")
      .find(({ descriptor }) => descriptor.kind === "command");
    if (!record) throw new Error("command missing");
    const barrier = new EventEmitter();
    const release = once(barrier, "release");
    const entered = once(barrier, "entered");
    const invoking = vi
      .spyOn(ProcessPluginHost.prototype, "invoke")
      .mockImplementation(async () => {
        barrier.emit("entered");
        await release;
        return { status: "completed", output: null };
      });
    const cancelling = vi.spyOn(ProcessPluginHost.prototype, "cancel");
    try {
      const work = runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {},
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "config",
          submissionId: "later",
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: [],
        },
      ).completed;
      await entered;
      expect(management.list().packages[0]?.update).toMatchObject({
        state: "done",
        runs: 0,
        writers: 0,
      });
      await management.settleUpdate("fixture", "managed", "cancel", "user", "profile");
      expect(cancelling).not.toHaveBeenCalled();
      barrier.emit("release");
      expect(await work).toMatchObject({ status: "completed" });
    } finally {
      barrier.emit("release");
      invoking.mockRestore();
      cancelling.mockRestore();
    }
  });
});

it("failed old executable restart preserves unrelated hosts and frozen contracts", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      profiles.splice(1);
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      const initial = await management.review("user", artifactPath, sha256);
      await management.approve("user", initial.reviewId, "profile");
      profile.packages.push({ origin: "fixture", packageId: "memory", enabled: true });
      const memory = replacement("memory");
      const memoryReview = await management.review("user", memory.artifactPath, memory.sha256);
      await management.approve("user", memoryReview.reviewId, "profile");
      const healthy = runtime.generations
        .current()
        .bindings.find(({ instance }) => instance.package.id === "memory");
      const command = runtime.dispatcher
        .discover("profile")
        .find(({ key, descriptor }) => key.packageId === "memory" && descriptor.kind === "command");
      if (!healthy || !command) throw new Error("unrelated command missing");
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      const restarting = vi
        .spyOn(ProcessPluginHost, "start")
        .mockRejectedValue(new Error("restart refused"));
      const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
      try {
        await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
          "restart refused",
        );
        expect(shutdown).toHaveBeenCalledTimes(1);
        expect(runtime.dispatcher.discover("profile")).toContainEqual(command);
        expect(
          await runtime.dispatcher.invoke(
            { registrationId: command.registrationId, expectedRevision: command.revision },
            {},
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId: "healthy",
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: [],
            },
          ).completed,
        ).toMatchObject({ status: "completed" });
      } finally {
        restarting.mockRestore();
        shutdown.mockRestore();
      }
    },
  );
});

it.each(["refresh", "drain"] as const)(
  "retained loop interactions respect %s admission",
  async (mode) => {
    await managedFixture(
      async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
        const started = vi.spyOn(ProcessPluginHost, "start");
        // oxlint-disable-next-line typescript/unbound-method -- Forward other handlers with their original receiver.
        const invoke = ProcessPluginHost.prototype.invoke;
        let finish!: (result: { status: "completed"; output: null }) => void;
        const loopResult = new Promise<{ status: "completed"; output: null }>((resolve) => {
          finish = resolve;
        });
        let captured!: Parameters<PluginCommandDispatcher["captureOccurrence"]>[1];
        let retained!: Parameters<PluginCommandDispatcher["captureOccurrence"]>[0];
        const invocations = vi
          .spyOn(ProcessPluginHost.prototype, "invoke")
          .mockImplementation(function (this: ProcessPluginHost, ...args) {
            if (args[2].id !== "retained-loop") return invoke.apply(this, args);
            captured = args[1];
            return loopResult;
          });
        const callbacks = vi
          .spyOn(ProcessPluginHost.prototype, "viewAction")
          .mockImplementation(async (params) => {
            // Production callbacks capture the rebuilt scope against the admitted operation first.
            runtime.dispatcher.captureOccurrence(retained, params.scope, performance.now() + 1000, {
              permissionMode: "declared",
              requestedCapabilities: ["presentation.publish"],
            });
            finish({ status: "completed", output: null });
            return {
              instanceId: params.instanceId,
              invocationId: params.invocationId,
              status: "completed",
              output: null,
            };
          });
        const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
        const joiner = new AttachmentContributions(
          runtime.dispatcher,
          runtime.contributions.presentation,
          portableContributionMode,
          () => "config",
        );
        let completed: Promise<unknown> | undefined;
        try {
          const review = await management.review("user", artifactPath, sha256);
          await management.approve("user", review.reviewId, "profile");
          await commandBarrier(runtime.dispatcher);
          const records = runtime.dispatcher.discover("profile");
          const loop = records.find(({ descriptor }) => descriptor.kind === "loop");
          const view = records.find(({ descriptor }) => descriptor.kind === "view");
          const instance = started.mock.calls
            .map(([input]) => input.instance)
            .find((item) => item.profileId === "profile");
          if (!loop || !view || !instance || view.descriptor.kind !== "view")
            throw new Error("missing retained interaction fixture");
          retained = instance;
          const descriptor = view.descriptor;
          completed = runtime.dispatcher.invokeCustomization(
            { registrationId: loop.registrationId, expectedRevision: loop.revision },
            {},
            {
              identity,
              profileId: "profile",
              configRevision: "config",
              clientId: "client",
              submissionId: "submission",
              admittedConfig: {},
              permissionCeiling: ["presentation.publish"],
            },
            "retained-run",
            "loop",
          );
          const occurrence = runtime.dispatcher.captureOccurrence(instance, captured, 10000, {
            permissionMode: "declared",
            requestedCapabilities: ["presentation.publish"],
          });
          const ledger = new PluginEffectLedger(
            { current: () => ({ epoch: 0, allowed: true }) },
            { "presentation.publish": runtime.contributions.presentation },
            () => 0,
            portableContributionMode,
          );
          const occurrenceId = ledger.issue(occurrence);
          const publish = async (expectedRevision: string) => {
            const admitted = ledger.admit({
              instanceId: instance.instanceId,
              occurrenceId,
              remainingMs: 1000,
              effect: {
                kind: "presentation.publish",
                registrationId: view.registrationId,
                expectedRevision,
                delivery: {
                  kind: "panel",
                  view: {
                    target: { identity, operationId: captured.operationId },
                    execution: {
                      profileId: "profile",
                      configRevision: "config",
                      generation: instance.generation,
                      runId: captured.runId,
                    },
                    scope: {
                      pluginId: "managed",
                      pluginGeneration: instance.generation,
                      viewId: "status",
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
          joiner.attach("connection", "attachment", identity, "profile", () => true);
          const actionFor = (): PublicParams<"client.view.action"> => {
            const binding = joiner.snapshot("connection", "attachment").viewBindings[0];
            const handle = binding?.actions[0]?.handle;
            if (!binding || !handle) throw new Error("missing required interaction");
            return {
              attachmentId: "attachment",
              target: binding.target,
              execution: binding.execution,
              scope: binding.scope,
              nodeId: "continue",
              ...handle,
              value: { kind: "press" },
            };
          };
          await publish(view.revision);
          const replaced = actionFor();
          const checkWithdrawal = async () => {
            const delivery = runtime.contributions.presentation.snapshot()[0];
            if (!delivery) throw new Error("missing delivery");
            const artifact = replacement("managed", {
              schema: 1,
              concurrentGenerationWrites: false,
            });
            const updateReview = await management.review(
              "user",
              artifact.artifactPath,
              artifact.sha256,
            );
            const approval = management.approve("user", updateReview.reviewId, "profile");
            try {
              await vi.waitFor(() =>
                expect(management.list().packages[0]?.update?.state).toBe("draining"),
              );
              expect(runtime.contributions.presentation.snapshot()).toEqual([]);
              await expect(runtime.dispatcher.viewAction(delivery, replaced)).rejects.toThrow(
                "not-authorized",
              );
              expect(callbacks).not.toHaveBeenCalled();
            } finally {
              finish({ status: "completed", output: null });
              await completed;
              await approval;
            }
          };
          if (mode === "drain") return await checkWithdrawal();
          const other = profiles[1];
          if (!other) throw new Error("missing unrelated profile");
          other.configRevision = "other-saved";
          await runtime.refresh();
          expect(runtime.generations.current().graph.revision).not.toBe(instance.generation);
          expect(
            runtime.dispatcher
              .discover("profile")
              .some((record) => record.registrationId === view.registrationId),
          ).toBe(false);
          expect(runtime.contributions.presentation.snapshot()).toHaveLength(1);
          const retainedDelivery = runtime.contributions.presentation.snapshot()[0];
          if (!retainedDelivery) throw new Error("retained delivery was reclaimed");
          await publish(retainedDelivery.revision);
          await expect(joiner.action("connection", replaced)).rejects.toThrow("stale-target");
          const action = actionFor();
          const staleDelivery = runtime.contributions.presentation.snapshot()[0];
          if (!staleDelivery) throw new Error("replacement delivery missing");
          await expect(
            runtime.dispatcher.viewAction(
              {
                ...staleDelivery,
                occurrence: { ...staleDelivery.occurrence, runId: "different-run" },
              },
              action,
            ),
          ).rejects.toThrow("not-authorized");
          expect(await joiner.action("connection", action)).toMatchObject({ status: "accepted" });
          expect(callbacks).toHaveBeenCalledTimes(1);
          const stale = action;
          await completed;
          expect(runtime.contributions.presentation.snapshot()).toEqual([]);
          await expect(joiner.action("connection", stale)).rejects.toThrow("stale-target");
          await expect(runtime.dispatcher.viewAction(staleDelivery, stale)).rejects.toThrow(
            "not-authorized",
          );
        } finally {
          finish?.({ status: "completed", output: null });
          await completed;
          joiner.dispose();
          callbacks.mockRestore();
          invocations.mockRestore();
          started.mockRestore();
        }
      },
      false,
      false,
      false,
      false,
      false,
      true,
    );
  },
  15000,
);

it("disable withdraws commands views and observers before acknowledgement", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    await commandBarrier(runtime.dispatcher);
    expect(runtime.dispatcher.discover("profile").map(({ descriptor }) => descriptor.kind)).toEqual(
      ["observer", "command", "view"],
    );
    expect(runtime.events.hasConsumers).toBe(true);
    const installed = management.list();
    runtime.events.publish({
      origin: { profileId: "profile", configRevision: "config", submissionId: "operation" },
      admittedConfig: {},
      event: {
        phase: "run.settled",
        eventId: "before-disable",
        revision: "1",
        outcome: "completed",
        relatedId: "publish-config",
        subject: { kind: "none" },
        context: {
          kind: "operation",
          scope: {
            runtimeId: "runtime",
            historyId: "history",
            sessionId: "session",
            profileId: "profile",
            configRevision: "config",
            generation: installed.generation,
            operationId: "operation",
            runId: "run",
          },
        },
      },
    });
    await vi.waitFor(() => expect(runtime.contributions.presentation.snapshot()).toHaveLength(1));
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
      expect(runtime.events.hasConsumers).toBe(false);
      expect(management.list().packages).toEqual([]);
      expect(runtime.dispatcher.registry.discover()).toEqual([]);
    });
  },
);

it.each([false, true])(
  "production command and non-run observer consent (inherit-profile=%s)",
  async (inheritProfile) => {
    await managedFixture(
      async ({
        management,
        runtime,
        journal,
        artifactPath,
        sha256,
        consent,
        consentRequests,
        profiles,
      }) => {
        const review = await management.review("user", artifactPath, sha256);
        await management.approve("user", review.reviewId, "profile");
        const record = runtime.dispatcher
          .discover("profile")
          .find(({ descriptor }) => descriptor.kind === "command");
        if (!record) throw new Error("command missing");
        let serial = 0;
        const invoke = (input: Parameters<PluginCommandDispatcher["invoke"]>[1]) =>
          runtime.dispatcher.invoke(
            { registrationId: record.registrationId, expectedRevision: record.revision },
            input,
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId: `consent-${++serial}`,
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: runtime.permissions("profile"),
            },
          ).completed;
        await invoke({});
        const grantsBefore = (await journal.grants.read("profile")).grants;
        const [originalProfile, otherProfile] = profiles;
        if (!originalProfile || !otherProfile) throw new Error("fixture profiles missing");
        const decide = async (decision: "allow-once" | "deny", run: boolean) => {
          await vi.waitFor(() => expect(consentRequests).toHaveLength(1));
          const pending = consentRequests.shift();
          if (!pending) throw new Error("consent missing");
          expect(pending.target.execution).toMatchObject({
            profileId: "profile",
            configRevision: "config",
          });
          expect(pending.target.execution.runId === null).toBe(!run);
          expect(parsePluginApproval(pending.target.target)).toEqual(pending.target.target);
          // A later profile edit cannot transfer the admitted request's ownership.
          otherProfile.configRevision = "later-other-config";
          const displayed = await consent.offers(pending.target);
          expect(displayed.offers[0]?.risk).toContain("Write plugin state in namespace");
          await consent.decide(
            pending.target.approvalId,
            pending.target.target,
            {
              decision,
              offerId: displayed.defaultOfferId,
              expectedEpoch: displayed.epoch,
              revision: displayed.revision,
              highRiskConfirmed: false,
            },
            () => true,
          );
          pending.settle(decision === "allow-once");
        };
        for (const decision of ["allow-once", "deny"] as const) {
          const command = invoke({
            request: {
              method: "host.effect.admit",
              execute: true,
              params: {
                remainingMs: 10000,
                effect: {
                  kind: "state.compare-exchange",
                  key: decision,
                  expectedRevision: null,
                  value: "command",
                },
              },
            },
          });
          if (inheritProfile) await decide(decision, true);
          const result = await command;
          const outcome =
            inheritProfile && decision === "deny"
              ? { status: "refused", effects: "none", reason: "not-authorized" }
              : {
                  status: "completed",
                  effects: "known",
                  value: { mutation: { beforeRevision: null } },
                };
          expect(result, JSON.stringify(result)).toMatchObject({
            output: { result: [outcome, { error: "already-terminal" }] },
          });
          runtime.events.publish({
            origin: { profileId: "profile", configRevision: "config", submissionId: decision },
            admittedConfig: {},
            event: {
              phase: "config.changed",
              eventId: `observer-${decision}`,
              revision: "1",
              outcome: "completed",
              relatedId: "consent-write",
              subject: { kind: "none" },
              context: {
                kind: "configuration",
                runtimeId: "runtime",
                profileId: "profile",
                configRevision: "config",
              },
            },
          });
          if (inheritProfile) await decide(decision, false);
          await vi.waitFor(async () => {
            const barrier = await invoke({});
            const value = expect.objectContaining({
              mutation: expect.objectContaining({
                beforeRevision: null,
                runId: null,
                operationId: null,
              }),
            });
            const observed = expect.objectContaining({
              ...outcome,
              ...("value" in outcome ? { value } : {}),
            });
            expect(barrier, JSON.stringify(barrier)).toMatchObject({
              output: {
                observations: expect.arrayContaining([
                  expect.objectContaining({
                    event: expect.objectContaining({ eventId: `observer-${decision}` }),
                    result: observed,
                  }),
                ]),
              },
            });
          });
          expect(consentRequests).toEqual([]);
        }
        expect((await journal.grants.read("profile")).grants).toEqual(grantsBefore);
        originalProfile.permissions = [];
        expect(runtime.permissions("profile")).toEqual([]);
      },
      inheritProfile,
      false,
      true,
    );
  },
);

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

it("artifact bytes changed after review cannot be approved and install nothing", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, replacement }) => {
    const review = await management.review("user", artifactPath, sha256);
    const reviewed = readFileSync(artifactPath);
    writeFileSync(artifactPath, readFileSync(replacement().artifactPath));
    await expect(management.approve("user", review.reviewId)).rejects.toThrow(
      "artifact digest mismatch",
    );
    expect(management.list().packages).toEqual([]);
    expect(runtime.dispatcher.discover("profile")).toEqual([]);
    // The consumed review cannot be retried; restored bytes need a fresh review.
    writeFileSync(artifactPath, reviewed);
    await expect(management.approve("user", review.reviewId)).rejects.toThrow("review unavailable");
    const fresh = await management.review("user", artifactPath, sha256);
    expect((await management.approve("user", fresh.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });
  });
});

it("profile activation is explicit and project disable still wins", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    const other = profiles[1];
    if (!other) throw new Error("other profile missing");
    other.packages = [];
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    expect(runtime.dispatcher.discover("profile").length).toBeGreaterThan(0);
    expect(runtime.dispatcher.discover("other")).toEqual([]);
    other.config = {
      sections: {
        pluginConfiguration: {
          values: {
            hostSelections: {
              tools: [{ origin: "fixture", packageId: "managed", contributionId: "status" }],
            },
          },
        },
      },
    };
    await runtime.refresh();
    expect(runtime.dispatcher.discover("other")).toEqual([]);
    other.packages = [{ origin: "fixture", packageId: "managed", enabled: true }];
    await runtime.refresh();
    expect(runtime.dispatcher.discover("other").length).toBeGreaterThan(0);
    await management.setEnabled("fixture", "managed", "project", false);
    await runtime.refresh();
    expect(runtime.dispatcher.discover("profile")).toEqual([]);
    expect(runtime.dispatcher.discover("other")).toEqual([]);
  });
});

it("upgrade enables existing installs once for only the current profile and discloses it", async () => {
  await managedFixture(async ({ management, artifactPath, sha256, profiles }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    for (const profile of profiles) profile.packages = [];
    const enabled: string[] = [];
    management.migrateProfiles("profile", (origin, packageId) => {
      profiles[0]?.packages.push({ origin, packageId, enabled: true });
      enabled.push(packageId);
    });
    management.migrateProfiles("other", () => {
      throw new Error("migration repeated");
    });
    expect(enabled).toEqual(["managed"]);
    expect(profiles[0]?.packages).toEqual([
      { origin: "fixture", packageId: "managed", enabled: true },
    ]);
    expect(profiles[1]?.packages).toEqual([]);
    expect(management.list().packages[0]?.label).toContain("enabled only for profile profile");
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

it("uninstall keeps data for reinstall and purge waits for removal then deletes only package namespaces", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, stateDirectory, workspace }) => {
      const store = new PrivateEffectState(stateDirectory, workspace);
      const ledger = new PluginEffectLedger(
        { current: () => ({ epoch: 0, allowed: true }) },
        { "state.read": store, "state.compare-exchange": store },
        () => 0,
      );
      const scopes = [
        ["profile", "fixture", "managed", "notes"],
        ["other-profile", "fixture", "managed", "history"],
        ["profile", "fixture", "other-package", "notes"],
        ["profile", "other-origin", "managed", "notes"],
      ] as const;
      const occurrences = scopes.map(([profileId, origin, id, stateNamespace], index) =>
        ledger.issue({
          instance: {
            runtimeId: "runtime",
            instanceId: `instance-${index}`,
            profileId,
            configRevision: "config",
            generation: "generation",
            stateNamespace,
            package: { origin, id, digest: "digest", version: { major: 1, minor: 0, patch: 0 } },
          },
          operationId: null,
          runId: null,
          permissionMode: "declared",
          requestedCapabilities: ["state.read", "state.write"],
          permissionCeiling: ["state.read", "state.write"],
          deadline: 10000,
          purpose: "invocation",
          admittedConfig: {},
          registryLease: "test-lease",
        }),
      );
      const perform = (index: number, effect: Parameters<typeof ledger.admit>[0]["effect"]) => {
        const occurrenceId = occurrences[index];
        if (!occurrenceId) throw new Error("missing test occurrence");
        return ledger.execute(
          ledger.admit({
            instanceId: `instance-${index}`,
            occurrenceId,
            effect,
            remainingMs: 1000,
          }),
        );
      };
      const install = async () => {
        const review = await management.review("user", artifactPath, sha256);
        return management.approve("user", review.reviewId);
      };
      const core = join(stateDirectory, "core.json");
      writeFileSync(core, "core state");
      try {
        await install();
        for (let index = 0; index < scopes.length; index++)
          expect(
            await perform(index, {
              kind: "state.compare-exchange",
              key: "document",
              expectedRevision: null,
              value: { saved: index },
            }),
          ).toMatchObject({ status: "completed" });
        expect(management.list().packages[0]?.stateData).toEqual({
          namespaces: expect.arrayContaining([
            { profileId: "profile", namespace: "notes" },
            { profileId: "other-profile", namespace: "history" },
          ]),
          unattributed: false,
        });
        expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
          status: "removed",
          remaining: [],
        });
        const installed = await install();
        expect((await perform(0, { kind: "state.read", key: "document" })).value).toMatchObject({
          value: { saved: 0 },
        });
        const lease = runtime.generations.acquire(
          installed.generation,
          "resource",
          "retained test work",
        );
        try {
          expect(await management.remove("fixture", "managed", "cancel", true, true)).toMatchObject(
            { status: "removal-incomplete" },
          );
          expect((await perform(0, { kind: "state.read", key: "document" })).value).toMatchObject({
            value: { saved: 0 },
          });
        } finally {
          lease.release();
        }
        expect(await management.remove("fixture", "managed", "cancel", true, true)).toEqual({
          status: "removed",
          remaining: [],
        });
        for (let index = 0; index < scopes.length; index++) {
          const read = await perform(index, { kind: "state.read", key: "document" });
          expect(read.status).toBe("completed");
          expect(read.value).toMatchObject({ value: index < 2 ? null : { saved: index } });
        }
        expect(readFileSync(core, "utf8")).toBe("core state");
        expect(management.list().packages).toEqual([]);
      } finally {
        ledger.closeAll();
      }
    },
  );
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

it("profile disable reports obsolete-host cleanup uncertainty instead of clean disabled status", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    const started = vi.spyOn(ProcessPluginHost, "start");
    const originalShutdown = Object.getOwnPropertyDescriptor(
      ProcessPluginHost.prototype,
      "shutdown",
    )?.value as ProcessPluginHost["shutdown"] | undefined;
    if (!originalShutdown) throw new Error("shutdown implementation missing");
    const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
    const uncertain = new Map<ProcessPluginHost, "incomplete" | "unknown">();
    shutdown.mockImplementation(async function (this: ProcessPluginHost, reason) {
      // Close the actual fixture-owned process before injecting the cleanup receipt boundary.
      const result = await originalShutdown.call(this, reason);
      const status = uncertain.get(this);
      if (status === "unknown")
        return {
          ...result,
          cleanup: {
            ...result.cleanup,
            status,
            scope: "posix-process-group-only",
            groupEmpty: null,
          },
        };
      if (status === "incomplete")
        return {
          ...result,
          cleanup: {
            ...result.cleanup,
            status,
            scope: "posix-process-group-only",
            groupEmpty: false,
          },
        };
      return result;
    });
    try {
      const review = await management.review("user", artifactPath, sha256);
      const activated = await management.approve("user", review.reviewId);
      const source = join(artifactPath, "..", "source");
      const manifestPath = join(source, "plugin-manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.identity.id = "control";
      writeFileSync(manifestPath, JSON.stringify(manifest));
      const controlPath = join(source, "..", "control.tgz");
      c({ cwd: source, gzip: true, sync: true, file: controlPath }, [
        "plugin-manifest.json",
        "peer.mjs",
      ]);
      const digest = `sha256:${createHash("sha256").update(readFileSync(controlPath)).digest("hex")}`;
      for (const profile of profiles)
        profile.packages.push({ origin: "fixture", packageId: "control", enabled: true });
      const control = await management.review("user", controlPath, digest);
      await management.approve("user", control.reviewId);
      const bindings = started.mock.calls
        .map(([input], index) => ({ input, index }))
        .filter(
          ({ input }) =>
            input.instance.generation === activated.generation &&
            input.instance.package.id === "managed",
        );
      expect(bindings).toHaveLength(2);
      for (const [index, binding] of bindings.entries()) {
        const startedHost = started.mock.results[binding.index];
        if (!startedHost || startedHost.type !== "return") throw new Error("host did not start");
        uncertain.set(await startedHost.value, index ? "unknown" : "incomplete");
      }
      for (const profile of profiles)
        profile.packages = profile.packages.filter(({ packageId }) => packageId === "control");
      await expect(runtime.refresh()).rejects.toThrow("obsolete host cleanup");
      const failed = management
        .list()
        .packages.find(({ binding }) => binding.manifest.identity.id === "managed");
      if (!failed) throw new Error("managed package missing");
      expect(failed).toMatchObject({ state: "failed" });
      expect(failed.remaining).toEqual(
        expect.arrayContaining([
          expect.stringContaining("obsolete host cleanup incomplete"),
          expect.stringContaining("obsolete host cleanup unknown"),
        ]),
      );
      for (const failure of failed.remaining) {
        expect(failure).toContain("fixture/managed");
        expect(failure).toContain(`generation ${activated.generation}`);
      }
      expect(
        management
          .list()
          .packages.find(({ binding }) => binding.manifest.identity.id === "control"),
      ).toMatchObject({ state: "active", remaining: [] });
      // Uncertain cleanup blocks replacement without withdrawing the unaffected graph.
      const previousGraph = runtime.generations.current().graph.revision;
      const controlRegistration = runtime.dispatcher
        .discover("profile")
        .find(
          ({ key, descriptor }) => key.packageId === "control" && descriptor.kind === "command",
        );
      if (!controlRegistration) throw new Error("control registration missing");
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profile.packages.push({ origin: "fixture", packageId: "managed", enabled: true });
      await expect(runtime.refresh()).rejects.toThrow("obsolete host cleanup");
      expect(
        management
          .list()
          .packages.find(({ binding }) => binding.manifest.identity.id === "managed"),
      ).toMatchObject({
        state: "failed",
        remaining: failed.remaining,
      });
      expect(runtime.generations.current().graph.revision).toBe(previousGraph);
      expect(
        runtime.dispatcher.discover("profile").some(({ key }) => key.packageId === "managed"),
      ).toBe(false);
      expect(
        runtime.dispatcher
          .discover("profile")
          .find(({ registrationId }) => registrationId === controlRegistration.registrationId)?.key
          .packageId,
      ).toBe("control");
    } finally {
      shutdown.mockRestore();
      started.mockRestore();
      // Keep expected retirement refusal local; the fixture still closes real hosts and storage.
      const close = runtime.close.bind(runtime);
      runtime.close = async () => {
        await expect(close()).rejects.toThrow("obsolete host cleanup");
      };
    }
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

it("declared effects require current grants for the original profile and ceiling", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, journal, profiles }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    const invoke = async (profileId: string, submissionId: string) => {
      const record = runtime.dispatcher
        .discover(profileId)
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!record) throw new Error("command missing");
      return runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {
          request: {
            method: "host.effect.admit",
            params: { remainingMs: 1000, effect: { kind: "state.read", key: "control" } },
          },
        },
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId,
          configRevision: profileId === "profile" ? "config" : "other-config",
          submissionId,
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: ["state.read"],
        },
      ).completed;
    };
    const snapshot = await journal.grants.read("profile");
    expect(snapshot.grants.every(({ createdByConsentId }) => createdByConsentId.length > 0)).toBe(
      true,
    );
    expect(
      snapshot.grants
        .map(({ selector }) => (selector.family === "plugin" ? selector.capability : ""))
        .toSorted(),
    ).toEqual([...review.binding.manifest.requestedCapabilities].toSorted());
    expect((await journal.grants.read("other")).grants).toEqual([]);
    expect(await invoke("profile", "allowed")).toMatchObject({
      output: { result: { actionId: expect.any(String) } },
    });
    expect(await invoke("other", "foreign")).toMatchObject({ output: { error: "not-authorized" } });
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    profile.permissions = [];
    expect(await invoke("profile", "ceiling")).toMatchObject({
      output: { error: "not-authorized" },
    });
    delete profile.permissions;
    const grant = snapshot.grants.find(
      ({ selector }) => selector.family === "plugin" && selector.capability === "state.read",
    );
    if (!grant) throw new Error("state grant missing");
    await journal.grants.revoke({
      profileId: "profile",
      incarnation: snapshot.incarnation,
      expectedEpoch: snapshot.epoch,
      grantId: grant.id,
      expectedRevision: grant.revision,
      revokedAt: new Date().toISOString(),
    });
    expect(await invoke("profile", "revoked")).toMatchObject({
      output: { error: "not-authorized" },
    });
  });
});

it("production observation publications retain the owner's edited admitted configuration", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    const review = await management.review("user", artifactPath, sha256);
    const installed = await management.approve("user", review.reviewId, "profile");
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    profile.configRevision = "edited-config";
    profile.config = { value: "admitted edit" };
    runtime.events.publish({
      origin: {
        profileId: "profile",
        configRevision: profile.configRevision,
        submissionId: "operation",
      },
      admittedConfig: profile.config,
      event: {
        phase: "run.settled",
        eventId: "edited-event",
        revision: "1",
        outcome: "completed",
        relatedId: "publish-config",
        subject: { kind: "none" },
        context: {
          kind: "operation",
          scope: {
            runtimeId: "runtime",
            historyId: "history",
            sessionId: "session",
            profileId: "profile",
            configRevision: profile.configRevision,
            generation: installed.generation,
            operationId: "operation",
            runId: "run",
          },
        },
      },
    });
    profile.configRevision = "later-config";
    profile.config = { value: "later edit" };
    await vi.waitFor(() => expect(runtime.contributions.presentation.snapshot()).toHaveLength(1));
    const [published] = runtime.contributions.presentation.snapshot();
    expect(published).toMatchObject({
      occurrence: { configRevision: "edited-config", admittedConfig: { value: "admitted edit" } },
      delivery: { kind: "panel", view: { execution: { configRevision: "edited-config" } } },
    });
  });
});

it("admitted effects fence an original profile epoch while matching grants remain", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, journal }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    const record = runtime.dispatcher
      .discover("profile")
      .find(({ descriptor }) => descriptor.kind === "command");
    if (!record) throw new Error("command missing");
    let serial = 0;
    const invoke = (argumentsValue: Parameters<PluginCommandDispatcher["invoke"]>[1]) =>
      runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        argumentsValue,
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "config",
          submissionId: `epoch-${++serial}`,
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: ["state.read", "state.write"],
        },
      ).completed;
    const write = (holdEffect: string) =>
      invoke({
        request: {
          method: "host.effect.admit",
          holdEffect,
          params: {
            remainingMs: 10000,
            effect: {
              kind: "state.compare-exchange",
              key: "epoch",
              expectedRevision: null,
              value: holdEffect,
            },
          },
        },
      });
    const stale = write("stale");
    expect(await invoke({ effectBarrier: "stale" })).toMatchObject({
      output: { actionId: expect.any(String) },
    });
    const before = await journal.grants.read("profile");
    const unrelated = before.grants.find(
      ({ selector }) => selector.family === "plugin" && selector.capability === "state.read",
    );
    if (!unrelated) throw new Error("state read grant missing");
    await journal.grants.revoke({
      profileId: "profile",
      incarnation: before.incarnation,
      expectedEpoch: before.epoch,
      grantId: unrelated.id,
      expectedRevision: unrelated.revision,
      revokedAt: new Date().toISOString(),
    });
    const after = await journal.grants.read("profile");
    expect(after.epoch).toBeGreaterThan(before.epoch);
    expect(
      after.grants.find(
        ({ selector }) => selector.family === "plugin" && selector.capability === "state.write",
      )?.status,
    ).toBe("active");
    await invoke({ releaseEffect: "stale" });
    expect(await stale).toMatchObject({
      output: { result: { status: "refused", effects: "none", reason: "not-authorized" } },
    });
    const fresh = write("fresh");
    expect(await invoke({ effectBarrier: "fresh" })).toMatchObject({
      output: { actionId: expect.any(String) },
    });
    await invoke({ releaseEffect: "fresh" });
    expect(await fresh).toMatchObject({
      output: {
        result: { status: "completed", effects: "known", value: { revision: expect.any(String) } },
      },
    });
  });
});

it("removing the final installed package preserves ordinary core admission", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, journal, workspace }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
      expect(await management.remove("fixture", "managed", "drain")).toMatchObject({
        status: "removed",
      });
      const profiles = new ProfileDraftCatalog({
        profiles: new Map([
          [
            "profile",
            {
              status: "available",
              definition: {
                id: "profile",
                displayName: "Profile",
                revision: "saved:1",
                sections: {},
              },
            },
          ],
        ]),
        schemas: {
          authReferences: { kind: "object", fields: {} },
          appearance: { kind: "object", fields: {} },
          permissionRequests: { kind: "object", fields: {} },
          pluginConfiguration: { kind: "namespaces" },
        },
        builtin: {
          revision: "builtin:1",
          sections: {
            authReferences: {},
            appearance: {},
            permissionRequests: {},
            pluginConfiguration: {},
          },
        },
        bindings: { credential: new Set(), model: new Set() },
      });
      const owner = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        profiles,
        journal,
        generations: runtime.generations,
        policy: { grants: [] },
        owner: {
          requestEdit: async () => undefined,
          isRevoked: async () => false,
          isRevokedNow: () => false,
        },
      });
      const admitted = await owner.submit({
        scope: {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          clientId: "user",
          submissionId: "core-after-removal",
        },
        profileId: "profile",
        message: { text: "ordinary core submission" },
      });
      expect(admitted.status).toBe("admitted");
      if (admitted.status === "admitted") admitted.admission.generationLease?.release();
    },
  );
});

it("empty authenticated runtime streams first installation and fresh configuration without replay", async () => {
  await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
    mkdirSync(join(workspace, "..", "application-state"), { mode: 0o700 });
    let openedJournal!: QueueJournal;
    let originalMethods!: readonly unknown[];
    const originalOpen = openJournal;
    const open = vi.spyOn(journalStorage, "openJournal").mockImplementation(async (...args) => {
      const result = await originalOpen(...args);
      openedJournal = result;
      originalMethods = [
        Reflect.get(openedJournal, "recordIntent"),
        Reflect.get(openedJournal, "recordResult"),
        Reflect.get(openedJournal.conversation, "appendRecord"),
      ];
      return result;
    });
    const consumers = vi
      .spyOn(PluginEventPublisher.prototype, "hasConsumers", "get")
      .mockReturnValue(true);
    const publish = vi.spyOn(PluginEventPublisher.prototype, "publish");
    const response = [
      {
        type: "message_start",
        message: {
          id: "message",
          type: "message",
          role: "assistant",
          model: "synthetic-model",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "core-answer" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join("");
    const application = await startPrivateRuntimeApplication({
      stateDirectory: join(workspace, "..", "application-state"),
      workspaceDirectory: workspace,
      provider: {
        kind: "messages",
        label: "Offline core",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async () =>
          new Response(response, { headers: { "content-type": "text/event-stream" } }),
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "first-install",
    });
    const invoke = vi.spyOn(PluginCommandDispatcher.prototype, "invoke");
    let unsubscribe: (() => Promise<void>) | undefined;
    try {
      const opened = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
      );
      if (opened.kind !== "response" || !("result" in opened)) throw new Error("open failed");
      const snapshot = opened.result as unknown as PrivateRuntimeSnapshot;
      const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
      if (replay.status !== "applied") throw new Error("snapshot invalid");
      const identity = replay.projection.identity;
      const assertLifecycle = (active: boolean) => {
        const methods = [
          Reflect.get(openedJournal, "recordIntent"),
          Reflect.get(openedJournal, "recordResult"),
          Reflect.get(openedJournal.conversation, "appendRecord"),
        ];
        expect(methods.map((method, index) => method === originalMethods[index])).toEqual([
          !active,
          !active,
          !active,
        ]);
      };
      let submission = 0;
      const submitCore = async () => {
        const current = parseRpcEnvelope(
          await client.sendFrame(
            encodeRpcRequest("client.runtime.open", `open-${++submission}`, {}),
          ),
        );
        if (current.kind !== "response" || !("result" in current)) throw new Error("open failed");
        const selected = current.result as unknown as PrivateRuntimeSnapshot;
        let detach!: () => void;
        const terminal = new Promise<unknown>((resolve) => {
          detach = client.onFrame((frame) => {
            const notice = parseRpcEnvelope(frame);
            if (notice.kind === "notification" && notice.method === "runtime.session.terminal")
              resolve(notice.params);
          });
        });
        const result = parseRpcEnvelope(
          await client.sendFrame(
            encodeRpcRequest("client.session.submit", `submit-${submission}`, {
              sequenceId: `core-${submission}`,
              selectionRevision: selected.selectionRevision,
              payload: { text: "ordinary core submission" },
            }),
          ),
        );
        expect(result, JSON.stringify(result)).toMatchObject({
          kind: "response",
          result: { status: "admitted" },
        });
        expect(await terminal).toMatchObject({ status: "completed", text: "core-answer" });
        detach();
      };
      assertLifecycle(false);
      await submitCore();
      expect(publish.mock.calls.some(([value]) => value.event.context.kind === "session")).toBe(
        false,
      );
      const peer = createPluginClient(client, portableContributionMode);
      const replacements: PublicResult<"client.contributions.snapshot">[] = [];
      unsubscribe = await peer.subscribeContributions(
        { attachmentId: "first-attachment", identity, afterCursor: "0" },
        (replacement) => replacements.push(replacement),
        (error) => {
          throw error;
        },
      );
      expect(replacements[0]?.snapshot.records).toEqual([]);
      const review = await peer.reviewPlugin(artifactPath, sha256);
      await peer.approvePlugin(review.reviewId);
      assertLifecycle(true);
      expect(publish.mock.calls.some(([value]) => value.event.phase === "session.opened")).toBe(
        true,
      );
      await submitCore();
      await vi.waitFor(() =>
        expect(
          replacements
            .at(-1)
            ?.snapshot.records.map(({ descriptor }) => descriptor.kind)
            .toSorted(),
        ).toEqual(["command", "observer", "view"]),
      );
      const prior = replacements.at(-1);
      if (!prior) throw new Error("replacement missing");
      const edited = parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest("client.skills.settings.set", "edit", {
            scope: "global",
            expectedRevision: 0,
            selectedSkillIds: ["fixture-skill"],
          }),
        ),
      );
      expect(edited, JSON.stringify(edited)).toMatchObject({
        kind: "response",
        result: { status: "updated" },
      });
      await vi.waitFor(() =>
        expect(replacements.at(-1)?.snapshot.configRevision).not.toBe(
          prior.snapshot.configRevision,
        ),
      );
      expect(invoke).not.toHaveBeenCalled();
      const latest = replacements.at(-1);
      const record = latest?.snapshot.records.find(
        ({ descriptor }) => descriptor.kind === "command",
      );
      if (!latest || !record) throw new Error("command missing");
      expect(
        await peer.invokePluginCommand({
          attachmentId: "first-attachment",
          command: { registrationId: record.registrationId, expectedRevision: record.revision },
          profileId: snapshot.profile.id,
          expectedConfigRevision: latest.snapshot.configRevision,
          submissionId: "explicit-command",
          arguments: null,
        }),
      ).toMatchObject({ status: "admitted" });
      expect(invoke).toHaveBeenCalledTimes(1);
      const restored = parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest("client.skills.settings.set", "restore-skills", {
            scope: "global",
            expectedRevision: 1,
            selectedSkillIds: [],
          }),
        ),
      );
      expect(restored).toMatchObject({ kind: "response", result: { status: "updated" } });
      expect(await peer.removePlugin("fixture", "managed", "drain", true)).toMatchObject({
        status: "removed",
      });
      assertLifecycle(false);
      publish.mockClear();
      await submitCore();
      expect(publish).not.toHaveBeenCalled();
    } finally {
      invoke.mockRestore();
      await unsubscribe?.();
      await client.close();
      await application.close();
      open.mockRestore();
      consumers.mockRestore();
      publish.mockRestore();
    }
  });
});

it("production lifecycle observations deliver activation and deactivation with the admitted owner config", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, profiles }) => {
      const captured: CommittedPluginEvent[] = [];
      const observations = vi.spyOn(ProcessPluginHost.prototype, "observe");
      const unlisten = runtime.events.listen((event) => captured.push(event));
      try {
        const profile = profiles[0];
        profiles.splice(1);
        if (!profile) throw new Error("profile missing");
        profile.config = { admitted: true };
        const review = await management.review("user", artifactPath, sha256);
        await management.approve("user", review.reviewId, "profile");
        await commandBarrier(runtime.dispatcher);
        const binding = runtime.generations
          .current()
          .bindings.find(({ instance }) => instance.profileId === "profile");
        if (!binding) throw new Error("binding missing");
        expect(captured.find(({ origin }) => origin.profileId === "profile")).toMatchObject({
          admittedConfig: { admitted: true },
          origin: { configRevision: "config" },
          event: { phase: "plugin.activated" },
        });
        profile.config = { later: true };
        profile.configRevision = "later";
        runtime.events.lifecycle(binding.instance, "deactivated");
        runtime.events.lifecycle(binding.instance, "activated", binding.config);
        await vi.waitFor(() =>
          expect(
            observations.mock.calls.some(([params]) => params.event.phase === "plugin.deactivated"),
          ).toBe(true),
        );
        await Promise.all(observations.mock.results.map(({ value }) => value));
        const command = runtime.dispatcher
          .discover("profile")
          .find(({ descriptor }) => descriptor.kind === "command");
        if (!command) throw new Error("command missing");
        const result = await runtime.dispatcher.invoke(
          { registrationId: command.registrationId, expectedRevision: command.revision },
          {},
          {
            identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
            profileId: "profile",
            configRevision: "later",
            submissionId: "observed",
            clientId: "user",
            admittedConfig: profile.config,
            permissionCeiling: [],
          },
        ).completed;
        expect(result, JSON.stringify(result)).toMatchObject({
          status: "completed",
          output: {
            observations: expect.arrayContaining([
              expect.objectContaining({
                event: expect.objectContaining({ phase: "plugin.activated" }),
              }),
              expect.objectContaining({
                event: expect.objectContaining({ phase: "plugin.deactivated" }),
              }),
            ]),
          },
        });
        expect(captured.filter(({ origin }) => origin.profileId === "profile")).toEqual(
          expect.arrayContaining(
            ["plugin.activated", "plugin.deactivated"].map((phase) =>
              expect.objectContaining({
                admittedConfig: { admitted: true },
                origin: { profileId: "profile", configRevision: "config", submissionId: null },
                event: expect.objectContaining({ phase }),
              }),
            ),
          ),
        );
      } finally {
        observations.mockRestore();
        unlisten();
      }
    },
    false,
    true,
  );
});

it("trusted profile Enable and install approval persist independently across profile switches", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace, stateDirectory }) => {
    const appState = join(stateDirectory, "profile-runtime");
    mkdirSync(appState, { mode: 0o700 });
    const application = await startPrivateRuntimeApplication({
      stateDirectory: appState,
      workspaceDirectory: workspace,
    });
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const approvals: Promise<unknown>[] = [];
    const consentPeer = createRemoteProfilePeer(connection);
    const stopConsent = connection.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.plugin.approval.pending")
        approvals.push(
          consentPeer.decidePluginApproval(parsePluginApproval(notice.params), "allow-once"),
        );
    });
    try {
      const peer = createRemoteProfilePeer(connection);
      if (!peer.reviewPlugin || !peer.approvePlugin || !peer.listPlugins || !peer.setPluginEnabled)
        throw new Error("plugin management unavailable");
      const a = (await peer.openWorkspace()).runtime.profile.id;
      const review = await peer.reviewPlugin(artifactPath, sha256);
      expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
        enabled: true,
        state: "active",
      });
      expect((await peer.loadDraft(a)).sections.pluginConfiguration.values["hostPackages"]).toEqual(
        [{ origin: "fixture", packageId: "managed", enabled: true }],
      );
      const created = await peer.createProfile("Independent");
      if (created.status !== "created") throw new Error("profile missing");
      const b = created.profile.id;
      await peer.selectProfile(b);
      expect((await peer.listPlugins()).packages[0]).toMatchObject({
        enabled: false,
        state: "disabled",
      });
      expect(
        (await peer.setPluginEnabled("fixture", "managed", "profile", true)).packages[0],
      ).toMatchObject({ enabled: true, state: "active" });
      await peer.selectProfile(a);
      expect(
        (await peer.setPluginEnabled("fixture", "managed", "profile", false)).packages[0],
      ).toMatchObject({ enabled: false, state: "disabled" });
      await peer.selectProfile(b);
      expect((await peer.listPlugins()).packages[0]).toMatchObject({
        enabled: true,
        state: "active",
      });
      await peer.setPluginEnabled("fixture", "managed", "project", false);
      expect(
        (await peer.setPluginEnabled("fixture", "managed", "profile", true)).packages[0],
      ).toMatchObject({ enabled: false, state: "disabled" });
      await peer.setPluginEnabled("fixture", "managed", "project", true);
      await peer.setPluginEnabled("fixture", "managed", "profile", null);
      await peer.discardDraft(b);
      await peer.setPluginConfigurationFollowSource(b, a);
      await peer.openProfileEditor(b);
      const guard = peer.getProfileEditorState(b)?.guard;
      if (!guard) throw new Error("profile guard missing");
      expect(await peer.saveProfileEditor(b, guard)).toMatchObject({ result: { status: "saved" } });
      expect((await peer.listPlugins()).packages[0]).toMatchObject({
        enabled: false,
        state: "disabled",
      });
      await peer.selectProfile(a);
      await peer.setPluginEnabled("fixture", "managed", "profile", true);
      await peer.selectProfile(b);
      expect((await peer.listPlugins()).packages[0]).toMatchObject({
        enabled: true,
        state: "active",
      });
      const inherited = await peer.createProfile("Guarded inheritance");
      if (inherited.status !== "created") throw new Error("profile missing");
      const inheritedId = inherited.profile.id;
      await peer.selectProfile(inheritedId);
      await peer.setPluginConfigurationFollowSource(inheritedId, b);
      await peer.openProfileEditor(inheritedId);
      const inheritedGuard = peer.getProfileEditorState(inheritedId)?.guard;
      if (!inheritedGuard) throw new Error("inheritance guard missing");
      expect(await peer.saveProfileEditor(inheritedId, inheritedGuard)).toMatchObject({
        result: { status: "saved" },
      });
      const plugins = createPluginClient(connection, portableContributionMode);
      for (const phase of ["saved", "copied"]) {
        let profileId = inheritedId;
        if (phase === "copied") {
          const copied = await peer.saveDraftAsCopy(inheritedId, "Enabled copy");
          if (copied.status !== "copied") throw new Error("copy missing");
          profileId = copied.profile.id;
          await peer.selectProfile(profileId);
        }
        const snapshot = await peer.openWorkspace();
        const replay = replayEventProjection(snapshot.snapshotFrame, []);
        if (replay.status !== "applied") throw new Error("invalid snapshot");
        const unsubscribe = await plugins.subscribeContributions(
          { attachmentId: phase, identity: replay.projection.identity, afterCursor: "0" },
          () => {},
          (error) => {
            throw error;
          },
        );
        const invocation = vi.spyOn(ProcessPluginHost.prototype, "invoke");
        try {
          const { snapshot: contributions } = await plugins.contributionSnapshot(phase);
          const command = contributions.records.find(
            (record) => record.descriptor.kind === "command",
          );
          if (!command) throw new Error(`${phase} profile command missing`);
          expect(
            await plugins.invokePluginCommand({
              attachmentId: phase,
              command: {
                registrationId: command.registrationId,
                expectedRevision: command.revision,
              },
              submissionId: `${phase}-command`,
              profileId,
              expectedConfigRevision: contributions.configRevision,
              arguments: {},
            }),
          ).toMatchObject({ status: "admitted" });
          expect(invocation).toHaveBeenCalledTimes(1);
          expect(await invocation.mock.results[0]?.value).toMatchObject({ status: "completed" });
          await Promise.all(approvals);
        } finally {
          invocation.mockRestore();
          await unsubscribe();
        }
      }
    } finally {
      stopConsent();
      await connection.close();
      await application.close();
    }
  }, true);
}, 15000);

it("project Enable retains the originating profile across an overlapping switch", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace, stateDirectory }) => {
    const appState = join(stateDirectory, "overlapping-runtime");
    mkdirSync(appState, { mode: 0o700 });
    const app = await startPrivateRuntimeApplication({
      stateDirectory: appState,
      workspaceDirectory: workspace,
    });
    const connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      entered = resolve;
    });
    // oxlint-disable-next-line typescript/unbound-method -- Apply the original receiver after the gate.
    const original = PrivatePluginManagement.prototype.setEnabled;
    const enable = vi
      .spyOn(PrivatePluginManagement.prototype, "setEnabled")
      .mockImplementation(async function (this: PrivatePluginManagement, ...args) {
        entered();
        await blocked;
        return original.apply(this, args);
      });
    try {
      const peer = createRemoteProfilePeer(connection);
      if (!peer.reviewPlugin || !peer.approvePlugin || !peer.setPluginEnabled || !peer.listPlugins)
        throw new Error("plugin management unavailable");
      const a = (await peer.openWorkspace()).runtime.profile.id;
      const review = await peer.reviewPlugin(artifactPath, sha256);
      await peer.approvePlugin(review.reviewId);
      await peer.setPluginEnabled("fixture", "managed", "profile", false);
      const created = await peer.createProfile("B");
      if (created.status !== "created") throw new Error("profile missing");
      const changing = peer.setPluginEnabled("fixture", "managed", "project", true);
      await pending;
      await peer.selectProfile(created.profile.id);
      release();
      await changing;
      await peer.discardDraft(a);
      expect((await peer.loadDraft(a)).sections.pluginConfiguration.values["hostPackages"]).toEqual(
        [{ origin: "fixture", packageId: "managed", enabled: true }],
      );
      expect(
        (await peer.loadDraft(created.profile.id)).sections.pluginConfiguration.values[
          "hostPackages"
        ],
      ).toBeUndefined();
      expect((await peer.listPlugins()).packages[0]).toMatchObject({ enabled: false });
    } finally {
      release();
      enable.mockRestore();
      await connection.close();
      await app.close();
    }
  }, true);
});

it("upgrade migration enables the selected unbound fallback rather than the first unrelated profile", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, workspace, stateDirectory }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
      await runtime.close();
      const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory: workspace });
      expect(
        store.create(
          { id: "a-existing", displayName: "Existing", revision: "saved", sections: {} },
          [],
        ),
      ).toEqual([]);
      workspaceProfileSelection(stateDirectory, workspace).remember("deleted-profile");
      const app = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      try {
        const peer = createRemoteProfilePeer(connection);
        if (!peer.listPlugins) throw new Error("plugin management unavailable");
        const opened = await peer.openWorkspace();
        expect(opened.onboarding).toBe("profile-deleted");
        expect(opened.runtime.profile.id).not.toBe("a-existing");
        expect(
          (await peer.loadDraft(opened.runtime.profile.id)).sections.pluginConfiguration.values[
            "hostPackages"
          ],
        ).toEqual([{ origin: "fixture", packageId: "managed", enabled: true }]);
        expect(
          (await peer.loadDraft("a-existing")).sections.pluginConfiguration.values["hostPackages"],
        ).toBeUndefined();
        expect((await peer.listPlugins()).packages[0]).toMatchObject({
          enabled: true,
          state: "active",
        });
      } finally {
        await connection.close();
        await app.close();
      }
    },
    true,
  );
});

it("profile refresh retains pending parent tools and child bindings while retiring obsolete hosts", async () => {
  await managedFixture(
    async ({
      management,
      runtime,
      artifactPath,
      sha256,
      profiles,
      journal,
      consent,
      workspace,
    }) => {
      const other = profiles[1];
      if (!other) throw new Error("other profile missing");
      other.packages = [];
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
      const record = runtime.dispatcher
        .discover("profile")
        .find((item) => item.descriptor.kind === "tool");
      if (!record || record.descriptor.kind !== "tool") throw new Error("tool missing");
      const reference = { registrationId: record.registrationId, revision: record.revision };
      const owner = {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        submissionId: "parent",
        clientId: "user",
        admittedConfig: {},
        permissionCeiling: [],
      };
      const scope = {
        ...owner.identity,
        profileId: "profile",
        configRevision: "config",
        generation: record.key.generation,
        runId: "parent",
        operationId: "parent",
      };
      const releaseParent = runtime.dispatcher.retainCustomizationRun("parent", "profile", [
        reference,
      ]);
      let releaseChild: (() => void) | undefined;
      let release!: () => void;
      let entered!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const snapshot = await journal.grants.read("profile");
      const offer = {
        approvalId: "tool-grant",
        consentId: "tool-grant",
        profileId: "profile",
        workspaceId: workspace,
        incarnation: snapshot.incarnation,
        expectedEpoch: snapshot.epoch,
        userOrigin: "user",
        executionId: "tool-grant",
        configRevision: "config",
        operationDigest: "tool",
        riskRevision: "tool",
        scope: { kind: "workspace" as const, workspaceId: workspace },
        selector: {
          family: "plugin" as const,
          origin: "fixture",
          packageId: "managed",
          digest: record.package.digest,
          capability: "tool.invoke",
          namespace: "managed",
          targetId: "inspect",
          destinationId: "none",
          revision: createHash("sha256")
            .update(JSON.stringify([record.package.digest, record.descriptor]))
            .digest("hex"),
        },
        grantId: "tool-grant",
        highRiskConfirmed: true,
      };
      await journal.grants.offer(offer);
      await journal.grants.resolve(offer, "workspace", new Date().toISOString());
      runtime.dispatcher.bindToolConsent(consent.enforcement, async () => false);
      const capture = consent.enforcement.capture.bind(consent.enforcement);
      const capturing = vi
        .spyOn(consent.enforcement, "capture")
        .mockImplementationOnce(async (...args) => {
          entered();
          await blocked;
          return capture(...args);
        });
      const started = vi.spyOn(ProcessPluginHost, "start");
      const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
      const observations = vi.spyOn(ProcessPluginHost.prototype, "observe");
      try {
        const [tool] = selectPluginTools({
          dispatcher: runtime.dispatcher,
          selectors: [{ origin: "fixture", packageId: "managed", contributionId: "inspect" }],
          scope,
          owner,
        });
        if (!tool) throw new Error("parent tool missing");
        const invocation = tool.invoke({});
        await pending;
        other.packages = [{ origin: "fixture", packageId: "managed", enabled: true }];
        await runtime.refresh();
        expect(tool.authorizeInvocation()).toBe(true);
        releaseChild = runtime.dispatcher.retainCustomizationRun(
          "child",
          "profile",
          [reference],
          undefined,
          "parent",
        );
        const [childTool] = selectPluginTools({
          dispatcher: runtime.dispatcher,
          selectors: [tool.plugin.key],
          bindings: [reference],
          scope: { ...scope, runId: "child" },
          owner: { ...owner, submissionId: "child" },
        });
        if (!childTool) throw new Error("child tool missing");
        expect(await childTool.invoke({})).toMatchObject({
          status: "completed",
          output: { marker: "executed" },
        });
        release();
        expect(await invocation).toMatchObject({
          status: "completed",
          output: { marker: "executed" },
        });
        releaseChild();
        releaseChild = undefined;
        releaseParent();
        for (let index = 0; index < 3; index++) await runtime.refresh();
        // Completed tool occurrences retain effect authority until their 10s deadline.
        await vi.waitFor(
          () => expect(shutdown.mock.calls.length).toBe(started.mock.calls.length - 1),
          { timeout: 11000 },
        );
        await Promise.all(shutdown.mock.results.map(({ value }) => value));
        const eventId = "one-current-delivery";
        runtime.events.publish({
          origin: { profileId: "profile", configRevision: "config", submissionId: null },
          admittedConfig: {},
          event: {
            eventId,
            revision: "1",
            phase: "config.changed",
            context: {
              kind: "configuration",
              runtimeId: "runtime",
              profileId: "profile",
              configRevision: "config",
            },
            relatedId: null,
            outcome: "completed",
            subject: { kind: "none" },
          },
        });
        await commandBarrier(runtime.dispatcher);
        await vi.waitFor(() =>
          expect(
            observations.mock.calls.filter(([params]) => params.event.eventId === eventId),
          ).toHaveLength(1),
        );
        await Promise.all(observations.mock.results.map(({ value }) => value));
        expect(runtime.generations.drainStatus(scope.generation).retired).toBe(true);
      } finally {
        release();
        releaseChild?.();
        releaseParent();
        capturing.mockRestore();
        started.mockRestore();
        shutdown.mockRestore();
        observations.mockRestore();
      }
    },
    false,
    false,
    true,
    true,
  );
}, 15000);

it("production admission retains frozen tools while another profile enables before queue transfer", async () => {
  await managedFixture(
    async ({ artifactPath, sha256, workspace, stateDirectory, replacement }) => {
      const appState = join(stateDirectory, "admission-runtime");
      mkdirSync(appState, { mode: 0o700 });
      const store = openPrivateProfileStore({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      for (const id of ["profile", "other"]) {
        expect(
          store.create(
            {
              id,
              displayName: id,
              revision: "saved",
              sections: {
                authReferences: {
                  local: { credentialReference: "credential", modelReference: "model" },
                },
                pluginConfiguration: {
                  local: {
                    hostPackages: [
                      { origin: "fixture", packageId: "managed", enabled: id === "profile" },
                    ],
                    hostSelections: {
                      loop: { kind: "core" },
                      tools: [
                        { origin: "fixture", packageId: "managed", contributionId: "inspect" },
                      ],
                    },
                  },
                },
              },
            },
            [],
          ),
        ).toEqual([]);
      }
      workspaceProfileSelection(appState, workspace).remember("profile");
      let entered!: () => void;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      let pinnedGeneration: string | undefined;
      const originalOpen = openJournal;
      const open = vi.spyOn(journalStorage, "openJournal").mockImplementation(async (...args) => {
        const journal = await originalOpen(...args);
        const admit = journal.admit.bind(journal);
        vi.spyOn(journal, "admit").mockImplementation(async (request) => {
          const result = await admit(request);
          if (request.scope.submissionId === "during-admission") {
            const execution = request.enqueue?.frozenSelection?.execution as ControlObject;
            pinnedGeneration = (execution["executionIdentity"] as ControlObject)[
              "generation"
            ] as string;
            entered();
            await blocked;
          }
          return result;
        });
        return journal;
      });
      const requests: ControlObject[] = [];
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
        provider: {
          kind: "messages",
          label: "Offline",
          credentialReference: "credential",
          modelReference: "model",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
          maxOutputTokens: 32,
          fetcher: async (_url, init) => {
            if (typeof init?.body !== "string") throw new Error("missing provider request");
            const body = JSON.parse(init.body) as ControlObject;
            requests.push(body);
            const tool = (body["tools"] as ControlObject[]).find(
              (item) => item["description"] === "Inspect",
            );
            expect(tool).toBeDefined();
            const events = [
              {
                type: "message_start",
                message: {
                  id: "message",
                  type: "message",
                  role: "assistant",
                  model: "synthetic-model",
                  content: [],
                  usage: { input_tokens: 1, output_tokens: 0 },
                },
              },
              ...(requests.length % 2 === 1
                ? [
                    {
                      type: "content_block_start",
                      index: 0,
                      content_block: {
                        type: "tool_use",
                        id: "inspect-call",
                        name: tool?.["name"],
                        input: {},
                      },
                    },
                    {
                      type: "content_block_delta",
                      index: 0,
                      delta: { type: "input_json_delta", partial_json: "{}" },
                    },
                    { type: "content_block_stop", index: 0 },
                  ]
                : []),
              {
                type: "message_delta",
                delta: {
                  stop_reason: requests.length % 2 === 1 ? "tool_use" : "end_turn",
                  stop_sequence: null,
                },
                usage: { output_tokens: 1 },
              },
              { type: "message_stop" },
            ];
            return new Response(
              events
                .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
                .join(""),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        },
      });
      const client = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
        clientInstanceId: "admitting",
      });
      const otherClient = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
        clientInstanceId: "enabling",
      });
      const peer = createRemoteProfilePeer(client);
      const otherPeer = createRemoteProfilePeer(otherClient);
      const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
      const observations = vi.spyOn(ProcessPluginHost.prototype, "observe");
      const invocations = vi.spyOn(ProcessPluginHost.prototype, "invoke");
      const approvals: Promise<unknown>[] = [];
      const detach = peer.onPluginApproval((approval) => {
        approvals.push(peer.decidePluginApproval(approval, "allow-once"));
      });
      try {
        if (!peer.reviewPlugin || !peer.approvePlugin || !otherPeer.setPluginEnabled)
          throw new Error("plugin management unavailable");
        await peer.openWorkspace();
        const review = await peer.reviewPlugin(artifactPath, sha256);
        await peer.approvePlugin(review.reviewId);
        await otherPeer.openWorkspace();
        const opened = await peer.openWorkspace();
        const terminal = notification(client, "runtime.session.terminal");
        const submitting = client.sendFrame(
          encodeRpcRequest("client.session.submit", "submit", {
            sequenceId: "during-admission",
            selectionRevision: opened.runtime.selectionRevision,
            payload: { text: "Use the frozen inspect tool" },
          }),
        );
        await pending;
        await otherPeer.selectProfile("other");
        shutdown.mockClear();
        const enabled = await otherPeer.setPluginEnabled("fixture", "managed", "profile", true);
        expect(pinnedGeneration).toBeTypeOf("string");
        expect(enabled.generation).not.toBe(pinnedGeneration);
        expect(shutdown).not.toHaveBeenCalled();
        release();
        expect(parseRpcEnvelope(await submitting)).toMatchObject({
          result: { status: "admitted" },
        });
        const settled = await terminal;
        expect(settled, JSON.stringify({ settled, requests })).toMatchObject({
          params: { status: "completed" },
        });
        await Promise.all(approvals);
        expect(requests).toHaveLength(2);
        const messages = requests[1]?.["messages"] as ControlObject[];
        const blocks = messages.flatMap((message) =>
          Array.isArray(message["content"]) ? message["content"] : [],
        ) as ControlObject[];
        const result = blocks.find((block) => block["tool_use_id"] === "inspect-call");
        expect(result?.["is_error"]).not.toBe(true);
        expect(JSON.parse(result?.["content"] as string)).toMatchObject({
          status: "completed",
          operation: "plugin-tool",
          value: { marker: "executed" },
        });
        // The admitted host is still selected after adding the other profile's binding.
        expect(shutdown).not.toHaveBeenCalled();
        const originalScope = invocations.mock.calls.find(
          ([, , handler]) => handler.id === "inspect",
        )?.[1];
        if (!originalScope) throw new Error("original tool invocation missing");
        const originalInstance = observations.mock.calls.find(
          ([params]) =>
            params.event.context.kind === "operation" &&
            params.event.context.scope.runId === originalScope.runId,
        )?.[0].instanceId;
        if (!originalInstance) throw new Error("original observer missing");
        const freshTurn = async (id: string, generation: string, retained: boolean) => {
          const freshWorkspace = await peer.openWorkspace();
          const freshTerminal = notification(client, "runtime.session.terminal");
          const requestOffset = requests.length;
          const observationOffset = observations.mock.calls.length;
          expect(
            parseRpcEnvelope(
              await client.sendFrame(
                encodeRpcRequest("client.session.submit", id, {
                  sequenceId: id,
                  selectionRevision: freshWorkspace.runtime.selectionRevision,
                  payload: { text: "Use the selected inspect tool after reconciliation" },
                }),
              ),
            ),
          ).toMatchObject({ result: { status: "admitted" } });
          expect(await freshTerminal).toMatchObject({ params: { status: "completed" } });
          await Promise.all(approvals);
          expect(requests).toHaveLength(requestOffset + 2);
          const freshMessages = requests[requestOffset + 1]?.["messages"] as ControlObject[];
          const freshBlocks = freshMessages.flatMap((message) =>
            Array.isArray(message["content"]) ? message["content"] : [],
          ) as ControlObject[];
          const freshResult = freshBlocks.find((block) => block["tool_use_id"] === "inspect-call");
          expect(freshResult?.["is_error"]).not.toBe(true);
          expect(JSON.parse(freshResult?.["content"] as string)).toMatchObject({
            status: "completed",
            operation: "plugin-tool",
            value: { marker: "executed" },
          });
          await vi.waitFor(() => {
            const deliveries = observations.mock.calls
              .slice(observationOffset)
              .map(([params]) => params);
            const terminalDeliveries = deliveries.filter(
              (params) =>
                params.event.phase === "run.settled" &&
                params.event.context.kind === "operation" &&
                params.event.context.scope.generation === generation,
            );
            expect(terminalDeliveries).toHaveLength(1);
            expect(terminalDeliveries[0]?.instanceId === originalInstance).toBe(retained);
          });
          return observationOffset;
        };
        // A new production admission captures G2, whose selected host still belongs to G1.
        await peer.selectProfile("profile");
        await freshTurn("after-reconciliation", enabled.generation, true);
        const update = replacement();
        const next = await peer.reviewPlugin(update.artifactPath, update.sha256);
        const replaced = await peer.approvePlugin(next.reviewId);
        const offset = await freshTurn("after-replacement", replaced.generation, false);
        expect(
          observations.mock.calls.slice(offset).map(([params]) => params.instanceId),
        ).not.toContain(originalInstance);
        expect(
          invocations.mock.calls
            .filter(([, , handler]) => handler.id === "inspect")
            .map(([, scope]) => scope.generation),
        ).toEqual([originalScope.generation, originalScope.generation, replaced.generation]);
      } finally {
        release();
        detach();
        await app.waitForActiveDispatches();
        await client.close();
        await otherClient.close();
        await app.close();
        open.mockRestore();
        shutdown.mockRestore();
        observations.mockRestore();
        invocations.mockRestore();
      }
    },
    true,
    false,
    false,
    true,
  );
}, 15000);

it("installation review cannot authorize a graph approved during impact inspection", async () => {
  await managedFixture(async ({ management, artifactPath, sha256, replacement, profiles }) => {
    const profile = profiles[0];
    if (!profile) throw new Error("Missing fixture profile");
    profiles.splice(1);
    profile.packages.push({ origin: "fixture", packageId: "other", enabled: true });
    const other = replacement("other");
    const barrier = new EventEmitter();
    const entered = once(barrier, "entered");
    const released = once(barrier, "released");
    const inspect = installationPlan.inspectPluginInstallation;
    let first = true;
    const inspection = vi
      .spyOn(installationPlan, "inspectPluginInstallation")
      .mockImplementation(async (...args) => {
        if (first) {
          first = false;
          barrier.emit("entered");
          await released;
        }
        return inspect(...args);
      });
    const pending = management.review("user", artifactPath, sha256);
    void pending.catch(() => undefined);
    try {
      await entered;
      const independent = await management.review("user", other.artifactPath, other.sha256);
      await management.approve("user", independent.reviewId);
      const installedGeneration = management.list().generation;
      barrier.emit("released");
      const stale = await pending;
      if (stale.impact.status !== "inspection-only") throw new Error("Missing impact disclosure");
      expect(stale.impact.declared.manifests.map((manifest) => manifest.identity.id)).toEqual([
        "managed",
      ]);
      await expect(management.approve("user", stale.reviewId)).rejects.toThrow(Error);
      expect(management.list().generation).toBe(installedGeneration);
      expect(management.list().packages.map(({ binding }) => binding.manifest.identity.id)).toEqual(
        ["other"],
      );
      const fresh = await management.review("user", artifactPath, sha256);
      if (fresh.impact.status !== "inspection-only") throw new Error("Missing refreshed impact");
      expect(
        fresh.impact.declared.manifests.map((manifest) => manifest.identity.id).toSorted(),
      ).toEqual(["managed", "other"]);
      expect(
        (await management.approve("user", fresh.reviewId)).packages
          .map(({ binding }) => binding.manifest.identity.id)
          .toSorted(),
      ).toEqual(["managed", "other"]);
    } finally {
      barrier.emit("released");
      await pending.catch(() => undefined);
      inspection.mockRestore();
    }
  });
}, 15000);

it("install review reports live profile command collisions and refuses changed registry consent", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      const original = await management.review("user", artifactPath, sha256);
      await management.approve("user", original.reviewId, "profile");
      const next = replacement("neighbor");
      profiles[0]?.packages.push({ origin: "fixture", packageId: "neighbor", enabled: true });
      const neighbor = await management.review("user", next.artifactPath, next.sha256);
      const collision = {
        profileId: "profile",
        name: "status",
        owners: [
          { origin: "fixture", packageId: "neighbor", contributionId: "status" },
          { origin: "fixture", packageId: "managed", contributionId: "status" },
        ],
      };
      expect(neighbor.registry).toMatchObject({
        status: "observed",
        scope: "active-plugin-commands",
      });
      if (neighbor.registry.status !== "observed") throw new Error("live registry unavailable");
      expect(neighbor.registry.collisions, JSON.stringify(neighbor.registry)).toEqual(
        expect.arrayContaining([collision, { ...collision, profileId: "other" }]),
      );
      expect(neighbor.registry.collisions).toHaveLength(2);
      const client = pluginManagementMethods(async () => neighbor);
      expect((await client.reviewPlugin(next.artifactPath, next.sha256)).registry).toEqual(
        neighbor.registry,
      );
      // Enablement withdraws live discovery without changing the installed graph revision.
      const generation = management.list().generation;
      await management.setEnabled("fixture", "managed", "project", false);
      expect(management.list().generation).toBe(generation);
      await expect(management.approve("user", neighbor.reviewId, "profile")).rejects.toThrow(Error);
      expect(management.list().packages.map(({ binding }) => binding.manifest.identity.id)).toEqual(
        ["managed"],
      );
      const fresh = await management.review("user", next.artifactPath, next.sha256);
      expect(fresh.registry).toEqual({
        status: "observed",
        scope: "active-plugin-commands",
        collisions: [],
      });
      await management.approve("user", fresh.reviewId, "profile");
      expect(
        runtime.dispatcher
          .discover("profile")
          .filter(({ descriptor }) => descriptor.kind === "command")
          .map(({ key }) => key.packageId),
      ).toEqual(["neighbor"]);
      expect(runtime.dispatcher.discover("other")).toEqual([]);
      const sameOwner = await management.review("user", next.artifactPath, next.sha256);
      expect(sameOwner.registry).toEqual({
        status: "observed",
        scope: "active-plugin-commands",
        collisions: [],
      });
    },
  );
});

it("client rejects malformed live registry collision disclosure", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    let response: unknown = {
      ...review,
      registry: {
        status: "observed",
        scope: "active-plugin-commands",
        collisions: [
          {
            profileId: "profile",
            name: "status",
            owners: [{ origin: "fixture", packageId: "managed" }],
          },
        ],
      },
    };
    const client = pluginManagementMethods(async () => response);
    await expect(client.reviewPlugin(artifactPath, sha256)).rejects.toThrow(Error);
    response = {
      ...review,
      registry: { status: "unavailable", scope: "active-plugin-commands", collisions: [] },
    };
    await expect(client.reviewPlugin(artifactPath, sha256)).rejects.toThrow(Error);
    response = { ...review, registry: { status: "unavailable", scope: "active-plugin-commands" } };
    expect((await client.reviewPlugin(artifactPath, sha256)).registry.status).toBe("unavailable");
    response = review;
    expect((await client.reviewPlugin(artifactPath, sha256)).registry).toEqual({
      status: "observed",
      scope: "active-plugin-commands",
      collisions: [],
    });
  });
});

it.each([true, false])(
  "installation request review fences changed profile configuration without model calls (model=%s)",
  async (modelBound) => {
    await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
      const transport = vi.fn<typeof fetch>(async () => {
        throw new Error("install review attempted model transport");
      });
      const stateDirectory = join(workspace, "..", "api");
      mkdirSync(stateDirectory, { mode: 0o700 });
      const application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory: workspace,
        ...(modelBound
          ? {
              provider: {
                kind: "messages",
                label: "Offline model",
                credentialReference: "credential",
                modelReference: "model",
                selection: {
                  accountId: "account",
                  apiKey: "synthetic-key",
                  model: "fixture-model",
                },
                maxOutputTokens: 32,
                fetcher: transport,
              },
            }
          : {}),
      });
      let client: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
      try {
        const connection = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
          clientInstanceId: "request-impact",
        });
        client = connection;
        let sequence = 0;
        const call = async (method: string, params: ControlObject) => {
          const reply = parseRpcEnvelope(
            await connection.sendFrame(encodeRpcRequest(method, `impact-${++sequence}`, params)),
          );
          if (reply.kind !== "response" || !("result" in reply))
            throw new Error(`Private call refused: ${JSON.stringify(reply)}`);
          return reply.result as ControlObject;
        };
        await call("client.runtime.open", {});
        const created = await call("client.profile.create", {
          displayName: "Impact",
          starter: "General",
        });
        const result = created["result"] as ControlObject;
        const profile = result["profile"] as ControlObject;
        const profileId = profile["id"];
        if (typeof profileId !== "string") throw new Error("profile creation failed");
        await call("client.profile.select", { profileId });
        if (modelBound) {
          await call("client.profile.authReferences.select", {
            profileId,
            credentialReference: "credential",
            modelReference: "model",
          });
        }
        await call("client.profile.instructions.set", { profileId, text: "base" });
        await call("client.profile.save", { profileId });
        const peer = pluginManagementMethods(call);
        const history = async () => {
          const snapshot = (await call(
            "client.runtime.open",
            {},
          )) as unknown as PrivateRuntimeSnapshot;
          const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
          if (replay.status !== "applied") throw new Error("runtime snapshot unavailable");
          return replay.projection.submissions;
        };
        const beforeReview = await history();
        const original = await peer.reviewPlugin(artifactPath, sha256);
        expect(await history()).toEqual(beforeReview);
        expect(original.requestImpact.status, JSON.stringify(original.requestImpact)).toBe(
          modelBound ? "estimated" : "unobservable",
        );
        expect(
          original.requestImpact.status === "estimated" ? original.requestImpact.delta : null,
        ).toEqual(modelBound ? { bytes: 0, estimatedTokens: 0 } : null);
        const generation = (await peer.listPlugins()).generation;
        const nextText = "base" + "x".repeat(1000);
        await call("client.profile.instructions.set", { profileId, text: nextText });
        await call("client.profile.save", { profileId });
        await expect(peer.approvePlugin(original.reviewId)).rejects.toThrow(Error);
        expect(await peer.listPlugins()).toMatchObject({ generation, packages: [] });
        const refreshed = await peer.reviewPlugin(artifactPath, sha256);
        expect(refreshed.requestImpact.status).toBe(modelBound ? "estimated" : "unobservable");
        const changedBytes =
          original.requestImpact.status === "estimated" &&
          refreshed.requestImpact.status === "estimated"
            ? refreshed.requestImpact.after.bytes - original.requestImpact.after.bytes
            : null;
        expect(changedBytes).toBe(modelBound ? 1000 : null);
        const malformed = pluginManagementMethods(async () => ({
          ...refreshed,
          requestImpact: { ...refreshed.requestImpact, delta: { bytes: 999, estimatedTokens: 0 } },
        }));
        await expect(malformed.reviewPlugin(artifactPath, sha256)).rejects.toThrow(Error);
        const other = await call("client.profile.create", {
          displayName: "Other",
          starter: "General",
        });
        const otherId = ((other["result"] as ControlObject)["profile"] as ControlObject)["id"];
        if (typeof otherId !== "string") throw new Error("other profile creation failed");
        await call("client.profile.select", { profileId: otherId });
        await expect(peer.approvePlugin(refreshed.reviewId)).rejects.toThrow(Error);
        await call("client.profile.select", { profileId });
        const fresh = await peer.reviewPlugin(artifactPath, sha256);
        const installed = await peer.approvePlugin(fresh.reviewId);
        expect(installed.packages.map(({ binding }) => binding.manifest.identity.id)).toEqual([
          "managed",
        ]);
        expect(transport).not.toHaveBeenCalled();
      } finally {
        await client?.close();
        await application.close();
      }
    });
  },
  15000,
);

it.each([false, true])(
  "uninstalling one package preserves surviving profile registrations (retained=%s)",
  async (retained) => {
    await managedFixture(
      async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
        const other = profiles[1];
        if (!other) throw new Error("other profile missing");
        other.packages = [{ origin: "fixture", packageId: "survivor", enabled: true }];
        const first = await management.review("user", artifactPath, sha256);
        await management.approve("user", first.reviewId, "profile");
        const sibling = replacement("survivor");
        const second = await management.review("user", sibling.artifactPath, sibling.sha256);
        await management.approve("user", second.reviewId, "other");
        const graph = runtime.generations.current().graph;
        const directory = graph.packages.find(
          ({ review }) => review.manifest.identity.id === "managed",
        )?.directory;
        if (!directory) throw new Error("removed artifact directory missing");
        let lease = retained
          ? runtime.generations.acquire(graph.revision, "queued-work", "retained existing graph")
          : undefined;
        try {
          const removed = await management.remove("fixture", "managed", "drain", true);
          expect(removed.status).toBe(retained ? "removal-incomplete" : "removed");
          expect(
            runtime.generations
              .current()
              .graph.packages.map(({ review }) => review.manifest.identity.id),
          ).toEqual(["survivor"]);
          expect(
            runtime.dispatcher
              .discover("other")
              .filter(({ descriptor }) => descriptor.kind === "command")
              .map(({ key }) => key.packageId),
          ).toEqual(["survivor"]);
          expect(
            management
              .list()
              .packages.find(({ binding }) => binding.manifest.identity.id === "survivor")?.state,
          ).toBe("active");
          expect(existsSync(directory)).toBe(retained);
          lease?.release();
          lease = undefined;
          const finished =
            removed.status === "removal-incomplete"
              ? await management.remove("fixture", "managed", "drain", true)
              : removed;
          expect(finished).toEqual({ status: "removed", remaining: [] });
          expect(existsSync(directory)).toBe(false);
          expect(
            management.list().packages.map(({ binding }) => binding.manifest.identity.id),
          ).toEqual(["survivor"]);
        } finally {
          lease?.release();
        }
      },
    );
  },
);

it("refused survivor readiness retains the prior graph and unrelated registration", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      const other = profiles[1];
      if (!other) throw new Error("other profile missing");
      other.packages = [{ origin: "fixture", packageId: "survivor", enabled: true }];
      await management.approve(
        "user",
        (await management.review("user", artifactPath, sha256)).reviewId,
        "profile",
      );
      const sibling = replacement("survivor");
      await management.approve(
        "user",
        (await management.review("user", sibling.artifactPath, sibling.sha256)).reviewId,
        "other",
      );
      const generation = management.list().generation;
      const before = runtime.dispatcher
        .discover("other")
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!before) throw new Error("surviving command unavailable before removal");
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profile.packages.push({ origin: "fixture", packageId: "survivor", enabled: true });
      const original = ProcessPluginHost.start.bind(ProcessPluginHost);
      const start = vi
        .spyOn(ProcessPluginHost, "start")
        .mockImplementation((input) =>
          input.instance.package.id === "survivor"
            ? Promise.reject(new Error("fixture survivor startup refused"))
            : original(input),
        );
      try {
        const removed = await management.remove("fixture", "managed", "drain", true);
        expect(removed.status).toBe("removal-incomplete");
        expect(management.list().generation).toBe(generation);
        expect(
          runtime.dispatcher
            .discover("other")
            .find(({ descriptor }) => descriptor.kind === "command")?.registrationId,
        ).toBe(before.registrationId);
      } finally {
        start.mockRestore();
      }
      expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
        status: "removed",
        remaining: [],
      });
      expect(
        runtime.dispatcher
          .discover("other")
          .filter(({ descriptor }) => descriptor.kind === "command")
          .map(({ key }) => key.packageId),
      ).toEqual(["survivor"]);
    },
  );
});

it.each(["empty", "disabled"])(
  "zero-binding survivor publication preserves durable and live selection (variant=%s)",
  async (variant) => {
    await managedFixture(
      async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
        const other = profiles[1];
        if (!other) throw new Error("other profile missing");
        other.packages = [];
        await management.approve(
          "user",
          (await management.review("user", artifactPath, sha256)).reviewId,
          "profile",
        );
        if (variant === "disabled") {
          other.packages = [{ origin: "fixture", packageId: "survivor", enabled: false }];
          const sibling = replacement("survivor");
          await management.approve(
            "user",
            (await management.review("user", sibling.artifactPath, sibling.sha256)).reviewId,
            "other",
          );
        }
        expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
          status: "removed",
          remaining: [],
        });
        const live = runtime.generations.current().graph;
        expect(live.revision).toBe(management.list().generation);
        const expected = variant === "disabled" ? ["survivor"] : [];
        expect(live.packages.map(({ review }) => review.manifest.identity.id)).toEqual(expected);
        expect(
          management.list().packages.map(({ binding }) => binding.manifest.identity.id),
        ).toEqual(expected);
        expect(runtime.dispatcher.discover("other")).toEqual([]);
      },
    );
  },
);

const installReviewSkillDocument = (instructions: string) =>
  `---\nname: reader\ndescription: reader guidance\n---\n${instructions}\n`;

it("installation review refuses edited selected Skill snapshots and accepts fresh review", async () => {
  await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
    const directory = join(workspace, "allowed", "reader");
    mkdirSync(directory, { recursive: true });
    const skillFile = join(directory, "SKILL.md");
    const original = "Use original reader guidance.";
    writeFileSync(skillFile, installReviewSkillDocument(original));
    const stateDirectory = join(workspace, "..", "skill-api");
    mkdirSync(stateDirectory, { mode: 0o700 });
    const transport = vi.fn<typeof fetch>(async () => {
      throw new Error("review attempted model transport");
    });
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      grants: [{ id: "skill-read", directory: "allowed", operations: ["read"] }],
      selectedSkillIds: ["reader"],
      provider: {
        kind: "messages",
        label: "Offline model",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "fixture-model" },
        maxOutputTokens: 32,
        fetcher: transport,
      },
    });
    let client: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
    try {
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      client = connection;
      let sequence = 0;
      const call = async (method: string, params: ControlObject) => {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest(method, `skill-impact-${++sequence}`, params),
          ),
        );
        if (reply.kind !== "response" || !("result" in reply))
          throw new Error(`private call refused: ${JSON.stringify(reply)}`);
        return reply.result as ControlObject;
      };
      const opened = await call("client.runtime.open", {});
      const profileId = (opened["profile"] as ControlObject)["id"];
      if (typeof profileId !== "string") throw new Error("current profile missing");
      await confirmReadConsent(stateDirectory, workspace, profileId);
      const peer = pluginManagementMethods(call);
      const review = await peer.reviewPlugin(artifactPath, sha256);
      expect(review.requestImpact.status, JSON.stringify(review.requestImpact)).toBe("estimated");
      if (review.requestImpact.status !== "estimated") throw new Error(review.requestImpact.reason);
      const generation = (await peer.listPlugins()).generation;
      writeFileSync(skillFile, installReviewSkillDocument(original + "x".repeat(1000)));
      await expect(peer.approvePlugin(review.reviewId)).rejects.toThrow(Error);
      expect(await peer.listPlugins()).toMatchObject({ generation, packages: [] });
      const fresh = await peer.reviewPlugin(artifactPath, sha256);
      if (fresh.requestImpact.status !== "estimated") throw new Error(fresh.requestImpact.reason);
      expect(fresh.requestImpact.after.bytes - review.requestImpact.after.bytes).toBe(1000);
      const replacement = join(directory, "replacement.md");
      writeFileSync(replacement, installReviewSkillDocument(original + "x".repeat(1000)));
      renameSync(replacement, skillFile);
      await expect(peer.approvePlugin(fresh.reviewId)).rejects.toThrow(Error);
      const replaced = await peer.reviewPlugin(artifactPath, sha256);
      if (replaced.requestImpact.status !== "estimated")
        throw new Error(replaced.requestImpact.reason);
      expect(replaced.requestImpact.after.bytes).toBe(fresh.requestImpact.after.bytes);
      const installed = await peer.approvePlugin(replaced.reviewId);
      expect(installed.packages.map(({ binding }) => binding.manifest.identity.id)).toEqual([
        "managed",
      ]);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      await client?.close();
      await application.close();
    }
  });
}, 15000);
