import { expect, it } from "vitest";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  configureBackgroundModel,
  createBackgroundModelBackend,
  type BackgroundAnswer,
} from "../../../../packages/runtime/src/plugins/background-model.ts";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";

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
  purpose: "observation",
  admittedConfig: { revision: "c1" },
  registryLease: "lease-g1",
  operationId: null,
  runId: null,
  permissionMode: "declared",
  requestedCapabilities: ["model.background"],
  permissionCeiling: ["model.background"],
  deadline: 10000,
};
const effect: PluginHostEffectSpec = {
  kind: "model.background",
  text: "guess",
  maxOutputTokens: 900,
};

function setup(answer: BackgroundAnswer = { status: "answered", text: "run the tests" }) {
  const mode = { offline: false };
  const asked: { role: string; maxOutputTokens: number; text: string }[] = [];
  /** Every approval the person would be asked for. */
  const approvals: PluginHostEffectSpec[] = [];
  const ledger = new PluginEffectLedger(
    {
      current: () => ({ epoch: 0, allowed: true }),
      prepare: (spec, _context, epoch) => {
        approvals.push(spec);
        return Promise.resolve({ epoch, current: () => true });
      },
    },
    {
      "model.background": createBackgroundModelBackend({
        async ask(request) {
          asked.push(request);
          return answer;
        },
      }),
    },
    () => 0,
  );
  ledger.offline = () => mode.offline;
  const perform = (spec: PluginHostEffectSpec = effect, purpose = occurrence.purpose) =>
    ledger.execute(
      ledger.admit({
        instanceId: "instance",
        occurrenceId: ledger.issue({ ...occurrence, purpose }),
        remainingMs: 1000,
        effect: spec,
      }),
    );
  return { asked, approvals, perform, mode };
}

it("answers an observer with the fast model's text, capped at the person's token budget", async () => {
  configureBackgroundModel({ backgroundModelTokens: 256 });
  const { asked, perform } = setup();
  expect(await perform()).toMatchObject({ status: "completed", value: { text: "run the tests" } });
  expect(asked).toEqual([
    expect.objectContaining({ role: "fast", maxOutputTokens: 256, text: "guess" }),
  ]);
  // A package may ask for less than the cap, never more.
  await perform({ ...effect, maxOutputTokens: 40 });
  expect(asked.at(-1)?.maxOutputTokens).toBe(40);
});

it("refuses offline before any approval and with no budget, and allows the same call once both are lifted", async () => {
  const { asked, approvals, perform, mode } = setup();
  mode.offline = true;
  expect(() => perform()).toThrow(
    expect.objectContaining({ kind: "unavailable", message: "offline mode is on" }),
  );
  expect(approvals).toHaveLength(0);
  mode.offline = false;
  configureBackgroundModel({ backgroundModelTokens: 0 });
  expect(await perform()).toMatchObject({ status: "refused", reason: "limit-exceeded" });
  expect(asked).toHaveLength(0);
  configureBackgroundModel({});
  expect(await perform()).toMatchObject({ status: "completed" });
  expect(asked).toHaveLength(1);
  expect(approvals).not.toHaveLength(0);
});

it("reports a failed call with the provider's reason", async () => {
  configureBackgroundModel({});
  const { perform } = setup({ status: "failed", reason: "provider down" });
  const result = await perform();
  expect(result).toMatchObject({ status: "failed", reason: "provider down" });
});

it("hands the provider's reported usage to the package alongside the text", async () => {
  configureBackgroundModel({});
  const usage = { inputTokens: 12, outputTokens: 3, totalTokens: 15, costUsd: 0.001 };
  const { perform } = setup({ status: "answered", text: "ok", usage });
  expect(await perform()).toMatchObject({
    status: "completed",
    value: {
      text: "ok",
      usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15, costMicroUsd: 1000 },
    },
  });
});
