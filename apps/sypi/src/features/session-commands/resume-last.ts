import { join } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import type { ResumeRequest } from "../../runtime/launch-args.ts";
import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { parseActivity, type ActivityBook } from "../home/activity.ts";
import { fileStorage } from "../ledger/file-storage.ts";

const folderOf = (session: LibrarySession, book: ActivityBook): string | undefined =>
  session.workspace ?? book[session.id]?.workspace;

/**
 * The most recent session that ran in `workspace`, the one the runtime serves included. The runtime
 * records the folder of every session, whichever client started it; for one from before it did, the
 * home dashboard's activity record decides. An archived session, or one neither knows the folder
 * of, is not offered.
 */
export function lastSessionIn(
  listed: readonly LibrarySession[],
  book: ActivityBook,
  workspace: string,
): LibrarySession | undefined {
  return listed
    .filter((session) => !session.archived && folderOf(session, book) === workspace)
    .toSorted((a, b) => (BigInt(b.sequence) > BigInt(a.sequence) ? 1 : -1))[0];
}

/** Why `lastSessionIn` found nothing, naming the sessions it left out by rule. */
function noneToContinue(
  listed: readonly LibrarySession[],
  book: ActivityBook,
  workspace: string,
): string {
  const left = [
    ...(listed.some((session) => session.archived && folderOf(session, book) === workspace)
      ? ["archived sessions are left out"]
      : []),
    ...(listed.some((session) => folderOf(session, book) === undefined)
      ? ["sessions with no recorded folder are left out"]
      : []),
  ];
  return ["no earlier session in this workspace to continue", ...left].join("; ");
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
    const target = lastSessionIn(await library.list(), book, where.workspace);
    if (target === undefined) return opened.sessionId;
    const resumed = await library.resume(target);
    if (!resumed.ok) throw new Error(resumed.reason);
    return resumed.sessionId;
  } catch (error) {
    diagnostics.report(`could not resume the last session: ${String(error)}`);
    return opened.sessionId;
  }
}

/**
 * The session `--continue` or `--resume` names, made the one the runtime serves: the workspace's
 * latest for a bare `--continue`, the session with that id otherwise. A refusal is reported and
 * leaves the session the runtime opened. The bare `--resume` picker is the client's to open.
 */
export async function resumeRequested(
  opened: Pick<RuntimeSession, "control" | "sessionId">,
  where: { readonly home: string; readonly workspace: string },
  request: ResumeRequest,
  report: (problem: string) => void,
): Promise<string | undefined> {
  const library = opened.control.library;
  if (request.kind === "pick") return opened.sessionId;
  try {
    if (library?.resume === undefined) throw new Error("this runtime cannot switch sessions");
    const listed = await library.list();
    const book =
      request.kind === "id"
        ? {}
        : parseActivity(fileStorage(join(where.home, "home-activity.json")).read());
    const target =
      request.kind === "id"
        ? listed.find((session) => session.id === request.id)
        : lastSessionIn(listed, book, where.workspace);
    if (target === undefined) {
      throw new Error(
        request.kind === "id"
          ? `no session "${request.id}" to continue`
          : noneToContinue(listed, book, where.workspace),
      );
    }
    const resumed = await library.resume(target);
    if (!resumed.ok) throw new Error(resumed.reason);
    return resumed.sessionId;
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return opened.sessionId;
  }
}

/** A new session under the runtime profile `profile`, by name or id, as a headless run starts one. */
export async function startUnderProfile(
  opened: Pick<RuntimeSession, "control" | "admin" | "sessionId">,
  profile: string,
  report: (problem: string) => void,
): Promise<string | undefined> {
  try {
    const listing = await opened.admin.editor.list();
    if (!listing.ok) throw new Error(listing.reason);
    const found = listing.profiles.find((entry) => entry.id === profile || entry.name === profile);
    if (found === undefined) throw new Error(`no profile "${profile}"`);
    const resumed = await opened.control.library?.resume?.({ id: found.id, title: found.name });
    if (resumed !== undefined && !resumed.ok) throw new Error(resumed.reason);
    const fresh = await opened.control.newSession?.();
    if (fresh === undefined) throw new Error("this runtime cannot start sessions");
    if (!fresh.ok) throw new Error(fresh.reason);
    return fresh.sessionId;
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return opened.sessionId;
  }
}
