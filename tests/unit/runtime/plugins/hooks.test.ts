import { realpathSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import type {
  ContributionMode,
  ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginHostScope } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import {
  PluginEventPublisher,
  type CommittedPluginEvent,
} from "../../../../packages/runtime/src/plugins/hooks.ts";
import {
  ProcessPluginHost,
  type PluginInvocationResult,
} from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";

it("an unsubscribed publisher commits safety transitions without cloning observer delivery", () => {
  const events = new PluginEventPublisher();
  const input: CommittedPluginEvent = {
    origin: { profileId: "profile", configRevision: "config", submissionId: null },
    event: {
      phase: "session.closed",
      eventId: "closed",
      revision: "revision",
      outcome: "completed",
      relatedId: null,
      subject: { kind: "none" },
      context: {
        kind: "session",
        runtimeId: "runtime",
        historyId: "history",
        sessionId: "session",
      },
    },
  };
  const committed = vi.fn<(value: CommittedPluginEvent) => void>();
  const unlisten = events.listen(committed);
  const clone = vi.spyOn(globalThis, "structuredClone");
  try {
    events.publish(input);
    expect(committed).toHaveBeenCalledWith(input);
    expect(clone).not.toHaveBeenCalled();
    unlisten();
    committed.mockClear();
    events.publish(input);
    expect(committed).not.toHaveBeenCalled();
    expect(clone).not.toHaveBeenCalled();
  } finally {
    unlisten();
    clone.mockRestore();
  }
});

async function fixture(
  run: (input: {
    events: PluginEventPublisher;
    start(
      this: void,
      sessionId: string,
    ): Promise<{
      host: ProcessPluginHost;
      scope: PluginHostScope;
      ledger: PluginEffectLedger;
      registry: ContributionRegistry;
      reviewed: ContributionDescriptor[];
    }>;
    effect(this: void): Promise<EffectOccurrenceInput>;
    event(this: void, scope: PluginHostScope, id: string, relatedId?: string): CommittedPluginEvent;
  }) => Promise<void>,
) {
  const root = realpathSync(await mkdtemp(join(realpathSync(tmpdir()), "sypi-observers-")));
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
    ...(["approval.waiting", "run.blocked"] as const).map((phase) => ({
      kind: "observer" as const,
      contributionId: phase,
      phase,
      handler: observerHandler,
    })),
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
        const generations = await activatePluginFixture(root, instance, declarations, [
          controlHandler,
          observerHandler,
          controllerHandler,
        ]);
        const scope: PluginHostScope = {
          runtimeId: "runtime",
          historyId: "history",
          sessionId,
          profileId: "profile",
          configRevision: "config",
          generation: instance.generation,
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
              new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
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
          generations,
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
        return { host, scope, ledger, registry, reviewed: declarations };
      },
    });
  } finally {
    const cleanup = await Promise.all(hosts.map((host) => host.shutdown("failed")));
    expect(cleanup.every((result) => result.cleanup.status === "complete")).toBe(true);
    makePluginFixtureWritable(root);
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
});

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
});

function observations(result: PluginInvocationResult) {
  const output = result.output;
  if (
    !output ||
    typeof output !== "object" ||
    Array.isArray(output) ||
    !("observations" in output) ||
    !Array.isArray(output["observations"])
  )
    throw new Error("missing peer observations");
  return output["observations"].map((value) => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      typeof value["occurrenceId"] !== "string" ||
      typeof value["subscriptionId"] !== "string"
    )
      throw new Error("invalid peer observation");
    return { occurrenceId: value["occurrenceId"], subscriptionId: value["subscriptionId"] };
  });
}

it.each(["unsubscribe", "overflow"] as const)(
  "subscription %s fences acknowledged occurrences before closure",
  async (closure) => {
    await fixture(async ({ start, events, event, effect }) => {
      const { host, scope, ledger } = await start("owner");
      events.publish(event(scope, "acknowledged"));
      const owner = await effect();
      const earlier = observations(
        await host.invoke("inspect-early", scope, control, "inspect"),
      )[0];
      if (!earlier) throw new Error("missing acknowledged observation");
      const admit = () =>
        ledger.admit({
          instanceId: owner.instance.instanceId,
          occurrenceId: earlier.occurrenceId,
          remainingMs: 1000,
          effect: { kind: "state.read", key: "late" },
        });
      expect(admit().actionId).toBeTruthy();
      let closureOutput: PluginInvocationResult["output"] = null;
      if (closure === "unsubscribe") {
        const result = await host.invoke("unsubscribe", scope, control, {
          request: {
            method: "host.events.unsubscribe",
            params: { subscriptionId: earlier.subscriptionId },
          },
        });
        closureOutput = result.output;
      } else {
        events.publish(event(scope, "held", "hold"));
        await effect();
        events.publish(event(scope, "queued-one"));
        events.publish(event(scope, "queued-two"));
        events.publish(event(scope, "overflow"));
      }
      expect(closureOutput).toEqual(
        closure === "unsubscribe"
          ? {
              result: {
                instanceId: owner.instance.instanceId,
                subscriptionId: earlier.subscriptionId,
                status: "unsubscribed",
              },
            }
          : null,
      );
      expect(admit).toThrow("stale-instance");
      const healthy = event(scope, "healthy");
      events.publish({
        ...healthy,
        event: { ...healthy.event, phase: "run.admitted", outcome: "pending" },
      });
      await effect();
      expect((await host.invoke("healthy", scope, control, "inspect")).status).toBe("completed");
    });
  },
);

it.each(["absent", "delayed"] as const)(
  "committed settlement fences controllers with %s terminal observers",
  async (delivery) => {
    await fixture(async ({ start, events, event, effect }) => {
      const { host, scope } = await start("owner");
      if (delivery === "delayed") {
        const held = event(scope, "held", "hold");
        events.publish({
          ...held,
          event: { ...held.event, phase: "run.admitted", outcome: "pending" },
        });
        await effect();
      } else events.closeConnection("instance-owner", "disposed");
      events.commit(event(scope, "terminal"));
      await expect(host.invoke("late-controller", scope, controller, {})).rejects.toThrow(
        "stale-scope",
      );
      const fresh = { ...scope, runId: "fresh" };
      expect((await host.invoke("permitted-controller", fresh, controller, {})).status).toBe(
        "completed",
      );
    });
  },
);

it("approval resolution fences waiting and blocked occurrences before event delivery", async () => {
  await fixture(async ({ start, events, event, effect }) => {
    const { host, scope, ledger } = await start("owner");
    for (const phase of ["approval.waiting", "run.blocked"] as const) {
      const waiting = event(scope, phase, "approval");
      events.publish({ ...waiting, event: { ...waiting.event, phase, outcome: "pending" } });
      await effect();
    }
    const delivered = observations(await host.invoke("inspect-waiting", scope, control, "inspect"));
    const resolved = event(scope, "resolved", "approval");
    events.commit({ ...resolved, event: { ...resolved.event, phase: "approval.resolved" } });
    for (const prior of delivered)
      expect(() =>
        ledger.admit({
          instanceId: "instance-owner",
          occurrenceId: prior.occurrenceId,
          remainingMs: 1000,
          effect: { kind: "state.read", key: "late" },
        }),
      ).toThrow("stale-instance");
    events.publish(event(scope, "healthy"));
    await effect();
  });
});

it("subscription registration authenticates instance and complete package owner", async () => {
  await fixture(async ({ start, events, event, effect }) => {
    const { host, scope, registry } = await start("owner");
    events.publish(event(scope, "capture"));
    const captured = await effect();
    const foreignOwner = {
      instanceId: "foreign",
      generation: captured.instance.generation,
      package: captured.instance.package,
    };
    const descriptor: ContributionDescriptor = {
      kind: "observer",
      contributionId: "foreign",
      phase: "run.settled",
      handler: { id: "observer", inputContract: "observer-v1", outputContract: "observed-v1" },
    };
    const described = registry.describe(foreignOwner, [descriptor], {
      instanceId: "foreign",
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor }],
    });
    if (described.status !== "described") throw new Error(described.reason);
    const record = registry.discover().find((item) => item.descriptor.contributionId === "foreign");
    if (!record) throw new Error("missing foreign registration");
    const refused = await host.invoke("foreign-subscription", scope, control, {
      request: {
        method: "host.events.subscribe",
        params: {
          registrationId: record.registrationId,
          expectedRevision: record.revision,
          remainingMs: 1000,
        },
      },
    });
    expect(refused.output).toEqual({ error: "undeclared-contribution" });
    events.publish(event(scope, "permitted"));
    await effect();
  });
});

it.each(["hook phase", "handler contract"] as const)(
  "registration and subscription refuse forged %s outside the committed manifest",
  async (forgery) => {
    await fixture(async ({ start, events, event, effect }) => {
      const { host, scope, registry, reviewed } = await start("owner");
      events.publish(event(scope, "permitted"));
      const { instance } = await effect();
      const descriptor = {
        kind: "observer",
        contributionId: "forged",
        phase: forgery === "hook phase" ? "message.committed" : "run.settled",
        handler: {
          id: "observer",
          inputContract: forgery === "handler contract" ? "forged-v1" : "observer-v1",
          outputContract: "observed-v1",
        },
      } satisfies ContributionDescriptor;
      reviewed.push(descriptor);
      const registration = await host.invoke("forged-registration", scope, control, {
        request: {
          method: "host.contributions.describe",
          params: {
            expectedRegistryRevision: registry.revision,
            mutations: [{ kind: "add", descriptor }],
          },
        },
      });
      expect(registration.output).toEqual({
        error: "undeclared-contribution",
      });
      reviewed.pop();
      // A registry record is metadata, not authority to extend the committed activation.
      const described = registry.describe(
        {
          instanceId: instance.instanceId,
          generation: instance.generation,
          package: instance.package,
        },
        [descriptor],
        {
          instanceId: instance.instanceId,
          expectedRegistryRevision: registry.revision,
          mutations: [{ kind: "add", descriptor }],
        },
      );
      if (described.status !== "described") throw new Error(described.reason);
      const record = registry
        .discover()
        .find((item) => item.descriptor.contributionId === "forged");
      if (!record) throw new Error("missing forged record");
      const subscription = await host.invoke("forged-subscription", scope, control, {
        request: {
          method: "host.events.subscribe",
          params: {
            registrationId: record.registrationId,
            expectedRevision: record.revision,
            remainingMs: 1000,
          },
        },
      });
      expect(subscription.output).toEqual({
        error: "undeclared-contribution",
      });
      events.publish(event(scope, "still-permitted"));
      await effect();
    });
  },
);

it("saturated child cancels an overflowing observation without closing a healthy subscription", async () => {
  await fixture(async ({ start, events, event, effect }) => {
    const { host, scope } = await start("owner");
    events.publish(event(scope, "held", "hold"));
    await effect();
    await host.invoke("before-saturation", scope, control, "inspect");
    // The frame below fills the pipe allowance, and a Windows pipe confirms a write later than
    // the child answers it.
    await vi.waitFor(() => expect(host["pendingNormalBytes"]).toBe(0));
    const pending = host.invoke("large-normal", scope, control, {
      saturate: [...Array.from({ length: 63 }, () => "x".repeat(1024)), "x".repeat(200)],
    });
    expect(() => host.invoke("refused-normal", scope, control, {})).toThrow("backpressure");
    events.publish(event(scope, "queued-one"));
    events.publish(event(scope, "queued-two"));
    events.publish(event(scope, "overflow"));
    expect((await pending).status).toBe("completed");
    const result = await host.invoke("after-cancel", scope, control, "inspect");
    expect(result).toMatchObject({
      status: "completed",
      output: { closed: [{ reason: "overflow" }] },
    });
    const healthy = event(scope, "healthy");
    events.publish({
      ...healthy,
      event: { ...healthy.event, phase: "run.admitted", outcome: "pending" },
    });
    await effect();
    expect(await host.invoke("inspect-healthy", scope, control, "inspect")).toMatchObject({
      status: "completed",
      output: {
        observations: [{ event: { eventId: "held" } }, { event: { eventId: "healthy" } }],
        closed: [{ reason: "overflow" }],
      },
    });
  });
});
