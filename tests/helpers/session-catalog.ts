import type { EventHistoryIdentity } from "../../packages/protocol/src/event-contract.ts";
import type { SessionCatalogPage } from "../../packages/protocol/src/session-catalog.ts";

export interface SessionCatalogIdentityFixture {
  readonly sessions: readonly EventHistoryIdentity[];
  readonly nextCursor: string | null;
  readonly truncated: boolean;
}

/** Fixed metadata for existing navigation/race fixtures; storage/query tests use the real journal. */
export function sessionCatalogFixture(input: SessionCatalogIdentityFixture): SessionCatalogPage {
  return {
    schemaVersion: 1,
    sessions: input.sessions.map((identity, index) => ({
      identity,
      submissionId: "fixture-admission",
      admissionSequence: String(input.sessions.length - index),
      profileId: null,
      recovery: "pending",
      metadata: { title: null, pinned: false, archived: false, revision: "0" },
      startedAt: null,
      messages: 0,
      workspace: null,
    })),
    sequenceCut: "1000000",
    revision: "0",
    cursor: "fixture-page",
    nextCursor: input.nextCursor,
    truncated: input.truncated || input.nextCursor !== null,
  };
}
