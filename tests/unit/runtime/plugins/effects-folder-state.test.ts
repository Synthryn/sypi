import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";

const hostIn = (instanceId: string): EffectOccurrenceInput => ({
  instance: {
    runtimeId: "runtime",
    instanceId,
    profileId: "profile",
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
  purpose: "invocation",
  admittedConfig: { revision: "c1" },
  registryLease: "lease-g1",
  operationId: `operation-${instanceId}`,
  runId: `run-${instanceId}`,
  permissionMode: "declared",
  requestedCapabilities: ["state.read", "state.write"],
  permissionCeiling: ["state.read", "state.write"],
  deadline: 10000,
});

const write = (value: string) =>
  ({
    kind: "state.compare-exchange",
    key: "document",
    expectedRevision: null,
    value,
  }) satisfies PluginHostEffectSpec;

it("one package's hosts in two folders share a state key, so a stale write conflicts", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-folder-state-"));
  const workspace = mkdtempSync(join(realpathSync(tmpdir()), "sypi-folder-work-"));
  const store = new PrivateEffectState(root, workspace);
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "state.read": store, "state.compare-exchange": store },
    () => 0,
  );
  const inA = ledger.issue(hostIn("host-a"));
  const inB = ledger.issue(hostIn("host-b"));
  const perform = (effect: PluginHostEffectSpec, occurrence: string, instanceId: string) =>
    ledger.execute(
      ledger.admit({ instanceId, occurrenceId: occurrence, remainingMs: 1000, effect }),
    );
  try {
    // Both hosts read the empty key, then both try to create it from that revision.
    expect((await perform(write("from A"), inA, "host-a")).status).toBe("completed");
    expect(await perform(write("from B"), inB, "host-b")).toMatchObject({
      effects: "none",
      reason: "revision-conflict",
    });
    const seen = await perform({ kind: "state.read", key: "document" }, inB, "host-b");
    expect(seen.value).toMatchObject({ value: "from A" });
  } finally {
    ledger.closeAll();
    rmSync(root, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});
