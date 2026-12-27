import type { SypiConfig } from "../../config/schema.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { Entities } from "../../state/entities.ts";
import { realPath } from "../../../../../packages/protocol/src/real-path.ts";

/** How many messages the person wrote in `sessionId`; a session of notices alone has none. */
export function userMessageCount(entities: Entities, sessionId: string): number {
  return (entities.sessions[sessionId]?.messageIds ?? []).filter(
    (id) => entities.messages[id]?.role === "user",
  ).length;
}

const quote = (text: string): string =>
  /^[\w@%+=:,./-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

/**
 * What is printed once the terminal is back: the command that continues the session, with
 * `--workspace` when the session's directory is not the one the shell is in. Nothing for a session
 * the person never wrote in or a private one, which is not kept to be resumed.
 */
export function resumeHint(session: {
  readonly id: string | undefined;
  readonly userMessages: number;
  readonly private: boolean;
  readonly workspace: string;
  readonly cwd: string;
  readonly label: string;
}): string | undefined {
  if (session.id === undefined || session.userMessages === 0 || session.private) return undefined;
  const where = session.workspace === session.cwd ? "" : ` --workspace ${quote(session.workspace)}`;
  return `${session.label}\n  sypi --continue=${quote(session.id)}${where}\n`;
}

/** The resume line for the session open when the app closed, or nothing when it is not to be printed. */
export function exitResumeHint(deps: {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly workspace: string;
  /** Set for a scripted run, which has no session worth resuming. */
  readonly fixture: string | undefined;
}): string | undefined {
  const { entities, activeSessionId } = deps.client.get();
  if (deps.fixture !== undefined || activeSessionId === CONNECTING_SESSION) return undefined;
  if (!deps.config.get().quit.printResume) return undefined;
  return resumeHint({
    id: activeSessionId,
    userMessages: userMessageCount(entities, activeSessionId ?? ""),
    private: deps.config.get().privacy.private,
    workspace: deps.workspace,
    cwd: realPath(process.cwd()),
    label: deps.config.get().quit.resumeLabel,
  });
}
