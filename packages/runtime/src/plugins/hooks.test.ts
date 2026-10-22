import { realpathSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type {
  ContributionMode,
  ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PluginHostScope } from "../../../protocol/src/plugin-host-contract.ts";
import { ContributionRegistry } from "./contribution-registry.ts";
import { PluginEventPublisher, type CommittedPluginEvent } from "./hooks.ts";
import { ProcessPluginHost } from "./process-host.ts";
import { PluginHostReservationModel } from "./host-state.ts";
import { PluginEffectLedger, PrivateEffectState, type EffectOccurrenceInput } from "./effects.ts";

async function fixture(
  run: (input: {
    events: PluginEventPublisher;
    start(
      this: void,
      sessionId: string,
    ): Promise<{ host: ProcessPluginHost; scope: PluginHostScope }>;
    effect(this: void): Promise<EffectOccurrenceInput>;
    event(this: void, scope: PluginHostScope, id: string, relatedId?: string): CommittedPluginEvent;
  }) => Promise<void>,
) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "sypi-observers-")));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1", "contribution.observers.v1", "contribution.hooks.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const registry = new ContributionRegistry("observers", mode);
  const events = new PluginEventPublisher();
  const observerHandler = {
    id: "observer",
    inputContract: "observer-v1",
    outputContract: "observed-v1",
  };
  const controllerHandler = {
    id: "controller",
    inputContract: "controller-v1",
    outputContract: "controller-v1",
  };
  const controlHandler = { id: "control", inputContract: "json-v1", outputContract: "json-v1" };
  const declarations: ContributionDescriptor[] = [
    {
      kind: "observer",
      contributionId: "terminal",
      phase: "run.settled",
      handler: observerHandler,
    },
    {
      kind: "observer",
      contributionId: "admitted",
      phase: "run.admitted",
      handler: observerHandler,
    },
    {
      kind: "controller",
      contributionId: "controller",
      phase: "run.before_settle",
      handler: controllerHandler,
    },
  ];
  const hosts: ProcessPluginHost[] = [];
  const effects: EffectOccurrenceInput[] = [];
  const effectWaiters: ((owner: EffectOccurrenceInput) => void)[] = [];
  const state = new PrivateEffectState(join(root, "private"), workspace);
  try {
    await run({
      events,
      effect: () => {
        const next = effects.shift();
        if (next) return Promise.resolve(next);
        // The project targets ES2022, without Promise.withResolvers.
        return new Promise((resolve) => {
          effectWaiters.push(resolve);
        });
      },
      event: (scope, id, relatedId = "effect") => ({
        event: {
          phase: "run.settled",
          context: { kind: "operation", scope },
          eventId: id,
          revision: id,
          outcome: "completed",
          relatedId,
          subject: { kind: "none" },
        },
        origin: {
          profileId: scope.profileId,
          configRevision: scope.configRevision,
          submissionId: `submission-${scope.sessionId}`,
        },
      }),
      async start(sessionId) {
        const instance = {
          runtimeId: "runtime",
          instanceId: `instance-${sessionId}`,
          profileId: "profile",
          configRevision: "config",
          generation: "one",
          stateNamespace: "state",
          package: {
            origin: "fixture",
            id: `route-${sessionId}`,
            digest: `digest-${sessionId}`,
            version: { major: 1, minor: 0, patch: 0 },
          },
        };
        const scope: PluginHostScope = {
          runtimeId: "runtime",
          historyId: "history",
          sessionId,
          profileId: "profile",
          configRevision: "config",
          generation: "one",
          runId: `run-${sessionId}`,
          operationId: `operation-${sessionId}`,
        };
        const capture = (deadline: number): EffectOccurrenceInput => ({
          instance,
          operationId: scope.operationId,
          runId: scope.runId,
          permissionMode: "declared",
          requestedCapabilities: ["state.read"],
          permissionCeiling: ["state.read"],
          deadline,
          purpose: "invocation",
          admittedConfig: { sessionId },
          registryLease: `lease-${sessionId}`,
        });
        const ledger = new PluginEffectLedger(
          { current: () => ({ epoch: 0, allowed: true }) },
          {
            "state.read": {
              capMs: 10000,
              async prepare(effect, context) {
                const slot = await state.prepare(effect, context);
                return {
                  async dispatch() {
                    const value = await slot.dispatch();
                    const waiter = effectWaiters.shift();
                    if (waiter) waiter(context.occurrence);
                    else effects.push(context.occurrence);
                    return value;
                  },
                  release: () => slot.release(),
                };
              },
            },
          },
          undefined,
          mode,
        );
        const host = await ProcessPluginHost.start({
          executable: realpathSync(process.execPath),
          argv: [
            fileURLToPath(
              new URL("../../../../tests/fixtures/protocol-peer/live-peer.mjs", import.meta.url),
            ),
            "route",
            JSON.stringify(instance.package),
            JSON.stringify(declarations),
            JSON.stringify(mode),
            registry.revision,
          ],
          cwd: root,
          env: {},
          stateRoot: root,
          instance,
          grants: { revision: "grants", actions: ["handler.invoke"] },
          readiness: {
            packageCompatible: true,
            currentAuthority: true,
            registrationValidators: true,
          },
          handlers: [controlHandler, observerHandler, controllerHandler].map((handler) => ({
            handler,
            validators: { input: () => true, output: () => true },
          })),
          ledger: new PluginHostReservationModel(),
          effects: ledger,
          events,
          contributionMode: mode,
          contributions: {
            registry,
            reviewed: declarations,
            eligible: () => true,
            associated: (history, session) => history === "history" && session === sessionId,
          },
          captureOccurrence: (_scope, deadline) => capture(deadline),
          captureObservation: (_params, deadline) => ({
            ...capture(deadline),
            purpose: "observation",
          }),
        });
        hosts.push(host);
        await host.ready;
        await host.invoke("barrier", scope, controlHandler, "barrier");
        return { host, scope };
      },
    });
  } finally {
    const cleanup = await Promise.all(hosts.map((host) => host.shutdown("failed")));
    expect(cleanup.every((result) => result.cleanup.status === "complete")).toBe(true);
    await rm(root, { recursive: true, force: true });
  }
}
const controller = {
  id: "controller",
  inputContract: "controller-v1",
  outputContract: "controller-v1",
};
const control = { id: "control", inputContract: "json-v1", outputContract: "json-v1" };

it("observer cannot reopen a settled run or reenter a held transition", async () => {
  await fixture(async ({ start, events, event, effect }) => {
    const { host, scope } = await start("one");
    const admitted = event(scope, "admitted", "hold");
    events.publish({
      ...admitted,
      event: { ...admitted.event, phase: "run.admitted", outcome: "pending" },
    });
    const owner = await effect();
    expect(owner.purpose).toBe("observation");
    expect(owner.operationId).toBe(scope.operationId);
    await expect(host.invoke("reentry", scope, controller, {})).rejects.toThrow("reentry");
    await host.invoke("release-observer", scope, control, "release");
    // A correlated controller control proves the guard does not simply reject all callbacks.
    await expect(
      host.invoke("controller-control", { ...scope, runId: "fresh-run" }, controller, {}),
    ).resolves.toMatchObject({ status: "completed" });
    events.publish(event(scope, "settled"));
    await effect();
    await expect(host.invoke("reopen", scope, controller, {})).rejects.toThrow("stale-scope");
    const result = await host.invoke("inspect", scope, control, "inspect");
    expect(result).toMatchObject({
      status: "completed",
      output: {
        observations: [
          { sequence: "1", event: { phase: "run.admitted", eventId: "admitted" } },
          { sequence: "1", event: { phase: "run.settled", eventId: "settled" } },
        ],
      },
    });
  });
}, 10000);

it("scoped event ordering closes overflow without blocking another session", async () => {
  await fixture(async ({ start, events, event, effect }) => {
    const first = await start("one");
    const second = await start("two");
    events.publish(event(first.scope, "first", "hold"));
    expect((await effect()).admittedConfig).toEqual({ sessionId: "one" });
    events.publish(event(first.scope, "second"));
    events.publish(event(first.scope, "third"));
    events.publish(event(first.scope, "overflow"));
    events.publish(event(second.scope, "other-first"));
    expect((await effect()).admittedConfig).toEqual({ sessionId: "two" });
    events.publish(event(second.scope, "other-second"));
    expect((await effect()).admittedConfig).toEqual({ sessionId: "two" });
    const healthy = await second.host.invoke("inspect", second.scope, control, "inspect");
    expect(healthy).toMatchObject({
      status: "completed",
      output: {
        observations: [
          { sequence: "1", event: { eventId: "other-first" } },
          { sequence: "2", event: { eventId: "other-second" } },
        ],
        closed: [],
      },
    });
    const overflow = await first.host.invoke("inspect", first.scope, control, "inspect");
    expect(overflow).toMatchObject({
      status: "completed",
      output: {
        observations: [{ sequence: "1", event: { eventId: "first" } }],
        closed: [{ lastSequence: "1", reason: "overflow" }],
      },
    });
  });
}, 10000);
