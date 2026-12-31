import { join } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import type { ResumeRequest } from "../../runtime/launch-args.ts";
import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import type { LibrarySession, RuntimeControl } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { parseActivity, type ActivityBook } from "../home/activity.ts";
import { fileStorage } from "../ledger/file-storage.ts";

/** The most recent of `listed` that may be continued unnamed: never an archived or a private one. */
export function newestToContinue(listed: readonly LibrarySession[]): LibrarySession | undefined {
  return listed
    .filter((session) => !session.archived && session.private !== true)
    .toSorted((a, b) => (BigInt(b.sequence) > BigInt(a.sequence) ? 1 : -1))[0];
}

/** The rules by which `newestToContinue` passed over some of `listed`, in words. */
export function leftOut(listed: readonly LibrarySession[]): string[] {
  return [
    ...(listed.some((session) => session.archived) ? ["archived sessions are left out"] : []),
    ...(listed.some((session) => session.private) ? ["private sessions are left out"] : []),
  ];
}

/**
 * The sessions of `listed` that ran in `workspace`. The runtime lists a window the sessions recorded
 * in its folder, however the path to it is spelled, and those from before it recorded folders; of
 * these the home dashboard's activity record knows some.
 */
const ranIn = (
  listed: readonly LibrarySession[],
  book: ActivityBook,
  workspace: string,
): LibrarySession[] =>
  listed.filter(
    (session) => session.workspace !== undefined || book[session.id]?.workspace === workspace,
  );

/** The most recent session that ran in `workspace` and may be continued, the one the runtime serves included. */
export function lastSessionIn(
  listed: readonly LibrarySession[],
  book: ActivityBook,
  workspace: string,
): LibrarySession | undefined {
  return newestToContinue(ranIn(listed, book, workspace));
}

/** Why `lastSessionIn` found nothing, naming the sessions it left out by rule. */
function noneToContinue(
  listed: readonly LibrarySession[],
  book: ActivityBook,
  workspace: string,
): string {
  const unknown = listed.some(
    (session) => session.workspace === undefined && book[session.id]?.workspace === undefined,
  );
  return [
    "no earlier session in this workspace to continue",
    ...leftOut(ranIn(listed, book, workspace)),
    ...(unknown ? ["sessions with no recorded folder are left out"] : []),
  ].join("; ");
}

type Opened = Pick<RuntimeSession, "control" | "sessionId">;
type Starter = Pick<RuntimeControl, "newSession">;

/**
 * The session to stay in when none is continued: the one the runtime opened, or a new one when that
 * is a private session, which another window may still be in or a crash left behind.
 */
async function outOfPrivate(
  opened: Opened,
  listed: readonly LibrarySession[],
  starter: Starter,
): Promise<string | undefined> {
  if (!listed.some((session) => session.id === opened.sessionId && session.private === true))
    return opened.sessionId;
  const fresh = await starter.newSession?.({ leaveRunning: true });
  if (fresh?.ok === true) return fresh.sessionId;
  throw new Error(
    `could not leave a private session: ${fresh?.reason ?? "this runtime cannot start sessions"}`,
  );
}

/**
 * The session to open at launch: with `launch.resumeLast` on, the workspace's latest session is made
 * the one the runtime serves; otherwise (or when there is none, or the switch fails and is reported)
 * the session the runtime opened, or a new one from `starter` when that one is private.
 */
export async function resumeLastSession(
  opened: Opened,
  where: { readonly home: string; readonly workspace: string },
  config: Store<SypiConfig>,
  diagnostics: { report(problem: string): void },
  starter: Starter = opened.control,
): Promise<string | undefined> {
  const library = opened.control.library;
  if (!config.get().launch.resumeLast || library?.resume === undefined) return opened.sessionId;
  let stay = opened.sessionId;
  try {
    const book = parseActivity(fileStorage(join(where.home, "home-activity.json")).read());
    const listed = await library.list();
    stay = await outOfPrivate(opened, listed, starter);
    const target = lastSessionIn(listed, book, where.workspace);
    if (target === undefined) return stay;
    const resumed = await library.resume(target);
    if (!resumed.ok) throw new Error(resumed.reason);
    return resumed.sessionId;
  } catch (error) {
    diagnostics.report(`could not resume the last session: ${String(error)}`);
    return stay;
  }
}

/**
 * The session `--continue` or `--resume` names, made the one the runtime serves: the workspace's
 * latest for a bare `--continue`, the session with that id otherwise. A refusal is reported and
 * leaves the session the runtime opened, or for a bare `--continue` a new one from `starter` when
 * that one is private. The bare `--resume` picker is the client's to open.
 */
export async function resumeRequested(
  opened: Opened,
  where: { readonly home: string; readonly workspace: string },
  request: ResumeRequest,
  report: (problem: string) => void,
  starter: Starter = opened.control,
): Promise<string | undefined> {
  const library = opened.control.library;
  if (request.kind === "pick") return opened.sessionId;
  let stay = opened.sessionId;
  try {
    if (library?.resume === undefined) throw new Error("this runtime cannot switch sessions");
    const listed = await library.list();
    let target: LibrarySession | undefined;
    if (request.kind === "id") {
      target = listed.find((session) => session.id === request.id);
      if (target === undefined) throw new Error(`no session "${request.id}" to continue`);
    } else {
      stay = await outOfPrivate(opened, listed, starter);
      const book = parseActivity(fileStorage(join(where.home, "home-activity.json")).read());
      target = lastSessionIn(listed, book, where.workspace);
      if (target === undefined) throw new Error(noneToContinue(listed, book, where.workspace));
    }
    const resumed = await library.resume(target);
    if (!resumed.ok) throw new Error(resumed.reason);
    return resumed.sessionId;
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return stay;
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
