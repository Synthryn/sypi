import { expect, it, vi } from "vitest";
import { commandBarrier } from "../../../helpers/plugin-management-fixture.ts";
import {
  internals,
  withIdleHosts,
  type Context,
  type Launched,
} from "../../../helpers/idle-hosts.ts";
import { park } from "./plugin-host-idle.fixture.ts";
import { answerHostRequest } from "../../../../packages/runtime/src/plugins/process-host-requests.ts";
import { processPlacement } from "../../../../packages/runtime/src/plugins/placement.ts";
import type { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import type { PluginHostRequest } from "../../../../packages/protocol/src/plugin-host-contract.ts";

const WAKE_FAILED = /plugin managed could not be woken/u;

const ownerOf = (host: ProcessPluginHost) => {
  const { instanceId, generation, package: pkg } = internals(host).live.core.input.instance;
  return { instanceId, generation, package: pkg };
};

/** Runs `booting` for each woken worker after it is started and before it can describe itself. */
function onWake(
  hosts: ProcessPluginHost[],
  booting: (host: ProcessPluginHost, live: Launched, env: Record<string, string>) => void,
) {
  for (const host of hosts) {
    const real = internals(host).launch.bind(host);
    vi.spyOn(internals(host), "launch").mockImplementation((env, ...rest) => {
      const live = real(env, ...rest) as Launched;
      booting(host, live, env as Record<string, string>);
      return live;
    });
  }
}

const invoke = (runtime: Context["runtime"], submissionId: string) => {
  const record = runtime.dispatcher
    .discover({ profileId: "profile" })
    .find((each) => each.descriptor.kind === "command");
  if (!record) throw new Error("command missing");
  return runtime.dispatcher.invoke(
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
};

it("a woken plugin registers though another plugin left the registry since it was started", async () => {
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime }) => {
    await park(hosts);
    let moved = 0;
    onWake(hosts, (host, live) => {
      // Another plugin's host is retired while this worker boots, as a folder release does.
      const other = hosts.find((each) => each !== host);
      const registry = live.core.input.contributions?.registry;
      if (!other || !registry || moved > 0) return;
      const before = registry.revision;
      registry.detachOwner(ownerOf(other));
      if (registry.revision !== before) moved++;
    });
    expect(await invoke(runtime, "after-retirement")).toMatchObject({ status: "completed" });
    expect(moved).toBe(1);
  });
}, 60000);

it("a woken plugin whose own registration was retired while it booted fails to wake", async () => {
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime }) => {
    await park(hosts);
    let retired = 0;
    onWake(hosts, (host, live) => {
      // This package's own instance is replaced (an update or re-review) before it describes.
      live.core.input.contributions?.registry.detachOwner(ownerOf(host));
      retired++;
    });
    await expect(commandBarrier(runtime.dispatcher)).rejects.toThrow(WAKE_FAILED);
    expect(retired).toBeGreaterThan(0);
  });
}, 60000);

it("a woken plugin presenting a revision it was never given fails to wake", async () => {
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime }) => {
    await park(hosts);
    for (const host of hosts) {
      const input = internals(host).input as unknown as { placement?: typeof processPlacement };
      const placement = input.placement ?? processPlacement;
      // Only the worker sees a different revision; the host still knows the one it handed out.
      Object.assign(input, {
        placement: {
          start: (launch: Parameters<typeof placement.start>[0]) =>
            placement.start({
              ...launch,
              env: { ...launch.env, SYPI_PLUGIN_REGISTRY_REVISION: "unseen:registry:1" },
            }),
        },
      });
    }
    await expect(commandBarrier(runtime.dispatcher)).rejects.toThrow(
      /could not be woken: its contributions changed since they were reviewed/u,
    );
  });
}, 60000);

it("only the first description may present the start revision after the registry moved", async () => {
  let held = false;
  await withIdleHosts({ minutes: () => 1, holds: () => held }, async ({ hosts, runtime }) => {
    await park(hosts);
    // Woken, the worker stays up so a refusal can only come from the description itself.
    held = true;
    const woken: { host: ProcessPluginHost; live: Launched; revision: string }[] = [];
    onWake(hosts, (host, live, env) => {
      woken.push({ host, live, revision: env["SYPI_PLUGIN_REGISTRY_REVISION"] ?? "" });
    });
    expect(await invoke(runtime, "first")).toMatchObject({ status: "completed" });
    const [first] = woken;
    if (!first) throw new Error("nothing woke");
    const { core } = first.live;
    const registry = core.input.contributions?.registry;
    const other = hosts.find((each) => each !== first.host);
    if (!registry || !other) throw new Error("fixture lacks a second host");
    const before = registry.revision;
    registry.detachOwner(ownerOf(other));
    expect(registry.revision).not.toBe(before);
    const written = vi.spyOn(core.ops, "write").mockImplementation(() => undefined);
    const request = {
      jsonrpc: "2.0",
      id: "describe-again",
      method: "host.contributions.describe",
      params: {
        instanceId: core.input.instance.instanceId,
        expectedRegistryRevision: first.revision,
        mutations: core.reviewed.map((descriptor) => ({ kind: "add", descriptor })),
      },
    } as unknown as PluginHostRequest;
    await answerHostRequest(core, request);
    expect(written).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "describe-again",
        error: expect.objectContaining({ data: { kind: "undeclared-contribution" } }),
      }),
      "host.contributions.describe",
    );
  });
}, 60000);

it("a call that arrives while a woken plugin still registers waits for it", async () => {
  await withIdleHosts({ minutes: () => 1 }, async ({ hosts, runtime }) => {
    await park(hosts);
    let late: ReturnType<typeof invoke> | undefined;
    onWake(hosts, (_host, live) => {
      const ready = live.model.ready.bind(live.model);
      // Ready but not yet active: a hook call arriving here must not reach the worker.
      vi.spyOn(live.model, "ready").mockImplementation((...args) => {
        const answer = ready(...args);
        late ??= (async () => invoke(runtime, "late"))();
        return answer;
      });
    });
    expect(await invoke(runtime, "waking")).toMatchObject({ status: "completed" });
    if (!late) throw new Error("no call arrived during the wake");
    expect(await late).toMatchObject({ status: "completed" });
  });
}, 60000);
