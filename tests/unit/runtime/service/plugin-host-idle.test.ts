import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { commandBarrier } from "../../../helpers/plugin-management-fixture.ts";
import {
  internals,
  withIdleHosts,
  type Context,
  type Launched,
} from "../../../helpers/idle-hosts.ts";
import { asleep, endIdleWindow, idle, park } from "./plugin-host-idle.fixture.ts";
import type { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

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
    .discover({ profileId: "profile" })
    .filter((record) => record.descriptor.kind === "command");
}

it("an idle host parks without a crash, and two concurrent uses wake it once", async () => {
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime, launches }) => {
    await park(hosts);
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

/** Ends the idle window of every host once it has nothing else to do. */
async function idleChecks(hosts: ProcessPluginHost[]) {
  for (const host of hosts) {
    await eventually(() => expect(idle(host).busy()).toBe(false));
    endIdleWindow(host);
  }
}

it("a host never parks while the service holds it, nor when the setting is 0", async () => {
  let held = true;
  await withIdleHosts({ minutes: () => 1, holds: () => held }, async ({ hosts }) => {
    await idleChecks(hosts);
    expect(hosts.some(asleep)).toBe(false);
    held = false;
    await park(hosts);
  });
  await withIdleHosts({ minutes: () => 0 }, async ({ hosts }) => {
    await idleChecks(hosts);
    expect(hosts.some(asleep)).toBe(false);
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
    for (const each of hosts) idle(each).tick();
    expect(pinged).toHaveBeenCalled();
    expect(asleep(host)).toBe(false);
    // Skipping time past an unanswered ping would expire its deadline and fail the host.
    await eventually(() =>
      expect(hosts.some((each) => internals(each).live.model.hasLiveDeadlines)).toBe(false),
    );
    skipped += 31_000;
    for (const each of hosts) idle(each).tick();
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
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts }) => {
    await park(hosts);
    let attempted = 0;
    let stopped = false;
    for (const host of hosts) {
      const real = internals(host).launch.bind(host);
      vi.spyOn(internals(host), "launch").mockImplementation((...args) => {
        const live = real(...args) as Launched;
        const settle = live.model.settlePeerRequest.bind(live.model);
        // Negotiated but not yet described: an idle stop must not fire here.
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
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime }) => {
    await park(hosts);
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
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts }) => {
    await park(hosts);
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
    await park([host]);
    expect(host.isParked).toBe(true);
  });
}, 60000);

it("a woken plugin that describes other contributions than were reviewed fails to wake", async () => {
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime }) => {
    await park(hosts);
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
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime }) => {
    await park(hosts);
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

/** Dates the last traffic back so an idle check sends a liveness ping; `then` runs right after it is written. */
function pingNow(host: ProcessPluginHost, then?: () => void) {
  const live = internals(host).live;
  const send = internals(host) as unknown as { send: (request: { method: string }) => void };
  const real = send.send.bind(host);
  const sent = vi.spyOn(send, "send").mockImplementation((request) => {
    real(request);
    if (request.method === "plugin.ping") then?.();
  });
  live.core.lastTraffic -= 30_000;
  (live.model as unknown as { lastTraffic: number }).lastTraffic -= 30_000;
  idle(host).tick();
  expect(sent.mock.calls.some(([request]) => request.method === "plugin.ping")).toBe(true);
}

/** Loses the worker's ping answers, as from a worker that stopped responding. */
function dropPongs(live: Launched) {
  const receive = live.model.receive.bind(live.model);
  vi.spyOn(live.model, "receive").mockImplementation((frame, at) =>
    /"status":"alive"/.test(new TextDecoder().decode(frame)) ? "response" : receive(frame, at),
  );
}

it("a healthy host survives a runtime freeze that outlasts its ping deadline", async () => {
  await withFrozenClock(async ({ host, skip, launches, hosts }) => {
    const live = internals(host).live;
    const wakes = launches();
    // Frozen for 40 s the moment the ping is out: the worker's answer is read only after the freeze.
    pingNow(host, () => skip(40_000));
    await eventually(() => expect(live.model.hasLiveDeadlines).toBe(false));
    expect(live.core.failed).toBeFalsy();
    idle(host).tick();
    expect(live.core.failed).toBeFalsy();
    // It then parks like any quiet host, and nothing was restarted as a crash.
    await park(hosts);
    expect(live.core.failed).toBeFalsy();
    expect(wakes.count()).toBe(0);
  });
}, 60000);

it("a dead host is still failed once its ping deadline passes in awake time", async () => {
  await withFrozenClock(async ({ host, skip }) => {
    const live = internals(host).live;
    dropPongs(live);
    pingNow(host, () => skip(40_000));
    idle(host).tick();
    expect(live.core.failed).toBeFalsy();
    // Steps short enough not to read as another freeze, past the ping's 5 s.
    for (let step = 0; step < 3; step++) {
      skip(2_000);
      idle(host).tick();
    }
    expect(live.core.failed).toBeTruthy();
  });
}, 60000);

it("without a freeze, an unanswered ping still fails the host at its deadline", async () => {
  await withFrozenClock(async ({ host, skip }) => {
    const live = internals(host).live;
    dropPongs(live);
    pingNow(host);
    // Steps short enough to be a late answer, never a frozen runtime: the third passes the 5 s.
    for (let step = 0; step < 2; step++) {
      skip(2_000);
      idle(host).tick();
    }
    expect(live.core.failed).toBeFalsy();
    skip(2_000);
    idle(host).tick();
    expect(live.core.failed).toBeTruthy();
  });
}, 60000);

it("a parked host woken after a long gap serves its first call", async () => {
  await withFrozenClock(async ({ runtime, skip, launches, hosts }) => {
    await park(hosts);
    const wakes = launches();
    skip(600_000);
    await useCommand(runtime, "after-gap");
    expect(wakes.count()).toBe(1);
    expect(hosts.every((host) => !internals(host).live.core.failed)).toBe(true);
  });
}, 60000);

it("a sleep does not count toward the idle stop, and awake time still ends the window", async () => {
  await withFrozenClock(async ({ host, skip, setMinutes }) => {
    await eventually(() => expect(idle(host).busy()).toBe(false));
    // Twelve seconds of awake time; ten minutes of sleep must not end it.
    setMinutes(0.2);
    idle(host).lastBusy = idle(host).clock.now();
    skip(600_000);
    idle(host).tick();
    expect(asleep(host)).toBe(false);
    const awake = (steps: number) => {
      for (let step = 0; step < steps; step++) {
        skip(2_000);
        idle(host).tick();
      }
    };
    awake(4);
    expect(asleep(host)).toBe(false);
    awake(2);
    expect(asleep(host)).toBe(true);
  });
}, 60000);
