import { randomUUID } from "node:crypto";
import {
  parseSessionState,
  type SessionModel,
  type SessionState,
} from "../../sessions/session-state.ts";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import { historyScope, initialSession, sessionIdentity } from "./session-state.ts";
import type { WorkspaceContext } from "./workspace-context.ts";
import type { ProfileDefinition } from "../../profiles/resolve.ts";
import type { SessionContext } from "./runtime-state.ts";
import type { RuntimeContext } from "./context.ts";
import { markPrivate } from "./private-work.ts";

/**
 * The profile a session is homed on. A session the journal holds no home for is a legacy one:
 * it ran under the profile whose id it carries, whether or not that profile still exists.
 */
export async function homeOfSession(ctx: RuntimeContext, sessionId: string): Promise<string> {
  const live = ctx.sessions.get(sessionId);
  if (live) return live.profile.id;
  const recorded = await ctx.journal.readSessionHome(
    sessionIdentity(ctx.stateDirectory, sessionId),
  );
  return recorded ?? sessionId;
}

/** The profile of a session this runtime has open; `undefined` for any other id. */
export function openSessionProfile(ctx: RuntimeContext, sessionId: string): string | undefined {
  for (const shown of ctx.shownSessions())
    if (shown.identity.sessionId === sessionId) return shown.profile.id;
  return ctx.sessions.get(sessionId)?.profile.id;
}

/** Whether the session works in `workspace`: recorded there, or, in the launch folder, recorded nowhere. */
function worksIn(
  ctx: RuntimeContext,
  session: SessionContext,
  workspace: WorkspaceContext,
): boolean {
  const { cwd } = session.state;
  return cwd === workspace.directory || (cwd === undefined && workspace === ctx.launchWorkspace);
}

/**
 * The newest session of `profileId` recorded in `workspace`. The launch folder also takes sessions
 * that recorded no folder, as those ran there; another folder never picks one up on its own.
 */
export function latestSessionIn(
  ctx: RuntimeContext,
  workspace: WorkspaceContext,
  profileId: string,
): Promise<string | undefined> {
  return ctx.journal.latestSessionOf(historyScope(ctx.stateDirectory), profileId, {
    directory: workspace.directory,
    unrecorded: workspace === ctx.launchWorkspace,
  });
}

const savedMetadata = (ctx: RuntimeContext, identity: EventHistoryIdentity) => {
  const { runtimeId, historyId } = identity;
  return ctx.journal.getSessionMetadata({ runtimeId, historyId, clientId: null }, identity);
};

/** Whether no message was ever sent in the session, by any runtime. */
export const neverUsed = async (
  ctx: RuntimeContext,
  identity: EventHistoryIdentity,
): Promise<boolean> => (await savedMetadata(ctx, identity)) === null;

/**
 * Whether a window may be put in `session` unasked: not in a private, an archived or a helper agent's.
 * A helper's session holds messages but records no home.
 */
async function offered(ctx: RuntimeContext, session: SessionContext): Promise<boolean> {
  if (session.state.private === true) return false;
  const { identity } = session;
  const saved = await savedMetadata(ctx, identity);
  if (saved === null) return true;
  if (saved.archived) return false;
  return (
    identity.sessionId === session.profile.id ||
    (await ctx.journal.readSessionHome(identity)) !== undefined
  );
}

/**
 * The session a window in `workspace` returns to in `profileId`: its own, else the one last open in it
 * there while this runtime runs, else the one it worked in there last, else a new one.
 */
export async function sessionToResume(
  ctx: RuntimeContext,
  workspace: WorkspaceContext,
  profileId: string,
  own?: SessionContext,
): Promise<string> {
  const here = (session: SessionContext) =>
    session.profile.id === profileId && worksIn(ctx, session, workspace);
  if (own !== undefined && here(own)) return own.identity.sessionId;
  for (const open of [...ctx.shownSessions(), ...[...ctx.sessions.values()].toReversed()])
    if (here(open) && (await offered(ctx, open))) return open.identity.sessionId;
  return (await latestSessionIn(ctx, workspace, profileId)) ?? randomUUID();
}

/** How long the sessions of a private window that went away are kept for it to come back to. */
const RETURN_GRACE_MS = 10 * 60_000;

/**
 * How many private sessions of the window's folder were left behind, by a crash for one. While another
 * private window is open none is counted: after a reconnect only that window knows which it will erase.
 * Nor are those of one that went away a moment ago and may only have lost its connection.
 */
export async function leftPrivateSessions(
  ctx: RuntimeContext,
  connectionId: string,
): Promise<number> {
  for (const other of ctx.runTools.addresses.privateConnections)
    if (other !== connectionId) return 0;
  const used = new Set([...ctx.shownSessions()].map((shown) => shown.identity.sessionId));
  for (const opened of ctx.openedSessions.values()) for (const id of opened) used.add(id);
  for (const [id, closedAt] of ctx.leftPrivate)
    if (Date.now() - closedAt < RETURN_GRACE_MS) used.add(id);
    else ctx.leftPrivate.delete(id);
  const saved = await ctx.journal.privateSessionsIn(historyScope(ctx.stateDirectory), {
    directory: ctx.workspaceOf(connectionId).directory,
    unrecorded: true,
  });
  return saved.filter((id) => !used.has(id)).length;
}

/**
 * Moves `ctx.seed`, which a new window of the launch folder is given, off a session no window may be
 * put in, one just `deleted` too.
 */
export async function renewSeed(ctx: RuntimeContext, deleted = false): Promise<void> {
  const { seed } = ctx;
  if (!deleted && (await offered(ctx, seed))) return;
  const sessionId = deleted
    ? ((await latestSessionIn(ctx, ctx.launchWorkspace, seed.profile.id)) ?? randomUUID())
    : await sessionToResume(ctx, ctx.launchWorkspace, seed.profile.id);
  const identity = sessionIdentity(ctx.stateDirectory, sessionId);
  await ctx.loadSessionRecovery(identity);
  const next = ctx.sessions.get(sessionId) ?? (await restoredSession(ctx, seed.profile, identity));
  await recordSessionCwd(ctx, next, false, ctx.launchWorkspace.directory);
  ctx.rememberSession(next);
  await ctx.refreshAssistantWindow(next);
  // Another window may have moved it meanwhile.
  if (ctx.seed === seed) ctx.seed = next;
}

/**
 * Runs what deletes a session and what puts a window in a saved one after each other, so no window
 * ends up in a session that was deleted while it was being opened.
 */
export function inTurn<T>(ctx: RuntimeContext, move: () => Promise<T>): Promise<T> {
  const result = ctx.sessionMoves.then(move);
  ctx.sessionMoves = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * The folder a session works in when it is not `workspace`, so a window there may not open it; one
 * that recorded none yet may be taken up by any folder, which then records it.
 */
export async function folderElsewhere(
  ctx: RuntimeContext,
  workspace: WorkspaceContext,
  sessionId: string,
): Promise<string | undefined> {
  const { cwd } =
    ctx.sessions.get(sessionId)?.state ??
    parseSessionState(
      await ctx.journal.readSessionState(sessionIdentity(ctx.stateDirectory, sessionId)),
    );
  return cwd === undefined || cwd === workspace.directory ? undefined : cwd;
}

export function chatElsewhere(cwd: string): string {
  return `That chat works in ${cwd}. Open SyPi in that folder to continue it.`;
}

export async function restoredSession(
  ctx: RuntimeContext,
  profile: ProfileDefinition,
  identity: EventHistoryIdentity,
): Promise<SessionContext> {
  const session = initialSession(ctx.stateDirectory, profile, ctx.providers.length > 0, identity);
  session.state = parseSessionState(await ctx.journal.readSessionState(identity));
  if (session.state.private === true) markPrivate(ctx, identity.sessionId);
  return session;
}

/**
 * Records where the session works, once; its model and home are untouched. `priv` marks one that a
 * connection with `session.private` on started or sent the first message in.
 */
export async function recordSessionCwd(
  ctx: RuntimeContext,
  session: SessionContext,
  priv: boolean,
  cwd: string,
): Promise<void> {
  const state: SessionState = {
    ...session.state,
    cwd: session.state.cwd ?? cwd,
    ...(priv ? { private: true as const } : {}),
  };
  if (state.cwd === session.state.cwd && state.private === session.state.private) return;
  if (state.private === true) markPrivate(ctx, session.identity.sessionId);
  await ctx.journal.writeSessionState(session.identity, session.profile.id, JSON.stringify(state));
  session.state = state;
}

export async function setSessionModel(
  ctx: RuntimeContext,
  session: SessionContext,
  model: SessionModel,
): Promise<void> {
  const state: SessionState = { ...session.state, model };
  await ctx.journal.writeSessionState(session.identity, session.profile.id, JSON.stringify(state));
  session.state = state;
}
