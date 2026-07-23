/**
 * jardopi-core/identity-witness — lets a provider publish its real outgoing
 * header map so an observer can verify identity (L6) without importing it
 * (L1). globalThis-keyed registry (jiti-safe); credential values redacted.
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
