/**
 * sypi-core/provider-identity — declared wire-identity validation. A provider
 * presents only its own honest identity: first-party presentation headers are
 * reserved for the single owner-approved provider, and every other provider
 * must claim sypi so traffic stays attributable.
 */
export type ProviderIdentity = Readonly<Record<string, string>> | (() => Record<string, string>);

/** Owner-approved exception for provider-required first-party identity emulation. */
export const FIRST_PARTY_IDENTITY_PROVIDER = "anthropic";

const FIRST_PARTY_PRESENTATION_HEADERS = new Set([
  "client-metadata",
  "copilot-integration-id",
  "editor-plugin-version",
  "editor-version",
  "x-app",
]);

export function validateIdentityHeaders(provider: string, identity: Record<string, string>): void {
  for (const [name, value] of Object.entries(identity)) {
    if (name.trim().length === 0 || value.trim().length === 0) {
      throw new Error("provider auth: identity headers must be non-empty");
    }
    if (provider === FIRST_PARTY_IDENTITY_PROVIDER) continue;
    const normalizedName = name.toLowerCase();
    if (
      FIRST_PARTY_PRESENTATION_HEADERS.has(normalizedName) ||
      normalizedName.startsWith("x-msh-")
    ) {
      throw new Error(`provider auth: ${provider} declares first-party identity header ${name}`);
    }
    if (
      (normalizedName === "user-agent" ||
        normalizedName === "originator" ||
        normalizedName === "referrer") &&
      !/sypi/iu.test(value)
    ) {
      throw new Error(`provider auth: ${provider} declares a non-sypi ${name}`);
    }
  }
  if (
    provider !== FIRST_PARTY_IDENTITY_PROVIDER &&
    !Object.values(identity).some((value) => /sypi/iu.test(value))
  ) {
    throw new Error("provider auth: non-anthropic identity must claim sypi");
  }
}

/** Snapshot a declared identity into a plain header map. */
export function resolveIdentity(
  provider: string,
  identity: ProviderIdentity,
): Record<string, string> {
  const resolved = typeof identity === "function" ? identity() : { ...identity };
  validateIdentityHeaders(provider, resolved);
  return resolved;
}

/**
 * Wrap a fetch so every request carries the declared identity. A header the
 * caller already set wins, so a flow can still override one deliberately.
 */
export function withIdentityHeaders(
  fetchImpl: typeof fetch,
  provider: string,
  identity?: ProviderIdentity,
): typeof fetch {
  if (identity === undefined) return fetchImpl;
  return async (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    for (const [name, value] of Object.entries(resolveIdentity(provider, identity))) {
      if (!headers.has(name)) headers.set(name, value);
    }
    return fetchImpl(input, { ...init, headers });
  };
}
