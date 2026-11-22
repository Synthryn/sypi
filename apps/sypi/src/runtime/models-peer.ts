import type {
  ProviderAccountStatus,
  ProviderAuthRequest,
  ProviderAuthResult,
  ProviderCatalogueEntry,
  ProviderModelSummary,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";
import type { ControlResult } from "./control.ts";
import type {
  ModelEntry,
  ModelsSource,
  ProviderEntry,
  SignInFlow,
  SignedInAccount,
} from "./models.ts";

/** The part of the runtime peer the model picker and the sign-in sheet use. */
export interface ModelsPeer {
  providerAuth?(request: ProviderAuthRequest): Promise<ProviderAuthResult>;
  listProviderBindings(): Promise<
    readonly { credentialReference: string; modelReference: string; model?: string }[]
  >;
  loadDraft(profileId: string): Promise<{
    sections: { authReferences: { values: Readonly<Record<string, unknown>> } };
  }>;
  selectProviderBinding(
    profileId: string,
    credentialReference: string,
    modelReference: string,
    controls?: { effort?: string; thinking?: "on" | "off"; budget?: number },
  ): Promise<unknown>;
  saveDraft(profileId: string): Promise<{ status: string; error?: string }>;
}

/** Subscription sign-ins the runtime offers besides the catalogue's hosts. */
const SUBSCRIPTIONS: readonly { id: string; label: string }[] = [
  { id: "anthropic", label: "Anthropic subscription" },
  { id: "openai-codex", label: "OpenAI Codex subscription" },
];

const FLOW_OF: Record<Exclude<ProviderCatalogueEntry["auth"], "login">, SignInFlow> = {
  "api-key": "api-key",
  "optional-key": "api-key",
  keyless: "keyless",
  cloud: "cloud",
};

/** The sheet's flow for a provider's sign-in: a code typed at a URL, or a browser round trip. */
const loginFlow = (login: NonNullable<ProviderCatalogueEntry["login"]>): SignInFlow =>
  login === "device-code" ? "device-code" : "oauth";

const providerLabel = (
  catalogue: readonly ProviderCatalogueEntry[],
  id: string,
  billing: ProviderAccountStatus["billing"],
): string =>
  SUBSCRIPTIONS.find((entry) => entry.id === id)?.label ??
  `${catalogue.find((entry) => entry.id === id)?.label ?? id}${
    billing === "subscription" ? " subscription" : ""
  }`;

const entryOf = (
  account: ProviderAccountStatus,
  model: ProviderModelSummary,
  catalogue: readonly ProviderCatalogueEntry[],
): ModelEntry => ({
  key: `${account.id}/${model.id}`,
  credentialId: account.id,
  provider: account.provider,
  providerLabel: providerLabel(catalogue, account.provider, account.billing),
  billing: account.billing,
  model: model.id,
  name: model.name,
  contextWindow: model.contextWindow,
  maxOutputTokens: model.maxOutputTokens,
  tools: model.tools,
  vision: model.vision,
  efforts: model.reasoning?.efforts ?? [],
  thinking: model.reasoning?.thinking ?? [],
  pricing: model.pricing,
});

const reasonOf = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  // The runtime withholds details on purpose; say that plainly rather than guess a cause.
  return message === "" ? "the runtime refused the request" : message;
};

const refused = (error: unknown) => ({ ok: false as const, reason: reasonOf(error) });

/** The model picker and sign-in sheet over the runtime peer; `profileId` is the session's profile. */
export function peerModels(peer: ModelsPeer, profileId: () => string | undefined): ModelsSource {
  const auth = (request: ProviderAuthRequest): Promise<ProviderAuthResult> => {
    if (peer.providerAuth === undefined) throw new Error("this runtime has no account store");
    return peer.providerAuth(request);
  };
  const done = async (request: ProviderAuthRequest): Promise<ControlResult> => {
    try {
      await auth(request);
      return { ok: true };
    } catch (error) {
      return refused(error);
    }
  };
  /** The `key` of the model the draft selects, found through the bindings the runtime lists. */
  const currentBinding = async () => {
    const id = profileId();
    if (id === undefined) return undefined;
    const { values } = (await peer.loadDraft(id)).sections.authReferences;
    return (await peer.listProviderBindings()).find(
      (entry) =>
        entry.credentialReference === values["credentialReference"] &&
        entry.modelReference === values["modelReference"],
    );
  };
  const currentKey = async (): Promise<string | undefined> => {
    const binding = await currentBinding();
    return binding?.model === undefined
      ? undefined
      : `${binding.credentialReference}/${binding.model}`;
  };
  return {
    async current() {
      try {
        return (await currentBinding())?.model;
      } catch {
        return undefined; // the status line simply shows no model until the runtime can be asked
      }
    },
    async models() {
      try {
        const listed = await auth({ action: "list" });
        const catalogue = listed.catalogue ?? [];
        const results = await Promise.allSettled(
          listed.accounts.map(async (account) => ({
            account,
            models: (await auth({ action: "models", credentialId: account.id })).models ?? [],
          })),
        );
        const models: ModelEntry[] = [];
        const failures: { provider: string; reason: string }[] = [];
        results.forEach((result, at) => {
          const account = listed.accounts[at];
          if (account === undefined) return;
          if (result.status === "fulfilled") {
            for (const model of result.value.models)
              models.push(entryOf(account, model, catalogue));
          } else {
            failures.push({
              provider: providerLabel(catalogue, account.provider, account.billing),
              reason: reasonOf(result.reason),
            });
          }
        });
        return { ok: true, models, current: await currentKey(), failures };
      } catch (error) {
        return refused(error);
      }
    },
    async select(entry, controls, asDefault) {
      const id = profileId();
      if (id === undefined) return { ok: false, reason: "no profile is open" };
      try {
        const known = (await peer.listProviderBindings()).find(
          (binding) =>
            binding.credentialReference === entry.credentialId && binding.model === entry.model,
        );
        const refs =
          known ??
          (
            await auth({
              action: "use-model",
              credentialId: entry.credentialId,
              model: entry.model,
            })
          ).selected;
        if (refs === undefined) return { ok: false, reason: "the runtime named no binding" };
        await peer.selectProviderBinding(
          id,
          refs.credentialReference,
          refs.modelReference,
          controls,
        );
        if (!asDefault) return { ok: true };
        const saved = await peer.saveDraft(id);
        return saved.status === "saved"
          ? { ok: true }
          : { ok: false, reason: `the profile was not saved (${saved.status})` };
      } catch (error) {
        return refused(error);
      }
    },
    async providers() {
      try {
        const listed = await auth({ action: "list" });
        const catalogue = listed.catalogue ?? [];
        const accountsOf = (id: string, billing: ProviderAccountStatus["billing"]) =>
          listed.accounts
            .filter((account) => account.provider === id && account.billing === billing)
            .map(
              (account): SignedInAccount => ({
                credentialId: account.id,
                accountId: account.accountId,
                model: account.model,
                billing: account.billing,
              }),
            );
        const providers: ProviderEntry[] = SUBSCRIPTIONS.map((entry) => ({
          id: entry.id,
          flow: "oauth",
          label: entry.label,
          requires: [],
          secretOptional: false,
          accounts: accountsOf(entry.id, "subscription"),
        }));
        for (const entry of catalogue) {
          const base = {
            id: entry.id,
            requires: entry.requires ?? [],
            ...(entry.routable ? {} : { refusal: entry.refusal ?? "not available yet" }),
          };
          if (entry.auth !== "login") {
            providers.push({
              ...base,
              flow: FLOW_OF[entry.auth],
              label: entry.label,
              secretOptional: entry.auth === "keyless" || entry.auth === "optional-key",
              accounts: accountsOf(entry.id, "API billing"),
            });
          }
          if (entry.login !== undefined) {
            providers.push({
              ...base,
              flow: loginFlow(entry.login),
              label: entry.auth === "login" ? entry.label : `${entry.label} subscription`,
              secretOptional: false,
              accounts: accountsOf(entry.id, "subscription"),
            });
          }
        }
        return { ok: true, providers, storageWarning: listed.storage?.warning };
      } catch (error) {
        return refused(error);
      }
    },
    async begin(provider, account) {
      try {
        const { challenge } = await auth({
          action: "begin",
          account: { provider: provider.id, ...account },
        });
        if (challenge === undefined) return { ok: false, reason: "the runtime started no sign-in" };
        const { loginId, url, userCode } = challenge;
        return {
          ok: true,
          challenge: { loginId, url, ...(userCode === undefined ? {} : { userCode }) },
        };
      } catch (error) {
        return refused(error);
      }
    },
    finish: (loginId, code) => done({ action: "finish", loginId, code }),
    cancel: (loginId) => done({ action: "cancel", loginId }),
    apiKey: (provider, account, apiKey) =>
      done({ action: "api-key", account: { provider: provider.id, ...account }, apiKey }),
    signOut: (credentialId) => done({ action: "logout", credentialId }),
  };
}
