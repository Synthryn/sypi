import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import {
  historyMessageIdentifier,
  type HistoryPart,
  type HistoryTool,
} from "../../../../packages/runtime/src/sessions/history-page.ts";
import type { HistoryControl, HistoryEntry } from "./control.ts";

function toolEntry(tool: HistoryTool): HistoryEntry {
  const finished = tool.status === "completed" ? "done" : "failed";
  return {
    id: tool.id,
    role: "assistant",
    text: "",
    call: {
      name: tool.tool ?? "tool",
      // Without a tool name the title is the call's id, which is nothing to read.
      input: tool.input ?? (tool.tool === undefined ? "" : tool.title),
      output: tool.content,
      status: tool.status === "running" || tool.status === "unknown" ? "unknown" : finished,
      ...(tool.refused === undefined ? {} : { refused: tool.refused }),
      ...(tool.noResult === undefined ? {} : { noResult: tool.noResult }),
      ...(tool.exitCode === undefined ? {} : { exitCode: tool.exitCode }),
      ...(tool.original === undefined ? {} : { original: tool.original }),
    },
  };
}

/** One saved part and the calls that ran after it, as the entries a live transcript would hold. */
function entriesOf(part: HistoryPart): HistoryEntry[] {
  const calls = (part.tools ?? []).map(toolEntry);
  if (part.content === "" && calls.length > 0) return calls;
  return [{ id: part.id, role: part.kind, text: part.content }, ...calls];
}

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
        entries: page.entries.flatMap(entriesOf),
      };
    },
  };
}
