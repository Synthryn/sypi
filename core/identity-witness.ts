/**
 * jardopi-core/identity-witness — the in-process seam where a provider
 * extension that builds request headers inside its OWN HTTP client (below
 * Pi's `before_provider_headers` event) publishes the default-header map it
 * actually hands its SDK, so an observer extension (jardopi-l6test) can
 * verify the REAL outgoing identity (L6) without importing the provider (L1).
 *
 * The listener registry lives on `globalThis` under a `Symbol.for` key: jiti
 * may instantiate this module more than once across extension loads, and a
 * module-local singleton would then silently split publisher from observer —
 * exactly the unobservable state this seam exists to prevent. One process,
 * one registry.
 *
 * Secrets never reach a listener: `publishIdentityObservation` replaces the
 * VALUE of every credential-bearing header before fan-out. The header NAME is
 * preserved — presence is identity-relevant (an `x-api-key` marks an
 * un-shaped anthropic API-key request). Publishing sits on the provider's hot
 * request path, so it never throws: a throwing listener is contained and the
 * request proceeds.
 */

export interface IdentityObservation {
  /** Pi provider id the request targets (e.g. "anthropic"). */
  readonly provider: string;
  /** The injector that produced the map (e.g. "anthropic-sdk"). */
  readonly transport: string;
  /**
   * The default-header map handed to the HTTP client. Credential values are
   * redacted by `publishIdentityObservation` before any listener sees them.
   */
  readonly headers: Readonly<Record<string, string>>;
  /** Publish time (ms epoch). */
  readonly at: number;
}

export type IdentityObservationListener = (observation: IdentityObservation) => void;

/** Header names (lowercase) whose values are redacted before fan-out. */
const CREDENTIAL_HEADERS = new Set(["authorization", "proxy-authorization", "x-api-key", "cookie"]);

/** Placeholder standing in for a redacted credential value. */
export const REDACTED_HEADER_VALUE = "<redacted>";

interface WitnessStore {
  readonly listeners: Set<IdentityObservationListener>;
}

const STORE_KEY = Symbol.for("jardopi.core.identity-witness.v1");

function witnessStore(): WitnessStore {
  const holder = globalThis as unknown as Record<symbol, WitnessStore | undefined>;
  const existing = holder[STORE_KEY];
  if (existing !== undefined) return existing;
  const created: WitnessStore = { listeners: new Set() };
  holder[STORE_KEY] = created;
  return created;
}

/** Copy of a header map with every credential value redacted, names kept. */
export function redactCredentialHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    redacted[name] = CREDENTIAL_HEADERS.has(name.toLowerCase()) ? REDACTED_HEADER_VALUE : value;
  }
  return redacted;
}

/**
 * Publish one identity observation to every registered listener. Credential
 * header values are redacted first; listener errors are contained so the
 * publishing request path can never break.
 */
export function publishIdentityObservation(observation: IdentityObservation): void {
  const safe: IdentityObservation = {
    ...observation,
    headers: redactCredentialHeaders(observation.headers),
  };
  for (const listener of witnessStore().listeners) {
    try {
      listener(safe);
    } catch {
      // Observers are passive; a throwing listener must never break the
      // provider's request path.
    }
  }
}

/** Subscribe to identity observations; returns an unsubscribe function. */
export function onIdentityObservation(listener: IdentityObservationListener): () => void {
  const { listeners } = witnessStore();
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

/** Drop every registered listener (test isolation only). */
export function resetIdentityWitness(): void {
  witnessStore().listeners.clear();
}
