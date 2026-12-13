import { type OwnedSession, startOwnedSession } from "../commands/process-runner.ts";
import { sessionRegistryDirectory } from "../commands/session-registry.ts";

/** What a placement needs to start one plugin entry; the host has already resolved every field. */
export interface PluginLaunch {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  /** Exact allowlist values; the parent environment is never inherited. */
  readonly env: Readonly<Record<string, string>>;
  readonly stateRoot: string;
  readonly onStdout: (chunk: Buffer) => void;
}

/** Where a plugin's code runs. The host keeps framing and lifecycle; a placement only owns the transport. */
export interface HostPlacement {
  start(launch: PluginLaunch): OwnedSession;
}

/** One owned OS process per plugin, behind a PID-reserving session anchor. */
export const processPlacement: HostPlacement = {
  start: (launch) =>
    startOwnedSession({
      executable: launch.executable,
      argv: launch.argv,
      cwd: launch.cwd,
      env: launch.env,
      deadlineMs: 2_147_483_647,
      cleanupBudgetMs: 1000,
      terminationGraceMs: 150,
      maxStdoutBytes: 0,
      maxStderrBytes: 4096,
      maxPendingStdinBytes: 131072,
      registry: sessionRegistryDirectory(launch.stateRoot),
      onStdout: launch.onStdout,
    }),
};
