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

const summary = (model: string) => ({
  id: model,
  name: model,
  model,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  reasoning: null,
  pricing: null,
});

/** A runtime that stores accounts and binds the profile only when asked; `bound` starts the profile on a model. */
function runtime(bound: boolean, listed: readonly string[] = []) {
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
        ...(listed.length === 0 ? {} : { models: listed.map(summary) }),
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
    selectedSession: () => undefined,
    selectSessionModel: () => Promise.resolve({}),
    saveSessionModelDefault: () => Promise.resolve({}),
  };
  return { source: peerModels(peer, () => "profile-1"), bindings };
}

describe("signing in through the runtime", () => {
  it("makes the account's model the profile's when the profile had none", async () => {
    const { source, bindings } = runtime(false);
    expect(await source.apiKey(provider, account, "")).toEqual({ ok: true });
    expect(bindings).toEqual(["cred-1/loaded-model"]);
  });

  it("starts no profile on a listed model nobody chose", async () => {
    const { source, bindings } = runtime(false, ["first-listed", "second-listed"]);
    const signedIn = await source.apiKey(provider, { ...account, model: "" }, "");
    expect(signedIn).toMatchObject({ ok: true });
    expect("start" in signedIn ? signedIn.start : undefined).toBeUndefined();
    expect(bindings).toEqual([]);
  });

  it("leaves a profile that already has a model on it", async () => {
    const { source, bindings } = runtime(true);
    expect(await source.apiKey(provider, account, "")).toEqual({ ok: true });
    expect(bindings).toEqual([]);
  });
});

/** A runtime with no catalogue hosts: a subscription account appears once `finish` completes. */
function subscriptionRuntime(providerId: string) {
  const begun: unknown[] = [];
  let signedIn = false;
  const listed = [
    { id: "live-model-new", name: "Live New" },
    { id: "live-model-old", name: "Live Old" },
  ].map((model) => ({
    ...model,
    contextWindow: null,
    maxOutputTokens: null,
    tools: null,
    vision: null,
    reasoning: null,
    pricing: null,
  }));
  const peer: ModelsPeer = {
    providerAuth: (request: ProviderAuthRequest) => {
      if (request.action === "begin") {
        begun.push(request.account);
        return Promise.resolve({
          providers: [],
          accounts: [],
          challenge: {
            loginId: "login-1",
            url: "https://auth.example/authorize",
            callbackListening: false,
          },
        });
      }
      if (request.action === "finish") signedIn = true;
      return Promise.resolve({
        providers: [],
        catalogue: [],
        accounts: signedIn
          ? [
              {
                id: "cred-sub",
                provider: providerId,
                accountId: "main",
                model: "live-model-new",
                billing: "subscription" as const,
              },
            ]
          : [],
        ...(request.action === "models" && request.credentialId === "cred-sub"
          ? { models: listed }
          : {}),
      });
    },
    listProviderBindings: () => Promise.resolve([]),
    loadDraft: () => Promise.resolve({ sections: { authReferences: { values: {} } } }),
    selectProviderBinding: () => Promise.resolve({}),
    saveDraft: () => Promise.resolve({ status: "saved" }),
    selectedSession: () => undefined,
    selectSessionModel: () => Promise.resolve({}),
    saveSessionModelDefault: () => Promise.resolve({}),
  };
  return { source: peerModels(peer, () => "profile-1"), begun };
}
describe("subscription sign-in", () => {
  for (const id of ["anthropic", "openai-codex"]) {
    it(`offers ${id}'s live-listed models once signed in, and no model list before`, async () => {
      const { source, begun } = subscriptionRuntime(id);
      const before = await source.providers();
      if (!before.ok) throw new Error(before.reason);
      const entries = before.providers.filter((entry) => entry.id === id);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry.models).toBeUndefined();
        expect(entry.modelAfterSignIn).toBe(true);
      }
      const [entry] = entries;
      if (entry === undefined) throw new Error("no subscription entry");
      const started = await source.begin(entry, { accountId: "main", model: "", optionsJson: "" });
      expect(started.ok).toBe(true);
      // The sign-in names no model; the runtime starts the account on the provider's default.
      expect(begun).toEqual([expect.objectContaining({ provider: id, model: "" })]);
      expect(await source.finish("login-1", "the-code")).toMatchObject({ ok: true });
      const listing = await source.models();
      if (!listing.ok) throw new Error(listing.reason);
      expect(listing.models.map((model) => model.model)).toEqual([
        "live-model-new",
        "live-model-old",
      ]);
    });
  }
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
      selectedSession: () => undefined,
      selectSessionModel: () => Promise.resolve({}),
      saveSessionModelDefault: () => Promise.resolve({}),
    };
    const listing = await peerModels(peer, () => "profile-1").models();
    if (!listing.ok) throw new Error(listing.reason);
    expect(listing.models.map((model) => model.name)).toEqual(["Llama 3 8B", "fake-model"]);
    expect(listing.current).toBe("cred-1/fake-model");
  });
});

describe("listing models that time out", () => {
  it("still lists the account's bound model, beside the failure", async () => {
    const peer: ModelsPeer = {
      providerAuth: (request: ProviderAuthRequest) =>
        request.action === "models"
          ? Promise.reject(new Error("Request timed out"))
          : Promise.resolve({
              providers: [],
              accounts: [
                {
                  id: "cred-1",
                  provider: "lm-studio",
                  accountId: "default",
                  model: "loaded-model",
                  billing: "API billing" as const,
                },
              ],
            }),
      listProviderBindings: () => Promise.resolve([]),
      loadDraft: () => Promise.resolve({ sections: { authReferences: { values: {} } } }),
      selectProviderBinding: () => Promise.resolve({}),
      saveDraft: () => Promise.resolve({ status: "saved" }),
      selectedSession: () => undefined,
      selectSessionModel: () => Promise.resolve({}),
      saveSessionModelDefault: () => Promise.resolve({}),
    };
    const listing = await peerModels(peer, () => "profile-1").models();
    if (!listing.ok) throw new Error(listing.reason);
    expect(listing.models.map((model) => model.model)).toEqual(["loaded-model"]);
    expect(listing.failures).toEqual([
      expect.objectContaining({ credentialId: "cred-1", reason: "Request timed out" }),
    ]);
  });
});

function sessionPeer(own?: { credentialReference: string; modelReference: string }) {
  const calls: string[] = [];
  const peer: ModelsPeer = {
    listProviderBindings: () =>
      Promise.resolve([
        { credentialReference: "cred-1", modelReference: "m-own", model: "own" },
        { credentialReference: "cred-1", modelReference: "m-profile", model: "profile" },
        { credentialReference: "cred-1", modelReference: "m-other", model: "other" },
      ]),
    loadDraft: () =>
      Promise.resolve({
        sections: {
          authReferences: {
            values: { credentialReference: "cred-1", modelReference: "m-profile" },
          },
        },
      }),
    selectProviderBinding: () => {
      calls.push("profile");
      return Promise.resolve({});
    },
    saveDraft: () => Promise.resolve({ status: "saved" }),
    selectedSession: () => ({ id: "s1", ...(own === undefined ? {} : { model: own }) }),
    selectSessionModel: (id, _credential, model) => {
      calls.push(`session ${id} ${model}`);
      return Promise.resolve({});
    },
    saveSessionModelDefault: (id) => {
      calls.push(`default ${id}`);
      return Promise.resolve({});
    },
  };
  return { source: peerModels(peer, () => "profile-1"), calls };
}

describe("choosing a model in a session", () => {
  const entry = {
    key: "cred-1/other",
    credentialId: "cred-1",
    model: "other",
  } as unknown as Parameters<ReturnType<typeof peerModels>["select"]>[0];
  it("changes the session alone, and the profile only when asked", async () => {
    const alone = sessionPeer();
    await alone.source.select(entry, undefined, false);
    expect(alone.calls).toEqual(["session s1 m-other"]);
    const saved = sessionPeer();
    await saved.source.select(entry, undefined, true);
    expect(saved.calls).toEqual(["session s1 m-other", "default s1"]);
  });

  it("reports the session's own model, not the profile's, and saves it on request", async () => {
    const own = sessionPeer({ credentialReference: "cred-1", modelReference: "m-own" });
    expect(await own.source.current()).toBe("own");
    expect(await own.source.saveAsDefault()).toEqual({ ok: true });
    expect(own.calls).toEqual(["default s1"]);
    const following = sessionPeer();
    expect(await following.source.current()).toBe("profile");
    expect(await following.source.saveAsDefault()).toEqual({ ok: true });
    expect(following.calls).toEqual([]);
  });
});

describe("the providers file through the runtime", () => {
  const status = { enabled: true, path: "/p.json", loaded: ["lab"], problems: ["entry 2: no url"] };
  const peerWith = (seen: ProviderAuthRequest[]): ModelsPeer =>
    ({
      providerAuth: (request: ProviderAuthRequest) => {
        seen.push(request);
        return Promise.resolve({ providers: [], accounts: [], customFile: status });
      },
    }) as unknown as ModelsPeer;

  it("carries the file state of the provider list and sends the chosen operation", async () => {
    const seen: ProviderAuthRequest[] = [];
    const source = peerModels(peerWith(seen), () => undefined);
    const listing = await source.providers();
    expect(listing.ok && listing.customFile).toEqual(status);
    expect(await source.customFile?.("reload")).toEqual({ ok: true, state: status });
    expect(seen.at(-1)).toEqual({ action: "custom-file", operation: "reload" });
  });

  it("says so when the runtime answers without the file state", async () => {
    const source = peerModels(
      { providerAuth: () => Promise.resolve({ providers: [], accounts: [] }) } as never,
      () => undefined,
    );
    expect(await source.customFile?.("status")).toMatchObject({ ok: false });
  });
});
