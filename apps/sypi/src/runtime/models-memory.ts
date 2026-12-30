import type { ModelControls } from "../../../../packages/protocol/src/model-controls.ts";
import type { ControlResult } from "./control.ts";
import type {
  ModelEntry,
  ModelsSource,
  ProviderEntry,
  SignInAccount,
  SignedInAccount,
} from "./models.ts";

export interface MemoryModelsOptions {
  /** Models by provider; a provider's models are listed once it has an account. */
  readonly models: readonly ModelEntry[];
  readonly providers: readonly ProviderEntry[];
  /** The `key` of the model the session starts on. */
  readonly current?: string;
  /** A reason to refuse each call with, by method name. */
  readonly refuse?: Partial<Record<"select" | "begin" | "finish" | "apiKey" | "signOut", string>>;
  /** How the runtime answers a provider's agent program being asked about or installed. */
  readonly agent?: ModelsSource["agent"];
}

/** What the in-memory runtime was asked, for tests to read back. */
export interface MemoryModelsLog {
  readonly selected: {
    entry: ModelEntry;
    controls: ModelControls | undefined;
    asDefault: boolean;
  }[];
  /** The models the person saved as the profile's default, by `key`. */
  readonly defaulted: string[];
  readonly keys: { provider: string; accountId: string; model: string; key: string }[];
  readonly signedOut: string[];
  readonly cancelled: string[];
  /** Ends the device sign-in that is waiting, as if the person approved the code. */
  approveDevice(): void;
}

/** Models and accounts held in this process, for the scripted fixture and tests. */
export function inMemoryModels(options: MemoryModelsOptions): ModelsSource & MemoryModelsLog {
  let providers = [...options.providers];
  let current = options.current;
  let controls: ModelControls | undefined;
  let approve: (() => void) | undefined;
  const log: Omit<MemoryModelsLog, "approveDevice"> = {
    selected: [],
    defaulted: [],
    keys: [],
    signedOut: [],
    cancelled: [],
  };
  const pending = new Map<string, { provider: ProviderEntry; account: SignInAccount }>();
  const refused = (
    name: keyof NonNullable<MemoryModelsOptions["refuse"]>,
  ): ControlResult | undefined => {
    const reason = options.refuse?.[name];
    return reason === undefined ? undefined : { ok: false, reason };
  };
  const signIn = (provider: ProviderEntry, accountId: string, model: string): void => {
    const account: SignedInAccount = {
      credentialId: `credential-${provider.id}-${accountId}`,
      accountId,
      model,
      billing:
        provider.flow === "api-key" || provider.flow === "keyless" ? "API billing" : "subscription",
    };
    providers = providers.map((entry) =>
      entry === provider || (entry.id === provider.id && entry.flow === provider.flow)
        ? { ...entry, accounts: [...entry.accounts, account] }
        : entry,
    );
  };
  return {
    ...log,
    approveDevice: () => approve?.(),
    current: () => Promise.resolve(options.models.find((model) => model.key === current)?.model),
    models() {
      const open = new Set(providers.filter((p) => p.accounts.length > 0).map((p) => p.id));
      return Promise.resolve({
        ok: true,
        models: options.models.filter((model) => open.has(model.provider)),
        current,
        failures: [],
      });
    },
    select(entry, picked, asDefault) {
      const refusal = refused("select");
      if (refusal !== undefined) return Promise.resolve(refusal);
      log.selected.push({ entry, controls: picked, asDefault });
      current = entry.key;
      controls = picked;
      return Promise.resolve({ ok: true });
    },
    saveAsDefault() {
      if (current !== undefined) log.defaulted.push(current);
      return Promise.resolve({ ok: true });
    },
    refs: (entry) =>
      Promise.resolve({ ok: true, credential: entry.credentialId, model: `ref-${entry.model}` }),
    controls: () => Promise.resolve(controls),
    ...(options.agent === undefined ? {} : { agent: options.agent }),
    providers: () => Promise.resolve({ ok: true, providers, storageWarning: undefined }),
    begin(provider, account) {
      const refusal = refused("begin");
      if (refusal !== undefined) return Promise.resolve(refusal as { ok: false; reason: string });
      const loginId = `login-${pending.size + 1}`;
      pending.set(loginId, { provider, account });
      return Promise.resolve({
        ok: true,
        challenge: {
          loginId,
          url:
            provider.flow === "device-code"
              ? "https://device.example/activate"
              : provider.flow === "agent"
                ? "https://agent.example/signin"
                : "https://auth.example/authorize?state=abc",
          ...(provider.flow === "device-code" ? { userCode: "ABCD-1234" } : {}),
        },
      });
    },
    async finish(loginId, code) {
      const refusal = refused("finish");
      const login = pending.get(loginId);
      if (refusal !== undefined) return refusal;
      if (login === undefined) return { ok: false, reason: "that sign-in expired" };
      if (login.provider.flow === "device-code" || login.provider.flow === "agent") {
        await new Promise<void>((resolve) => {
          approve = resolve;
        });
        if (!pending.has(loginId)) return { ok: false, reason: "the sign-in was cancelled" };
      } else if (code === "") return { ok: false, reason: "paste the code or the final address" };
      pending.delete(loginId);
      signIn(login.provider, login.account.accountId, login.account.model);
      return { ok: true };
    },
    cancel(loginId) {
      log.cancelled.push(loginId);
      pending.delete(loginId);
      approve?.();
      return Promise.resolve({ ok: true });
    },
    apiKey(provider, account, key) {
      const refusal = refused("apiKey");
      if (refusal !== undefined) return Promise.resolve(refusal);
      log.keys.push({
        provider: provider.id,
        accountId: account.accountId,
        model: account.model,
        key,
      });
      signIn(provider, account.accountId, account.model);
      // As the runtime does, the answer lists the models the provider offers the new key.
      const credentialId = `credential-${provider.id}-${account.accountId}`;
      const models = options.models
        .filter((model) => model.provider === provider.id)
        .map((model) => ({ ...model, credentialId, key: `${credentialId}/${model.model}` }));
      return Promise.resolve(
        models.length === 0
          ? { ok: true }
          : { ok: true, models, ...(account.model === "" ? {} : { start: models[0]?.key }) },
      );
    },
    signOut(credentialId) {
      const refusal = refused("signOut");
      if (refusal !== undefined) return Promise.resolve(refusal);
      log.signedOut.push(credentialId);
      providers = providers.map((entry) => ({
        ...entry,
        accounts: entry.accounts.filter((account) => account.credentialId !== credentialId),
      }));
      return Promise.resolve({ ok: true });
    },
  };
}

const demo = (
  model: string,
  name: string,
  contextWindow: number,
  efforts: string[],
): ModelEntry => ({
  key: `credential-demo/${model}`,
  credentialId: "credential-demo",
  provider: "demo",
  providerLabel: "Demo provider",
  billing: "API billing",
  model,
  name,
  contextWindow,
  maxOutputTokens: null,
  tools: true,
  vision: null,
  efforts,
  thinking: [],
  pricing: null,
});

/** The model a scripted fixture runtime answers with. */
export const FIXTURE_MODEL = "demo-large";

/** A small signed-in catalogue for the scripted fixture runtime. */
export function fixtureModels(): ModelsSource {
  return inMemoryModels({
    providers: [
      {
        id: "demo",
        flow: "api-key",
        label: "Demo provider",
        requires: [],
        secretOptional: false,
        accounts: [
          {
            credentialId: "credential-demo",
            accountId: "demo",
            model: FIXTURE_MODEL,
            billing: "API billing",
          },
        ],
      },
    ],
    models: [
      demo(FIXTURE_MODEL, "Demo Large", 200_000, ["low", "medium", "high"]),
      demo("demo-small", "Demo Small", 32_000, []),
    ],
    current: `credential-demo/${FIXTURE_MODEL}`,
  });
}
