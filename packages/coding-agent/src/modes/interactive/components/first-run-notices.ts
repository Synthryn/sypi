/** Outcome copy for the first-run provider route, held beside the wizard. */

import type { FirstRunProvider } from "./first-time-setup.ts";

export function conciseError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The first-run route never spends a credential, so a stored api key stays
 * unproven until a real request answers for it; only an OAuth exchange is
 * answered by the provider itself. The outcome names which of the two the
 * user got, so a key the provider will reject is never read back as working
 * access. `configured` is the machine's own view after the login: false means
 * the credential did not land, whatever the login flow returned.
 */
export function authorizedNotice(provider: FirstRunProvider): string {
  if (!provider.configured) {
    return `provider: ${provider.name} authorization finished but this machine reports no usable credential; select a model or choose another route`;
  }
  if (provider.authorization === "oauth") {
    return `provider: signed in to ${provider.name}; select a model`;
  }
  return `provider: api key saved for ${provider.name}, unverified until the first request; select a model`;
}

/** Report what the authorization returned rather than a guessed cause. */
export function authorizationFailedNotice(error: unknown): string {
  return `provider: authorization failed: ${conciseError(error)}; choose another route`;
}
