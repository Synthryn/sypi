import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";
import {
  portableContributionMode as baseMode,
  type ContributionDescriptor,
  type ContributionMode,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";

it("activation resolves reviewed local layout ids and discovers both provider handlers", async () => {
  const portableContributionMode: ContributionMode = baseMode;
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-custom-activation-")));
  const generations = new PluginGenerationRegistry();
  const instance = {
    runtimeId: "runtime",
    instanceId: "initial",
    profileId: "profile",
    configRevision: "config",
    generation: "initial",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: "custom",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  const component: ContributionDescriptor = {
    kind: "component",
    contributionId: "editor",
    placement: { slot: "main-replacement", position: 0 },
    requiredInteractions: ["text"],
    root: { kind: "text", nodeId: "text", text: "Editor" },
    fallback: { kind: "text", text: "Editor unavailable" },
  };
  const layout: ContributionDescriptor = {
    kind: "layout",
    contributionId: "layout",
    placement: { slot: "main-replacement", position: 0 },
    style: { direction: "column", gap: 1 },
    components: ["editor"],
    fallback: { kind: "text", text: "Layout unavailable" },
  };
  const prepare = {
    id: "normalize-prepare",
    inputContract: "provider.prepare.input.v1",
    outputContract: "provider.prepare.output.v1",
  };
  const complete = {
    id: "normalize-complete",
    inputContract: "provider.complete.input.v1",
    outputContract: "provider.complete.output.v1",
  };
  const provider: ContributionDescriptor = {
    kind: "provider",
    contributionId: "provider",
    label: "Provider",
    family: "messages",
    capabilities: [{ name: "text-output", status: "claimed" }],
    adapterContract: "provider.normalized.v1",
    prepare,
    complete,
    models: [
      { id: "model", label: "Model", contextTokens: 1024, maxOutputTokens: 32, efforts: [] },
    ],
  };
  const descriptors = [layout, component, provider];
  let host: ProcessPluginHost | undefined;
  let phase = "activation";
  try {
    await activatePluginFixture(root, instance, descriptors, [], generations);
    const graph = { ...generations.current().graph, revision: "activation" };
    Object.assign(instance, { instanceId: "activated", generation: graph.revision });
    generations.prepare(graph, [{ instance, handlers: [], config: {} }]);
    expect(() =>
      generations.freeze(instance, [{ ...component, placement: { slot: "left", position: 0 } }]),
    ).toThrow("reviewed manifest");
    const registry = new ContributionRegistry("activation", portableContributionMode);
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
        "route",
        JSON.stringify(instance.package),
        JSON.stringify(descriptors),
        JSON.stringify(portableContributionMode),
        registry.revision,
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance,
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [],
      ledger: new PluginHostReservationModel(),
      generations,
      contributionMode: portableContributionMode,
      contributions: { registry, eligible: () => true, associated: () => true },
      effects: new PluginEffectLedger(
        { current: () => ({ epoch: 0, allowed: true }) },
        {},
        undefined,
        portableContributionMode,
      ),
      events: new PluginEventPublisher(),
      captureOccurrence: (scope, deadline) => ({
        instance,
        operationId: scope.operationId,
        runId: scope.runId,
        identity: scope,
        configRevision: scope.configRevision,
        permissionMode: "declared",
        requestedCapabilities: [],
        permissionCeiling: [],
        deadline,
        purpose: "invocation",
        admittedConfig: {},
        registryLease: "test",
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
        registryLease: "test",
      }),
    });
    phase = "ready";
    await host.ready;
    phase = "registered";
    await host.registered;
    expect(
      registry
        .discover()
        .map((record) => record.descriptor.kind)
        .toSorted(),
    ).toEqual(["component", "layout", "provider"]);
    const bindings = generations.preparedBindings(graph.revision);
    expect(bindings[0]?.handlers).toEqual([prepare, complete]);
    generations.commit(graph, bindings, () => graph);
    const scope = {
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      configRevision: "config",
      generation: graph.revision,
      runId: "run",
      operationId: "operation",
    };
    const prepared = {
      requestId: "request",
      modelId: "model",
      messages: [{ kind: "user", text: "Hello" }],
      tools: [],
      options: { effort: null, maxOutputTokens: 32 },
    };
    phase = "prepare";
    expect(await host.invoke("prepare", scope, prepare, prepared)).toMatchObject({
      status: "completed",
      output: { modelId: "model", messages: prepared.messages, options: prepared.options },
    });
    const output = [{ kind: "assistant", text: "Hello back" }];
    phase = "complete";
    expect(
      await host.invoke("complete", scope, complete, {
        requestId: "request",
        output,
        finish: "complete",
      }),
    ).toMatchObject({ status: "completed", output: { output } });
    const editor = registry.snapshot().find((record) => record.descriptor.kind === "component");
    if (!editor) throw new Error("missing editor");
    expect(
      registry.describe(
        {
          instanceId: instance.instanceId,
          generation: instance.generation,
          package: instance.package,
        },
        descriptors,
        {
          instanceId: instance.instanceId,
          expectedRegistryRevision: registry.revision,
          mutations: [
            {
              kind: "remove",
              registrationId: editor.registrationId,
              expectedRevision: editor.revision,
            },
          ],
        },
      ),
    ).toMatchObject({ status: "described" });
    expect(registry.discover().map((record) => record.descriptor.kind)).toEqual(["provider"]);
  } catch (error) {
    const result = await host?.shutdown("failed");
    throw new Error(`${phase}: ${String(error)}; peer stderr: ${result?.stderr.toString()}`, {
      cause: error,
    });
  } finally {
    await host?.shutdown("failed");
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
