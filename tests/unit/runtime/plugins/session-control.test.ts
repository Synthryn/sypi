import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  createSessionCompactBackend,
  createSessionNameBackend,
  type SessionControlPorts,
} from "../../../../packages/runtime/src/plugins/session-control.ts";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";

// The ledger's deadline timer is real while its clock is fixed: fake it so a stall cannot expire.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "s1" };

const occurrence = (): EffectOccurrenceInput => ({
  instance: {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "p",
    generation: "g1",
    configRevision: "c1",
    stateNamespace: "private",
    package: {
      origin: "local",
      id: "example",
      digest: "sha256-reviewed",
      version: { major: 1, minor: 0, patch: 0 },
    },
  },
  identity,
  purpose: "observation",
  admittedConfig: { revision: "c1" },
  registryLease: "lease-g1",
  operationId: null,
  runId: null,
  permissionMode: "declared",
  requestedCapabilities: ["session.compact", "session.name"],
  permissionCeiling: ["session.compact", "session.name"],
  deadline: 10000,
});

function fake(open = true) {
  const calls: unknown[] = [];
  let title = "Old";
  const ports: SessionControlPorts = {
    compact: (request) => {
      calls.push(request);
      return open;
    },
    title: async () => title,
    rename: async ({ name }) => {
      if (open) title = name;
      return open;
    },
  };
  return { calls, ports };
}

function run(ports: SessionControlPorts, spec: PluginHostEffectSpec, granted = true) {
  const ledger = new PluginEffectLedger(
    {
      current: () => ({ epoch: 0, allowed: granted }),
      prepare: (_spec, _context, epoch) => Promise.resolve({ epoch, current: () => true }),
    },
    {
      "session.compact": createSessionCompactBackend(ports),
      "session.name": createSessionNameBackend(ports),
    },
    () => 0,
  );
  const issued = ledger.issue(occurrence());
  return ledger.execute(
    ledger.admit({ instanceId: "instance", occurrenceId: issued, remainingMs: 1000, effect: spec }),
  );
}

it("compacts the calling session with the granted capability, and not without it", async () => {
  const { calls, ports } = fake();
  expect(() => run(ports, { kind: "session.compact" }, false)).toThrow(
    expect.objectContaining({ kind: "not-authorized" }),
  );
  expect(calls).toEqual([]);
  expect(
    await run(ports, { kind: "session.compact", instructions: "  keep the plan " }),
  ).toMatchObject({ status: "completed", value: { status: "requested" } });
  expect(calls).toEqual([{ identity, instructions: "keep the plan" }]);
  expect(await run(fake(false).ports, { kind: "session.compact" })).toMatchObject({
    value: { status: "unavailable" },
  });
});

it("reads and renames the calling session's title with the granted capability only", async () => {
  const { ports } = fake();
  expect(() => run(ports, { kind: "session.name", name: "x" }, false)).toThrow(
    expect.objectContaining({ kind: "not-authorized" }),
  );
  expect(await run(ports, { kind: "session.name" })).toMatchObject({ value: { text: "Old" } });
  expect(await run(ports, { kind: "session.name", name: "New" })).toMatchObject({
    value: { status: "requested" },
  });
  expect(await run(ports, { kind: "session.name" })).toMatchObject({ value: { text: "New" } });
  expect(await run(fake(false).ports, { kind: "session.name", name: "x" })).toMatchObject({
    value: { status: "unavailable" },
  });
});
