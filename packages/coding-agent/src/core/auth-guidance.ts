const UNKNOWN_PROVIDER = "unknown";

/**
 * provider-composer.ts throws this when a provider declares `authHeader` but no
 * API key resolved. It reaches the callers as a nested `cause` message with no
 * code of its own, so every reader that turns it into the "no API key" text
 * compares against this constant rather than spelling the sentence out again.
 * The throw site still holds a literal: provider-composer.ts sits on its size
 * ceiling and cannot take the import until it is split.
 */
export const AUTH_HEADER_REQUIRES_API_KEY = "authHeader requires a resolved API key";

export function getProviderLoginHelp(): string {
  return "Use /login to log into a provider via OAuth or API key, then use /model to select a model.";
}

export function formatNoModelsAvailableMessage(): string {
  return `No models available. ${getProviderLoginHelp()}`;
}

export function formatNoModelSelectedMessage(): string {
  return `No model selected.\n\n${getProviderLoginHelp()}`;
}

export function formatNoApiKeyFoundMessage(provider: string): string {
  const providerDisplay = provider === UNKNOWN_PROVIDER ? "the selected model" : provider;
  return `No API key found for ${providerDisplay}.\n\n${getProviderLoginHelp()}`;
}
