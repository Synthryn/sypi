import {
  buildStamp,
  runtimeBuild,
  runtimeNetwork,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import type { ControlResult } from "./control.ts";

/** Why the runtime recorded in a state directory is not the one this client would start. */
export type Staleness = "build" | "network";

/**
 * Compares the runtime's recorded stamps with this client's: the runtime at `entry` and the
 * network stamp of its proxy choice. A runtime that recorded no stamp predates it and counts as
 * different.
 */
export function runtimeStaleness(
  stateDirectory: string,
  entry: string,
  network: string,
): Staleness | undefined {
  if (runtimeBuild(stateDirectory) !== buildStamp(entry)) return "build";
  return runtimeNetwork(stateDirectory) === network ? undefined : "network";
}

/** What the user is told while a runtime that could not be replaced keeps serving. */
export function staleNotice(staleness: Staleness, reason: string): string {
  const what =
    staleness === "build" ? "the previous version of SyPi" : "the previous proxy settings";
  return `SyPi is still using ${what} because ${reason}. It switches the next time you start SyPi with no task running and no other SyPi window open.`;
}

/**
 * A runtime started before an upgrade outlives client restarts and would keep serving the old
 * build. When the attached runtime's build differs from this client's, it is asked to leave (the
 * runtime itself refuses while a run is active or queued or another client is attached, so
 * admitted work is never killed) and a runtime of the current build is attached instead. When it
 * refuses, the old session stays and `stale` says why the upgrade waits.
 */
export async function openCurrent<S extends { detach(): Promise<ControlResult> }>(options: {
  /** Attach to (starting if needed) the runtime for this directory. */
  readonly open: () => Promise<S>;
  /** Whether the runtime now attached is of this client's build. */
  readonly current: () => boolean;
  /** Resolves once the runtime that was left has exited. */
  readonly released: () => Promise<void>;
}): Promise<{ readonly session: S; readonly stale?: string }> {
  const session = await options.open();
  if (options.current()) return { session };
  const left = await session.detach();
  if (!left.ok) return { session, stale: left.reason };
  await options.released();
  return { session: await options.open() };
}
