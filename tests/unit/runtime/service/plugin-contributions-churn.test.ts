import { expect, it } from "vitest";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { parsePublicNotification } from "../../../../packages/protocol/src/public-session-contract.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { AttachmentContributions } from "../../../../packages/runtime/src/service/plugin-contributions.ts";

const mode = portableContributionMode;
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
const context = {
  protocol: { major: 1, minor: 1 },
  features: ["plugin.contributions.v1"],
  contributionMode: mode,
} as const;

// A package invoked again publishes under a new operation. Earlier operations keep their bound
// actions, but only a few: an unbounded history made each replacement outgrow one frame, which
// forced every client to be repaired (a full re-read) after about fifteen publications.
it("50 publications of a panel and a notification never force a repair and stay bounded", async () => {
  const registry = new ContributionRegistry("churn", mode);
  const view: ContributionDescriptor = {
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
        { kind: "text", nodeId: "body", text: "t".repeat(4000) },
        { kind: "button", nodeId: "continue", label: "Continue" },
      ],
    },
    actionHandler: { id: "callback", inputContract: "json-v1", outputContract: "json-v1" },
  };
  const notice: ContributionDescriptor = {
    kind: "notification",
    contributionId: "notice",
    severity: "info",
    fallback: { kind: "text", text: "Notice" },
  };
  const owner = {
    instanceId: instance.instanceId,
    generation: instance.generation,
    package: instance.package,
  };
  expect(
    registry.describe(owner, [view, notice], {
      instanceId: instance.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        { kind: "add", descriptor: view },
        { kind: "add", descriptor: notice },
      ],
    }).status,
  ).toBe("described");
  const presentation = new PluginPresentationBackend(registry, mode, () => true);
  const dispatcher = {
    registry,
    discover: () => registry.discover(),
  } as unknown as PluginCommandDispatcher;
  const joiner = new AttachmentContributions(dispatcher, presentation, mode, () => "config");
  const sent: Uint8Array[] = [];
  joiner.attach("connection", "attachment", identity, "profile", (frame) => {
    sent.push(frame);
    return true;
  });
  joiner.subscribe("connection", "attachment");

  const publish = async (registrationKind: "view" | "notification", operationId: string) => {
    const record = registry.discover().find((item) => item.descriptor.kind === registrationKind);
    if (!record) throw new Error("missing registration");
    const target = { identity, operationId };
    const execution = {
      profileId: instance.profileId,
      configRevision: "config",
      generation: instance.generation,
      runId: `run-${operationId}`,
    };
    const prepared = await presentation.prepare(
      {
        kind: "presentation.publish",
        registrationId: record.registrationId,
        expectedRevision: record.revision,
        delivery:
          registrationKind === "view"
            ? {
                kind: "panel",
                view: {
                  target,
                  execution,
                  scope: {
                    pluginId: "portable",
                    pluginGeneration: instance.generation,
                    viewId: "report",
                    viewRevision: "template",
                  },
                  requiredInteractions: view.requiredInteractions,
                  fallback: view.fallback,
                  root: view.root,
                },
              }
            : {
                kind: "notification",
                target,
                execution,
                key: record.key,
                severity: "info",
                text: "done",
              },
      } as never,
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
      } as never,
    );
    await prepared.dispatch();
    await Promise.resolve(); // listeners run in a microtask
  };
  for (let index = 0; index < 50; index++) {
    await publish("view", `view-${index}`);
    await publish("notification", `notice-${index}`);
  }
  const methods = sent.map((frame) => parsePublicNotification(frame, undefined, context).method);
  expect(methods.filter((method) => method === "runtime.session.repair")).toHaveLength(0);
  expect(methods.length).toBeGreaterThanOrEqual(100);
  const live = presentation.snapshot();
  expect(
    live.filter(({ delivery }) => delivery.kind === "notification").length,
  ).toBeLessThanOrEqual(16);
  expect(
    live.filter(({ delivery }) => delivery.kind !== "notification").length,
  ).toBeLessThanOrEqual(4);
  // The newest delivery's control is still bound and pressable.
  const read = joiner.snapshot("connection", "attachment");
  expect(read.viewBindings.some(({ target }) => target.operationId === "view-49")).toBe(true);
  // 100 publications, each validated and re-encoded as whole frames: ~1.3 s alone, a fixed count.
}, 20_000);
