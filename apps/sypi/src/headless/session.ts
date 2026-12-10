import type { ClientStore } from "../state/client-store.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ControlResult } from "../runtime/control.ts";
import type { ModelControls } from "../../../../packages/protocol/src/model-controls.ts";
import { applyLaunchModel, withheld } from "../features/models/resolve.ts";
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
  options: Pick<HeadlessOptions, "continue" | "profile" | "model" | "effort">,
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
    const fresh = await control.newSession?.();
    if (fresh === undefined) throw new Error("this runtime cannot start sessions");
    if (!fresh.ok) throw new Error(fresh.reason);
  }
  const sessionId = session.sessionId;
  if (sessionId === undefined) throw new Error("the runtime opened no session");
  client.switchSession(sessionId);
  if (options.effort !== undefined) {
    // shortcut: no settings are loaded here, so role names and effort budgets are not resolved; load them if --model should take roles.
    const failure = await applyLaunchModel(
      session.models,
      { roles: {}, effortBudgets: {} },
      { model: options.model, effort: options.effort },
    );
    if (failure !== undefined) throw new Error(failure);
  } else if (options.model !== undefined) {
    const picked = await selectModel(session, options.model, undefined);
    if (!picked.ok) throw new Error(picked.reason);
  }
  return { sessionId, model: await session.models.current() };
}

/** Switches the session to the model a user named (an id, a name or a picker key), for this session only. */
export async function selectModel(
  session: RuntimeSession,
  name: string,
  controls: ModelControls | undefined,
): Promise<ControlResult> {
  const listing = await session.models.models();
  if (!listing.ok) return listing;
  const entry = listing.models.find(
    (candidate) => candidate.key === name || candidate.model === name || candidate.name === name,
  );
  if (entry === undefined)
    return { ok: false, reason: withheld(listing, name) ?? `no model "${name}" is available` };
  return session.models.select(entry, controls, false);
}
