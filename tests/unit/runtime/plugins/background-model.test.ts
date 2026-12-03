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
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "model.background": createBackgroundModelBackend({
        offline: () => mode.offline,
        async ask(request) {
          asked.push(request);
          return answer;
        },
      }),
    },
    () => 0,
  );
  const perform = (spec: PluginHostEffectSpec = effect, purpose = occurrence.purpose) =>
    ledger.execute(
      ledger.admit({
        instanceId: "instance",
        occurrenceId: ledger.issue({ ...occurrence, purpose }),
        remainingMs: 1000,
        effect: spec,
      }),
    );
  return { asked, perform, mode };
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

it("refuses offline and with no budget, and allows the same call once both are lifted", async () => {
  const { asked, perform, mode } = setup();
  mode.offline = true;
  expect(await perform()).toMatchObject({
    status: "refused",
    effects: "none",
    reason: "offline",
  });
  mode.offline = false;
  configureBackgroundModel({ backgroundModelTokens: 0 });
  expect(await perform()).toMatchObject({ status: "refused", reason: "limit-exceeded" });
  expect(asked).toHaveLength(0);
  configureBackgroundModel({});
  expect(await perform()).toMatchObject({ status: "completed" });
  expect(asked).toHaveLength(1);
});

it("reports a failed call without text", async () => {
  configureBackgroundModel({});
  const { perform } = setup({ status: "failed", reason: "provider down" });
  const result = await perform();
  expect(result.status).not.toBe("completed");
});
