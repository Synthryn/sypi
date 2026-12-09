import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type {
  AgentDisclosure,
  LoginChallenge,
  ModelsSource,
  ProviderEntry,
  SignInAccount,
} from "../../runtime/models.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import { createAgentMaintenance } from "./login-agent.ts";
import { createCustomFile, type CustomFile } from "./login-custom-file.ts";
import { freeLabel, remoteOrigin, routeSettingsOf } from "./login-route.ts";

export interface LoginState {
  readonly stage: "closed" | "providers" | "form" | "challenge" | "done";
  readonly providers: readonly ProviderEntry[];
  readonly storageWarning: string | undefined;
  readonly provider: ProviderEntry | undefined;
  readonly accountId: string;
  readonly model: string;
  /** Whether the list the model is chosen from is showing. */
  readonly choosingModel: boolean;
  readonly options: string;
  /** Values of the `route.*` settings the provider asks for, by setting name. */
  readonly settings: Readonly<Record<string, string>>;
  /** The remote origin the person is being asked to allow; the form waits behind the card. */
  readonly confirm: string | undefined;
  /** The remote origin the person allowed for this form. */
  readonly confirmed: string;
  /** How many characters the key has so far; the key itself never enters this state. */
  readonly secretLength: number;
  /** What was pasted back from a browser sign-in. */
  readonly code: string;
  readonly challenge: LoginChallenge | undefined;
  /** The release of a provider's agent program waiting for the person's approval to be installed. */
  readonly install: AgentDisclosure | undefined;
  /** Whether approving the shown release is an update of an agent already installed. */
  readonly updating: boolean;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly message: string | undefined;
}

const CLOSED: LoginState = {
  stage: "closed",
  providers: [],
  storageWarning: undefined,
  provider: undefined,
  accountId: "",
  model: "",
  choosingModel: false,
  options: "",
  settings: {},
  confirm: undefined,
  confirmed: "",
  secretLength: 0,
  code: "",
  challenge: undefined,
  install: undefined,
  updating: false,
  busy: false,
  error: undefined,
  message: undefined,
};

export type LoginField = "accountId" | "model" | "options" | "code";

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
  /** Leave the finished sign-in: for the caller's own next step, or the provider list to sign in to another. */
  proceed(): Promise<void>;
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
  const finished = (message: string, signedIn = false): void => {
    forget();
    if (signedIn) deps.signedIn?.(message);
    state.set({ ...CLOSED, stage: "done", message });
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
      const listing = await deps.source.providers();
      if (!listing.ok) return { ok: false, reason: listing.reason };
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
        accountId: freeLabel(config.signInAccounts[provider.id] ?? config.defaultAccount, provider),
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
    async proceed() {
      const next = afterDone;
      afterDone = undefined;
      if (next === undefined) {
        // No caller waits: back to the providers, to sign in to another one.
        const opened = await login.open();
        if (!opened.ok) patch({ error: opened.reason });
        return;
      }
      state.set(CLOSED);
      next();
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
      if (model === "" && !agent) {
        patch({ error: config.modelRequired });
        return;
      }
      const takesKey = provider.flow === "api-key" || provider.flow === "cloud";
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
          finished(fill(done, { provider: provider.label }), true);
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
