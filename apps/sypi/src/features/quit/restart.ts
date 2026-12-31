import { spawn } from "node:child_process";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import { windowIdEnv } from "../../runtime/window-id.ts";
import { runtimeFlags, type LaunchArguments } from "../../runtime/launch-args.ts";
import { resumeTokenEnv } from "../terminal-status/resume-token.ts";
import type { PrivateSessions } from "../private/session.ts";

type RestartArguments = Pick<
  LaunchArguments,
  "stateDirectory" | "connectOnly" | "config" | "overrides"
>;

/** The arguments that reopen `sessionId`, or start a new session, in `workspace` with the same state, config and overrides. */
function restartArguments(
  args: RestartArguments,
  workspace: string,
  sessionId: string | undefined,
): readonly string[] {
  return [
    ...runtimeFlags(args),
    ...(args.config === undefined ? [] : ["--config-file", args.config]),
    ...args.overrides.flatMap((override) => ["--set", `${override.id}=${override.raw}`]),
    "--workspace",
    workspace,
    ...(sessionId === undefined ? [] : [`--continue=${sessionId}`]),
  ];
}

/** Runs SyPi again with `argv` and resolves with its exit code. */
export function relaunch(argv: readonly string[]): Promise<number> {
  const next = spawn(process.execPath, [...process.execArgv, process.argv[1] ?? "", ...argv], {
    stdio: "inherit",
    env: { ...process.env, ...resumeTokenEnv(), ...windowIdEnv() },
  });
  return new Promise((done) => next.on("exit", (code) => done(code ?? 1)));
}

/** Set when `/restart` closed the app: the arguments to start again with. */
export interface RestartRequest {
  argv?: readonly string[];
}

/** `/restart`: SyPi closes, then starts again on the same session, in the folder it works in now. */
export function restartAction(
  args: RestartArguments,
  served: Pick<RuntimeSession, "status">,
  client: ClientStore,
  request: RestartRequest,
  exit: () => void,
  /** The sessions erased on the way out, which a restart cannot reopen. */
  privates?: Pick<PrivateSessions, "erases">,
) {
  return {
    id: "app.restart",
    title: "Restart SyPi",
    slash: ["restart"],
    hidden: true,
    run() {
      const id = client.get().activeSessionId;
      if (id === undefined || id === CONNECTING_SESSION)
        return {
          ok: false as const,
          reason: "There is no session to resume yet.",
        };
      const erased = privates?.erases(id) === true;
      request.argv = restartArguments(args, served.status.workspace, erased ? undefined : id);
      exit();
      return { ok: true as const };
    },
  };
}
