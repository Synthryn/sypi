import { join } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import type { ResumeRequest } from "../../runtime/launch-args.ts";
import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { parseActivity, type ActivityBook } from "../home/activity.ts";
import { fileStorage } from "../ledger/file-storage.ts";

/** The most recent of `listed` that may be continued unnamed: never an archived or a private one. */
function newestToContinue(listed: readonly LibrarySession[]): LibrarySession | undefined {
  return listed
    .filter((session) => !session.archived && session.private !== true)
    .toSorted((a, b) => (BigInt(b.sequence) > BigInt(a.sequence) ? 1 : -1))[0];
}

/**
 * The most recent session to continue unnamed of those that `ranHere`, with the sessions left out by
 * rule in words: all of them when there is none to continue, else a newer one that may be the one
 * meant. `ranHere` is undefined for a session whose folder nobody recorded, as an imported one. A
 * helper agent's session cannot be opened and is not mentioned.
 */
export function lastToContinue(
  listed: readonly LibrarySession[],
  ranHere: (session: LibrarySession) => boolean | undefined,
): { readonly found: LibrarySession | undefined; readonly leftOut: readonly string[] } {
  const own = listed.filter((session) => session.helper !== true);
  const here = own.filter((session) => ranHere(session) === true);
  const unknown = own.filter((session) => ranHere(session) === undefined);
  const found = newestToContinue(here);
  if (found === undefined)
    return {
      found,
      leftOut: [
        ...(here.some((session) => session.archived) ? ["archived sessions are left out"] : []),
        ...(here.some((session) => session.private) ? ["private sessions are left out"] : []),
        ...(unknown.length > 0 ? ["sessions with no recorded folder are left out"] : []),
      ],
    };
  const newer = newestToContinue(unknown);
  return {
    found,
    leftOut:
      newer !== undefined && BigInt(newer.sequence) > BigInt(found.sequence)
        ? [`a newer session with no recorded folder is left out; --continue=${newer.id} opens it`]
        : [],
  };
}

/**
 * Whether a session ran in `workspace`. The runtime lists a window the sessions recorded in its
 * folder, however the path to it is spelled, and those from before it recorded folders; of these the
 * home dashboard's activity record knows some.
 */
export const ranIn =
  (book: ActivityBook, workspace: string) =>
  (session: LibrarySession): boolean | undefined => {
    const recorded = book[session.id]?.workspace;
    if (session.workspace !== undefined) return true;
    return recorded === undefined ? undefined : recorded === workspace;
  };

/** Why the sessions of a runtime from before private ones were marked are not continued unnamed. */
export const OLDER_RUNTIME =
  "the SyPi runtime running here is an older version that cannot tell which sessions are private, so none is opened by itself; close every SyPi window and start it again";

type Opened = Pick<RuntimeSession, "control" | "sessionId" | "olderRuntime">;
interface Where {
  readonly home: string;
  readonly workspace: string;
}

/** The workspace's latest session, made the one the runtime serves, or why there is none to continue. */
async function continueLast(
  opened: Opened,
  where: Where,
  report: (problem: string) => void,
): Promise<{ readonly sessionId: string } | { readonly none: string }> {
  const { library } = opened.control;
  if (library?.resume === undefined) throw new Error("this runtime cannot switch sessions");
  if (opened.olderRuntime === true) return { none: OLDER_RUNTIME };
  const book = parseActivity(fileStorage(join(where.home, "home-activity.json")).read());
  const { found, leftOut } = lastToContinue(await library.list(), ranIn(book, where.workspace));
  if (found === undefined)
    return { none: ["no earlier session in this workspace to continue", ...leftOut].join("; ") };
  const resumed = await library.resume(found);
  if (!resumed.ok) throw new Error(resumed.reason);
  for (const left of leftOut) report(left);
  return { sessionId: resumed.sessionId };
}

/**
 * With `launch.resumeLast` on, the workspace's latest session is made the one the runtime serves.
 * Undefined when the setting is off, there is none, or the switch fails and is reported.
 */
export async function resumeLastSession(
  opened: Opened,
  where: Where,
  config: Store<SypiConfig>,
  report: (problem: string) => void,
): Promise<string | undefined> {
  if (!config.get().launch.resumeLast) return undefined;
  try {
    const last = await continueLast(opened, where, report);
    return "none" in last ? undefined : last.sessionId;
  } catch (error) {
    report(`could not resume the last session: ${String(error)}`);
    return undefined;
  }
}

/**
 * The session `--continue` or `--resume` names, made the one the runtime serves: the workspace's
 * latest for a bare `--continue`, the session with that id otherwise, in which the window was opened
 * already; when that one is gone, it is the new one opened in its place. Undefined when a bare
 * `--continue` found none, which is reported, and for the bare `--resume`, whose picker is the
 * client's to open.
 */
export async function resumeRequested(
  opened: Opened,
  where: Where,
  request: ResumeRequest,
  report: (problem: string) => void,
): Promise<string | undefined> {
  if (request.kind === "pick") return undefined;
  try {
    if (request.kind === "last") {
      const last = await continueLast(opened, where, report);
      if ("none" in last) throw new Error(last.none);
      return last.sessionId;
    }
    const { library } = opened.control;
    if (library?.resume === undefined) throw new Error("this runtime cannot switch sessions");
    const listed = (await library.list()).find((session) => session.id === request.id);
    // One without a message is in no list.
    const target = listed ?? (opened.sessionId === request.id && { id: request.id, title: null });
    if (target === false) throw new Error(`no session "${request.id}" to continue`);
    const resumed = await library.resume(target);
    if (!resumed.ok) throw new Error(resumed.reason);
    return resumed.sessionId;
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return request.kind === "id" ? opened.sessionId : undefined;
  }
}

/** Makes the runtime profile `profile`, by name or id, the one new sessions start under. */
export async function chooseProfile(
  { admin }: Pick<RuntimeSession, "admin">,
  profile: string,
): Promise<void> {
  const listing = await admin.editor.list();
  if (!listing.ok) throw new Error(listing.reason);
  const found = listing.profiles.find((entry) => entry.id === profile || entry.name === profile);
  if (found === undefined) throw new Error(`no profile "${profile}"`);
  const chosen = await admin.editor.activate(found.id);
  if (!chosen.ok) throw new Error(chosen.reason);
}

/** A new session under `profile`, as a headless run starts one. */
export async function startUnderProfile(
  opened: Pick<RuntimeSession, "control" | "admin" | "sessionId">,
  profile: string,
  report: (problem: string) => void,
): Promise<string | undefined> {
  try {
    await chooseProfile(opened, profile);
    const fresh = await opened.control.newSession?.({ leaveRunning: true });
    if (fresh === undefined) throw new Error("this runtime cannot start sessions");
    if (!fresh.ok) throw new Error(fresh.reason);
    return fresh.sessionId;
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}
