import type { ControlResult } from "./control.ts";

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
