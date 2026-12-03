import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import {
  ProviderAccounts,
  providerCatalogue,
} from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { modelSummary } from "../../../../packages/runtime/src/service/provider-model-summary.ts";
import type { ProviderModelInfo } from "../../../../packages/runtime/src/providers/_shared/model-info.ts";

function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-disabled-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const asked: string[] = [];
  const fetcher = async (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : String(input));
    return Response.json({ object: "list", data: [{ id: "listed" }] });
  };
  return { accounts: new ProviderAccounts(state, workspace, fetcher), asked };
}
const account = (provider: string) => ({
  provider,
  accountId: `${provider}-main`,
  model: chatProvider(provider)?.models[0]?.id ?? "",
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

it("the sign-in catalogue drops the starting models of a disabled provider only", () => {
  const plain = providerCatalogue();
  const filtered = providerCatalogue([], new Set(["groq"]));
  expect(find(plain, "groq")?.models?.length).toBeGreaterThan(0);
  expect(find(filtered, "groq")?.models).toBeUndefined();
  expect(find(filtered, "deepseek")?.models).toEqual(find(plain, "deepseek")?.models);
});

const find = (list: ReturnType<typeof providerCatalogue>, id: string) =>
  list.find((entry) => entry.id === id);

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

it("a chosen window within the model's maximum is applied with its cost; above it, refused", () => {
  const within = modelSummary(model, { big: 1_000_000 });
  expect(within.chosenContextWindow).toBe(1_000_000);
  expect(within.fullWindowInputUsd).toBe(3);
  expect(within.contextWindowRefused).toBeUndefined();
  const above = modelSummary(model, { big: 2_000_000 });
  expect(above.chosenContextWindow).toBeUndefined();
  expect(above.contextWindowRefused).toMatch(/more than the 1000000/u);
  // Nothing chosen: a larger window is never turned on by itself.
  const none = modelSummary(model, {});
  expect(none.chosenContextWindow).toBeUndefined();
  expect(none.contextWindowRefused).toBeUndefined();
});
