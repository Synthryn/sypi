import { realpathSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { ContributionRegistry } from "../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../packages/runtime/src/plugins/generations.ts";
import { PluginCommandDispatcher } from "../../packages/runtime/src/plugins/dispatch.ts";
import { PluginEffectLedger } from "../../packages/runtime/src/plugins/effects.ts";
import { PluginEventPublisher } from "../../packages/runtime/src/plugins/hooks.ts";
import { PluginHostReservationModel } from "../../packages/runtime/src/plugins/host-state.ts";
import { ProcessPluginHost } from "../../packages/runtime/src/plugins/process-host.ts";
import { activatePluginFixture, makePluginFixtureWritable } from "./plugin-activation.ts";

export const toolSelector = { origin: "fixture", packageId: "route", contributionId: "inspect" };
export const toolSchema = {
  type: "object",
  properties: {
    marker: { type: "string", maxLength: 32, description: "schema-sentinel" },
    nested: { type: "boolean" },
  },
  required: [],
  additionalProperties: false,
} as const;
export async function pluginToolFixture(
  profileId = "profile",
  effects?: PluginEffectLedger,
  runtimeId = "runtime",
  customization = false,
  family: "messages" | "chat-completions" = "messages",
  permissionMode: "declared" | "inherit-profile" = "inherit-profile",
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-model-tool-")));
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
        { "model.request": dispatcher.turns, "tool.call": dispatcher.turns },
        undefined,
        mode,
      ),
    events,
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
