import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../protocol/src/session-catalog.ts";
import type { SessionReadPorts } from "../../plugins/session-reads.ts";
import type { PrivateJournal } from "../../storage/journal.ts";
import type { SessionViewStore } from "../../storage/session-views.ts";
import { historyScope, sessionIdentity } from "./session-state.ts";

export interface SessionReadDeps {
  readonly stateDirectory: string;
  readonly journal: Pick<
    PrivateJournal,
    "pageSessionCatalog" | "getSessionMetadata" | "discoverSubmissions" | "pageConversationText"
  >;
  readonly views: Pick<SessionViewStore, "readSessionView">;
}

/**
 * Past sessions for packages: the journal's recorded user and assistant text of one profile's turns,
 * in this workspace's history only. A turn counts for the profile the saved view names; turns of
 * other profiles in the same session are neither counted nor read. Private sessions are not listed.
 */
export function sessionReadPorts(deps: SessionReadDeps): SessionReadPorts {
  const { journal, views } = deps;
  const scope = () => ({ ...historyScope(deps.stateDirectory), clientId: null });
  /** The session's turns this profile owns, oldest first. */
  const turnsOf = async (profileId: string, sessionId: string) => {
    const identity = sessionIdentity(deps.stateDirectory, sessionId);
    const { submissions } = await journal.discoverSubmissions(identity, null);
    return submissions
      .filter(
        ({ scope: s }) =>
          views.readSessionView(identity, s.clientId, s.submissionId)?.profileId === profileId,
      )
      .toSorted((a, b) => Number(BigInt(a.admissionSequence) - BigInt(b.admissionSequence)))
      .map(({ scope: s }) => s);
  };
  return {
    async list({ profileId, limit }) {
      const rows = [];
      let cursor: string | undefined;
      do {
        const page = await journal.pageSessionCatalog(
          scope(),
          { ...DEFAULT_SESSION_CATALOG_QUERY, profileId },
          cursor,
        );
        rows.push(...page.sessions.filter((row) => row.private !== true));
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined && rows.length < limit);
      const listed = [];
      for (const row of rows.slice(0, limit)) {
        const { sessionId } = row.identity;
        listed.push({
          id: sessionId,
          title: row.metadata.title ?? "",
          lastActivity: row.admissionSequence,
          turns: (await turnsOf(profileId, sessionId)).length,
        });
      }
      return listed;
    },
    async read({ profileId, sessionId, maxChars }) {
      const turns = await turnsOf(profileId, sessionId);
      if (turns.length === 0) return undefined;
      const identity = sessionIdentity(deps.stateDirectory, sessionId);
      const title = (await journal.getSessionMetadata(scope(), identity))?.title ?? "";
      let text = "";
      for (const turn of turns) {
        let cursor: string | undefined;
        let sequence: string | undefined;
        do {
          const page = await journal.pageConversationText({ ...turn, profileId }, cursor);
          if (!page) break;
          for (const part of page.messages) {
            if (part.sequence !== sequence) {
              sequence = part.sequence;
              text += `${text ? "\n\n" : ""}${part.kind === "user-message" ? "User" : "Assistant"}: `;
            }
            text += part.text;
          }
          cursor = text.length > maxChars ? undefined : page.nextCursor;
        } while (cursor !== undefined);
        if (text.length > maxChars) break;
      }
      return text.length > maxChars
        ? { title, text: text.slice(0, maxChars), truncated: true }
        : { title, text, truncated: false };
    },
  };
}
