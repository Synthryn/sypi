import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  type ContributionDescriptor,
  type ContributionMode,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";
import type { PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { viewViolation } from "../../../../packages/runtime/src/plugins/view-violation.ts";

const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1", "contribution.portable.v1"],
  interactions: ["button", "group"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
};
type Tree = Record<string, PluginHostJson>;
const button = (nodeId: string): Tree => ({ kind: "button", nodeId, label: nodeId });
const group = (...children: Tree[]): Tree => ({
  kind: "group",
  nodeId: "top",
  label: "Top",
  children,
});
const fallback = { kind: "text", text: "Preferences" } as const;

const frame = (root: unknown) => ({
  method: "host.effect.admit",
  params: {
    effect: { kind: "presentation.publish", delivery: { kind: "panel", view: { root } } },
  },
});

it("a view with a duplicate node id is refused alone: named, reported, earlier view kept", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-view-refusal-")));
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
    fallback,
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
  const scope = {
    ...identity,
    profileId: "profile",
    configRevision: "config",
    generation: "generation",
    operationId: "operation",
    runId: "run",
  };
  const occurrence = (deadline: number) => ({
    instance,
    identity,
    operationId: "operation",
    runId: "run",
    deadline,
    purpose: "invocation" as const,
    admittedConfig: {},
    permissionMode: "declared" as const,
    permissionCeiling: ["presentation.publish" as const],
    requestedCapabilities: ["presentation.publish" as const],
    registryLease: "fixture",
  });
  let host: ProcessPluginHost | undefined;
  try {
    await activatePluginFixture(root, instance, [descriptor], [handler], generations);
    scope.generation = instance.generation;
    const changed = vi.fn<() => void>();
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
      viewProblemChanged: changed,
      contributions: {
        registry,
        reviewed: [descriptor],
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (_scope, deadline) => occurrence(deadline),
      captureObservation: (_params, deadline) => occurrence(deadline),
    });
    dispatcher.bind({ host, instance, eligible: () => true });
    await host.ready;
    await host.invoke("barrier", scope, handler, "barrier");
    const record = registry.discover()[0];
    if (!record) throw new Error("the fake plugin did not register its view");
    let calls = 0;
    const publish = (tree: Tree, expectedRevision: string) =>
      host?.invoke(`publish-${(calls += 1)}`, scope, handler, {
        request: {
          method: "host.effect.admit",
          execute: true,
          params: {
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
                  requiredInteractions: ["button", "group"],
                  fallback,
                  root: tree,
                },
              },
            },
          },
        },
      });
    expect(await publish(group(button("a"), button("b")), record.revision)).toMatchObject({
      status: "completed",
      output: { result: [{ status: "completed" }, { error: "already-terminal" }] },
    });
    const kept = presentation.snapshot();
    expect(kept).toHaveLength(1);
    expect(host.removalStatus().viewProblem).toBeUndefined();

    const refused = await publish(group(button("same"), button("same")), kept[0]?.revision ?? "");
    expect(refused).toMatchObject({ status: "completed" });
    expect(JSON.stringify(refused)).toContain('node id \\"same\\" is used twice');
    expect(host.removalStatus().viewProblem).toBe(
      'node id "same" is used twice (at root.children[1])',
    );
    expect(changed).toHaveBeenCalledTimes(1);
    // The package is still running and the delivery it had is still the one shown.
    expect(host.removalStatus().failure).toBeUndefined();
    expect(presentation.snapshot()).toEqual(kept);

    expect(await publish(group(button("c"), button("d")), kept[0]?.revision ?? "")).toMatchObject({
      output: { result: [{ status: "completed" }, { error: "already-terminal" }] },
    });
    expect(host.removalStatus().viewProblem).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    await host?.shutdown("failed");
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

it("names what is wrong with a view's tree: depth, size and children, and passes a good view", () => {
  expect(viewViolation({ method: "host.effect.execute" }, mode)).toBeUndefined();
  expect(
    viewViolation(frame(group(...Array.from({ length: 33 }, (_, i) => button(`b${i}`)))), mode),
  ).toBe("root: more than 32 children");
  expect(viewViolation(frame(group(button("a"), button("a"))), mode)).toBe(
    'node id "a" is used twice (at root.children[1])',
  );
});
