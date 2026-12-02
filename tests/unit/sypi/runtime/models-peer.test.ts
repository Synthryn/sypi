import { describe, expect, it } from "vitest";
import type { ProviderAuthRequest } from "../../../../packages/protocol/src/provider-auth-contract.ts";
import { peerModels, type ModelsPeer } from "../../../../apps/sypi/src/runtime/models-peer.ts";
import type { ProviderEntry } from "../../../../apps/sypi/src/runtime/models.ts";

const provider: ProviderEntry = {
  id: "lm-studio",
  flow: "keyless",
  label: "LM Studio (local)",
  requires: [],
  secretOptional: true,
  accounts: [],
};
const account = {
  provider: "lm-studio",
  accountId: "default",
  model: "loaded-model",
  optionsJson: "",
};

/** A runtime that stores accounts and binds the profile only when asked; `bound` starts the profile on a model. */
function runtime(bound: boolean) {
  const accounts: { id: string; provider: string; accountId: string; model: string }[] = [];
  const bindings: string[] = [];
  let selected = bound;
  const peer: ModelsPeer = {
    providerAuth: (request: ProviderAuthRequest) => {
      if (request.action === "api-key") {
        accounts.push({ id: "cred-1", ...request.account });
      }
      if (request.action === "use-model") {
        return Promise.resolve({
          accounts: [],
          providers: [],
          selected: { credentialReference: request.credentialId, modelReference: request.model },
        });
      }
      return Promise.resolve({
        providers: [],
        accounts: accounts.map((entry) => ({ ...entry, billing: "API billing" as const })),
      });
    },
    listProviderBindings: () =>
      Promise.resolve(
        selected ? [{ credentialReference: "cred-0", modelReference: "m", model: "old" }] : [],
      ),
    loadDraft: () =>
      Promise.resolve({
        sections: {
          authReferences: {
            values: selected ? { credentialReference: "cred-0", modelReference: "m" } : {},
          },
        },
      }),
    selectProviderBinding: (_profile, credential, model) => {
      bindings.push(`${credential}/${model}`);
      selected = true;
      return Promise.resolve({});
    },
    saveDraft: () => Promise.resolve({ status: "saved" }),
  };
  return { source: peerModels(peer, () => "profile-1"), bindings };
}

describe("signing in through the runtime", () => {
  it("makes the account's model the profile's when the profile had none", async () => {
    const { source, bindings } = runtime(false);
    expect(await source.apiKey(provider, account, "")).toEqual({ ok: true });
    expect(bindings).toEqual(["cred-1/loaded-model"]);
  });

  it("leaves a profile that already has a model on it", async () => {
    const { source, bindings } = runtime(true);
    expect(await source.apiKey(provider, account, "")).toEqual({ ok: true });
    expect(bindings).toEqual([]);
  });
});

describe("listing models", () => {
  it("includes the model an account is bound to when the host's listing omits it", async () => {
    const peer: ModelsPeer = {
      providerAuth: (request: ProviderAuthRequest) =>
        Promise.resolve({
          providers: [],
          accounts: [
            {
              id: "cred-1",
              provider: "lm-studio",
              accountId: "default",
              model: "fake-model",
              billing: "API billing" as const,
            },
          ],
          ...(request.action === "models"
            ? {
                models: [
                  {
                    id: "llama-3-8b",
                    name: "Llama 3 8B",
                    contextWindow: null,
                    maxOutputTokens: null,
                    tools: null,
                    vision: null,
                    reasoning: null,
                    pricing: null,
                  },
                ],
              }
            : {}),
        }),
      listProviderBindings: () =>
        Promise.resolve([
          { credentialReference: "cred-1", modelReference: "m", model: "fake-model" },
        ]),
      loadDraft: () =>
        Promise.resolve({
          sections: {
            authReferences: { values: { credentialReference: "cred-1", modelReference: "m" } },
          },
        }),
      selectProviderBinding: () => Promise.resolve({}),
      saveDraft: () => Promise.resolve({ status: "saved" }),
    };
    const listing = await peerModels(peer, () => "profile-1").models();
    if (!listing.ok) throw new Error(listing.reason);
    expect(listing.models.map((model) => model.name)).toEqual(["Llama 3 8B", "fake-model"]);
    expect(listing.current).toBe("cred-1/fake-model");
  });
});
