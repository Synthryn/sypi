import { describe, expect, it } from "vitest";
import { describeCustomProvider } from "../../../../packages/runtime/src/providers/custom-file/descriptors.ts";
import { parseModelsDev } from "../../../../packages/runtime/src/providers/_catalogs/parse.ts";
import { parseCustomProviders } from "../../../../packages/runtime/src/providers/custom-file/parse.ts";
import { pricedUsage } from "../../../../packages/runtime/src/service/usage-price.ts";
import type { UsageObservation } from "../../../../packages/runtime/src/usage/reported.ts";

const price = {
  input: 2,
  output: 10,
  cacheRead: 0.2,
  cacheWrite: 2.5,
  cacheWrite1h: 4,
  above: { tokens: 200_000, input: 4, output: 20 },
};

// 100k input, of which 60k read from the cache and 30k written to it; 1k output.
const observation: UsageObservation = {
  scope: {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "s",
  },
  effectId: "e",
  resultSequence: "1",
  call: {
    request: 1,
    provider: "messages",
    inputTokens: 10_000,
    outputTokens: 1_000,
    cacheReadInputTokens: 60_000,
    cacheCreationInputTokens: 30_000,
  },
};

async function recorded({
  providerId = "anthropic",
  secret = "api_key",
  retention = "short",
  call = observation.call,
}) {
  const saved: UsageObservation[] = [];
  const accounts = {
    prices: new Map([[`${providerId}\0m`, price]]),
    auth: {
      store: { identities: () => [{ id: "a", binding: { kind: "http" } }] },
      credential: async () => ({ secret: { type: secret } }),
    },
  };
  const record = await pricedUsage(
    { accounts, requestTuning: { cacheRetention: retention } } as never,
    { providerId, selection: { accountId: "a", model: "m" } } as never,
    (entry) => saved.push(entry),
  );
  record({ ...observation, call });
  return saved[0]?.call;
}

describe("estimated cost", () => {
  it("prices plain, cache-read, cache-write and output tokens each at their own rate", async () => {
    // 10k x 2 + 60k x 0.2 + 30k x 2.5 + 1k x 10, per million
    expect((await recorded({}))?.estimatedCostUsd).toBeCloseTo(0.117);
    expect((await recorded({ retention: "long" }))?.estimatedCostUsd).toBeCloseTo(0.162);
  });

  it("uses the higher prices past the listed prompt size", async () => {
    const call = { ...observation.call, inputTokens: 210_000 };
    // 300k input is past the step, where no cache price is listed: all input at 4, output at 20
    expect((await recorded({ call }))?.estimatedCostUsd).toBeCloseTo(1.22);
  });

  it("is absent for plan accounts, plan providers and calls that state their own cost", async () => {
    expect((await recorded({ secret: "oauth" }))?.estimatedCostUsd).toBeUndefined();
    expect((await recorded({ providerId: "zai" }))?.estimatedCostUsd).toBeUndefined();
    const stated = { ...observation.call, costUsd: 0.5 };
    expect((await recorded({ call: stated }))?.estimatedCostUsd).toBeUndefined();
  });

  it("takes cache-write and step prices from models.dev and providers.json", () => {
    const listed = parseModelsDev({
      acme: {
        models: {
          a: {
            cost: {
              input: 1,
              output: 2,
              cache_write: 1.25,
              context_over_200k: { input: 2, output: 4 },
            },
          },
        },
      },
    })["acme"]?.["a"]?.pricing;
    expect(listed).toEqual({
      input: 1,
      output: 2,
      cacheWrite: 1.25,
      above: { tokens: 200_000, input: 2, output: 4 },
    });
    const custom = parseCustomProviders(
      JSON.stringify({
        providers: [
          {
            id: "mine",
            kind: "openai-compatible",
            url: "https://example.test/v1",
            models: [{ id: "a", pricing: price }],
          },
        ],
      }),
      new Set(),
    );
    expect(JSON.stringify(custom)).toContain('"above":{"input":4,"output":20,"tokens":200000}');
    expect(JSON.stringify(custom)).toContain('"cacheWrite1h":4');
  });
});

const parsedGateway = (kind: string) =>
  parseCustomProviders(
    JSON.stringify({
      providers: [
        {
          id: "gate",
          kind,
          url: "https://gate.example/v1",
          key: { env: "GATE_KEY" },
          cacheMarkers: true,
          models: [{ id: "claude" }],
        },
      ],
    }),
    new Set(),
  ).entries;

it("takes cacheMarkers from an anthropic-compatible providers.json entry only", () => {
  const [entry] = parsedGateway("anthropic-compatible");
  expect(entry && describeCustomProvider(entry).native?.cacheMarkers).toBe(true);
  expect(parsedGateway("openai-compatible")).toEqual([]);
});
