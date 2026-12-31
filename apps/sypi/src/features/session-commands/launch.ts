import type { ActionRegistry } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeSession } from "../../runtime/connect.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { namedSession, type LaunchArguments } from "../../runtime/launch-args.ts";
import { adoptSession } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";
import { LIBRARY_OPEN } from "../library/ids.ts";
import { applyLaunchModel } from "../models/resolve.ts";
import { addLaunchDirectories, forkRequested } from "./launch-extras.ts";
import { watchMaxCost } from "./max-cost.ts";
import {
  OLDER_RUNTIME,
  resumeLastSession,
  resumeRequested,
  startUnderProfile,
} from "./resume-last.ts";

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Opens the session the command line asks for on the attached runtime: `--profile`, `--continue`
 * or `--resume` choose it (otherwise the launch setting does), then `--model` and `--effort` apply
 * to it. A refusal is posted to the session as a notice, before the launch prompt is sent. Rejects,
 * ending the launch, when a private run cannot start a session of its own.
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
  /** What was wrong with the settings or theme at start; shown before the launch prompt is sent. */
  readonly startProblems?: readonly string[];
}): Promise<void> {
  const { real, args, where, config, client, control, carry } = deps;
  const problems: string[] = [];
  const report = (problem: string): void => void problems.push(problem);
  const isPrivate = config.get().privacy.private;
  if (real.olderRuntime === true && namedSession(args) === undefined) report(OLDER_RUNTIME);
  const asked =
    args.profile !== undefined
      ? await startUnderProfile(
          { control, admin: real.admin, sessionId: real.sessionId },
          args.profile,
          report,
        )
      : args.fork !== undefined
        ? await forkRequested(real, where, args.fork, config.get().fork, report)
        : args.resume !== undefined
          ? await resumeRequested(real, where, args.resume, report)
          : isPrivate
            ? undefined
            : args.prompt !== undefined
              ? await startNew(control).catch((error: unknown) => report(message(error)))
              : await resumeLastSession(real, where, config, report);
  // A private run never goes on in the ordinary session the runtime opened.
  const opened = asked ?? (isPrivate ? await startNew(control) : real.sessionId);
  adoptSession(client, opened, carry);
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
  for (const problem of problems) postNotice(client, problem);
  if (args.prompt === undefined) return;
  const sent = await deps.control.send(args.prompt);
  if (!sent.ok) postNotice(client, `could not send the launch prompt: ${sent.reason}`);
}

/** Throws when no new session can be started. */
async function startNew(control: RuntimeControl): Promise<string> {
  const fresh = await control.newSession?.();
  if (fresh?.ok === true) return fresh.sessionId;
  throw new Error(
    `could not start a new session: ${fresh === undefined ? "this runtime cannot start sessions" : fresh.reason}`,
  );
}
