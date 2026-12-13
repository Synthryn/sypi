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

/** What to read for a plugin's resources: process groups for `ps`, and a thread's own counters. */
export interface PlacementUsage {
  readonly groups: readonly number[];
  /** A plugin thread's JavaScript heap and the thread's CPU time, read without its cooperation. */
  readonly thread?: { readonly heapBytes: number; readonly cpuSeconds: number };
}

/** A running plugin; without `usage` its whole process group (`pid`) is what it holds. */
export interface PlacedSession extends OwnedSession {
  usage?(): Promise<PlacementUsage | undefined>;
}

/** Where a plugin's code runs. The host keeps framing and lifecycle; a placement only owns the transport. */
export interface HostPlacement {
  start(launch: PluginLaunch): PlacedSession;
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
