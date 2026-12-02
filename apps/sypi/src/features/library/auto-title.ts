import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibraryControl, LibrarySession } from "../../runtime/control.ts";
import { clip } from "../../text/graphemes.ts";

/** Sessions titled per library opening: the rest of an old library is titled on the next ones. */
const BATCH = 25;

/**
 * A session title cut from the user's first message: one line, whitespace collapsed, at most
 * `length` characters (graphemes) with an ellipsis where it was cut. `undefined` when nothing readable is left.
 */
export function deriveTitle(message: string, length: number): string | undefined {
  const line = message.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return line === "" ? undefined : clip(line, length);
}

/**
 * Names the sessions nobody named from their first message, through the catalogue so the name
 * persists. A session whose catalogue entry exists (revision other than "0") was named, or had its
 * name cleared, by the user and is left alone, so a rename always wins. Returns the list with the
 * new names; a session that cannot be read or updated stays untitled.
 */
export async function titleUntitled(
  library: LibraryControl,
  sessions: readonly LibrarySession[],
  ui: Pick<LibraryConfig, "titles" | "autoTitleLength">,
): Promise<readonly LibrarySession[]> {
  const recorded = library.recorded;
  if (ui.titles === "off" || recorded === undefined) return sessions;
  const todo = sessions
    .filter((session) => session.title === null && session.revision === "0")
    .slice(0, BATCH);
  if (todo.length === 0) return sessions;
  const named = new Map<string, LibrarySession>();
  for (const session of todo) {
    const text = await recorded.opening(session.id).catch(() => undefined);
    const title = text === undefined ? undefined : deriveTitle(text, ui.autoTitleLength);
    if (title === undefined) continue;
    const result = await library.update(session, { title });
    if (result.ok) named.set(session.id, result.session);
  }
  return named.size === 0 ? sessions : sessions.map((session) => named.get(session.id) ?? session);
}

/** `listed` with the names `titled` gave, except where the user changed the session since it was listed. */
export function mergeTitled(
  listed: readonly LibrarySession[],
  titled: readonly LibrarySession[],
): readonly LibrarySession[] {
  const byId = new Map(titled.map((session) => [session.id, session]));
  return listed.map((session) => {
    const named = byId.get(session.id);
    return named !== undefined && session.revision === "0" ? named : session;
  });
}
