import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type {
  LoginChallenge,
  ModelEntry,
  ModelsSource,
  ProviderEntry,
  SignInAccount,
} from "../../runtime/models.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import { createAgentMaintenance } from "./login-agent.ts";
import { createCustomFile, type CustomFile } from "./login-custom-file.ts";
import { freeLabel, remoteOrigin, routeSettingsOf } from "./login-route.ts";
import { CLOSED, type LoginField, type LoginState } from "./login-state.ts";

export interface Login {
  readonly state: Store<LoginState>;
  /** The providers file section of the provider list. */
  readonly customFile: CustomFile;
  /**
   * Lists the providers and shows them; with `provider` (an entry id) goes straight to its form.
   * Refuses, with the runtime's reason, when the providers cannot be read. `done` runs after a
   * sign-in finished, in place of the sheet's own closing message.
   */
  open(options?: {
    readonly provider?: string;
    readonly done?: () => void;
  }): Promise<ControlResult>;
  close(): void;
  /** Back from a form or a waiting sign-in to the provider list. */
  back(): Promise<void>;
  choose(provider: ProviderEntry): void;
  setField(field: LoginField, value: string): void;
  /** Show or hide the list the sign-in's model is chosen from. */
  chooseModel(open: boolean): void;
  /** Take `model` from that list and return to the form. */
  pickModel(model: string): void;
  /** Start on one of the models the provider listed for the new key; new sessions start on it too. */
  useListed(key: string): Promise<void>;
  /** Leave the finished sign-in, for the caller's own next step when it has one. */
  proceed(): void;
  /** One of the provider's named `route.*` settings. */
  setSetting(name: string, value: string): void;
  /** The text of the masked key field after an edit; the new key is worked out from the masks. */
  editSecret(shown: string): void;
  /** Begin the sign-in, or store the key, for the form as filled in. */
  submit(): Promise<void>;
  /** Allow the remote origin the card names, then sign in. */
  allow(): Promise<void>;
  /** Dismiss the card: nothing is stored. */
  decline(): void;
  /** Install the agent release the card shows, then go on with the sign-in. */
  approveInstall(): Promise<void>;
  /** Dismiss the install card: nothing is downloaded. */
  declineInstall(): void;
  /** Look for a newer release of the provider's agent; one is shown for approval, never installed unasked. */
  updateAgent(): Promise<void>;
  /** Delete the provider's agent program; the account stays until signed out. */
  removeAgent(): Promise<void>;
  /** Complete a browser sign-in with the pasted code. */
  finish(): Promise<void>;
  signOut(credentialId: string, provider: ProviderEntry): Promise<void>;
}

/**
 * The sign-in sheet's logic: the way in each provider takes, the form, the waiting for a code or a
 * device approval, and sign-out. The key lives in this closure only, and is dropped as soon as the
 * runtime has it.
 */
export function createLogin(deps: {
  readonly source: ModelsSource;
  readonly config: () => ModelsConfig;
  /** A sign-in finished: the confirmation, for screens other than the sheet to show too. */
  readonly signedIn?: (message: string) => void;
  /** The session now uses `entry`, chosen from the models a new key listed. */
  readonly switched?: (entry: ModelEntry) => void;
}): Login {
  const state = createStore<LoginState>(CLOSED);
  const patch = (next: Partial<LoginState>): void => state.set((s) => ({ ...s, ...next }));
  let secret = "";
  /** The key as the field last showed it, which is what the field's mask characters stand for. */
  let base = "";
  let afterDone: (() => void) | undefined;
  const forget = (): void => {
    secret = "";
    base = "";
  };
  const account = (): SignInAccount => {
    const { accountId, model, options, settings, provider, confirmed } = state.get();
    const named = routeSettingsOf(provider);
    return {
      accountId,
      // An agent account takes the first model its plan offers once signed in.
      model: provider?.flow === "agent" && model === "" ? "default" : model,
      optionsJson:
        named === null
          ? options
          : JSON.stringify({
              route: Object.fromEntries(
                named.map((name) => [
                  name,
                  name === "confirm" ? confirmed : (settings[name] ?? "").trim(),
                ]),
              ),
            }),
    };
  };
  const finished = (
    message: string,
    signedIn = false,
    listed: readonly ModelEntry[] = [],
    narrowed?: string,
  ): void => {
    forget();
    if (signedIn) deps.signedIn?.(message);
    state.set({ ...CLOSED, stage: "done", message, listed, narrowed });
  };
  /** True while the sign-in this call belongs to is still the one on screen. */
  const current = (loginId: string): boolean => state.get().challenge?.loginId === loginId;

  const waitForDevice = async (
    provider: ProviderEntry,
    challenge: LoginChallenge,
  ): Promise<void> => {
    const result = await deps.source.finish(challenge.loginId, "");
    if (!current(challenge.loginId)) return;
    if (result.ok) finished(fill(deps.config().signedInDone, { provider: provider.label }), true);
    else patch({ busy: false, error: result.reason });
  };

  const agentMaintenance = createAgentMaintenance({ state, patch, finished, deps });
  const customFile = createCustomFile({
    ...deps,
    // A reloaded file can add or drop providers.
    listed: ({ providers, storageWarning }) =>
      state.get().stage === "providers" && patch({ providers, storageWarning }),
  });
  const login: Login = {
    customFile,
    state,
    async open(options = {}) {
      afterDone = options.done;
      // The sheet shows on the frame of the key that opened it; the list fills in when read.
      state.set({ ...CLOSED, stage: "providers", loading: true });
      const listing = await deps.source.providers();
      if (state.get().stage !== "providers" || !state.get().loading) return { ok: true };
      if (!listing.ok) {
        state.set(CLOSED);
        return { ok: false, reason: listing.reason };
      }
      state.set({
        ...CLOSED,
        stage: "providers",
        providers: listing.providers,
        storageWarning: listing.storageWarning,
      });
      customFile.load(listing.customFile);
      const wanted = listing.providers.find(
        (entry) =>
          `${entry.id}:${entry.flow}` === options.provider || entry.id === options.provider,
      );
      if (wanted !== undefined) login.choose(wanted);
      return { ok: true };
    },
    close() {
      const { challenge } = state.get();
      if (challenge !== undefined) void deps.source.cancel(challenge.loginId);
      forget();
      afterDone = undefined;
      state.set(CLOSED);
    },
    async back() {
      const { challenge, providers, storageWarning } = state.get();
      if (challenge !== undefined) await deps.source.cancel(challenge.loginId);
      forget();
      state.set({ ...CLOSED, stage: "providers", providers, storageWarning });
    },
    choose(provider) {
      const config = deps.config();
      forget();
      if (provider.refusal !== undefined) {
        patch({
          error: fill(config.refusal, { provider: provider.label, reason: provider.refusal }),
        });
        return;
      }
      patch({
        stage: "form",
        provider,
        // The account is named after its provider; a second one of the same provider is numbered.
        accountId: freeLabel(config.signInAccounts[provider.id] ?? provider.id, provider),
        model: config.signInModels[provider.id] ?? provider.models?.[0]?.id ?? "",
        choosingModel: false,
        options: "",
        settings:
          config.signInUrls[provider.id] === undefined
            ? {}
            : { url: config.signInUrls[provider.id] ?? "" },
        confirm: undefined,
        confirmed: "",
        secretLength: 0,
        code: "",
        challenge: undefined,
        install: undefined,
        updating: false,
        busy: false,
        error: undefined,
      });
    },
    chooseModel: (open) => patch({ choosingModel: open }),
    pickModel: (model) => patch({ model, choosingModel: false, error: undefined }),
    async useListed(key) {
      const { listed, busy } = state.get();
      const entry = listed.find((model) => model.key === key);
      if (entry === undefined || busy) return;
      patch({ picked: key, busy: true, error: undefined });
      const result = await deps.source.select(entry, undefined, true);
      if (state.get().stage !== "done") return;
      if (result.ok) deps.switched?.(entry);
      patch(result.ok ? { busy: false } : { busy: false, picked: undefined, error: result.reason });
    },
    proceed() {
      const next = afterDone;
      afterDone = undefined;
      state.set(CLOSED);
      next?.();
    },
    setField: (field, value) => patch({ [field]: value.replaceAll("\n", ""), error: undefined }),
    setSetting: (name, value) =>
      patch({
        settings: { ...state.get().settings, [name]: value.replaceAll("\n", "") },
        error: undefined,
      }),
    editSecret(shown) {
      const mask = deps.config().keyMask;
      // A mask character stands for the next character of the key as the field last showed it; any
      // other character was typed or pasted just now. Characters the edit removed are the key's last.
      let used = 0;
      let next = "";
      for (const char of shown) {
        if (char !== mask) next += char;
        else if (used < base.length) next += base[used++] ?? "";
      }
      secret = next;
      // The field redraws as one mask per character of this key, so the next edit reads against it.
      base = secret;
      patch({ secretLength: secret.length, error: undefined });
    },
    async submit() {
      const { provider, model, busy, settings, confirmed } = state.get();
      const config = deps.config();
      if (provider === undefined || busy) return;
      const agent = provider.flow === "agent";
      const takesKey = provider.flow === "api-key" || provider.flow === "cloud";
      // A key or a keyless server may leave the model open: the runtime starts on the first one it
      // lists. A subscription starts on its provider's default.
      const listsItself = takesKey || provider.flow === "keyless";
      if (model === "" && !agent && !listsItself && !provider.modelAfterSignIn) {
        patch({ error: config.modelRequired });
        return;
      }
      if (takesKey && secret === "" && !provider.secretOptional) {
        patch({ error: config.keyRequired });
        return;
      }
      const origin = remoteOrigin(provider, settings["url"]);
      if (origin !== undefined && confirmed !== origin) {
        // Any account of this provider that confirmed the origin counts: a new account added beside it trusts the same host.
        const known = provider.accounts.some((entry) => entry.confirmed === origin);
        if (!known) {
          patch({ confirm: origin, error: undefined });
          return;
        }
        patch({ confirmed: origin });
      }
      patch({ busy: true, error: undefined });
      if (agent && deps.source.agent !== undefined) {
        // Nothing is downloaded unasked: a missing agent first shows what would be installed.
        const found = await deps.source.agent(provider, "status");
        if (found.ok && found.state === "missing") {
          const shown = await deps.source.agent(provider, "disclose");
          patch(
            shown.ok && shown.disclosure !== undefined
              ? { busy: false, install: shown.disclosure }
              : { busy: false, error: shown.ok ? "the release could not be shown" : shown.reason },
          );
          return;
        }
        if (!found.ok) {
          patch({ busy: false, error: found.reason });
          return;
        }
      }
      if (takesKey || provider.flow === "keyless") {
        const key = secret;
        forget();
        const result = await deps.source.apiKey(provider, account(), key);
        if (result.ok) {
          const done = takesKey ? config.keySavedDone : config.signedInDone;
          finished(fill(done, { provider: provider.label }), true, result.models, result.narrowed);
          // Continue without a choice still leaves a model that can send: the account's, checked.
          if (result.start !== undefined) void login.useListed(result.start);
        } else patch({ busy: false, secretLength: 0, error: result.reason });
        return;
      }
      const begun = await deps.source.begin(provider, account());
      if (!begun.ok) {
        patch({ busy: false, error: begun.reason });
        return;
      }
      const { challenge } = begun;
      const waits = provider.flow === "device-code" || agent;
      patch({ stage: "challenge", challenge, busy: waits });
      if (waits) await waitForDevice(provider, challenge);
    },
    async approveInstall() {
      const { provider, install, busy } = state.get();
      if (provider === undefined || install === undefined || busy || !deps.source.agent) return;
      patch({ busy: true, error: undefined });
      const result = await deps.source.agent(provider, "install", {
        version: install.version,
        sha256: install.sha256,
      });
      if (!result.ok) {
        patch({ busy: false, error: result.reason });
        return;
      }
      // An update refused for a changed release still answers "installed", with the new disclosure.
      if (result.state !== "installed" || result.disclosure !== undefined) {
        patch({ busy: false, install: result.disclosure ?? install, error: result.reason });
        return;
      }
      const { updating } = state.get();
      patch({ install: undefined, updating: false, busy: false });
      if (updating)
        finished(
          fill(deps.config().agentUpdated, {
            provider: provider.label,
            version: result.version ?? install.version,
          }),
        );
      else await login.submit();
    },
    declineInstall() {
      patch({ install: undefined, updating: false });
    },
    async allow() {
      const { confirm } = state.get();
      if (confirm === undefined) return;
      patch({ confirmed: confirm, confirm: undefined });
      await login.submit();
    },
    decline() {
      patch({ confirm: undefined });
    },
    async finish() {
      const { challenge, provider, code, busy } = state.get();
      if (challenge === undefined || provider === undefined || busy) return;
      patch({ busy: true, error: undefined });
      const result = await deps.source.finish(challenge.loginId, code);
      if (!current(challenge.loginId)) return;
      if (result.ok) finished(fill(deps.config().signedInDone, { provider: provider.label }), true);
      else patch({ busy: false, error: result.reason });
    },
    updateAgent: () => agentMaintenance.update(),
    removeAgent: () => agentMaintenance.remove(),
    signOut: (credentialId, provider) => agentMaintenance.signOut(credentialId, provider),
  };
  return login;
}
