import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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
