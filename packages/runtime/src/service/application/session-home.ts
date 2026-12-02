import { sessionIdentity } from "./session-state.ts";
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
