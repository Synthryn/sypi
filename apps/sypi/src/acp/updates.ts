import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ClientStore } from "../state/client-store.ts";
import { pluginCommands } from "../headless/plugin-commands.ts";

type Update = (sessionId: string, body: Record<string, unknown>) => void;

/** The commands packages offer, as ACP lists them (`/name` in the editor's prompt box). */
export function availableCommands(session: RuntimeSession): Record<string, unknown> {
  return {
    sessionUpdate: "available_commands_update",
    availableCommands: pluginCommands(session).map(({ name, description }) => ({
      name,
      description,
    })),
  };
}

/**
 * Sends what the editor shows of the context window and spend, read after a run, then ends the
 * turn. ACP answers a prompt only after its updates, and the editor may close the moment it is
 * answered, so no read is left out on a closing connection. An unreadable usage is left out.
 */
export function sendUsageThen(
  session: RuntimeSession,
  sessionId: string,
  update: Update,
  end: () => void,
): void {
  void usageUpdate(session)
    .then(
      (body) => body && update(sessionId, body),
      () => undefined,
    )
    .finally(end);
}

async function usageUpdate(session: RuntimeSession): Promise<Record<string, unknown> | undefined> {
  const [context, usage] = await Promise.all([
    session.control.context?.(),
    session.control.usage?.(),
  ]);
  const used = context?.input?.value;
  const size = context?.window?.value;
  if (used === null || used === undefined || size === null || size === undefined) return undefined;
  const cost = usage?.cost.value;
  return {
    sessionUpdate: "usage_update",
    used,
    size,
    ...(cost === null || cost === undefined ? {} : { cost: { amount: cost, currency: "USD" } }),
  };
}

/**
 * Tells the editor what changes outside a prompt: the commands packages offer, and the title of
 * the session it is showing. Returns the unsubscribe.
 */
export function watchSessionInfo(
  session: RuntimeSession,
  client: ClientStore,
  known: ReadonlySet<string>,
  update: Update,
): () => void {
  let commands = JSON.stringify(availableCommands(session));
  const titles = new Map<string, string | null>();
  const stopViews = session.pluginViews?.subscribe(() => {
    const now = availableCommands(session);
    const next = JSON.stringify(now);
    const id = session.sessionId;
    if (next === commands) return;
    commands = next;
    if (id !== undefined && known.has(id)) update(id, now);
  });
  const stopTitles = client.subscribe(() => {
    for (const id of known) {
      const title = client.get().entities.sessions[id]?.title;
      if (title === undefined) continue;
      const before = titles.get(id);
      titles.set(id, title === "" ? null : title);
      if (before !== undefined && before !== (title === "" ? null : title))
        update(id, {
          sessionUpdate: "session_info_update",
          title: title === "" ? null : title,
          updatedAt: new Date().toISOString(),
        });
    }
  });
  return () => {
    stopViews?.();
    stopTitles();
  };
}
