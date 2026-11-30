import type { ClientStore } from "../state/client-store.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { HeadlessOptions } from "./args.ts";

export interface Prepared {
  readonly sessionId: string;
  readonly model: string | undefined;
}

/**
 * Puts the connection on the session the run uses: `--continue` resumes one, otherwise a new session
 * starts under the active (or `--profile`) profile; `--model` applies to it for this session only.
 */
export async function prepareSession(
  session: RuntimeSession,
  client: ClientStore,
  options: Pick<HeadlessOptions, "continue" | "profile" | "model">,
): Promise<Prepared> {
  const { control } = session;
  if (options.continue !== undefined) {
    const sessions = (await control.library?.list()) ?? [];
    const found =
      options.continue === "last"
        ? sessions
            .filter((entry) => !entry.archived)
            .toSorted((a, b) => (BigInt(b.sequence) > BigInt(a.sequence) ? 1 : -1))[0]
        : sessions.find((entry) => entry.id === options.continue);
    if (found === undefined) {
      throw new Error(
        options.continue === "last"
          ? "no earlier session to continue"
          : `no session "${options.continue}" to continue`,
      );
    }
    const resumed = await control.library?.resume?.(found);
    if (resumed === undefined) throw new Error("this runtime cannot switch sessions");
    if (!resumed.ok) throw new Error(resumed.reason);
  } else {
    if (options.profile !== undefined) {
      const listing = await session.admin.editor.list();
      if (!listing.ok) throw new Error(listing.reason);
      const profile = listing.profiles.find(
        (entry) => entry.id === options.profile || entry.name === options.profile,
      );
      if (profile === undefined) throw new Error(`no profile "${options.profile}"`);
      const resumed = await control.library?.resume?.({ id: profile.id, title: profile.name });
      if (resumed !== undefined && !resumed.ok) throw new Error(resumed.reason);
    }
    const fresh = await control.newSession?.(`headless ${new Date().toISOString()}`);
    if (fresh === undefined) throw new Error("this runtime cannot start sessions");
    if (!fresh.ok) throw new Error(fresh.reason);
  }
  const sessionId = session.sessionId;
  if (sessionId === undefined) throw new Error("the runtime opened no session");
  client.switchSession(sessionId);
  if (options.model !== undefined) {
    const listing = await session.models.models();
    if (!listing.ok) throw new Error(listing.reason);
    const entry = listing.models.find(
      (candidate) =>
        candidate.key === options.model ||
        candidate.model === options.model ||
        candidate.name === options.model,
    );
    if (entry === undefined) throw new Error(`no model "${options.model}" is available`);
    const selected = await session.models.select(entry, undefined, false);
    if (!selected.ok) throw new Error(selected.reason);
  }
  return { sessionId, model: await session.models.current() };
}
