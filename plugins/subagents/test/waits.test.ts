import { afterEach, expect, it, vi } from "vitest";
import {
  EffectRefusal,
  PluginEffectLedger,
  type EffectBackend,
  type EffectCapability,
  type EffectOccurrenceInput,
} from "../../../packages/runtime/src/plugins/effects.ts";
import { delegate, type DelegateHost } from "../src/delegate.ts";
import { ChildWaits, takingTurns } from "../src/waits.ts";

afterEach(() => void vi.useRealTimers());

const role = {
  origin: "local:subagents",
  packageId: "subagents",
  contributionId: "delegate",
  roleId: "general",
  revision: "r",
  label: "General",
  credentialReference: "credential",
  modelReference: "model",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
};
const snapshot = (runId: string, over: boolean) => {
  const ref = {
    identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
    submissionId: "sub",
    execution: { profileId: "p", runId, generation: "g", configRevision: "c" },
  };
  return {
    child: ref,
    parent: ref,
    role,
    version: "1",
    lifecycle: over ? "terminal" : "running",
    outcome: over ? "completed" : null,
    retirement: over ? "quiescent" : "active",
    result: over ? { revision: "v", text: `result ${runId}` } : null,
  };
};
const KINDS = ["child.roles", "child.start", "child.await", "child.status", "state.read"] as const;

/** The runtime's own ledger and its limit on waits, over children that each run for `runMs`. */
function runtime(runMs: number) {
  const ends = new Map<string, number>();
  const answer = async (spec: Parameters<EffectBackend["prepare"]>[0], signal: AbortSignal) => {
    switch (spec.kind) {
      case "child.roles":
        return {
          parentRunId: "run",
          contextRevision: "c",
          roles: [role],
          effectiveLimits: { providerRequests: 32, active: 32, queued: 0, total: 32 },
        };
      case "child.start": {
        const id = `child-${ends.size + 1}`;
        ends.set(id, Date.now() + runMs);
        return snapshot(id, false);
      }
      case "child.status":
        return snapshot(spec.childRunId, Date.now() >= (ends.get(spec.childRunId) ?? 0));
      case "child.await":
        await new Promise<void>((resolve) => {
          const left = (ends.get(spec.childRunId) ?? 0) - Date.now();
          const timer = setTimeout(resolve, Math.max(0, left));
          signal.addEventListener("abort", () => clearTimeout(timer));
        });
        return snapshot(spec.childRunId, true);
      default:
        return { revision: null, value: null, mutation: null };
    }
  };
  const backend: EffectBackend = {
    capMs: 120_000,
    prepare: async (spec, context) => ({
      dispatch: async () => (await answer(spec, context.signal)) as never,
      release() {},
    }),
  };
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    Object.fromEntries(KINDS.map((kind) => [kind, backend])),
    () => Date.now(),
  );
  const issue = (instanceId: string) =>
    ledger.issue({
      instance: {
        runtimeId: "rt",
        instanceId,
        profileId: "p",
        generation: "g",
        configRevision: "c",
        stateNamespace: "private",
        package: {
          origin: "local",
          id: instanceId,
          digest: "sha256-reviewed",
          version: { major: 1, minor: 0, patch: 0 },
        },
      },
      purpose: "invocation",
      admittedConfig: {},
      registryLease: "lease",
      operationId: "operation",
      runId: "run",
      permissionMode: "declared",
      requestedCapabilities: [...KINDS],
      permissionCeiling: [...KINDS] satisfies EffectCapability[],
      deadline: Date.now() + 3_600_000,
    } satisfies EffectOccurrenceInput);
  let waiting = 0;
  const perform = async (instanceId: string, occurrenceId: string, effect: never) => {
    const admitted = ledger.admit({ instanceId, occurrenceId, remainingMs: 115_000, effect });
    const waits = ledger.awaitsChild(admitted);
    if (waits && waiting >= 16) throw new EffectRefusal("limit-exceeded");
    if (waits) waiting++;
    try {
      const result = await ledger.execute(admitted);
      if (result.status !== "completed") throw new Error(`${result.status} (${result.reason})`);
      return result.value;
    } finally {
      if (waits) waiting--;
    }
  };
  const host: DelegateHost = {
    effect: (occurrenceId, spec) => perform("subagents", occurrenceId, spec as never),
    publish: async () => {},
  };
  return {
    host,
    started: () => ends.size,
    issue: () => issue("subagents"),
    /** Whether an effect of another plugin still goes through. */
    other: async () => {
      const occurrenceId = issue("other");
      try {
        await perform("other", occurrenceId, { kind: "state.read", key: "k" } as never);
        return true;
      } catch {
        return false;
      } finally {
        ledger.close(occurrenceId);
      }
    },
  };
}
const four = Array.from({ length: 4 }, () => ({
  role: "general",
  task: "look",
  isolate: false,
  context: [],
  background: false,
}));

it("more helpers than the host lets wait at once all report, and other plugins keep working", async () => {
  vi.useFakeTimers();
  const { host, issue, other } = runtime(40_000);
  const waits = new ChildWaits();
  const calls = Array.from({ length: 5 }, (_, call) =>
    delegate(
      takingTurns(host, waits, new AbortController().signal),
      issue(),
      { runId: "run", sessionId: "s" } as never,
      `call-${call}`,
      four,
      () => false,
    ),
  );
  const refused: number[] = [];
  for (let second = 0; second < 100; second++) {
    await vi.advanceTimersByTimeAsync(1000);
    if (!(await other())) refused.push(second);
  }
  const said = (await Promise.all(calls)).join("\n");
  expect(said).not.toContain("failed");
  expect(said.match(/result child-\d+/gu)).toHaveLength(20);
  expect(refused).toEqual([]);
});

it("a call stopped while it waits for its turn ends at once and leaves the others theirs", async () => {
  const waits = new ChildWaits();
  const running = new AbortController().signal;
  const ends: (() => void)[] = [];
  const held = Array.from({ length: 16 }, () =>
    waits.run(running, () => new Promise<void>((end) => void ends.push(end))),
  );
  const stopped = new AbortController();
  const dropped = waits.run(stopped.signal, async () => "ran");
  const next = waits.run(running, async () => "ran");
  stopped.abort();
  await expect(dropped).rejects.toThrow("cancelled");
  await expect(waits.run(stopped.signal, async () => "ran")).rejects.toThrow("cancelled");
  ends[0]?.();
  await expect(next).resolves.toBe("ran");
  for (const end of ends) end();
  await Promise.all(held);
});
