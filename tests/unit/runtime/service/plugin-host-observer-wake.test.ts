import { expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

// idleStopMinutes is in minutes; a quiet host is checked once a second.
const SHORT = 0.0005;
type Internals = {
  launch: (...args: unknown[]) => unknown;
  park: () => void;
  input: {
    readonly instance: { readonly instanceId: string };
    readonly ledger: { snapshot(): { instances: number; allocations: number; bytes: number } };
  };
};
const internals = (host: ProcessPluginHost) => host as unknown as Internals;

async function withParkedObserver(
  check: (context: {
    hosts: ProcessPluginHost[];
    publish: (eventId: string) => void;
    observed: () => Promise<string[]>;
    subscriptions: () => number;
    ledger: () => { instances: number; allocations: number; bytes: number };
    stayAwake: () => void;
    parkAgain: () => void;
  }) => Promise<void>,
  options: { parkAtRegistration?: boolean } = {},
) {
  let minutes = SHORT;
  const hosts: ProcessPluginHost[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const host = await real(input);
    hosts.push(host);
    // Parks the moment registration is answered, before the worker's subscription can arrive.
    if (options.parkAtRegistration) void host.registered.then(() => internals(host).park());
    return host;
  });
  try {
    await managedFixture(
      async ({ management, runtime, artifactPath, sha256, profiles }) => {
        for (const profile of profiles) profile.permissions = ["state.read"];
        await management.approve(
          "user",
          (await management.review("user", artifactPath, sha256)).reviewId,
          "profile",
        );
        const host = hosts[0];
        if (!host) throw new Error("no host");
        await vi.waitFor(() => expect(hosts.every(({ isParked }) => isParked)).toBe(true), {
          timeout: 8000,
        });
        let reads = 0;
        const generation = management.list().generation;
        const subscriptions = () =>
          (runtime.events as unknown as { subscriptions: Map<string, unknown> }).subscriptions.size;
        await check({
          hosts,
          subscriptions,
          publish: (eventId) =>
            runtime.events.publish({
              origin: { profileId: "profile", configRevision: "config", submissionId: "operation" },
              admittedConfig: {},
              event: {
                phase: "run.settled",
                eventId,
                revision: "1",
                outcome: "completed",
                relatedId: eventId,
                subject: { kind: "none" },
                context: {
                  kind: "operation",
                  scope: {
                    runtimeId: "runtime",
                    historyId: "history",
                    sessionId: "session",
                    profileId: "profile",
                    configRevision: "config",
                    generation,
                    operationId: "operation",
                    runId: "run",
                  },
                },
              },
            }),
          observed: async () => {
            const record = runtime.dispatcher
              .discover({ profileId: "profile" })
              .find(({ descriptor }) => descriptor.kind === "command");
            if (!record) throw new Error("command missing");
            const result = await runtime.dispatcher.invoke(
              { registrationId: record.registrationId, expectedRevision: record.revision },
              {},
              {
                identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
                profileId: "profile",
                configRevision: "config",
                submissionId: `read-${reads++}`,
                clientId: "user",
                admittedConfig: {},
                permissionCeiling: [],
              },
            ).completed;
            const output = (
              result as { output?: { observations?: { event: { eventId: string } }[] } }
            ).output;
            return (output?.observations ?? []).map(({ event }) => event.eventId);
          },
          ledger: () => internals(host).input.ledger.snapshot(),
          // A woken worker must outlive the test's tiny idle window while its events arrive.
          stayAwake: () => {
            minutes = 60;
          },
          parkAgain: () => {
            for (const each of hosts)
              runtime.events.parkConnection(internals(each).input.instance.instanceId);
          },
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
      { idleStopMinutes: () => minutes },
    );
  } finally {
    started.mockRestore();
  }
}

it("events committed while parked wake the host once and arrive once, in order", async () => {
  await withParkedObserver(
    async ({ hosts, publish, observed, subscriptions, ledger, stayAwake }) => {
      // The kept observer is the only thing left of the worker, and it holds no reservation.
      const kept = subscriptions();
      expect(kept).toBeGreaterThan(0);
      expect(ledger()).toEqual({
        instances: 0,
        allocations: 0,
        bytes: 0,
      });
      const launches = hosts.map((host) => vi.spyOn(internals(host), "launch"));
      stayAwake();
      const ids = ["first", "second", "third"];
      for (const id of ids) publish(id);
      // The events alone wake the worker; reading the result below must not be what starts it.
      await vi.waitFor(() => expect(hosts.some(({ isParked }) => !isParked)).toBe(true), {
        timeout: 8000,
      });
      await vi.waitFor(async () => expect(await observed()).toEqual(ids), { timeout: 8000 });
      expect(launches.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(1);
      // The woken worker took over the kept subscription instead of adding its own.
      expect(subscriptions()).toBe(kept);
    },
  );
}, 60000);

it("a subscription that reaches a parking host is kept, and its events still wake the host", async () => {
  await withParkedObserver(
    async ({ hosts, publish, observed, subscriptions, stayAwake }) => {
      expect(subscriptions()).toBe(hosts.length);
      stayAwake();
      publish("raced");
      await vi.waitFor(() => expect(hosts.some(({ isParked }) => !isParked)).toBe(true), {
        timeout: 8000,
      });
      await vi.waitFor(async () => expect(await observed()).toEqual(["raced"]), { timeout: 8000 });
      expect(subscriptions()).toBe(hosts.length);
    },
    { parkAtRegistration: true },
  );
}, 60000);

it("a kept observer the woken worker never renewed is closed at the next park", async () => {
  await withParkedObserver(async ({ publish, subscriptions, parkAgain }) => {
    expect(subscriptions()).toBeGreaterThan(0);
    parkAgain();
    expect(subscriptions()).toBe(0);
    // Nothing is left to wake for.
    publish("late");
  });
}, 60000);

it("a failed wake drops the queued events visibly and later events do no harm", async () => {
  await withParkedObserver(async ({ hosts, publish, subscriptions }) => {
    const written: string[] = [];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    for (const host of hosts)
      vi.spyOn(internals(host), "launch").mockImplementation(() => {
        throw new Error("spawn refused");
      });
    const kept = subscriptions();
    try {
      publish("doomed");
      // Only the plugin instance the event is scoped to loses its kept observer.
      await vi.waitFor(() => expect(subscriptions()).toBe(kept - 1), { timeout: 8000 });
      expect(written.join("")).toMatch(/plugin managed .*could not be woken.*spawn refused/);
      expect(() => publish("after")).not.toThrow();
    } finally {
      stderr.mockRestore();
    }
  });
}, 60000);
