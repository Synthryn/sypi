import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type {
  LoginChallenge,
  ModelsSource,
  ProviderEntry,
  SignInAccount,
} from "../../runtime/models.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../session-commands/model.ts";

export interface LoginState {
  readonly stage: "closed" | "providers" | "form" | "challenge" | "done";
  readonly providers: readonly ProviderEntry[];
  readonly storageWarning: string | undefined;
  readonly provider: ProviderEntry | undefined;
  readonly accountId: string;
  readonly model: string;
  readonly options: string;
  /** Values of the `route.*` settings the provider asks for, by setting name. */
  readonly settings: Readonly<Record<string, string>>;
  /** How many characters the key has so far; the key itself never enters this state. */
  readonly secretLength: number;
  /** What was pasted back from a browser sign-in. */
  readonly code: string;
  readonly challenge: LoginChallenge | undefined;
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
  options: "",
  settings: {},
  secretLength: 0,
  code: "",
  challenge: undefined,
  busy: false,
  error: undefined,
  message: undefined,
};

export type LoginField = "accountId" | "model" | "options" | "code";

const ROUTE = "route.";
/** The `route.*` settings a provider asks for one by one; null when it takes a JSON document. */
export function routeSettingsOf(provider: ProviderEntry | undefined): string[] | null {
  const requires = provider?.requires ?? [];
  return requires.length > 0 && requires.every((name) => name.startsWith(ROUTE))
    ? requires.map((name) => name.slice(ROUTE.length))
    : null;
}

export interface Login {
  readonly state: Store<LoginState>;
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
  /** One of the provider's named `route.*` settings. */
  setSetting(name: string, value: string): void;
  /** The text of the masked key field after an edit; the new key is worked out from the masks. */
  editSecret(shown: string): void;
  /** The masked field has drawn the latest key; later edits are read against it. */
  settled(): void;
  /** Begin the sign-in, or store the key, for the form as filled in. */
  submit(): Promise<void>;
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
  /** The key as of the last time the field drew it, which is what the field's mask characters stand for. */
  let base = "";
  let afterDone: (() => void) | undefined;
  const forget = (): void => {
    secret = "";
    base = "";
  };
  const account = (): SignInAccount => {
    const { accountId, model, options, settings, provider } = state.get();
    const named = routeSettingsOf(provider);
    return {
      accountId,
      model,
      optionsJson:
        named === null
          ? options
          : JSON.stringify({
              route: Object.fromEntries(named.map((name) => [name, (settings[name] ?? "").trim()])),
            }),
    };
  };
  const finished = (message: string, signedIn = false): void => {
    forget();
    if (signedIn) deps.signedIn?.(message);
    state.set({ ...CLOSED, stage: "done", message });
    const next = afterDone;
    afterDone = undefined;
    if (next !== undefined) {
      state.set(CLOSED);
      next();
    }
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

  const login: Login = {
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
        accountId: config.defaultAccount,
        model: config.signInModels[provider.id] ?? "",
        options: "",
        settings: {},
        secretLength: 0,
        code: "",
        challenge: undefined,
        busy: false,
        error: undefined,
      });
    },
    setField: (field, value) =>
      patch({ [field]: value.replaceAll("\n", ""), error: undefined } as Partial<LoginState>),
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
      patch({ secretLength: secret.length, error: undefined });
    },
    settled() {
      base = secret;
    },
    async submit() {
      const { provider, model, busy } = state.get();
      const config = deps.config();
      if (provider === undefined || busy) return;
      if (model === "") {
        patch({ error: config.modelRequired });
        return;
      }
      const takesKey = provider.flow === "api-key" || provider.flow === "cloud";
      if (takesKey && secret === "" && !provider.secretOptional) {
        patch({ error: config.keyRequired });
        return;
      }
      patch({ busy: true, error: undefined });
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
      patch({ stage: "challenge", challenge, busy: provider.flow === "device-code" });
      if (provider.flow === "device-code") await waitForDevice(provider, challenge);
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
    async signOut(credentialId, provider) {
      const result = await deps.source.signOut(credentialId);
      if (result.ok) finished(fill(deps.config().signedOutDone, { provider: provider.label }));
      else patch({ stage: "done", error: result.reason });
    },
  };
  return login;
}
