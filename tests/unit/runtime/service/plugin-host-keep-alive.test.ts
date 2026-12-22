import { expect, it, vi } from "vitest";
import { SHORT, withIdleHosts as idleHosts, internals } from "../../../helpers/idle-hosts.ts";
import { receiveFrames } from "../../../../packages/runtime/src/plugins/process-host-inbound.ts";
import type { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

/** Hosts that never park until `arm()`: a hold can be taken first, as a plugin does while running. */
const withIdleHosts = (
  options: Parameters<typeof idleHosts>[0],
  check: (
    context: Parameters<Parameters<typeof idleHosts>[1]>[0] & { arm: () => void },
  ) => Promise<void>,
) => {
  let minutes = 0;
  return idleHosts({ ...options, minutes: () => minutes }, (context) =>
    check({ ...context, arm: () => void (minutes = SHORT) }),
  );
};

let next = 0;
/** The plugin's side of a hold request, sent as the worker would write it; returns the response the host wrote. */
async function ask(host: ProcessPluginHost, method: string, params: Record<string, unknown>) {
  const core = internals(host).live.core;
  const written: { result?: { holdId?: string; status?: string }; error?: { message?: string } }[] =
    [];
  const write = vi.spyOn(core.ops, "write").mockImplementation((frame) => {
    written.push(frame as never);
  });
  try {
    const request = {
      jsonrpc: "2.0",
      id: `p:${900 + next++}`,
      method,
      params: { instanceId: core.input.instance.instanceId, ...params },
    };
    receiveFrames(core, new TextEncoder().encode(`${JSON.stringify(request)}\n`));
    await vi.waitFor(() => expect(written).toHaveLength(1), { timeout: 3000 });
  } finally {
    write.mockRestore();
  }
  return written[0];
}
const hold = async (host: ProcessPluginHost, reason = "test") =>
  (await ask(host, "host.keepAlive", { reason }))?.result?.holdId ?? "";
const release = (host: ProcessPluginHost, holdId: string) =>
  ask(host, "host.keepAlive.release", { holdId });
/** Outlasts the idle window by two idle checks. */
async function quiet(host: ProcessPluginHost) {
  const tick = vi.spyOn(internals(host) as unknown as { tick: () => void }, "tick");
  await vi.waitFor(() => expect(tick.mock.calls.length).toBeGreaterThanOrEqual(2), {
    timeout: 8000,
  });
  tick.mockRestore();
}

it("a host with a hold stays up, and parks once the hold is released", async () => {
  await withIdleHosts({}, async ({ hosts, arm }) => {
    const host = hosts[0] as ProcessPluginHost;
    const id = await hold(host);
    arm();
    await quiet(host);
    expect(host.isParked).toBe(false);
    expect((await release(host, id))?.result?.status).toBe("released");
    await vi.waitFor(() => expect(host.isParked).toBe(true), { timeout: 8000 });
  });
}, 60000);

it("with two holds the host parks only after both are released", async () => {
  await withIdleHosts({}, async ({ hosts, arm }) => {
    const host = hosts[0] as ProcessPluginHost;
    const first = await hold(host);
    const second = await hold(host);
    arm();
    await release(host, first);
    await quiet(host);
    expect(host.isParked).toBe(false);
    await release(host, second);
    await vi.waitFor(() => expect(host.isParked).toBe(true), { timeout: 8000 });
  });
}, 60000);

it("releasing twice or an unknown hold is harmless and does not cancel another hold", async () => {
  await withIdleHosts({}, async ({ hosts, arm }) => {
    const host = hosts[0] as ProcessPluginHost;
    const kept = await hold(host);
    const gone = await hold(host);
    arm();
    await release(host, gone);
    expect((await release(host, gone))?.result?.status).toBe("already-released");
    expect((await release(host, "never-issued"))?.result?.status).toBe("already-released");
    await quiet(host);
    expect(host.isParked).toBe(false);
    await release(host, kept);
    await vi.waitFor(() => expect(host.isParked).toBe(true), { timeout: 8000 });
    // A stray release leaves no negative count: a new hold still holds.
    await internals(host).resume();
    await release(host, "never-issued");
    await hold(host);
    await quiet(host);
    expect(host.isParked).toBe(false);
  });
}, 60000);

it("a crash clears holds, and a late release of an old hold leaves the new worker's hold alone", async () => {
  await withIdleHosts({}, async ({ hosts, runtime, arm }) => {
    const old = hosts[0] as ProcessPluginHost;
    const stale = await hold(old, "old relay");
    expect((await runtime.resources())[0]?.holds).toEqual(["old relay"]);
    arm();
    const before = hosts.length;
    await (old as unknown as { session: { stop(): Promise<unknown> } }).session.stop();
    await vi.waitFor(() => expect(hosts.length).toBeGreaterThan(before), { timeout: 15000 });
    const fresh = hosts.at(-1) as ProcessPluginHost;
    // The old hold was never released, yet the replacement parks.
    await vi.waitFor(() => expect(fresh.isParked).toBe(true), { timeout: 10000 });
    await internals(fresh).resume();
    expect((await runtime.resources())[0]?.holds).toBeUndefined();
    const current = await hold(fresh);
    expect(current).not.toBe(stale);
    await release(fresh, stale);
    await quiet(fresh);
    expect(fresh.isParked).toBe(false);
  });
}, 90000);

it("takes any number of holds, lists each reason while open, and parks only once all are released", async () => {
  await withIdleHosts({}, async ({ hosts, runtime, arm }) => {
    const host = hosts[0] as ProcessPluginHost;
    const reasons = Array.from({ length: 20 }, (_, index) => `listener ${index}`);
    const ids: string[] = [];
    for (const reason of reasons) ids.push(await hold(host, reason));
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(20);
    expect((await runtime.resources())[0]?.holds).toEqual(reasons);
    arm();
    for (const id of ids.slice(0, 19)) await release(host, id);
    expect((await runtime.resources())[0]?.holds).toEqual(["listener 19"]);
    await quiet(host);
    expect(host.isParked).toBe(false);
    await release(host, ids[19] ?? "");
    expect((await runtime.resources())[0]?.holds).toBeUndefined();
    await vi.waitFor(() => expect(host.isParked).toBe(true), { timeout: 8000 });
  });
}, 60000);

it("answers a release even with every plugin request slot taken, so the host can still park", async () => {
  await withIdleHosts({}, async ({ hosts, arm }) => {
    const host = hosts[0] as ProcessPluginHost;
    const id = await hold(host);
    arm();
    const { model } = internals(host).live;
    // Six requests in flight is the limit for ordinary plugin requests.
    for (let index = 0; index < 6; index++)
      expect(model.admitPeerRequest(`busy:${index}`, false)).toBe(true);
    // An ordinary request is refused now: the slots really are full.
    const refused = await ask(host, "host.keepAlive", { reason: "one more" });
    expect(refused?.result).toBeUndefined();
    expect(refused?.error).toBeDefined();
    expect((await release(host, id))?.result?.status).toBe("released");
    for (let index = 0; index < 6; index++) model.settlePeerRequest(false);
    await vi.waitFor(() => expect(host.isParked).toBe(true), { timeout: 8000 });
  });
}, 60000);
