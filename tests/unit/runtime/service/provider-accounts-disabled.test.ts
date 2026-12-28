import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, afterAll, vi } from "vitest";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { modelSummary } from "../../../../packages/runtime/src/service/provider-model-summary.ts";
import type { ProviderModelInfo } from "../../../../packages/runtime/src/providers/_shared/model-info.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(respond?: typeof fetch) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-disabled-"));
  temporaryRoots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const asked: string[] = [];
  const fetcher = async (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : String(input));
    return respond?.(input) ?? Response.json({ object: "list", data: [{ id: "listed" }] });
  };
  return { accounts: new ProviderAccounts(state, workspace, fetcher), asked };
}
const account = (provider: string) => ({
  provider,
  accountId: `${provider}-main`,
  model: chatProvider(provider)?.defaultModel ?? "",
  optionsJson: "",
});

it("a disabled provider lists no models and is not asked; an enabled one still is", async () => {
  const { accounts, asked } = setup();
  const off = accounts.saveCredential(account("groq"), "sk-live-0123456789");
  const on = accounts.saveCredential(account("deepseek"), "sk-live-9876543210");
  accounts.disabledProviders = new Set(["groq"]);
  expect(await accounts.models(off.id)).toEqual([]);
  expect(asked).toEqual([]);
  expect((await accounts.models(on.id)).map((model) => model.id)).toEqual(["listed"]);
  expect(asked).toHaveLength(1);
  expect([...accounts.disabledCredentials()]).toEqual([off.id]);
});

const model: ProviderModelInfo = {
  id: "big",
  name: "Big",
  contextWindow: 1_000_000,
  maxOutputTokens: null,
  tools: true,
  vision: null,
  reasoning: null,
  pricing: { input: 3, output: 15 },
  source: "provider-list",
};

it("on a provider without a long-context beta the standard window is its own limit, any value up to it is taken and above it refused", () => {
  const within = modelSummary(model, { big: 1_000_000 });
  expect(within.chosenContextWindow).toBe(1_000_000);
  expect(within.fullWindowInputUsd).toBe(3);
  expect(within.contextWindowRefused).toBeUndefined();
  expect(within.contextWindowOptions).toEqual([
    expect.objectContaining({ tokens: 1_000_000, standard: true, inputPricePerMTok: 3 }),
  ]);
  // A smaller value is the cheaper-compaction case and keeps the standard price.
  const smaller = modelSummary(model, { big: 400_000 });
  expect(smaller.chosenContextWindow).toBe(400_000);
  expect(smaller.fullWindowInputUsd).toBeCloseTo(1.2);
  expect(smaller.contextWindowRefused).toBeUndefined();
  const above = modelSummary(model, { big: 2_000_000 });
  expect(above.chosenContextWindow).toBeUndefined();
  expect(above.contextWindowRefused).toMatch(/more than the 1000000/u);
  const none = modelSummary(model, {});
  expect(none.chosenContextWindow).toBeUndefined();
  expect(none.contextWindowRefused).toBeUndefined();
});

it("on Anthropic's own account 200k is standard; a window between it and the maximum is the extended one, a larger one is refused", () => {
  const anthropic = { provider: "anthropic" as const, tuning: undefined };
  const between = modelSummary(model, { big: 500_000 }, anthropic);
  expect(between.chosenContextWindow).toBe(500_000);
  expect(between.contextWindowWarning).toMatch(/2x/u);
  expect(between.fullWindowInputUsd).toBeCloseTo(3);
  const above = modelSummary(model, { big: 2_000_000 }, anthropic);
  expect(above.chosenContextWindow).toBeUndefined();
  expect(above.contextWindowRefused).toMatch(/more than the 1000000/u);
  // With no reported maximum there is nothing to check a larger window against.
  const unknown = modelSummary({ ...model, contextWindow: null }, { big: 1_000_000 }, anthropic);
  expect(unknown.contextWindowRefused).toMatch(/no larger window/u);
  expect(
    modelSummary({ ...model, contextWindow: null }, { big: 150_000 }, anthropic),
  ).toMatchObject({
    chosenContextWindow: 150_000,
  });
});

it("a model lists the windows it offers with prices, and a chosen long window carries its warning", () => {
  const anthropic = { provider: "anthropic" as const, tuning: undefined };
  const options = modelSummary(model, {}, anthropic).contextWindowOptions;
  expect(options?.map((option) => option.tokens)).toEqual([200_000, 1_000_000]);
  expect(options?.[0]).toMatchObject({ standard: true, inputPricePerMTok: 3, verified: true });
  expect(options?.[1]).toMatchObject({
    standard: false,
    inputPricePerMTok: 6,
    outputPricePerMTok: 22.5,
    verified: false,
  });
  expect(modelSummary(model, {}, anthropic).contextWindowWarning).toBeUndefined();
  const chosen = modelSummary(model, { big: 1_000_000 }, anthropic);
  expect(chosen.contextWindowWarning).toMatch(/2x/u);
  expect(chosen.fullWindowInputUsd).toBe(6);
  expect(modelSummary(model, { big: 200_000 }, anthropic).contextWindowWarning).toBeUndefined();
  const small = modelSummary({ ...model, contextWindow: 128_000, pricing: null }, {});
  expect(small.contextWindowOptions).toEqual([
    expect.objectContaining({ tokens: 128_000, inputPricePerMTok: null, verified: false }),
  ]);
  expect(modelSummary({ ...model, contextWindow: null }, {}).contextWindowOptions).toBeUndefined();
});

const listingWithDifferentLimits = async (input: string | URL | Request) => {
  const groq = String(input instanceof Request ? input.url : input).includes("groq");
  return Response.json({
    object: "list",
    data: [{ id: "shared", context_window: groq ? 200_000 : 50_000, supports_image_input: groq }],
  });
};

it("two providers listing the same model id keep their own window and image support", async () => {
  const { accounts } = setup(listingWithDifferentLimits);
  for (const provider of ["groq", "deepseek"])
    await accounts.models(accounts.saveCredential(account(provider), "sk-live-0123456789").id);
  expect(accounts.supportedWindow("groq", "shared")).toBe(200_000);
  expect(accounts.supportedWindow("deepseek", "shared")).toBe(50_000);
  expect(accounts.readsImages("groq", "shared")).toBe(true);
  expect(accounts.readsImages("deepseek", "shared")).toBe(false);
});

it("a failed model listing is asked for again after some minutes, not on every turn", async () => {
  vi.useFakeTimers();
  try {
    let down = true;
    const { accounts, asked } = setup(async () => {
      if (down) throw new Error("offline");
      return Response.json({ object: "list", data: [{ id: "shared", context_window: 50_000 }] });
    });
    const { id } = accounts.saveCredential(account("groq"), "sk-live-0123456789");
    await accounts.learnWindow(id, "shared");
    await accounts.learnWindow(id, "shared");
    expect(asked).toHaveLength(1);
    down = false;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await accounts.learnWindow(id, "shared");
    expect(accounts.supportedWindow("groq", "shared")).toBe(50_000);
  } finally {
    vi.useRealTimers();
  }
});
