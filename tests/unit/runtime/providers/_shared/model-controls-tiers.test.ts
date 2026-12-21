import { expect, test } from "vitest";
import { withRequestTuning } from "../../../../../packages/runtime/src/providers/_shared/model-controls.ts";
import {
  chosenTier,
  parseRequestTuning,
  tierProviderOf,
} from "../../../../../packages/protocol/src/model-controls.ts";
import type { PrivateRuntimeProvider } from "../../../../../packages/runtime/src/service/application/types.ts";

/** The body that leaves for `model` once `tuning` is laid over the provider. */
async function sent(
  provider: Record<string, unknown>,
  model: string,
  tuning: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const fetcher = async (_input: unknown, init?: { body?: unknown }) => {
    body = JSON.parse(init?.body as string) as Record<string, unknown>;
    return new Response("ok");
  };
  const tuned = withRequestTuning(
    { ...provider, selection: { model }, fetcher } as unknown as PrivateRuntimeProvider,
    parseRequestTuning(tuning),
  );
  await tuned.fetcher("https://fixture.invalid", { body: JSON.stringify({ model }) });
  return body;
}
const fireworks = { kind: "chat-completions", service: "fireworks", providerId: "fireworks" };
const gemini = { kind: "generate-content", providerId: "generate-content" };

test("the Fireworks tier reaches the request body, but not a -fast model", async () => {
  const model = "accounts/fireworks/models/deepseek-v3p1";
  expect(await sent(fireworks, model, { fireworksTier: "priority" })).toEqual({
    model,
    service_tier: "priority",
  });
  expect(await sent(fireworks, `${model}-fast`, { fireworksTier: "priority" })).toEqual({
    model: `${model}-fast`,
  });
  expect(await sent(fireworks, model, {})).toEqual({ model });
});

test("the Gemini tier is a top-level serviceTier, only for the Gemini API account and a model that has it", async () => {
  expect(await sent(gemini, "gemini-2.5-pro", { googleTier: "flex" })).toEqual({
    model: "gemini-2.5-pro",
    serviceTier: "flex",
  });
  // A per-model choice wins over the provider-wide one.
  expect(
    await sent(gemini, "gemini-2.5-pro", {
      googleTier: "flex",
      modelTiers: { "gemini-2.5-pro": "priority" },
    }),
  ).toMatchObject({ serviceTier: "priority" });
  expect(await sent(gemini, "gemini-1.5-pro", { googleTier: "flex" })).not.toHaveProperty(
    "serviceTier",
  );
  expect(
    await sent({ kind: "generate-content", providerId: "google-vertex" }, "gemini-2.5-pro", {
      googleTier: "flex",
    }),
  ).not.toHaveProperty("serviceTier");
});

test("a child's tier replaces the session's for its model and is ignored by a model without it", async () => {
  const body = async (model: string, tier?: string) => {
    let out: Record<string, unknown> = {};
    const base = {
      ...gemini,
      selection: { model },
      fetcher: async (_u: unknown, init?: { body?: unknown }) => {
        out = JSON.parse(init?.body as string) as Record<string, unknown>;
        return new Response("ok");
      },
    };
    const tuned = withRequestTuning(
      base as unknown as PrivateRuntimeProvider,
      parseRequestTuning({ googleTier: "flex" }),
      undefined,
      tier,
    );
    await tuned.fetcher("https://fixture.invalid", { body: JSON.stringify({ model }) });
    return out;
  };
  expect(await body("gemini-2.5-pro", "priority")).toMatchObject({ serviceTier: "priority" });
  expect(await body("gemini-2.5-pro")).toMatchObject({ serviceTier: "flex" });
  expect(await body("gemini-1.5-pro", "priority")).not.toHaveProperty("serviceTier");
});

test("a tier outside a provider's own list is not a valid tuning", () => {
  expect(parseRequestTuning({ fireworksTier: "flex" })).toBeUndefined();
  expect(parseRequestTuning({ googleTier: "standard_only" })).toBeUndefined();
  expect(tierProviderOf("generate-content")).toBe("google");
  expect(tierProviderOf("google-vertex")).toBeUndefined();
});

test("the Anthropic fast tier is a valid provider-wide tuning", () => {
  expect(parseRequestTuning({ anthropicTier: "fast" })).toEqual({ anthropicTier: "fast" });
  expect(parseRequestTuning({ anthropicTier: "priority" })).toBeUndefined();
});

test("the provider-wide fast tier is chosen for a model that takes it and refused, with a reason, for the rest", () => {
  const tuning = parseRequestTuning({ anthropicTier: "fast" });
  expect(chosenTier(tuning, "anthropic", "claude-opus-5-5")).toEqual({ tier: "fast" });
  expect(chosenTier(tuning, "anthropic", "claude-sonnet-5")).toEqual({
    refused: "claude-sonnet-5 does not take the fast tier",
  });
});
