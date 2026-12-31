import type { ClientStore } from "../state/client-store.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ControlResult } from "../runtime/control.ts";
import type { ModelControls } from "../../../../packages/protocol/src/model-controls.ts";
import { forkConfig } from "../config/domains/fork.ts";
import { applyLaunchModel, withheld } from "../features/models/resolve.ts";
import { addLaunchDirectories } from "../features/session-commands/launch-extras.ts";
import {
  FOLDERLESS_LEFT_OUT,
  leftOut,
  newestToContinue,
} from "../features/session-commands/resume-last.ts";
import { fill } from "../text/template.ts";
import type { HeadlessOptions } from "./args.ts";

export interface Prepared {
  readonly sessionId: string;
  readonly model: string | undefined;
  /** `--add-dir` directories that were refused; the run goes on without them. */
  readonly warnings: readonly string[];
}

// shortcut: no settings are loaded here, so a fork takes the default name and excerpt length.
const FORK = forkConfig((definition) => definition.default);

/**
 * Puts the connection on the session the run uses: `--continue` resumes one, `--fork` starts one
 * from another's last finished reply, otherwise a new session starts under the active (or
 * `--profile`) profile; `--model` applies to it for this session only. `--add-dir` directories are
 * added to the workspace.
 */
export async function prepareSession(
  session: RuntimeSession,
  client: ClientStore,
  options: Pick<HeadlessOptions, "continue" | "profile" | "model" | "effort"> &
    Partial<Pick<HeadlessOptions, "fork" | "addDirs" | "launchDirectory">>,
): Promise<Prepared> {
  const { control } = session;
  const { fork } = options;
  if (fork !== undefined) {
    const found = ((await control.library?.list()) ?? []).find((entry) => entry.id === fork);
    if (found === undefined) throw new Error(`no session "${fork}" to fork`);
    const resumed = await control.library?.resume?.(found);
    if (resumed === undefined) throw new Error("this runtime cannot switch sessions");
    if (!resumed.ok) throw new Error(resumed.reason);
    const forked = await control.fork?.fork({
      name: fill(FORK.nameTemplate, { title: found.title ?? "" }),
      excerptChars: FORK.excerptChars,
    });
    if (forked === undefined) throw new Error("this runtime cannot fork");
    if (!forked.ok) throw new Error(`--fork: ${forked.reason}`);
  } else if (options.continue !== undefined) {
    const sessions = (await control.library?.list()) ?? [];
    // Helper agents' sessions are listed too, without a folder, and cannot be opened.
    const recorded = sessions.filter((entry) => entry.workspace !== undefined);
    const candidates = recorded.length > 0 ? recorded : sessions;
    const found =
      options.continue === "last"
        ? newestToContinue(candidates)
        : sessions.find((entry) => entry.id === options.continue);
    if (found === undefined) {
      throw new Error(
        options.continue === "last"
          ? [
              "no earlier session to continue",
              ...leftOut(candidates),
              ...(candidates.length < sessions.length ? [FOLDERLESS_LEFT_OUT] : []),
            ].join("; ")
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
    // Another client's run is not ours to wait for: its session goes on where it is.
    const fresh = await control.newSession?.({ leaveRunning: true });
    if (fresh === undefined) throw new Error("this runtime cannot start sessions");
    if (!fresh.ok) throw new Error(fresh.reason);
  }
  const sessionId = session.sessionId;
  if (sessionId === undefined) throw new Error("the runtime opened no session");
  client.switchSession(sessionId);
  const warnings: string[] = [];
  if (options.addDirs !== undefined && options.addDirs.length > 0) {
    await addLaunchDirectories(
      control,
      options.addDirs,
      options.launchDirectory ?? process.cwd(),
      (problem) => void warnings.push(problem),
    );
  }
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
  return { sessionId, model: await session.models.current(), warnings };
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
