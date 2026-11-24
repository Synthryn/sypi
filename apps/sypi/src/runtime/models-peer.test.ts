import { describe, expect, it } from "vitest";
import type { ProviderAuthRequest } from "../../../../packages/protocol/src/provider-auth-contract.ts";
import { peerModels, type ModelsPeer } from "./models-peer.ts";
import type { ProviderEntry } from "./models.ts";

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
