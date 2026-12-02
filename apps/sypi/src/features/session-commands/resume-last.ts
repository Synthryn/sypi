import { join } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { parseActivity, type ActivityBook } from "../home/activity.ts";
import { fileStorage } from "../ledger/file-storage.ts";

/**
 * The most recent session that ran in `workspace`, other than `except`. The catalogue is shared by
 * every workspace and does not say where a session ran, so the home dashboard's activity record
 * decides; a session it never saw is not offered.
 */
export function lastSessionIn(
  listed: readonly LibrarySession[],
  book: ActivityBook,
  workspace: string,
  except: string | undefined,
): LibrarySession | undefined {
  return listed
    .filter(
      (session) =>
        !session.archived && session.id !== except && book[session.id]?.workspace === workspace,
    )
    .toSorted((a, b) => (BigInt(b.sequence) > BigInt(a.sequence) ? 1 : -1))[0];
}

/**
 * The session to open at launch: with `launch.resumeLast` on, the workspace's latest session is made
 * the one the runtime serves; otherwise (or when there is none, or the switch fails and is reported)
 * the session the runtime opened.
 */
export async function resumeLastSession(
  opened: Pick<RuntimeSession, "control" | "sessionId">,
  where: { readonly home: string; readonly workspace: string },
  config: Store<SypiConfig>,
  diagnostics: { report(problem: string): void },
): Promise<string | undefined> {
  const library = opened.control.library;
  if (!config.get().launch.resumeLast || library?.resume === undefined) return opened.sessionId;
  try {
    const book = parseActivity(fileStorage(join(where.home, "home-activity.json")).read());
    const target = lastSessionIn(await library.list(), book, where.workspace, opened.sessionId);
    if (target === undefined) return opened.sessionId;
    const resumed = await library.resume(target);
    if (!resumed.ok) throw new Error(resumed.reason);
    return resumed.sessionId;
  } catch (error) {
    diagnostics.report(`could not resume the last session: ${String(error)}`);
    return opened.sessionId;
  }
}
