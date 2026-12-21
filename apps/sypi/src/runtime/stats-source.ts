import type { RemoteProfilePeerWithProviderBindings } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import type { ModelListing } from "./models.ts";
import { receiptOf, type Receipt, type SavedRequestPage } from "./saved-requests.ts";

/** USD per million tokens of one model: input, and cached input where the catalogue publishes it. */
export interface ModelPrice {
  readonly input: number;
  readonly cacheRead?: number;
}

/** One session of the catalogue, addressed so its saved requests can be read. */
export interface StatsSession {
  readonly id: string;
  readonly identity: EventHistoryIdentity;
  /** Admission sequence of the session's latest request. */
  readonly sequence: string;
}

export interface StatsSessionPage {
  readonly sessions: readonly StatsSession[];
  /** Continues with older sessions; `undefined` once the catalogue is exhausted. */
  readonly cursor: string | undefined;
}

/**
 * Saved requests and receipts of every session in the catalogue, not only the open one. Reads touch
 * stored evidence only; nothing is replayed and no provider is called.
 */
export interface StatsSource {
  /** The open session; `undefined` when none is. */
  active(): StatsSession | undefined;
  sessions(cursor?: string): Promise<StatsSessionPage>;
  requests(session: StatsSession, cursor?: string): Promise<SavedRequestPage>;
  receipt(session: StatsSession, submissionId: string): Promise<Receipt>;
  /** USD per million input tokens (and cached input, where published) by model id; empty where the runtime lists no prices. */
  prices?(): Promise<ReadonlyMap<string, ModelPrice>>;
}

type Peer = Pick<
  RemoteProfilePeerWithProviderBindings,
  "getSessionUsage" | "pageSavedSessionRequests"
> &
  Partial<Pick<RemoteProfilePeerWithProviderBindings, "pageSessionCatalog">>;

const newestFirst = (a: string, b: string): number => {
  const diff = BigInt(b) - BigInt(a);
  return diff > 0n ? 1 : diff < 0n ? -1 : 0;
};

/** `undefined` when the peer cannot page the catalogue or saved requests. */
export function statsSource(
  peer: Peer,
  active: () => StatsSession | undefined,
  models?: () => Promise<ModelListing>,
): StatsSource | undefined {
  const pageCatalog = peer.pageSessionCatalog?.bind(peer);
  const pageRequests = peer.pageSavedSessionRequests?.bind(peer);
  if (pageCatalog === undefined || pageRequests === undefined) return undefined;
  return {
    active,
    ...(models === undefined
      ? {}
      : {
          async prices() {
            const listing = await models();
            const prices = new Map<string, ModelPrice>();
            if (listing.ok)
              for (const entry of listing.models)
                if (entry.pricing !== null)
                  prices.set(entry.model, {
                    input: entry.pricing.input,
                    ...(entry.pricing.cacheRead === undefined
                      ? {}
                      : { cacheRead: entry.pricing.cacheRead }),
                  });
            return prices;
          },
        }),
    async sessions(cursor) {
      const page = await pageCatalog({ ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" }, cursor);
      return {
        sessions: page.sessions.map((row) => ({
          id: row.identity.sessionId,
          identity: row.identity,
          sequence: row.admissionSequence,
        })),
        cursor: page.nextCursor ?? undefined,
      };
    },
    async requests(session, cursor) {
      const page = await pageRequests(session.identity, cursor);
      if (page.identity.sessionId !== session.id) {
        throw new Error("saved requests answer for another session");
      }
      return {
        requests: page.requests
          .map((request) => ({
            submissionId: request.submissionId,
            sequence: request.admissionSequence,
            state: request.recovery,
          }))
          .toSorted((a, b) => newestFirst(a.sequence, b.sequence)),
        cursor: page.nextCursor ?? undefined,
      };
    },
    async receipt(session, submissionId) {
      const readback = await peer.getSessionUsage(session.id, submissionId);
      if (readback.profileId !== session.id || readback.submissionId !== submissionId) {
        throw new Error("receipt identity mismatch");
      }
      return receiptOf(readback);
    },
  };
}
