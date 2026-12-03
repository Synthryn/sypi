import type { RemoteProfilePeerWithTransfer as Peer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { NetworkDestination } from "../../../../packages/runtime/src/plugins/backends/destinations.ts";

export type { NetworkDestination };
/** What a person fills in; the runtime adds the revision. */
export type DestinationDraft = Omit<NetworkDestination, "revision">;

export type DestinationListing =
  | { readonly ok: true; readonly destinations: readonly NetworkDestination[] }
  | { readonly ok: false; readonly reason: string };

export const DESTINATION_METHODS = ["POST", "GET", "PATCH", "PUT", "DELETE"] as const;
export const CREDENTIAL_SCHEMES = [
  "token",
  "Bearer",
  "Bot",
  "Token token=",
  "plain",
  "X-API-Key",
  "X-Subscription-Token",
  "basic",
] as const;
export type CredentialScheme = (typeof CREDENTIAL_SCHEMES)[number];

export type CredentialOutcome =
  | { readonly ok: true; readonly stored: boolean }
  | { readonly ok: false; readonly reason: string };

/** The host-owned network endpoints plugins may reach, as the Destinations panel manages them. */
export interface DestinationsSource {
  /** Whether a secret is stored for destinations naming `reference`; its bytes are never readable. */
  credentialStatus?(reference: string): Promise<CredentialOutcome>;
  /** Store the secret the person typed for `reference`. */
  setCredential?(
    reference: string,
    value: string,
    scheme: CredentialScheme,
  ): Promise<CredentialOutcome>;
  clearCredential?(reference: string): Promise<CredentialOutcome>;
  list(): Promise<DestinationListing>;
  /** Create the destination, or replace the one with the same id. */
  save(draft: DestinationDraft): Promise<DestinationListing>;
  remove(id: string): Promise<DestinationListing>;
}

const UNAVAILABLE = "this runtime does not manage network destinations";

export function unavailableDestinations(): DestinationsSource {
  const refused = (): Promise<DestinationListing> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return { list: refused, save: refused, remove: refused };
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : "the runtime refused the request";

/** The runtime's destinations over the private peer; its refusal text is the reason shown. */
export function peerDestinations(peer: Peer): DestinationsSource {
  const run = async (
    work: () => Promise<readonly NetworkDestination[]> | undefined,
  ): Promise<DestinationListing> => {
    try {
      const destinations = await work();
      return destinations === undefined
        ? { ok: false, reason: UNAVAILABLE }
        : { ok: true, destinations };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  };
  const credential = async (
    work: () => Promise<boolean> | undefined,
  ): Promise<CredentialOutcome> => {
    try {
      const stored = await work();
      return stored === undefined ? { ok: false, reason: UNAVAILABLE } : { ok: true, stored };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  };
  return {
    credentialStatus: (reference) => credential(() => peer.networkCredentialStored?.(reference)),
    setCredential: (reference, value, scheme) =>
      credential(() => peer.setNetworkCredential?.(reference, value, scheme)),
    clearCredential: (reference) => credential(() => peer.clearNetworkCredential?.(reference)),
    list: () => run(() => peer.listNetworkDestinations?.()),
    save: (draft) => run(() => peer.setNetworkDestination?.(draft)),
    remove: (id) => run(() => peer.removeNetworkDestination?.(id)),
  };
}

/** Destinations held in this process, for the scripted fixture and tests; a save changes the revision. */
export function inMemoryDestinations(
  initial: readonly NetworkDestination[] = [],
): DestinationsSource {
  let rows = [...initial];
  let counter = 0;
  const secrets = new Set<string>();
  const listing = (): DestinationListing => ({ ok: true, destinations: rows });
  return {
    credentialStatus: (reference) => Promise.resolve({ ok: true, stored: secrets.has(reference) }),
    setCredential(reference, value) {
      if (/\s/u.test(value))
        return Promise.resolve({ ok: false, reason: "invalid network credential" });
      secrets.add(reference);
      return Promise.resolve({ ok: true, stored: true });
    },
    clearCredential(reference) {
      secrets.delete(reference);
      return Promise.resolve({ ok: true, stored: false });
    },
    list: () => Promise.resolve(listing()),
    save(draft) {
      const url = URL.canParse(draft.url) ? new URL(draft.url) : undefined;
      if (url === undefined || url.username !== "" || url.password !== "" || url.hash !== "")
        return Promise.resolve({ ok: false, reason: "invalid destination" });
      counter += 1;
      const next = { ...draft, revision: `rev-${counter}` };
      rows = [...rows.filter((row) => row.id !== draft.id), next].toSorted((a, b) =>
        a.id.localeCompare(b.id),
      );
      return Promise.resolve(listing());
    },
    remove(id) {
      rows = rows.filter((row) => row.id !== id);
      return Promise.resolve(listing());
    },
  };
}
