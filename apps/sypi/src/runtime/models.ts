import type { ContextWindowOption } from "../../../../packages/protocol/src/provider-auth-contract.ts";
import type { ModelControls } from "../../../../packages/protocol/src/model-controls.ts";
import type { ControlResult } from "./control.ts";

/** How a provider takes its credential: a browser round trip, a code typed elsewhere, or a pasted secret. */
export type SignInFlow = "oauth" | "device-code" | "api-key" | "keyless" | "cloud" | "agent";

/** One model of one signed-in account, with what the provider reported of it (`null`: not reported). */
export interface ModelEntry {
  /** Unique across the list: the credential and the model id. */
  readonly key: string;
  readonly credentialId: string;
  readonly provider: string;
  readonly providerLabel: string;
  readonly billing: "subscription" | "API billing";
  readonly model: string;
  readonly name: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly tools: boolean | null;
  readonly vision: boolean | null;
  /** Reasoning effort levels the model takes; empty when it takes none. */
  readonly efforts: readonly string[];
  /** Whether thinking can be switched `on` or `off`; empty when it cannot. */
  readonly thinking: readonly ("on" | "off")[];
  /** Token range of the thinking budget, for a model that takes one. */
  readonly budget?: { readonly min: number; readonly max: number };
  /** USD per million tokens, when the provider publishes prices; `cacheRead` is the cached-input price where one is published. */
  readonly pricing: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead?: number;
  } | null;
  /** ISO date (`YYYY-MM-DD`) the model was released, when a source said. */
  readonly releaseDate?: string;
  readonly deprecated?: true;
  /** The provider runs on this machine and takes no key (Ollama, LM Studio). */
  readonly local?: true;
  /** The provider did not list it: it is only the provider's default model. */
  readonly unlisted?: true;
  /** The windows the model offers, smallest (standard) first, with prices and notes. */
  readonly contextWindowOptions?: readonly ContextWindowOption[];
  /** The warning of the chosen window, when it has one. */
  readonly contextWindowWarning?: string;
  /** The context window the person chose for this model, when it applies. */
  readonly chosenContextWindow?: number;
  /** Input cost in USD of one request that fills the chosen window; null without a price. */
  readonly fullWindowInputUsd?: number | null;
  /** Why a chosen window is not used. */
  readonly contextWindowRefused?: string;
  /** Service tiers the model takes, with the price against standard where known; absent without any. */
  readonly tiers?: readonly { readonly id: string; readonly multiplier?: number }[];
  /** The tier a request to this model uses, when one is chosen and the model takes it. */
  readonly chosenTier?: string;
  /** Why a chosen tier is not used: the model does not take it. */
  readonly tierRefused?: string;
}

export type ModelListing =
  | {
      readonly ok: true;
      readonly models: readonly ModelEntry[];
      /** The `key` of the model the session uses; absent when none is selected. */
      readonly current: string | undefined;
      /** Accounts whose models could not be listed, with the runtime's reason. */
      readonly failures: readonly {
        readonly provider: string;
        readonly reason: string;
        /** The account whose list failed, for asking again. */
        readonly credentialId: string;
      }[];
      /** Accounts that may use fewer models than their provider serves: why, and the model ids left out. */
      readonly narrowed?: readonly {
        readonly provider: string;
        /** The provider id, which `models.providerNames` maps to a short name. */
        readonly providerId: string;
        /** The account the limit belongs to. */
        readonly credentialId: string;
        /** How many models the account itself lists, not counting the model it is bound to. */
        readonly listed: number;
        readonly notice: string;
        readonly models: readonly string[];
      }[];
    }
  | { readonly ok: false; readonly reason: string };

/** An account that is signed in. */
export interface SignedInAccount {
  readonly credentialId: string;
  readonly accountId: string;
  readonly model: string;
  readonly billing: "subscription" | "API billing";
  /** Whether the session's current model runs on this account. */
  readonly active?: boolean;
  /** The remote origin already confirmed for this account, when it has one. */
  readonly confirmed?: string;
}

/** One way to sign in to one provider (a provider with a device code and a key is two entries). */
export interface ProviderEntry {
  readonly id: string;
  /** Passed to the runtime with the account when this entry is a second way to sign in to `id`. */
  readonly method?: "device" | "long-lived" | "builder" | "google" | "github" | "idc";
  readonly flow: SignInFlow;
  readonly label: string;
  /** Account settings the runtime needs besides the key (as JSON), named by the catalogue. */
  readonly requires: readonly string[];
  /** Whether the secret may be left empty (a keyed local server, a key from the environment). */
  readonly secretOptional: boolean;
  /** Models the provider offers before any account exists, best first; the sign-in starts from one. */
  readonly models?: readonly { readonly id: string; readonly name: string }[];
  /** A subscription: signed in to before any model is named, it starts on the provider's default. */
  readonly modelAfterSignIn?: true;
  /** Present when the runtime cannot create an account for this provider yet, and why. */
  readonly refusal?: string;
  /** Sign-in disclosures from the runtime (`WARNING: …` where prompts go, `HINT: …`); shown on the form. */
  readonly notes?: readonly string[];
  readonly accounts: readonly SignedInAccount[];
}

/** What the user's providers file contributes; the shape the runtime reports. */
export interface CustomFileState {
  readonly enabled: boolean;
  readonly path: string;
  readonly loaded: readonly string[];
  readonly problems: readonly string[];
}

export type CustomFileResult =
  | { readonly ok: true; readonly state: CustomFileState }
  | { readonly ok: false; readonly reason: string };

export type ProviderListing =
  | {
      readonly ok: true;
      readonly providers: readonly ProviderEntry[];
      /** Present when no operating system secret store protects the keys. */
      readonly storageWarning: string | undefined;
      /** The providers file's state, when the runtime reports it. */
      readonly customFile?: CustomFileState;
    }
  | { readonly ok: false; readonly reason: string };

/** What the runtime needs to create the account a sign-in is for. */
export interface SignInAccount {
  readonly accountId: string;
  readonly model: string;
  /** Provider account settings as JSON; empty for the provider's defaults. */
  readonly optionsJson: string;
  /** Set when the provider entry signs in by device code though the provider also has a browser sign-in. */
  readonly method?: "device" | "long-lived" | "builder" | "google" | "github" | "idc";
}

export interface LoginChallenge {
  readonly loginId: string;
  /** Where the person goes: the sign-in page, or the page that takes the device code. */
  readonly url: string;
  /** Set for a device sign-in: the code the person types at `url`. */
  readonly userCode?: string;
}

/** What the person is told before a provider's own agent program is downloaded and run. */
export interface AgentDisclosure {
  readonly version: string;
  readonly platform: string;
  readonly sourceUrl: string;
  readonly registryUrl: string;
  readonly sizeBytes: number | null;
  readonly sha256: string;
  readonly verification: string;
  readonly location: string;
  readonly license: string;
  readonly runs: string;
  readonly executes: string;
}

export type AgentResult =
  | {
      readonly ok: true;
      readonly state: "missing" | "installed";
      readonly version?: string;
      /** Present when the release was shown and still needs the person's approval. */
      readonly disclosure?: AgentDisclosure;
      readonly reason?: string;
    }
  | { readonly ok: false; readonly reason: string };

export type BeginResult =
  | { readonly ok: true; readonly challenge: LoginChallenge }
  | { readonly ok: false; readonly reason: string };

export type KeyResult = ControlResult & {
  readonly models?: readonly ModelEntry[];
  /** Why the account lists fewer models than the provider serves, when it does. */
  readonly narrowed?: string | undefined;
  /** The key of the listed model the account starts on: one the key can reach. */
  readonly start?: string | undefined;
};

/** What the model picker and the sign-in sheet ask of the runtime. */
export interface ModelsSource {
  /** The id of the model the session uses, without listing any provider; `undefined` when none is selected. */
  current(): Promise<string | undefined>;
  /** The models of every signed-in account, or of the one account `credentialId` when it is given. */
  models(credentialId?: string): Promise<ModelListing>;
  /**
   * Switch the session to `entry` (with `controls` where the model takes them); the next message
   * uses it. With `asDefault` the choice is also saved to the profile, so new sessions start on it.
   */
  select(
    entry: ModelEntry,
    controls: ModelControls | undefined,
    asDefault: boolean,
  ): Promise<ControlResult>;
  /** Saves the model this session chose as its profile's default, so new sessions start on it. */
  saveAsDefault(): Promise<ControlResult>;
  /** The runtime's references to `entry`, for binding a model role to it. */
  refs(
    entry: ModelEntry,
  ): Promise<
    | { readonly ok: true; readonly credential: string; readonly model: string }
    | { readonly ok: false; readonly reason: string }
  >;
  /** The reasoning controls the session's model is set to now; `undefined` when none are. */
  controls(): Promise<ModelControls | undefined>;
  providers(): Promise<ProviderListing>;
  /**
   * The provider's own agent program: `status` and `disclose` change nothing; `install` carries the
   * version and checksum of the release the person approved, and without them downloads nothing.
   * Absent where the runtime manages no agent.
   */
  agent?(
    provider: ProviderEntry,
    operation: "status" | "disclose" | "install" | "update" | "remove",
    approved?: { readonly version: string; readonly sha256: string },
  ): Promise<AgentResult>;
  /**
   * The user's providers file: `status` reports it, `reload` reads it again, `open` creates it
   * empty when missing. Absent where the runtime has no such file.
   */
  customFile?(operation: "status" | "reload" | "open"): Promise<CustomFileResult>;
  /** Start a browser or device sign-in. */
  begin(provider: ProviderEntry, account: SignInAccount): Promise<BeginResult>;
  /**
   * Complete the sign-in `loginId`: with the pasted code or address for a browser sign-in, or empty
   * for a device sign-in, where this resolves once the person approved the code (or it expired).
   */
  finish(loginId: string, code: string): Promise<ControlResult>;
  cancel(loginId: string): Promise<ControlResult>;
  /**
   * Store a pasted key, or a keyed local server's empty one, through the runtime's account store.
   * The runtime asks the provider first: a refused or unreachable key is not stored. A stored key
   * answers with the models the provider lists for it, when it lists any.
   */
  apiKey(provider: ProviderEntry, account: SignInAccount, key: string): Promise<KeyResult>;
  signOut(credentialId: string): Promise<ControlResult>;
}

const UNAVAILABLE = "this runtime does not manage models and accounts";

/** For a runtime without account access: every call says so. */
export function unavailableModels(): ModelsSource {
  const refused = (): Promise<{ ok: false; reason: string }> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    current: () => Promise.resolve(undefined),
    models: refused,
    select: refused,
    saveAsDefault: refused,
    refs: refused,
    controls: () => Promise.resolve(undefined),
    providers: refused,
    begin: refused,
    finish: refused,
    cancel: refused,
    apiKey: refused,
    signOut: refused,
  };
}
