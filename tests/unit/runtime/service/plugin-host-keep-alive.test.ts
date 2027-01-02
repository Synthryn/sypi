import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { withIdleHosts as idleHosts, internals } from "../../../helpers/idle-hosts.ts";
import { asleep, endIdleWindow, idle, park } from "./plugin-host-idle.fixture.ts";
import { receiveFrames } from "../../../../packages/runtime/src/plugins/process-host-inbound.ts";
import type { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

/** Hosts that park only when a test ends their idle window, so a hold can never race the timer. */
const withIdleHosts = (check: Parameters<typeof idleHosts>[1]) =>
  idleHosts({ minutes: () => 1 }, check);

let next = 0;
/** The plugin's side of a hold request, sent as the worker would write it; returns the response the host wrote. */
async function ask(host: ProcessPluginHost, method: string, params: Record<string, unknown>) {
  const core = internals(host).live.core;
  const written: {
    result?: { holdId?: string; status?: string };
    error?: { message?: string; data?: { kind?: string } };
  }[] = [];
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
    await eventually(() => expect(written).toHaveLength(1));
  } finally {
    write.mockRestore();
  }
  return written[0];
}
const hold = async (host: ProcessPluginHost, reason = "test") =>
  (await ask(host, "host.keepAlive", { reason }))?.result?.holdId ?? "";
const release = (host: ProcessPluginHost, holdId: string) =>
  ask(host, "host.keepAlive.release", { holdId });
/** A host with nothing else to do is still not parked once its idle window ends. */
async function expectStaysUp(host: ProcessPluginHost) {
  await eventually(() => expect(idle(host).busy()).toBe(false));
  endIdleWindow(host);
  expect(asleep(host)).toBe(false);
}

it("a host with a hold stays up, and parks once the hold is released", async () => {
  await withIdleHosts(async ({ hosts }) => {
    const host = hosts[0] as ProcessPluginHost;
    const id = await hold(host);
    await expectStaysUp(host);
    expect((await release(host, id))?.result?.status).toBe("released");
    await park([host]);
  });
});

it("with two holds the host parks only after both are released", async () => {
  await withIdleHosts(async ({ hosts }) => {
    const host = hosts[0] as ProcessPluginHost;
    const first = await hold(host);
    const second = await hold(host);
    await release(host, first);
    await expectStaysUp(host);
    await release(host, second);
    await park([host]);
    expect(host.isParked).toBe(true);
  });
});

it("releasing twice or an unknown hold is harmless and does not cancel another hold", async () => {
  await withIdleHosts(async ({ hosts }) => {
    const host = hosts[0] as ProcessPluginHost;
    const kept = await hold(host);
    const gone = await hold(host);
    await release(host, gone);
    expect((await release(host, gone))?.result?.status).toBe("already-released");
    expect((await release(host, "never-issued"))?.result?.status).toBe("already-released");
    await expectStaysUp(host);
    await release(host, kept);
    await park([host]);
    // A stray release leaves no negative count: a new hold still holds.
    await internals(host).resume();
    await release(host, "never-issued");
    await hold(host);
    await expectStaysUp(host);
  });
});

it("a crash clears holds, and a late release of an old hold leaves the new worker's hold alone", async () => {
  await withIdleHosts(async ({ hosts, runtime }) => {
    const old = hosts[0] as ProcessPluginHost;
    const stale = await hold(old, "old relay");
    expect((await runtime.resources())[0]?.holds).toEqual(["old relay"]);
    const before = hosts.length;
    await (old as unknown as { session: { stop(): Promise<unknown> } }).session.stop();
    await eventually(() => expect(hosts.length).toBeGreaterThan(before));
    const fresh = hosts.at(-1) as ProcessPluginHost;
    // The old hold was never released, yet the replacement parks.
    await park([fresh]);
    await internals(fresh).resume();
    expect((await runtime.resources())[0]?.holds).toBeUndefined();
    const current = await hold(fresh);
    expect(current).not.toBe(stale);
    await release(fresh, stale);
    await expectStaysUp(fresh);
  });
});

it("takes many holds, lists each reason while open, and parks only once all are released", async () => {
  await withIdleHosts(async ({ hosts, runtime }) => {
    const host = hosts[0] as ProcessPluginHost;
    const reasons = Array.from({ length: 20 }, (_, index) => `listener ${index}`);
    const ids: string[] = [];
    for (const reason of reasons) ids.push(await hold(host, reason));
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(20);
    expect((await runtime.resources())[0]?.holds).toEqual(reasons);
    for (const id of ids.slice(0, 19)) await release(host, id);
    expect((await runtime.resources())[0]?.holds).toEqual(["listener 19"]);
    await expectStaysUp(host);
    await release(host, ids[19] ?? "");
    expect((await runtime.resources())[0]?.holds).toBeUndefined();
    await park([host]);
  });
});

it("refuses a hold beyond 128 open ones until one is released", async () => {
  await withIdleHosts(async ({ hosts }) => {
    const host = hosts[0] as ProcessPluginHost;
    const first = await hold(host);
    for (let index = 1; index < 128; index++) expect(await hold(host)).not.toBe("");
    const refused = await ask(host, "host.keepAlive", { reason: "one more" });
    expect(refused?.error?.data?.kind).toBe("limit-exceeded");
    expect(host.holds()).toHaveLength(128);
    await release(host, first);
    expect(await hold(host)).not.toBe("");
  });
});

it("answers a release even with every plugin request slot taken, so the host can still park", async () => {
  await withIdleHosts(async ({ hosts }) => {
    const host = hosts[0] as ProcessPluginHost;
    const id = await hold(host);
    const { model } = internals(host).live;
    // Six requests in flight is the limit for ordinary plugin requests.
    for (let index = 0; index < 6; index++)
      expect(model.admitPeerRequest(`busy:${index}`, false)).toBe(true);
    // An ordinary request is refused now: the slots really are full.
    const refused = await ask(host, "host.keepAlive", { reason: "one more" });
    expect(refused?.result).toBeUndefined();
    expect(refused?.error).toBeDefined();
    expect((await release(host, id))?.result?.status).toBe("released");
    for (let index = 0; index < 6; index++) model.settlePeerRequest(`busy:${index}`, false);
    await park([host]);
  });
});
