import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import { historyMessageIdentifier } from "../../../../packages/runtime/src/sessions/history-page.ts";
import type { HistoryControl } from "./control.ts";

/**
 * Older saved messages of the active session over the peer; `undefined` when the peer cannot page
 * history. The first page (no cursor) is anchored on the oldest canonical message the snapshot
 * already shows, so history never repeats what the transcript holds, unless the caller asks for the
 * newest page of the whole history; later pages follow cursors.
 */
export function historyControl(
  peer: RemoteProfilePeer,
  snapshot: () => RuntimeClientSnapshot | undefined,
): HistoryControl | undefined {
  const pageSessionHistory = peer.pageSessionHistory?.bind(peer);
  if (pageSessionHistory === undefined) return undefined;
  return {
    owner() {
      const now = snapshot();
      if (now === undefined || now.connection !== "connected") return undefined;
      const { runtimeId, historyId, sessionId } = now.projection.identity;
      return [runtimeId, historyId, sessionId, now.profile.id].join("\0");
    },
    async page(cursor, limit, from = "shown") {
      const now = snapshot();
      if (now === undefined) throw new Error("no session is open");
      const before =
        cursor === undefined && from === "shown"
          ? now.transcript.find(
              (entry) => entry.canonicalMessage === true && historyMessageIdentifier(entry.id),
            )?.id
          : undefined;
      const page = await pageSessionHistory(
        now.projection.identity,
        now.profile.id,
        cursor,
        limit,
        before,
      );
      return {
        cursor: page.cursor,
        next: page.nextCursor,
        entries: page.entries.map((entry) => ({
          id: entry.id,
          role: entry.kind,
          text: entry.content,
        })),
      };
    },
  };
}
