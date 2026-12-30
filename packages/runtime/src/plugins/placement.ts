import { PATH_ONLY_LOOKUP } from "../../../protocol/src/program-lookup.ts";
import { runsWindows } from "../commands/command-platform.ts";
import { type OwnedSession, startOwnedSession } from "../commands/process-runner.ts";
import { sessionRegistryDirectory } from "../commands/session-registry.ts";

export interface PluginLaunch {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  /** Exact allowlist values; the parent environment is never inherited. */
  readonly env: Readonly<Record<string, string>>;
  readonly stateRoot: string;
  /** What the process reads from file descriptor 3. */
  readonly fd3?: Uint8Array;
  readonly onStdout: (chunk: Buffer) => void;
}

export interface PlacementUsage {
  readonly groups: readonly number[];
  /** A plugin thread's JavaScript heap and the thread's CPU time, read without its cooperation. */
  readonly thread?: { readonly heapBytes: number; readonly cpuSeconds: number };
}

/** A running plugin; without `usage` its whole process group (`pid`) is what it holds. */
export interface PlacedSession extends OwnedSession {
  usage?(): Promise<PlacementUsage | undefined>;
}

export interface HostPlacement {
  start(launch: PluginLaunch): PlacedSession;
}

export const processPlacement: HostPlacement = {
  start: (launch) =>
    startOwnedSession({
      executable: launch.executable,
      argv: launch.argv,
      cwd: launch.cwd,
      env: runsWindows() ? { ...launch.env, ...PATH_ONLY_LOOKUP } : launch.env,
      deadlineMs: 2_147_483_647,
      cleanupBudgetMs: 1000,
      terminationGraceMs: 150,
      maxStdoutBytes: 0,
      maxStderrBytes: 4096,
      maxPendingStdinBytes: 131072,
      registry: sessionRegistryDirectory(launch.stateRoot),
      onStdout: launch.onStdout,
      ...(launch.fd3 && { fd3: launch.fd3 }),
    }),
};
