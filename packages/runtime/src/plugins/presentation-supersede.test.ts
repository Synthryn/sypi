import { expect, it } from "vitest";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import { ContributionRegistry } from "./contribution-registry.ts";
import { PluginPresentationBackend } from "./dispatch.ts";
import { PluginGenerationRegistry } from "./generations.ts";

// A new command invocation publishes its panel under a new operation. The client draws only the
// newest delivery of a view, so keeping every earlier one live grows each replacement until it
// no longer fits a frame and the contribution subscription has to be repaired.
it("a panel published by a later operation replaces the earlier delivery of the same view", async () => {
  const mode = portableContributionMode;
  const registry = new ContributionRegistry("supersede", mode);
  const generations = new PluginGenerationRegistry();
  const graph = { revision: "supersede", packages: [] };
  generations.commit(graph, [], () => graph);
  const presentation = new PluginPresentationBackend(registry, mode, () => true);
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const instance = {
    runtimeId: identity.runtimeId,
    instanceId: "publisher",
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
  const descriptor: ContributionDescriptor = {
    kind: "view",
    contributionId: "report",
    viewId: "report",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["text", "group", "button"],
    fallback: { kind: "text", text: "Report" },
    root: {
      kind: "group",
      nodeId: "report",
      label: "Report",
      children: [
        { kind: "text", nodeId: "body", text: "Body" },
        { kind: "button", nodeId: "continue", label: "Continue" },
      ],
    },
    actionHandler: { id: "callback", inputContract: "json-v1", outputContract: "json-v1" },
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
  const publish = async (operationId: string) => {
    const prepared = await presentation.prepare(
      {
        kind: "presentation.publish",
        registrationId: record.registrationId,
        expectedRevision: record.revision,
        delivery: {
          kind: "panel",
          view: {
            target: { identity, operationId },
            execution: {
              profileId: instance.profileId,
              configRevision: "config",
              generation: instance.generation,
              runId: `run-${operationId}`,
            },
            scope: {
              pluginId: "portable",
              pluginGeneration: instance.generation,
              viewId: "report",
              viewRevision: "template",
            },
            requiredInteractions: descriptor.requiredInteractions,
            fallback: descriptor.fallback,
            root: descriptor.root,
          },
        },
      },
      {
        occurrence: {
          instance,
          identity,
          operationId,
          runId: `run-${operationId}`,
          deadline: 10000,
          purpose: "invocation",
          admittedConfig: {},
          permissionMode: "declared",
          permissionCeiling: ["presentation.publish"],
          requestedCapabilities: ["presentation.publish"],
          registryLease: "lease",
        },
        occurrenceId: `occurrence-${operationId}`,
        actionId: "action",
        actionRevision: "revision",
        signal: new AbortController().signal,
        deadline: 10000,
        assertCurrent() {},
      },
    );
    await prepared.dispatch();
  };
  for (let index = 0; index < 20; index++) await publish(`operation-${index}`);
  const live = presentation.snapshot();
  expect(live).toHaveLength(1);
  expect(live[0]?.occurrence.operationId).toBe("operation-19");
});
