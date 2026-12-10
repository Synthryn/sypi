import type { ModelControls } from "../../../../packages/protocol/src/model-controls.ts";
import type {
  ProviderAccountStatus,
  ProviderAuthRequest,
  ProviderAuthResult,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";
import type { ControlResult } from "./control.ts";
import type { ModelEntry, ModelsSource, ProviderEntry, SignedInAccount } from "./models.ts";
import {
  FLOW_OF,
  SUBSCRIPTIONS,
  boundModel,
  entryOf,
  loginFlow,
  providerLabel,
} from "./models-catalogue.ts";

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
  /** The selected session and the model it chose over its profile's, when it did. */
  selectedSession():
    | {
        readonly id: string;
        readonly model?: {
          readonly credentialReference: string;
          readonly modelReference: string;
          readonly modelControls?: string;
        };
      }
    | undefined;
  selectSessionModel(
    sessionId: string,
    credentialReference: string,
    modelReference: string,
    controls?: { effort?: string; thinking?: "on" | "off"; budget?: number },
  ): Promise<unknown>;
  saveSessionModelDefault(sessionId: string): Promise<unknown>;
}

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
  /** The references the session runs on: its own model when it chose one, else the profile's. */
  const currentReferences = async (): Promise<Readonly<Record<string, unknown>> | undefined> => {
    const own = peer.selectedSession()?.model;
    if (own !== undefined) return own;
    const id = profileId();
    if (id === undefined) return undefined;
    return (await peer.loadDraft(id)).sections.authReferences.values;
  };
  /** The `key` of the model the session runs on, found through the bindings the runtime lists. */
  const currentBinding = async () => {
    const values = await currentReferences();
    if (values === undefined) return undefined;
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
  /** The references `selectProviderBinding` takes for a model of an account; the runtime binds it when it was not yet. */
  const refsOf = async (credentialId: string, model: string) => {
    const known = (await peer.listProviderBindings()).find(
      (binding) => binding.credentialReference === credentialId && binding.model === model,
    );
    const refs = known ?? (await auth({ action: "use-model", credentialId, model })).selected;
    if (refs === undefined) throw new Error("the runtime named no binding");
    return refs;
  };
  const bind = async (
    credentialId: string,
    model: string,
    controls: ModelControls | undefined,
    asDefault: boolean,
    /** Adopting an account's model for a profile that had none: the profile changes, the session follows it. */
    profileOnly = false,
  ): Promise<ControlResult> => {
    const id = profileId();
    if (id === undefined) return { ok: false, reason: "no profile is open" };
    try {
      const refs = await refsOf(credentialId, model);
      const session = profileOnly ? undefined : peer.selectedSession();
      if (session === undefined) {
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
      }
      await peer.selectSessionModel(
        session.id,
        refs.credentialReference,
        refs.modelReference,
        controls,
      );
      if (asDefault) await peer.saveSessionModelDefault(session.id);
      return { ok: true };
    } catch (error) {
      return refused(error);
    }
  };
  const source: ModelsSource = {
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
            ...(await auth({ action: "models", credentialId: account.id })),
          })),
        );
        const models: ModelEntry[] = [];
        const failures: { provider: string; reason: string }[] = [];
        const narrowed: { provider: string; notice: string; models: string[] }[] = [];
        results.forEach((result, at) => {
          const account = listed.accounts[at];
          if (account === undefined) return;
          if (result.status === "fulfilled") {
            const listedModels = result.value.models ?? [];
            for (const model of listedModels) models.push(entryOf(account, model, catalogue));
            if (result.value.narrowed !== undefined)
              narrowed.push({
                provider: providerLabel(catalogue, account.provider, account.billing),
                ...result.value.narrowed,
              });
            // A host lists what it serves by default; the model this account is bound to may not be there.
            if (!listedModels.some((model) => model.id === account.model))
              models.push(entryOf(account, boundModel(account.model), catalogue));
          } else {
            failures.push({
              provider: providerLabel(catalogue, account.provider, account.billing),
              reason: reasonOf(result.reason),
            });
          }
        });
        const current = await currentKey();
        return { ok: true, models, current, failures, ...(narrowed.length > 0 && { narrowed }) };
      } catch (error) {
        return refused(error);
      }
    },
    select: (entry, controls, asDefault) =>
      bind(entry.credentialId, entry.model, controls, asDefault),
    async saveAsDefault() {
      const session = peer.selectedSession();
      if (session === undefined) return { ok: false, reason: "no session is open" };
      if (session.model === undefined) return { ok: true }; // it already runs on the profile's model
      try {
        await peer.saveSessionModelDefault(session.id);
        return { ok: true };
      } catch (error) {
        return refused(error);
      }
    },
    async refs(entry) {
      try {
        const { credentialReference, modelReference } = await refsOf(
          entry.credentialId,
          entry.model,
        );
        return { ok: true, credential: credentialReference, model: modelReference };
      } catch (error) {
        return refused(error);
      }
    },
    async controls() {
      try {
        const raw = (await currentReferences())?.["modelControls"];
        return typeof raw === "string" ? (JSON.parse(raw) as ModelControls) : undefined;
      } catch {
        return undefined;
      }
    },
    async providers() {
      try {
        const listed = await auth({ action: "list" });
        const catalogue = listed.catalogue ?? [];
        const activeCredential = (await currentBinding().catch(() => undefined))
          ?.credentialReference;
        const accountsOf = (id: string, billing: ProviderAccountStatus["billing"]) =>
          listed.accounts
            .filter((account) => account.provider === id && account.billing === billing)
            .map(
              (account): SignedInAccount => ({
                credentialId: account.id,
                accountId: account.accountId,
                model: account.model,
                billing: account.billing,
                ...(account.id === activeCredential ? { active: true } : {}),
                ...(account.confirmed === undefined ? {} : { confirmed: account.confirmed }),
              }),
            );
        const providers: ProviderEntry[] = SUBSCRIPTIONS.map((entry) => ({
          id: entry.id,
          flow: "oauth",
          label: entry.label,
          requires: [],
          secretOptional: false,
          models: entry.models,
          accounts: accountsOf(entry.id, "subscription"),
        }));
        // The browser sign-in needs a browser on this machine; the device code does not.
        const codex = SUBSCRIPTIONS.find((entry) => entry.id === "openai-codex");
        if (codex !== undefined)
          providers.push({
            id: codex.id,
            flow: "device-code",
            method: "device",
            label: `${codex.label} (device code)`,
            requires: [],
            secretOptional: false,
            models: codex.models,
            accounts: [],
          });
        for (const entry of catalogue) {
          // Only the disclosures meant for the person at sign-in; the rest of the quirks are docs.
          const notes = entry.quirks.filter((quirk) => /^(?:WARNING|HINT): /u.test(quirk));
          const base = {
            id: entry.id,
            requires: entry.requires ?? [],
            ...(entry.models === undefined ? {} : { models: entry.models }),
            ...(notes.length > 0 ? { notes } : {}),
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
        return {
          ok: true,
          providers,
          storageWarning: listed.storage?.warning,
          ...(listed.customFile === undefined ? {} : { customFile: listed.customFile }),
        };
      } catch (error) {
        return refused(error);
      }
    },
    async agent(provider, operation, approved) {
      try {
        const { agent } = await auth({
          action: "agent",
          provider: provider.id,
          operation,
          version: approved?.version ?? "",
          sha256: approved?.sha256 ?? "",
        });
        if (agent === undefined)
          return { ok: false, reason: "the runtime reported no agent state" };
        return {
          ok: true,
          state: agent.state,
          ...(agent.version === undefined ? {} : { version: agent.version }),
          ...(agent.disclosure === undefined ? {} : { disclosure: agent.disclosure }),
          ...(agent.reason === undefined ? {} : { reason: agent.reason }),
        };
      } catch (error) {
        return refused(error);
      }
    },
    async customFile(operation) {
      try {
        const { customFile } = await auth({ action: "custom-file", operation });
        if (customFile === undefined)
          return { ok: false, reason: "the runtime reported no providers file state" };
        return { ok: true, state: customFile };
      } catch (error) {
        return refused(error);
      }
    },
    async begin(provider, account) {
      try {
        const { challenge } = await auth({
          action: "begin",
          account: {
            provider: provider.id,
            ...account,
            ...(provider.method === undefined ? {} : { method: provider.method }),
          },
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
    async finish(loginId, code) {
      return adoptingModel(await done({ action: "finish", loginId, code }));
    },
    cancel: (loginId) => done({ action: "cancel", loginId }),
    async apiKey(provider, account, apiKey) {
      const request = { provider: provider.id, ...account };
      let answer: ProviderAuthResult;
      try {
        answer = await auth({ action: "api-key", account: request, apiKey });
      } catch (error) {
        return refused(error);
      }
      const saved = answer.accounts.findLast(
        (entry) => entry.provider === provider.id && entry.accountId === account.accountId,
      );
      const models =
        saved && answer.models?.map((model) => entryOf(saved, model, answer.catalogue ?? []));
      const adopted = await adoptingModel({ ok: true }, provider.id, account.accountId);
      return models?.length ? { ...adopted, models } : adopted;
    },
    signOut: (credentialId) => done({ action: "logout", credentialId }),
  };
  /**
   * A sign-in leaves a profile with no model usable at once: the account's own model becomes the
   * profile's, so the first message can be sent. A profile that already has one keeps it.
   */
  async function adoptingModel(
    signedIn: ControlResult,
    provider?: string,
    accountId?: string,
  ): Promise<ControlResult> {
    if (!signedIn.ok) return signedIn;
    try {
      if ((await currentBinding()) !== undefined) return signedIn;
      const { accounts } = await auth({ action: "list" });
      const usable = accounts.filter((account) => account.model !== undefined);
      const account =
        usable.findLast((entry) => entry.provider === provider && entry.accountId === accountId) ??
        usable.at(-1);
      if (account?.model === undefined) return signedIn;
      await bind(account.id, account.model, undefined, true, true);
    } catch {
      // Signed in all the same; the picker is the way to choose a model.
    }
    return signedIn;
  }
  return source;
}
