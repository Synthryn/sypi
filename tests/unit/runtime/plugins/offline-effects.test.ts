import { expect, it, onTestFinished, vi } from "vitest";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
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
  purpose: "invocation",
  admittedConfig: { revision: "c1" },
  registryLease: "lease-g1",
  operationId: "operation",
  runId: "run",
  permissionMode: "declared",
  requestedCapabilities: ["network.request"],
  permissionCeiling: ["network.request"],
  deadline: 10000,
};

const request: PluginHostEffectSpec = {
  kind: "network.request",
  destinationId: "configured",
  destinationRevision: "destination-v1",
  method: "POST",
  headers: { "Content-Type": "text/plain" },
  body: "body",
};

it("offline mode refuses a plugin's network request before it is approved, and online mode lets it through", async () => {
  // The ledger clock is fixed, so its deadline timer must be too.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const sent: PluginHostEffectSpec[] = [];
  const asked: PluginHostEffectSpec[] = [];
  const ledger = new PluginEffectLedger(
    {
      current: (_owner, effect) => {
        asked.push(effect);
        return { epoch: 0, allowed: true };
      },
    },
    {
      "network.request": {
        capMs: 1000,
        async prepare(effect) {
          return {
            async dispatch() {
              sent.push(effect);
              return { statusCode: 200, body: "ok" };
            },
            release() {},
          };
        },
      },
    },
    () => 0,
    {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1", "contribution.portable.v1"],
      interactions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  );
  let offline = false;
  ledger.offline = () => offline;
  const occurrenceId = ledger.issue(occurrence);
  const admit = () =>
    ledger.admit({ instanceId: "instance", occurrenceId, effect: request, remainingMs: 1000 });

  expect(await ledger.execute(admit())).toMatchObject({ value: { statusCode: 200 } });
  expect(sent).toHaveLength(1);

  offline = true;
  const authorityChecks = asked.length;
  expect(admit).toThrow(
    expect.objectContaining({ kind: "unavailable", message: "offline mode is on" }),
  );
  expect(asked).toHaveLength(authorityChecks); // refused before any approval was consulted

  offline = false;
  expect(await ledger.execute(admit())).toMatchObject({ value: { statusCode: 200 } });
  expect(sent).toHaveLength(2);
});
