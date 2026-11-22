import type { LibraryChange, LibraryControl, LibrarySession } from "../../runtime/control.ts";

export interface BulkResult {
  /** The sessions as the runtime now holds them, by id. */
  readonly updated: ReadonlyMap<string, LibrarySession>;
  readonly failed: readonly { readonly session: LibrarySession; readonly reason: string }[];
}

/**
 * Applies `change` to each session in turn. Every session is its own update against its own
 * revision: one that the runtime refuses does not stop or undo the others, and nothing is
 * retried. `live` is asked before each one so a closed or replaced list stops the rest.
 */
export async function changeEach(
  control: LibraryControl,
  sessions: readonly LibrarySession[],
  change: (session: LibrarySession) => LibraryChange,
  live: () => boolean,
): Promise<BulkResult> {
  const updated = new Map<string, LibrarySession>();
  const failed: { session: LibrarySession; reason: string }[] = [];
  for (const session of sessions) {
    if (!live()) break;
    const result = await control.update(session, change(session));
    if (result.ok) updated.set(session.id, result.session);
    else failed.push({ session, reason: result.reason });
  }
  return { updated, failed };
}
