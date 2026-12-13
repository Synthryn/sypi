import {
  parseSessionState,
  type SessionModel,
  type SessionState,
} from "../../sessions/session-state.ts";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import { initialSession, sessionIdentity } from "./session-state.ts";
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

/** Records where the session first works, once; its model and home are untouched. `priv` is the submitting connection's own `session.private` policy. */
export async function recordSessionCwd(
  ctx: RuntimeContext,
  session: SessionContext,
  priv: boolean,
): Promise<void> {
  if (session.state.cwd !== undefined) return;
  const state: SessionState = {
    ...session.state,
    cwd: ctx.workspaceDirectory,
    ...(priv ? { private: true as const } : {}),
  };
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
