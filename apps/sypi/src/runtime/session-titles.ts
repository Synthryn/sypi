import type { ClientStore } from "../state/client-store.ts";
import type { LibraryControl } from "./control.ts";

/**
 * Keeps each client session's title the catalogue's: read once when the session first shows, and
 * again whenever an update through the wrapped library renames it. The header, fork and handoff read
 * the title from the client; the runtime snapshot carries none.
 */
export function sessionTitles(client: ClientStore) {
  let library: LibraryControl | undefined;
  const asked = new Set<string>();
  // Sessions shown before the library was wired: looked up once it is.
  const early = new Set<string>();
  const show = (sessionId: string, title: string | null): void => {
    const session = client.pending().sessions[sessionId];
    const next = title ?? "";
    if (session === undefined || session.title === next) return;
    client.push({ type: "session.opened", sessionId, seq: session.cursor + 1, title: next });
  };
  const follow = (sessionId: string): void => {
    if (library === undefined) {
      early.add(sessionId);
      return;
    }
    if (asked.has(sessionId)) return;
    asked.add(sessionId);
    void library
      .list()
      .then((sessions) => show(sessionId, sessions.find((s) => s.id === sessionId)?.title ?? null))
      // A catalogue that cannot be read leaves the header at its untitled words.
      .catch(() => asked.delete(sessionId));
  };
  return {
    /** `source` with its renames mirrored into the client. */
    wrap(source: LibraryControl | undefined): LibraryControl | undefined {
      library = source;
      if (source === undefined) return undefined;
      for (const id of early) follow(id);
      early.clear();
      return {
        ...source,
        async update(session, change) {
          const result = await source.update(session, change);
          if (result.ok) show(result.session.id, result.session.title);
          return result;
        },
      };
    },
    /** A session the client now holds: its catalogue title is looked up once. */
    follow,
  };
}
