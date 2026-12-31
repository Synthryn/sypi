import type { ActionRegistry } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeSession } from "../../runtime/connect.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { LaunchArguments } from "../../runtime/launch-args.ts";
import { adoptSession } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";
import { LIBRARY_OPEN } from "../library/ids.ts";
import { applyLaunchModel } from "../models/resolve.ts";
import { addLaunchDirectories, forkRequested } from "./launch-extras.ts";
import { watchMaxCost } from "./max-cost.ts";
import { resumeLastSession, resumeRequested, startUnderProfile } from "./resume-last.ts";

/**
 * Opens the session the command line asks for on the attached runtime: `--profile`, `--continue`
 * or `--resume` choose it (otherwise the launch setting does), then `--model` and `--effort` apply
 * to it. A refusal does not stop the launch: it is posted to the session as a notice.
 */
export async function openLaunchSession(deps: {
  readonly real: RuntimeSession;
  /** The control that remembers the sessions this run starts; a private run starts on a new one of them. */
  readonly control: RuntimeControl;
  /** Attachment drafts that follow the typed text from the stand-in session to the opened one. */
  readonly carry: readonly { move(from: string, to: string): void }[];
  readonly args: LaunchArguments;
  readonly where: { readonly home: string; readonly workspace: string };
  readonly config: Store<SypiConfig>;
  readonly client: ClientStore;
  readonly actions: Pick<ActionRegistry, "run">;
  readonly diagnostics: { report(problem: string): void };
  /** What was wrong with the settings or theme at start; shown before the launch prompt is sent. */
  readonly startProblems?: readonly string[];
}): Promise<void> {
  const { real, args, where, config, client, control, carry } = deps;
  const problems: string[] = [];
  const report = (problem: string): void => void problems.push(problem);
  const first = real.sessionId;
  const opened =
    args.profile !== undefined
      ? await startUnderProfile(
          { control, admin: real.admin, sessionId: real.sessionId },
          args.profile,
          report,
        )
      : args.fork !== undefined
        ? await forkRequested(real, where, args.fork, config.get().fork, report)
        : args.resume !== undefined
          ? await resumeRequested(real, where, args.resume, report, control)
          : config.get().privacy.private || args.prompt !== undefined
            ? await startNew(control, real.sessionId, report)
            : await resumeLastSession(real, where, config, deps.diagnostics);
  adoptSession(client, opened, carry);
  if (first !== undefined && first !== opened) dropEmpty(client, first);
  if (args.maxCost !== undefined)
    watchMaxCost(args.maxCost, client, real.control, real.subagents.agents);
  for (const problem of deps.startProblems ?? []) postNotice(client, problem);
  await addLaunchDirectories(real.control, args.addDirs, where.workspace, report);
  if (args.resume?.kind === "pick") void deps.actions.run(LIBRARY_OPEN);
  if (args.model !== undefined || args.effort !== undefined) {
    const { modelRoles, models } = config.get();
    const failure = await applyLaunchModel(
      real.models,
      { roles: modelRoles.roles, effortBudgets: models.effortBudgets },
      args,
    );
    if (failure !== undefined) report(failure);
  }
  if (args.prompt !== undefined) {
    const sent = await deps.control.send(args.prompt);
    if (!sent.ok) report(`could not send the launch prompt: ${sent.reason}`);
  }
  for (const problem of problems) postNotice(client, problem);
}

/** The runtime opens the profile's latest saved session; a private run or a launch prompt starts a new one. */
async function startNew(
  control: RuntimeControl,
  opened: string | undefined,
  report: (problem: string) => void,
): Promise<string | undefined> {
  const fresh = await control.newSession?.();
  if (fresh?.ok === true) return fresh.sessionId;
  report(
    `could not start a new session: ${fresh === undefined ? "this runtime cannot start sessions" : fresh.reason}`,
  );
  return opened;
}

/** Takes a session the launch left without a message off the screen, so the session list keeps no row for it. */
function dropEmpty(client: ClientStore, sessionId: string): void {
  client.flush();
  client.set((state) => {
    const { [sessionId]: left, ...sessions } = state.entities.sessions;
    if (left === undefined || left.messageIds.length > 0) return state;
    return { ...state, entities: { ...state.entities, sessions } };
  });
}
