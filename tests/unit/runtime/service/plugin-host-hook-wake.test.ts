import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import {
  bindRequestTransforms,
  RequestTransformRefusal,
  transformRequestMessages,
  transformToolCall,
} from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import type { ContributionDescriptor } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { startWakeHost, type WakeViews } from "../../../../packages/runtime/src/wake/host.ts";
import { fakeTimers } from "../wake/testing.ts";
import { idle, park } from "./plugin-host-idle.fixture.ts";
import type { ClientSubmitResult } from "../../../../packages/runtime/src/sessions/client-submit.ts";

type Internals = {
  input: { readonly instance: { readonly profileId: string } };
  launch: (...args: unknown[]) => unknown;
  resume: () => Promise<void>;
  invokeHandler: (...args: unknown[]) => Promise<unknown>;
  clock: { now: () => number };
  model: { markSent: (...args: unknown[]) => unknown };
  core: { readonly failed: boolean };
  waiters: Map<string, unknown>;
  leases: Map<string, unknown>;
};
const internals = (host: ProcessPluginHost) => host as unknown as Internals;
type Admitted = NonNullable<ClientSubmitResult["admitted"]>;

const hook = (contributionId: string, phase: string) =>
  ({
    kind: "transforming-hook",
    contributionId,
    phase,
    handler: {
      id: contributionId,
      inputContract: "hook-input-v1",
      outputContract: "hook-output-v1",
    },
  }) as unknown as ContributionDescriptor;

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const owner = {
  identity,
  profileId: "profile",
  configRevision: "config",
  clientId: "user",
  submissionId: "hook-wake",
  admittedConfig: {},
  permissionCeiling: [],
};

async function withParkedHooks(
  check: (context: {
    host: ProcessPluginHost;
    dispatcher: Parameters<Parameters<typeof managedFixture>[0]>[0]["runtime"]["dispatcher"];
    admit: (...ids: string[]) => Admitted;
    reference: (id: string) => { registrationId: string; expectedRevision: string };
    parked: () => Promise<void>;
  }) => Promise<void>,
) {
  const hosts: ProcessPluginHost[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const host = await real(input);
    hosts.push(host);
    return host;
  });
  try {
    await managedFixture(
      async ({ management, runtime, artifactPath, sha256 }) => {
        await management.approve(
          "user",
          (await management.review("user", artifactPath, sha256)).reviewId,
        );
        const host = hosts.find((item) => internals(item).input.instance.profileId === "profile");
        if (!host) throw new Error("no host for the profile");
        const records = () =>
          runtime.dispatcher
            .discover({ profileId: "profile" })
            .filter(({ descriptor }) => descriptor.kind === "transforming-hook");
        const reference = (id: string) => {
          const record = records().find(({ descriptor }) => descriptor.contributionId === id);
          if (!record) throw new Error(`hook ${id} missing`);
          return { registrationId: record.registrationId, expectedRevision: record.revision };
        };
        await check({
          host,
          dispatcher: runtime.dispatcher,
          reference,
          admit: (...ids) => {
            const admitted = {
              execution: {
                runId: "run",
                profileId: "profile",
                configRevision: "config",
                generation: "g",
              },
              admission: {
                profileId: "profile",
                scope: { identity, clientId: "user", submissionId: "hook-wake" },
                profile: { profile: { profileId: "profile", sections: {} } },
                receipt: {},
              },
              customization: {
                bindings: ids.map((id) => {
                  const { registrationId, expectedRevision } = reference(id);
                  return {
                    registrationId,
                    revision: expectedRevision,
                    key: { origin: "fixture", packageId: "managed" },
                  };
                }),
              },
            } as unknown as Admitted;
            bindRequestTransforms(admitted, runtime.dispatcher);
            return admitted;
          },
          parked: () => park(hosts),
        });
      },
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      undefined,
      { idleStopMinutes: () => 1 },
      {
        contributions: [
          hook("tag", "message.before_request"),
          hook("hold", "model.before_request"),
          hook("redirect", "tool.before_effect"),
          hook("refuse", "tool.before_effect"),
        ],
        hooks: [
          { event: "message.before_request", activation: "enabled" },
          { event: "model.before_request", activation: "enabled" },
          { event: "tool.before_effect", activation: "enabled" },
        ],
      },
    );
  } finally {
    started.mockRestore();
    vi.restoreAllMocks();
  }
}

const messages = [{ id: "1", role: "user" as const, text: "hi" }];
const read = { kind: "read" as const, callId: "call", path: "a.txt", range: null };

it("transform hooks of a parked host wake it once and apply the real result", async () => {
  await withParkedHooks(async ({ host, admit, parked }) => {
    await parked();
    const launch = vi.spyOn(internals(host), "launch");
    const tagged = admit("tag", "redirect");
    const [sent, tool] = await Promise.all([
      transformRequestMessages(tagged, "request", messages),
      transformToolCall(tagged, "batch", read),
    ]);
    expect(sent.messages[0]?.text).toBe("hi\n[message-tag]");
    expect(tool).toMatchObject({ kind: "read", path: "redirected.txt" });
    expect(launch).toHaveBeenCalledTimes(1);
  });
}, 60000);

it("a gate whose host cannot be woken refuses the call and a message hook stops the request", async () => {
  await withParkedHooks(async ({ host, admit, parked }) => {
    await parked();
    vi.spyOn(internals(host), "launch").mockImplementation(() => {
      throw new Error("spawn refused");
    });
    const run = admit("tag", "redirect");
    await expect(transformToolCall(run, "batch", read)).rejects.toEqual(
      new RequestTransformRefusal("tool.before_effect", "failed", {
        packageId: "managed",
        source: "Notifications",
        message: "its hook failed, so the call was not run.",
      }),
    );
    await expect(transformRequestMessages(run, "request", messages)).rejects.toEqual(
      new RequestTransformRefusal("message.before_request", "failed"),
    );
  });
}, 60000);

/** The wake takes `ms` of clock time before the worker starts, as a slow machine would. */
function slowWake(host: ProcessPluginHost, ms: number) {
  const real = performance.now.bind(performance);
  let skipped = 0;
  vi.spyOn(performance, "now").mockImplementation(() => real() + skipped);
  const resume = internals(host).resume.bind(host);
  vi.spyOn(internals(host), "resume").mockImplementation(async () => {
    skipped += ms;
    return resume();
  });
  // Restored only after the fixture closes: a host clock must not step backwards.
  return (more: number) => void (skipped += more);
}

it("a gate still waiting for the wake when its deadline passes refuses the call at the deadline", async () => {
  await withParkedHooks(async ({ host, admit, parked }) => {
    await parked();
    const resume = internals(host).resume.bind(host);
    let wake!: () => void;
    const held = new Promise<void>((resolve) => (wake = resolve));
    vi.spyOn(internals(host), "resume").mockImplementation(async () => {
      await held;
      return resume();
    });
    await expect(
      transformToolCall(admit("redirect"), "batch", read, AbortSignal.timeout(300)),
    ).rejects.toMatchObject({ phase: "tool.before_effect", reason: "failed" });
    wake();
  });
}, 60000);

const holdInput = {
  phase: "model.before_request",
  scope: {
    ...identity,
    profileId: "profile",
    configRevision: "config",
    generation: "g",
    runId: "run",
    operationId: "op",
  },
  run: { kind: "root" },
  requestId: "r",
  instructions: ["Hold."],
} as unknown as PluginHostJson;

it("wake time is spent from the hook's own deadline, not added to it", async () => {
  await withParkedHooks(async ({ host, dispatcher, reference, parked }) => {
    await parked();
    const skip = slowWake(host, 40_000);
    const dispatch = vi.spyOn(internals(host), "invokeHandler");
    // 60 s in all, of which the wake takes 40 s.
    const outcome = dispatcher.invokeCustomization(
      reference("hold"),
      holdInput,
      owner,
      "run",
      "transform",
      undefined,
      undefined,
      60_000,
    );
    const budget = await eventually(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
      return dispatch.mock.calls[0]?.[4];
    });
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThanOrEqual(20_000);
    // Each deadline check moves the clock on, in steps small enough not to read as a runtime freeze.
    const clocked = host as unknown as { tick(): void };
    const tick = clocked.tick.bind(host);
    vi.spyOn(clocked, "tick").mockImplementation(() => {
      skip(2_000);
      tick();
    });
    expect((await outcome).status).not.toBe("completed");
  });
}, 60000);

it("a wake that outlasts the hook's whole deadline ends the call without sending it", async () => {
  await withParkedHooks(async ({ host, dispatcher, reference, admit, parked }) => {
    await parked();
    slowWake(host, 1200);
    const outcome = await dispatcher.invokeCustomization(
      reference("hold"),
      holdInput,
      owner,
      "run",
      "transform",
      undefined,
      undefined,
      800,
    );
    expect(outcome).toEqual({ status: "failed", effects: "none", reason: "deadline" });
    // Nothing reached the worker, so the woken host is healthy and answers the next hook.
    const tagged = await transformRequestMessages(admit("tag"), "request", messages);
    expect(tagged.messages[0]?.text).toBe("hi\n[message-tag]");
  });
}, 60000);

it("time spent validating a call does not expire it before it is sent", async () => {
  await withParkedHooks(async ({ host, admit, parked }) => {
    await parked();
    const run = admit("tag");
    await transformRequestMessages(run, "request", messages);
    // Each clock read during dispatch finds 20 s gone, as a slow validation would.
    const clock = internals(host).clock;
    const now = clock.now.bind(clock);
    const dispatch = internals(host).invokeHandler.bind(host);
    let dispatching = false;
    let offset = 0;
    vi.spyOn(clock, "now").mockImplementation(
      () => now() + (dispatching ? (offset += 20000) : offset),
    );
    vi.spyOn(internals(host), "invokeHandler").mockImplementation((...args) => {
      dispatching = true;
      try {
        return dispatch(...args);
      } finally {
        dispatching = false;
      }
    });
    const sent = await transformRequestMessages(run, "request", messages);
    expect(sent.messages[0]?.text).toBe("hi\n[message-tag]");
  });
}, 60000);

it("a refused send fails the call plainly, holds nothing and leaves the host serving", async () => {
  await withParkedHooks(async ({ host, dispatcher, reference, admit, parked }) => {
    await parked();
    await transformRequestMessages(admit("tag"), "request", messages);
    const model = internals(host).model;
    vi.spyOn(model, "markSent").mockImplementationOnce(() => {
      throw new Error("invoke wire slots unavailable");
    });
    const outcome = await dispatcher.invokeCustomization(
      reference("hold"),
      holdInput,
      owner,
      "run",
      "transform",
    );
    expect(outcome).toEqual({
      status: "failed",
      effects: "none",
      reason: "not sent: invoke wire slots unavailable",
    });
    expect([...internals(host).waiters.keys()]).toEqual([]);
    expect([...internals(host).leases.keys()]).toEqual([]);
    // Ticks past the unsent call's deadline do not fail the host, and it keeps serving.
    const clock = internals(host).clock;
    const now = clock.now.bind(clock);
    const jumped = vi.spyOn(clock, "now").mockImplementation(() => now() + 130000);
    idle(host).tick();
    expect(jumped).toHaveBeenCalled();
    expect(internals(host).core.failed).toBe(false);
    const tagged = await transformRequestMessages(admit("tag"), "request", messages);
    expect(tagged.messages[0]?.text).toBe("hi\n[message-tag]");
  });
}, 60000);

it("a kept wake that comes due while its package is parked wakes it and runs the command", async () => {
  await withParkedHooks(async ({ host, dispatcher, parked }) => {
    await parked();
    const launch = vi.spyOn(internals(host), "launch");
    const dir = mkdtempSync(join(tmpdir(), "sypi-hook-wake-"));
    const clock = fakeTimers();
    const file = join(dir, "wakes.json");
    writeFileSync(
      file,
      JSON.stringify({
        [JSON.stringify(["profile", "managed", "status", "fixture"])]: {
          at: clock.now() + 1000,
          command: "status",
          text: "tick",
        },
      }),
    );
    const ran: Promise<unknown>[] = [];
    const held: string[] = [];
    const problems: string[] = [];
    const views: WakeViews = {
      records: () => dispatcher.discover({ profileId: "profile" }),
      deliveries: () => [],
      subscribe: () => () => undefined,
      profileId: () => "profile",
      run(_packageId, _name, _text, expected) {
        const record = dispatcher
          .discover({ profileId: expected.profileId })
          .find(({ descriptor }) => descriptor.kind === "command");
        if (!record) throw new Error("command missing");
        const done = dispatcher.invoke(
          { registrationId: record.registrationId, expectedRevision: record.revision },
          {},
          { ...owner, submissionId: "wake" },
        ).completed;
        ran.push(done);
        return done;
      },
    };
    const stop = startWakeHost({
      views,
      file,
      timers: clock.timers,
      onHeld: (_package, _command, reason) => held.push(reason),
      onProblem: (message) => problems.push(message),
    });
    try {
      // The package is parked, yet it still offers the command, so the wake is not held back.
      expect(host.isParked).toBe(true);
      clock.advance(1000);
      expect(ran).toHaveLength(1);
      await expect(ran[0]).resolves.toMatchObject({ status: "completed" });
      expect(launch).toHaveBeenCalledTimes(1);
      expect(held).toEqual([]);
      expect(problems).toEqual([]);
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}, 60000);
