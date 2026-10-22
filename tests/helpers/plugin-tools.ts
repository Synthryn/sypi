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
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-model-tool-")));
  mkdirSync(join(root, "workspace"));
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1"],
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
  await activatePluginFixture(root, instance, [descriptor], [handler], generations);
  const events = new PluginEventPublisher();
  let enabled = true;
  const host = await ProcessPluginHost.start({
    executable: realpathSync(process.execPath),
    argv: [
      fileURLToPath(new URL("../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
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
    grants: { revision: "grants", actions: ["handler.invoke"] },
    readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
    handlers: [{ handler, validators: { input: () => true, output: () => true } }],
    ledger: new PluginHostReservationModel(),
    effects:
      effects ??
      new PluginEffectLedger({ current: () => ({ epoch: 0, allowed: true }) }, {}, undefined, mode),
    events,
    contributionMode: mode,
    generations,
    contributions: {
      registry,
      reviewed: [descriptor],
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
            permissionMode: "inherit-profile",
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
