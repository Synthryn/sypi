import type { LoginChallenge, ModelsSource, ProviderEntry } from "./models.ts";

export interface LoginAccountView {
  readonly credentialId: string;
  readonly provider: string;
  readonly accountId: string;
  readonly model: string;
  readonly active: boolean;
}

export interface LoginProviderView {
  readonly id: string;
  readonly label: string;
  /** How the person signs in: a pasted key, a code typed at an address, a browser round trip, or nothing. */
  readonly flow: ProviderEntry["flow"];
  readonly accounts: readonly LoginAccountView[];
}

export type LoginFailure = { readonly ok: false; readonly reason: string };
const failed = (reason: string): LoginFailure => ({ ok: false, reason });

/** A provider named by id, or by `id:flow` where one id has two sign-ins (Codex by browser or device code). */
export const providerKey = (provider: Pick<ProviderEntry, "id" | "flow">): string =>
  `${provider.id}:${provider.flow}`;

/** One name for each sign-in, telling apart those that share a provider and a flow. */
export const signInKey = (provider: Pick<ProviderEntry, "id" | "flow" | "method">): string =>
  provider.method === undefined
    ? providerKey(provider)
    : `${providerKey(provider)}:${provider.method}`;

export async function listLoginProviders(
  models: ModelsSource,
): Promise<{ ok: true; providers: readonly ProviderEntry[] } | LoginFailure> {
  const listing = await models.providers();
  return listing.ok ? { ok: true, providers: listing.providers } : failed(listing.reason);
}

export const viewOf = (provider: ProviderEntry): LoginProviderView => ({
  id: provider.id,
  label: provider.label,
  flow: provider.flow,
  accounts: provider.accounts.map((account) => ({
    credentialId: account.credentialId,
    provider: provider.id,
    accountId: account.accountId,
    model: account.model,
    active: account.active === true,
  })),
});

/** Every signed-in account across providers; what a sign-out chooses from. */
export const accountsOf = (providers: readonly ProviderEntry[]): LoginAccountView[] =>
  providers.flatMap((provider) => viewOf(provider).accounts);

export interface LoginRequest {
  readonly provider: string;
  readonly account?: string | undefined;
  readonly model?: string | undefined;
  readonly key?: string | undefined;
}

export type LoginStart =
  | { readonly ok: true; readonly signedIn: true }
  | {
      readonly ok: true;
      readonly signedIn: false;
      readonly challenge: LoginChallenge;
      /** Whether the person must hand back a code (browser sign-in) or only approve it (device code). */
      readonly codeRequired: boolean;
    }
  | LoginFailure;

/**
 * Begin a sign-in: a pasted key or keyless account completes at once; a device or browser sign-in
 * returns the challenge the host shows, then `models.finish` completes it.
 */
export async function startLogin(models: ModelsSource, request: LoginRequest): Promise<LoginStart> {
  const listed = await listLoginProviders(models);
  if (!listed.ok) return listed;
  const named = (key: (p: ProviderEntry) => string) =>
    listed.providers.find((p) => key(p) === request.provider);
  // The exact sign-in first: `id:flow` alone also names the first of several.
  const provider = named(signInKey) ?? named(providerKey) ?? named((p) => p.id);
  if (provider === undefined)
    return failed(
      `no provider "${request.provider}"; choose one of: ${listed.providers.map(providerKey).join(", ")}`,
    );
  if (provider.refusal !== undefined) return failed(provider.refusal);
  if (provider.flow === "agent" || provider.flow === "cloud")
    return failed(`${provider.label} signs in inside its own tool; use the terminal sign-in`);
  const model = request.model ?? provider.models?.[0]?.id ?? "";
  // A key or keyless server may leave the model open: the runtime starts on the first it lists.
  const opens = provider.flow === "api-key" || provider.flow === "keyless";
  if (model === "" && !opens) return failed("this provider needs a model");
  const account = { accountId: request.account ?? "default", model, optionsJson: "" };
  if (opens) {
    const key = provider.flow === "keyless" ? "" : (request.key ?? "");
    if (provider.flow === "api-key" && key === "" && !provider.secretOptional)
      return failed("this provider needs a key");
    const stored = await models.apiKey(provider, account, key);
    return stored.ok ? { ok: true, signedIn: true } : failed(stored.reason);
  }
  const begun = await models.begin(provider, account);
  if (!begun.ok) return failed(begun.reason);
  return {
    ok: true,
    signedIn: false,
    challenge: begun.challenge,
    codeRequired: provider.flow === "oauth",
  };
}
