import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseProviderAuthRequest,
  parseProviderAuthResult,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";
import { ANTHROPIC_PLAN_MODEL } from "../../../../packages/runtime/src/providers/anthropic/models.ts";
import { CODEX_PLAN_MODEL } from "../../../../packages/runtime/src/providers/openai/models.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

function accounts(): ProviderAccounts {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-model-accounts-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  return new ProviderAccounts(state, workspace, () => {
    throw new Error("no network in this test");
  });
}

const first = chatProvider("groq")?.defaultModel ?? "";
const second = "openai/gpt-oss-20b";
const input = { provider: "groq", accountId: "main", model: first, optionsJson: "" };

describe("binding a stored credential to another model", () => {
  it("adds a binding on the same credential and keeps the key", () => {
    const box = accounts();
    const saved = box.saveCredential(input, "sk-live-0123456789");
    const before = box.references();
    const chosen = box.useModel(saved.id, second);
    expect(chosen.credentialReference).toBe(saved.id);
    expect(before.map((reference) => reference.modelReference)).not.toContain(
      chosen.modelReference,
    );
    const after = box.references();
    expect(after.map((reference) => reference.modelReference)).toContain(chosen.modelReference);
    expect(box.providers().map((provider) => provider.selection.model)).toContain(second);
    expect(box.auth.accounts()).toHaveLength(1);
    expect(box.auth.accounts()[0]?.model).toBe(second);
  });

  it("refuses a model id that is not a plain token and for an unknown credential", () => {
    const box = accounts();
    const saved = box.saveCredential(input, "sk-live-0123456789");
    expect(() => box.useModel(saved.id, "two words")).toThrow("Invalid account/model metadata");
    expect(() => box.useModel("credential-missing", second)).toThrow(
      "Credential is logged out or unavailable",
    );
  });
});

describe("a subscription signed in to without a model", () => {
  it("starts on the provider's default, while a keyed host still needs a model", () => {
    const box = accounts();
    for (const [provider, plan] of [
      ["anthropic", ANTHROPIC_PLAN_MODEL],
      ["openai-codex", CODEX_PLAN_MODEL],
    ] as const) {
      const bound = box.binding({ provider, accountId: "main", model: "", optionsJson: "" });
      expect(bound.model).toBe(plan.defaultModel);
      expect(bound.model).not.toBe("");
    }
    expect(() => box.binding({ ...input, model: "" })).toThrow("Invalid account/model metadata");
  });
});

describe("the sign-in contract's model actions", () => {
  it("accepts the new requests and rejects extra fields", () => {
    expect(parseProviderAuthRequest({ action: "models", credentialId: "c" }).action).toBe("models");
    expect(
      parseProviderAuthRequest({ action: "use-model", credentialId: "c", model: "m" }).action,
    ).toBe("use-model");
    expect(() => parseProviderAuthRequest({ action: "models" })).toThrow("Invalid login request");
    expect(() =>
      parseProviderAuthRequest({ action: "use-model", credentialId: "c", model: "m", x: "y" }),
    ).toThrow("Invalid login request");
  });

  it("validates a model list and a selected binding in a result", () => {
    const base = { accounts: [], providers: [] };
    const model = {
      id: "m",
      name: "M",
      contextWindow: 1000,
      maxOutputTokens: null,
      tools: true,
      vision: null,
      reasoning: { efforts: ["low"], thinking: [] },
      pricing: { input: 1, output: 2 },
    };
    expect(parseProviderAuthResult({ ...base, models: [model] }).models).toHaveLength(1);
    expect(() => parseProviderAuthResult({ ...base, models: [{ ...model, id: 3 }] })).toThrow(
      "Invalid model list",
    );
    expect(() =>
      parseProviderAuthResult({ ...base, selected: { credentialReference: 1 } }),
    ).toThrow("Invalid model binding");
  });
});
