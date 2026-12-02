import { expect, it } from "vitest";
import {
  takeRefusals,
  watchUnattendedRun,
} from "../../../../packages/runtime/src/sessions/unattended-refusals.ts";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import {
  EffectRefusal,
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";

const occurrence: EffectOccurrenceInput = {
  instance: {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "original",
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
  operationId: "operation",
  runId: "run",
  permissionMode: "declared",
  requestedCapabilities: ["desktop.submit"],
  permissionCeiling: ["desktop.submit"],
  deadline: 10000,
};
const notice = (title: string): PluginHostEffectSpec => ({
  kind: "desktop.submit",
  title,
  body: "b",
});

function ledger(allowed: boolean) {
  return new PluginEffectLedger(
    {
      current: () => ({ epoch: 0, allowed }),
      // Only the listed effect has a grant; nobody is asked about the rest.
      prepare: async (effect) => {
        if (effect.kind !== "desktop.submit" || effect.title !== "listed")
          throw new EffectRefusal("not-authorized");
        return { epoch: 0, current: () => true };
      },
    },
    {
      "desktop.submit": {
        capMs: 1000,
        prepare: async () => ({ dispatch: async () => null, release() {} }),
      },
    },
    () => 0,
  );
}

async function run(l: PluginEffectLedger, effect: PluginHostEffectSpec): Promise<void> {
  const occurrenceId = l.issue(occurrence);
  try {
    await l.execute(l.admit({ instanceId: "instance", occurrenceId, remainingMs: 1000, effect }));
  } catch {
    // an admit-time refusal throws; the outcome is what the run's result records
  }
}

it("a read-only unattended run records an effect it was refused, once", async () => {
  const release = watchUnattendedRun("run", "sub-ro", "read-only run");
  await run(ledger(false), notice("hello"));
  await run(ledger(false), notice("hello"));
  release();
  expect(takeRefusals("sub-ro")).toEqual(["refused: effect desktop.submit (read-only run)"]);
});

it("a pre-approved run records an unlisted effect and not a listed one", async () => {
  const release = watchUnattendedRun("run", "sub-pa", "not pre-approved");
  const l = ledger(true);
  await run(l, notice("listed"));
  expect(takeRefusals("sub-pa")).toEqual([]);
  await run(l, notice("other"));
  release();
  expect(takeRefusals("sub-pa")).toEqual(["refused: effect desktop.submit (not pre-approved)"]);
});

it("an interactive run records nothing", async () => {
  await run(ledger(false), notice("hello"));
  await run(ledger(true), notice("other"));
  expect(takeRefusals("sub-interactive")).toEqual([]);
});
