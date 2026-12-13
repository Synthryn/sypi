import { expect, it, vi } from "vitest";
import { commandBarrier, managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import type { PluginHostStateModel } from "../../../../packages/runtime/src/plugins/host-state.ts";
import type { HostCore } from "../../../../packages/runtime/src/plugins/process-host-state.ts";

// idleStopMinutes is in minutes; a quiet host is checked once a second.
const SHORT = 0.0005;
type Internals = {
  launch: (...args: unknown[]) => unknown;
  park: () => void;
  retainOccurrence: (...args: unknown[]) => void;
  parking: unknown;
  resume: () => Promise<void>;
  input: {
    readonly argv: readonly string[];
    readonly ledger: { snapshot(): { instances: number; allocations: number; bytes: number } };
  };
  live: Launched;
};
type Launched = { core: HostCore; model: PluginHostStateModel };
const internals = (host: ProcessPluginHost) => host as unknown as Internals;

type Context = {
  hosts: ProcessPluginHost[];
  runtime: Parameters<Parameters<typeof managedFixture>[0]>[0]["runtime"];
  allParked: () => Promise<void>;
  /** Counts worker launches (wakes) across every host. */
  launches: () => { count: () => number };
};

async function withIdleHosts(
  options: { minutes?: () => number; holds?: () => boolean },
  check: (context: Context) => Promise<void>,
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
        await check({
          hosts,
          runtime,
          allParked: () =>
            vi.waitFor(() => expect(hosts.every((host) => host.isParked)).toBe(true), {
              timeout: 8000,
            }),
          launches: () => {
            const spies = hosts.map((host) => vi.spyOn(internals(host), "launch"));
            return { count: () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0) };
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
      {
        idleStopMinutes: options.minutes ?? (() => SHORT),
        ...(options.holds ? { holdsHost: options.holds } : {}),
      },
    );
  } finally {
    started.mockRestore();
  }
}

const useCommand = async (runtime: Context["runtime"], submissionId: string) => {
  const record = discovered(runtime)[0];
  if (!record) throw new Error("command missing");
  const result = await runtime.dispatcher.invoke(
    { registrationId: record.registrationId, expectedRevision: record.revision },
    {},
    {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      profileId: "profile",
      configRevision: "config",
      submissionId,
      clientId: "user",
      admittedConfig: {},
      permissionCeiling: [],
    },
  ).completed;
  expect(result.status).toBe("completed");
};

function discovered(runtime: Context["runtime"]) {
  return runtime.dispatcher
    .discover("profile")
    .filter((record) => record.descriptor.kind === "command");
}

it("an idle host parks without a crash, and two concurrent uses wake it once", async () => {
  await withIdleHosts({}, async ({ hosts, runtime, allParked, launches }) => {
    await allParked();
    const before = hosts.length;
    // A park is not a crash: nothing is restarted and the commands stay listed.
    expect(discovered(runtime)).not.toHaveLength(0);
    const spy = launches();
    await Promise.all([useCommand(runtime, "one"), useCommand(runtime, "two")]);
    expect(spy.count()).toBe(1);
    expect(hosts).toHaveLength(before);
    expect(hosts.filter((host) => host.isParked)).toHaveLength(hosts.length - 1);
  });
}, 60000);

it("a host never parks while the service holds it, nor when the setting is 0", async () => {
  let held = true;
  await withIdleHosts({ holds: () => held }, async ({ hosts, allParked }) => {
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(hosts.some((host) => host.isParked)).toBe(false);
    held = false;
    await allParked();
  });
  await withIdleHosts({ minutes: () => 0 }, async ({ hosts }) => {
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(hosts.some((host) => host.isParked)).toBe(false);
  });
}, 60000);

it("a quiet host still parks after a real idle window, liveness pings included", async () => {
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, allParked }) => {
    const host = hosts[0];
    if (!host) throw new Error("no host");
    // A minute is the shortest setting; the hosts' awake time skips ahead instead of the test waiting.
    let skipped = 0;
    for (const each of hosts) {
      const clock = (each as unknown as { clock: { now: () => number } }).clock;
      const real = clock.now.bind(clock);
      vi.spyOn(clock, "now").mockImplementation(() => real() + skipped);
    }
    const pinged = vi.spyOn(internals(host).live.model, "ping");
    // Half a minute of quiet sends a ping; another half sends the next and ends the window.
    skipped += 31_000;
    await vi.waitFor(() => expect(pinged).toHaveBeenCalled(), { timeout: 3000 });
    expect(host.isParked).toBe(false);
    // Skipping time past an unanswered ping would expire its deadline and fail the host.
    await vi.waitFor(() => expect(internals(host).live.model.hasLiveDeadlines).toBe(false), {
      timeout: 3000,
    });
    skipped += 31_000;
    await allParked();
    // The answered ping leaves no reservation behind the park.
    expect(internals(host).input.ledger.snapshot()).toEqual({
      instances: 0,
      allocations: 0,
      bytes: 0,
    });
  });
}, 60000);

it("a park attempt while a woken plugin registers does nothing", async () => {
  await withIdleHosts({}, async ({ hosts, allParked }) => {
    await allParked();
    let attempted = 0;
    let stopped = false;
    for (const host of hosts) {
      const real = internals(host).launch.bind(host);
      vi.spyOn(internals(host), "launch").mockImplementation((...args) => {
        const live = real(...args) as Launched;
        const settle = live.model.settlePeerRequest.bind(live.model);
        // Negotiated but not yet described: the window an idle stop used to cut short.
        vi.spyOn(live.model, "settlePeerRequest").mockImplementation((control) => {
          settle(control);
          if (live.core.contributionMode && attempted === 0) {
            internals(host).park();
            attempted++;
            stopped ||= internals(host).parking !== undefined;
          }
        });
        return live;
      });
    }
    // A direct wake: no call is in flight to hold the host, only its own registration.
    await Promise.all(hosts.map((host) => internals(host).resume()));
    expect(attempted).toBeGreaterThan(0);
    // The idle timer may park the host again afterwards; only that attempt must not have stopped it.
    expect(stopped).toBe(false);
  });
}, 60000);

it("a park attempt while a call is being delivered does nothing", async () => {
  await withIdleHosts({}, async ({ hosts, runtime, allParked }) => {
    await allParked();
    let attempted = 0;
    let stopped = false;
    for (const host of hosts) {
      const real = internals(host).retainOccurrence.bind(host);
      vi.spyOn(internals(host), "retainOccurrence").mockImplementation((...args) => {
        real(...args);
        internals(host).park();
        attempted++;
        stopped ||= internals(host).parking !== undefined;
      });
    }
    await useCommand(runtime, "delivered");
    expect(attempted).toBeGreaterThan(0);
    expect(stopped).toBe(false);
  });
}, 60000);

it("a park right after a woken plugin describes leaves nothing behind", async () => {
  await withIdleHosts({}, async ({ hosts, allParked }) => {
    await allParked();
    const host = hosts[0];
    if (!host) throw new Error("no host");
    const real = internals(host).launch.bind(host);
    vi.spyOn(internals(host), "launch").mockImplementation((...args) => {
      const live = real(...args) as Launched;
      // Its event subscriptions are still to come; they must not outlive the stop.
      void live.core.registrationGate.promise.then(() => internals(host).park());
      return live;
    });
    await internals(host).resume();
    await allParked();
    expect(host.isParked).toBe(true);
  });
}, 60000);

it("a woken plugin that describes other contributions than were reviewed fails to wake", async () => {
  await withIdleHosts({}, async ({ hosts, runtime, allParked }) => {
    await allParked();
    // The package now declares one contribution fewer than was reviewed, as after an update.
    for (const host of hosts) {
      const input = internals(host).input;
      const argv = [...input.argv];
      argv[3] = JSON.stringify((JSON.parse(argv[3] ?? "[]") as unknown[]).slice(1));
      internals(host).input = { ...input, argv };
    }
    await expect(commandBarrier(runtime.dispatcher)).rejects.toThrow(
      /plugin managed could not be woken: its contributions changed since they were reviewed/,
    );
  });
}, 60000);

it("a failed wake is an error naming the plugin", async () => {
  await withIdleHosts({}, async ({ hosts, runtime, allParked }) => {
    await allParked();
    for (const host of hosts)
      vi.spyOn(internals(host), "launch").mockImplementation(() => {
        throw new Error("spawn refused");
      });
    await expect(commandBarrier(runtime.dispatcher)).rejects.toThrow(
      /plugin managed could not be woken: spawn refused/,
    );
  });
}, 60000);

/** A runtime freeze (sleep, SIGSTOP) as the host sees it: the monotonic clock jumps while nothing runs. */
async function withFrozenClock(
  check: (
    context: Context & {
      host: ProcessPluginHost;
      skip: (ms: number) => void;
      setMinutes: (minutes: number) => void;
    },
  ) => Promise<void>,
) {
  const clock = performance.now.bind(performance);
  let skipped = 0;
  let minutes = 1;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock() + skipped);
  try {
    await withIdleHosts({ minutes: () => minutes }, async (context) => {
      const host = context.hosts[0];
      if (!host) throw new Error("no host");
      await check({
        ...context,
        host,
        skip: (ms) => (skipped += ms),
        setMinutes: (value) => (minutes = value),
      });
    });
  } finally {
    now.mockRestore();
  }
}

/** Resolves once the host has checked its deadlines `count` more times. */
function ticks(host: ProcessPluginHost) {
  const spy = vi.spyOn(internals(host) as unknown as { tick: () => void }, "tick");
  return async (count: number) => {
    const target = spy.mock.calls.length + count;
    await vi.waitFor(() => expect(spy.mock.calls.length).toBeGreaterThanOrEqual(target), {
      timeout: 5000,
    });
  };
}

/** Dates the last traffic back so the next quiet tick sends a liveness ping; `then` runs right after it is written. */
async function pingNow(host: ProcessPluginHost, then?: () => void) {
  const live = internals(host).live;
  const send = internals(host) as unknown as { send: (request: { method: string }) => void };
  const real = send.send.bind(host);
  const sent = vi.spyOn(send, "send").mockImplementation((request) => {
    real(request);
    if (request.method === "plugin.ping") then?.();
  });
  live.core.lastTraffic -= 30_000;
  (live.model as unknown as { lastTraffic: number }).lastTraffic -= 30_000;
  await vi.waitFor(
    () => expect(sent.mock.calls.some(([request]) => request.method === "plugin.ping")).toBe(true),
    { timeout: 3000 },
  );
}

/** Loses the worker's ping answers, as from a worker that stopped responding. */
function dropPongs(live: Launched) {
  const receive = live.model.receive.bind(live.model);
  vi.spyOn(live.model, "receive").mockImplementation((frame, at) =>
    /"status":"alive"/.test(new TextDecoder().decode(frame)) ? "response" : receive(frame, at),
  );
}

it("a healthy host survives a runtime freeze that outlasts its ping deadline", async () => {
  await withFrozenClock(async ({ host, skip, setMinutes, launches, allParked }) => {
    const live = internals(host).live;
    const tick = ticks(host);
    const wakes = launches();
    // Frozen for 40 s the moment the ping is out: the worker's answer is read only after the freeze.
    await pingNow(host, () => skip(40_000));
    await vi.waitFor(() => expect(live.model.hasLiveDeadlines).toBe(false), { timeout: 3000 });
    expect(live.core.failed).toBeFalsy();
    await tick(2);
    expect(live.core.failed).toBeFalsy();
    // It then parks like any quiet host, and nothing was restarted as a crash.
    setMinutes(SHORT);
    await allParked();
    expect(live.core.failed).toBeFalsy();
    expect(wakes.count()).toBe(0);
  });
}, 60000);

it("a dead host is still failed once its ping deadline passes in awake time", async () => {
  await withFrozenClock(async ({ host, skip }) => {
    const live = internals(host).live;
    const tick = ticks(host);
    dropPongs(live);
    await pingNow(host, () => skip(40_000));
    await tick(2);
    expect(live.core.failed).toBeFalsy();
    // Steps short enough not to read as another freeze, past the ping's 5 s.
    skip(2_000);
    await tick(1);
    skip(2_000);
    await vi.waitFor(() => expect(live.core.failed).toBeTruthy(), { timeout: 5000 });
  });
}, 60000);

it("without a freeze, an unanswered ping still fails the host at its deadline", async () => {
  await withFrozenClock(async ({ host, skip }) => {
    const live = internals(host).live;
    const tick = ticks(host);
    dropPongs(live);
    await pingNow(host);
    // Steps short enough to be a late answer, never a frozen runtime: together with the ticks they pass the 5 s.
    skip(2_000);
    await tick(1);
    expect(live.core.failed).toBeFalsy();
    skip(2_000);
    // The next tick or so judges it; counting each step as one tick would take three more.
    await vi.waitFor(() => expect(live.core.failed).toBeTruthy(), { timeout: 2000 });
  });
}, 60000);

it("a parked host woken after a long gap serves its first call", async () => {
  await withFrozenClock(async ({ runtime, skip, setMinutes, allParked, launches, hosts }) => {
    setMinutes(SHORT);
    await allParked();
    const wakes = launches();
    skip(600_000);
    await useCommand(runtime, "after-gap");
    expect(wakes.count()).toBe(1);
    expect(hosts.every((host) => !internals(host).live.core.failed)).toBe(true);
  });
}, 60000);

it("a sleep does not count toward the idle stop, and awake time still ends the window", async () => {
  await withFrozenClock(async ({ host, skip, setMinutes }) => {
    const tick = ticks(host);
    // Twelve seconds of awake time; ten minutes of sleep must not end it.
    setMinutes(0.2);
    await tick(1);
    skip(600_000);
    await tick(2);
    expect(host.isParked).toBe(false);
    await vi.waitFor(() => expect(host.isParked).toBe(true), { timeout: 20000 });
  });
}, 60000);
