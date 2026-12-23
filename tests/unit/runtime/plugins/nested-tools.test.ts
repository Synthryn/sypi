import { expect, it, vi } from "vitest";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import {
  EffectRefusal,
  PluginEffectLedger,
  type EffectBackendContext,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  exposeToolSurface,
  MAX_NESTED_ACTIVE,
  MAX_NESTED_CALLS,
  NestedToolBackend,
  type ToolSurface,
} from "../../../../packages/runtime/src/plugins/nested-tools.ts";

const caller = { origin: "local:codemode", packageId: "codemode" };
const context = (
  over: Record<string, unknown> = {},
  signal = new AbortController().signal,
): EffectBackendContext =>
  ({
    occurrence: {
      runId: "run-1",
      operationId: "op-1",
      purpose: "invocation",
      instance: { package: { origin: caller.origin, id: caller.packageId } },
      ...over,
    },
    occurrenceId: "occ",
    actionId: "act",
    actionRevision: "rev",
    signal,
    deadline: Number.MAX_SAFE_INTEGER,
    assertCurrent() {},
  }) as unknown as EffectBackendContext;
const nested = (name = "read"): PluginHostEffectSpec => ({
  kind: "tool.nested",
  name,
  argumentsJson: "{}",
});
const surface = (calls: unknown[] = []): ToolSurface => ({
  catalog: async (who) => ({
    selected: who.packageId === "codemode",
    tools: [{ name: "read", description: "Read", schema: "{}" }],
  }),
  call: async (request) => {
    calls.push(request);
    return { status: "completed", text: JSON.stringify({ via: request.callId }) };
  },
});
const run = async (backend: NestedToolBackend, effect: PluginHostEffectSpec, ctx = context()) =>
  (await backend.prepare(effect, ctx)).dispatch();

it("refuses a nested call outside a tool call in progress, and from a hook", async () => {
  const release = exposeToolSurface("run-1", surface());
  try {
    const backend = new NestedToolBackend();
    await expect(backend.prepare(nested(), context())).rejects.toEqual(
      new EffectRefusal("not-authorized"),
    );
    const unbind = backend.bindCall("op-1", "call_1", undefined);
    await expect(backend.prepare(nested(), context({ hook: true }))).rejects.toEqual(
      new EffectRefusal("not-authorized"),
    );
    await expect(backend.prepare(nested(), context({ purpose: "client-action" }))).rejects.toEqual(
      new EffectRefusal("not-authorized"),
    );
    unbind();
    await expect(backend.prepare(nested(), context())).rejects.toEqual(
      new EffectRefusal("not-authorized"),
    );
  } finally {
    release();
  }
});

it("refuses when the run has no tools to offer (another run, or one that has ended)", async () => {
  const backend = new NestedToolBackend();
  backend.bindCall("op-1", "call_1", undefined);
  await expect(backend.prepare({ kind: "tool.catalog" }, context())).rejects.toEqual(
    new EffectRefusal("unavailable"),
  );
  const release = exposeToolSurface("run-1", surface());
  expect(await run(backend, { kind: "tool.catalog" })).toMatchObject({
    selected: true,
    omitted: 0,
  });
  release();
  await expect(backend.prepare({ kind: "tool.catalog" }, context())).rejects.toEqual(
    new EffectRefusal("unavailable"),
  );
});

it("names each nested call under its parent, in order, and tells the surface who is asking", async () => {
  const calls: { callId: string; caller: unknown }[] = [];
  const release = exposeToolSurface("run-1", surface(calls));
  try {
    const backend = new NestedToolBackend();
    backend.bindCall("op-1", "call_1", undefined);
    expect(await run(backend, nested())).toEqual({
      status: "completed",
      text: '{"via":"call_1::1"}',
    });
    await run(backend, nested());
    expect(calls.map((call) => call.callId)).toEqual(["call_1::1", "call_1::2"]);
    expect(calls[0]?.caller).toEqual(caller);
  } finally {
    release();
  }
});

it("refuses a nested call made from inside a nested call, so packages cannot recurse into each other", async () => {
  const calls: { callId: string }[] = [];
  const release = exposeToolSurface("run-1", surface(calls));
  try {
    const backend = new NestedToolBackend();
    backend.bindCall("op-1", "call_1", undefined);
    await run(backend, nested());
    // Package B, running as call_1::1, asks to nest again (and could name codemode back).
    backend.bindCall("op-2", "call_1::1", undefined);
    await expect(backend.prepare(nested(), context({ operationId: "op-2" }))).rejects.toEqual(
      new EffectRefusal("not-authorized"),
    );
    expect(calls.map((call) => call.callId)).toEqual(["call_1::1"]);
  } finally {
    release();
  }
});

it("limits how many nested calls one tool call makes and how many run together", async () => {
  let open!: () => void;
  const gate = { promise: new Promise<void>((resolve) => (open = resolve)) };
  const release = exposeToolSurface("run-1", {
    ...surface(),
    call: async () => (await gate.promise, { status: "completed", text: "1" }),
  });
  try {
    const backend = new NestedToolBackend();
    backend.bindCall("op-1", "p", undefined);
    const running = Array.from({ length: MAX_NESTED_ACTIVE }, () => run(backend, nested()));
    await expect(run(backend, nested())).rejects.toEqual(new EffectRefusal("limit-exceeded"));
    open();
    await Promise.all(running);
    for (let i = MAX_NESTED_ACTIVE; i < MAX_NESTED_CALLS; i++) await run(backend, nested());
    await expect(run(backend, nested())).rejects.toEqual(new EffectRefusal("limit-exceeded"));
  } finally {
    release();
  }
});

it("ends nested calls with the parent: a stop reaches the running call, and none starts after", async () => {
  let seen: AbortSignal | undefined;
  const release = exposeToolSurface("run-1", {
    ...surface(),
    call: ({ signal }) => {
      seen = signal;
      return new Promise<never>(() => {});
    },
  });
  try {
    const backend = new NestedToolBackend();
    const parent = new AbortController();
    const unbind = backend.bindCall("op-1", "p", parent.signal);
    void run(backend, nested());
    await Promise.resolve();
    await Promise.resolve();
    expect(seen?.aborted).toBe(false);
    parent.abort();
    expect(seen?.aborted).toBe(true);
    await expect(run(backend, nested())).rejects.toEqual(new EffectRefusal("stale-scope"));
    unbind();
  } finally {
    release();
  }
});

it("reaches the surface's signal when the effect itself is cancelled", async () => {
  let seen: AbortSignal | undefined;
  const release = exposeToolSurface("run-1", {
    ...surface(),
    call: async ({ signal }) => ((seen = signal), "x" as never),
  });
  try {
    const backend = new NestedToolBackend();
    backend.bindCall("op-1", "p", undefined);
    const own = new AbortController();
    await run(backend, nested(), context({}, own.signal));
    own.abort();
    expect(seen?.aborted).toBe(true);
  } finally {
    release();
  }
});

const input = (requested: string[]): EffectOccurrenceInput =>
  ({
    instance: {
      instanceId: "i",
      profileId: "p",
      package: { origin: caller.origin, id: caller.packageId },
    },
    operationId: "op-1",
    runId: "run-1",
    permissionMode: "declared",
    requestedCapabilities: requested,
    permissionCeiling: ["tool.nested", "tool.catalog"],
    deadline: performance.now() + 60_000,
    purpose: "invocation",
    admittedConfig: {},
    registryLease: "lease",
  }) as unknown as EffectOccurrenceInput;

it("admits nested calls only to a package that declared and was granted the capability", async () => {
  // The clock stands still, so a stall cannot spend the effect budgets.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const backend = new NestedToolBackend();
  const release = exposeToolSurface("run-1", surface());
  backend.bindCall("op-1", "p", undefined);
  try {
    const ledger = new PluginEffectLedger(
      { current: () => ({ epoch: 1, allowed: true }) },
      { "tool.nested": backend, "tool.catalog": backend },
    );
    const without = ledger.issue(input([]));
    expect(() =>
      ledger.admit({ instanceId: "i", occurrenceId: without, remainingMs: 1000, effect: nested() }),
    ).toThrow(new EffectRefusal("not-authorized"));
    const declared = ledger.issue(input(["tool.nested"]));
    const admitted = ledger.admit({
      instanceId: "i",
      occurrenceId: declared,
      remainingMs: 1000,
      effect: nested(),
    });
    const done = await ledger.execute({
      instanceId: "i",
      occurrenceId: declared,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: 1000,
    });
    expect(done).toMatchObject({ status: "completed", value: { status: "completed" } });
    // The catalog is its own capability: declaring one does not give the other.
    expect(() =>
      ledger.admit({
        instanceId: "i",
        occurrenceId: declared,
        remainingMs: 1000,
        effect: { kind: "tool.catalog" },
      }),
    ).toThrow(new EffectRefusal("not-authorized"));
  } finally {
    vi.useRealTimers();
    release();
  }
});
