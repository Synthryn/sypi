import { managedFixture, commandBarrier } from "../../../helpers/plugin-management-fixture.ts";
import { mkdtempSync, realpathSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi, type MockInstance } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import {
  portableContributionMode,
  type ContributionMode,
  type ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  encodePublicResult,
  parsePublicRequest,
  parsePublicNotification,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import {
  type PublicParams,
  type PublicResult,
} from "../../../../packages/protocol/src/public-session-methods.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import {
  PluginEventPublisher,
  type CommittedPluginEvent,
} from "../../../../packages/runtime/src/plugins/hooks.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
  withShortStateDirectory,
} from "../../../helpers/plugin-activation.ts";
import {
  AttachmentContributions,
  liveKey,
} from "../../../../packages/runtime/src/service/plugin-contributions.ts";
import {
  openJournal,
  type QueueJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import * as journalStorage from "../../../../packages/runtime/src/storage/journal.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../../packages/runtime/src/service/application/types.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
it("portable action consumes current attachment binding and fences replaced view", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-portable-action-")));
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
        fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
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
        remainingMs: 10000,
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
          remainingMs: 10000,
        }),
      ).toMatchObject({ status: "completed" });
    };
    await publish(record.revision);
    // Only the session showing the view live has its saved line hidden; another session or profile keeps it.
    expect(joiner.liveViews(identity, "profile")).toEqual(
      new Set([liveKey("profile", { pluginId: "portable", viewId: "preferences" })]),
    );
    expect(joiner.liveViews(identity, "other")).toEqual(new Set());
    expect(joiner.liveViews({ ...identity, sessionId: "old-session" }, "profile")).toEqual(
      new Set(),
    );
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
                  request.params.page,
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
            runtime.dispatcher.captureOccurrence(
              retained,
              params.scope,
              performance.now() + 10000,
              {
                permissionMode: "declared",
                requestedCapabilities: ["presentation.publish"],
              },
            );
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
          const records = runtime.dispatcher.discover({ profileId: "profile" });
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
              remainingMs: 10000,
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
                remainingMs: 10000,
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
              await eventually(() =>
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
              .discover({ profileId: "profile" })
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
    expect(
      runtime.dispatcher
        .discover({ profileId: "profile" })
        .map(({ descriptor }) => descriptor.kind),
    ).toEqual(["observer", "command", "view"]);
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
    await eventually(() => expect(runtime.contributions.presentation.snapshot()).toHaveLength(1));
    const acknowledgement = management.setEnabled("fixture", "managed", "project", false);
    expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
    expect(runtime.dispatcher.registry.discover()).toEqual([]);
    expect(runtime.contributions.presentation.snapshot()).toEqual([]);
    expect(runtime.events.hasConsumers).toBe(false);
    expect((await acknowledgement).packages[0]?.enabled).toBe(false);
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
    await eventually(() => expect(runtime.contributions.presentation.snapshot()).toHaveLength(1));
    const [published] = runtime.contributions.presentation.snapshot();
    expect(published).toMatchObject({
      occurrence: { configRevision: "edited-config", admittedConfig: { value: "admitted edit" } },
      delivery: { kind: "panel", view: { execution: { configRevision: "edited-config" } } },
    });
  });
});
async function withEmptyRuntime(
  check: (context: {
    client: PrivateLocalConnection;
    identity: EventHistoryIdentity;
    profileId: string;
    publish: MockInstance<PluginEventPublisher["publish"]>;
    assertLifecycle: (active: boolean) => void;
    submitCore: () => Promise<void>;
    artifactPath: string;
    sha256: string;
  }) => Promise<void>,
) {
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
    await withShortStateDirectory("sypi-present-", async (state) => {
      const application = await startPrivateRuntimeApplication({
        stateDirectory: state,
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
      try {
        const opened = parseRpcEnvelope(
          await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
        );
        if (opened.kind !== "response" || !("result" in opened)) throw new Error("open failed");
        const snapshot = opened.result as unknown as PrivateRuntimeSnapshot;
        const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
        if (replay.status !== "applied") throw new Error("snapshot invalid");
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
        await check({
          client,
          identity: replay.projection.identity,
          profileId: snapshot.profile.id,
          publish,
          assertLifecycle,
          submitCore,
          artifactPath,
          sha256,
        });
      } finally {
        await client.close();
        await application.close();
        open.mockRestore();
        consumers.mockRestore();
        publish.mockRestore();
      }
    });
  });
}

it("empty authenticated runtime streams first installation and fresh configuration without replay", async () => {
  await withEmptyRuntime(async (context) => {
    const { client, identity, profileId, publish, submitCore, artifactPath, sha256 } = context;
    context.assertLifecycle(false);
    await submitCore();
    expect(publish.mock.calls.some(([value]) => value.event.context.kind === "session")).toBe(
      false,
    );
    const invoke = vi.spyOn(PluginCommandDispatcher.prototype, "invoke");
    const peer = createPluginClient(client, portableContributionMode);
    const replacements: PublicResult<"client.contributions.snapshot">[] = [];
    const unsubscribe = await peer.subscribeContributions(
      { attachmentId: "first-attachment", identity, afterCursor: "0" },
      (replacement) => replacements.push(replacement),
      (error) => {
        throw error;
      },
    );
    try {
      expect(replacements[0]?.snapshot.records).toEqual([]);
      const review = await peer.reviewPlugin(artifactPath, sha256);
      await peer.approvePlugin(review.reviewId);
      context.assertLifecycle(true);
      expect(publish.mock.calls.some(([value]) => value.event.phase === "session.opened")).toBe(
        true,
      );
      await submitCore();
      await eventually(() =>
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
      await eventually(() =>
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
          profileId,
          expectedConfigRevision: latest.snapshot.configRevision,
          submissionId: "explicit-command",
          arguments: null,
        }),
      ).toMatchObject({ status: "admitted" });
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      invoke.mockRestore();
      await unsubscribe();
    }
  });
});

it("removing the only installed package returns core turns to publishing nothing", async () => {
  await withEmptyRuntime(async (context) => {
    const { client, publish, submitCore, artifactPath, sha256 } = context;
    const peer = createPluginClient(client, portableContributionMode);
    const review = await peer.reviewPlugin(artifactPath, sha256);
    await peer.approvePlugin(review.reviewId);
    context.assertLifecycle(true);
    expect(await peer.removePlugin("fixture", "managed", "drain", true)).toMatchObject({
      status: "removed",
    });
    context.assertLifecycle(false);
    publish.mockClear();
    await submitCore();
    expect(publish).not.toHaveBeenCalled();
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
        await eventually(() =>
          expect(
            observations.mock.calls.some(([params]) => params.event.phase === "plugin.deactivated"),
          ).toBe(true),
        );
        await Promise.all(observations.mock.results.map(({ value }) => value));
        const command = runtime.dispatcher
          .discover({ profileId: "profile" })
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
