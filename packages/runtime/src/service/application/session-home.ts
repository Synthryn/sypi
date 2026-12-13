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

/**
 * The session a window in `workspace` returns to in `profileId`: the one last open in it there
 * while this runtime runs, else the one it worked in there last, else a new one.
 */
export async function sessionToResume(
  ctx: RuntimeContext,
  workspace: WorkspaceContext,
  profileId: string,
): Promise<string> {
  const here = (session: SessionContext) =>
    session.profile.id === profileId && worksIn(ctx, session, workspace);
  for (const shown of ctx.shownSessions()) if (here(shown)) return shown.identity.sessionId;
  return (
    [...ctx.sessions.values()].findLast(here)?.identity.sessionId ??
    (await latestSessionIn(ctx, workspace, profileId)) ??
    randomUUID()
  );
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

/** A session context for `identity` carrying the state the journal holds for it. */
export async function restoredSession(
  ctx: RuntimeContext,
  profile: ProfileDefinition,
  identity: EventHistoryIdentity,
): Promise<SessionContext> {
  const session = initialSession(ctx.stateDirectory, profile, ctx.providers.length > 0, identity);
  session.state = parseSessionState(await ctx.journal.readSessionState(identity));
  return session;
}

/**
 * Records where the session works, once, when a window enters it or its first run is admitted; its
 * model and home are untouched. `priv`, set on the first submit, is the submitting connection's own
 * `session.private` policy.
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
  await ctx.journal.writeSessionState(session.identity, session.profile.id, JSON.stringify(state));
  session.state = state;
}

/** Stores the session's model, so the choice survives a restart. */
export async function setSessionModel(
  ctx: RuntimeContext,
  session: SessionContext,
  model: SessionModel,
): Promise<void> {
  const state: SessionState = { ...session.state, model };
  await ctx.journal.writeSessionState(session.identity, session.profile.id, JSON.stringify(state));
  session.state = state;
}
