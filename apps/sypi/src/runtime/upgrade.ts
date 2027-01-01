import {
  buildStamp,
  runtimeBuild,
  runtimeNetwork,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import { resolve } from "node:path";
import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { SignInRefused } from "../../../../packages/client/src/sign-in-refused.ts";
import { retireIdle, waitForRuntimeExit } from "./attach.ts";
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

/** Whether the runtime recorded a build, and another one than the one at `entry`. */
function ofAnotherBuild(stateDirectory: string, entry: string): boolean {
  const theirs = runtimeBuild(stateDirectory);
  return theirs !== undefined && theirs !== buildStamp(entry);
}

/**
 * Opens a session, past a runtime of 0.1.0-alpha.1 that is still running: it refuses this client's
 * sign-in as it refuses a wrong credential, by closing the connection. Only when it recorded another
 * build it is signed in to once more, in its own way, and only to ask it to leave. While it is in use
 * it stays and the start ends, since nothing may be done in it.
 */
export async function openPastOlder<S>(
  stateDirectory: string,
  /** The runtime this client would start. */
  entry: () => string,
  open: () => Promise<S>,
): Promise<S> {
  try {
    return await open();
  } catch (error) {
    if (!(error instanceof SignInRefused) || !ofAnotherBuild(stateDirectory, entry())) throw error;
  }
  if ((await retireOlder(stateDirectory, "start SyPi again")) !== undefined)
    throw new LastingFailure(
      "An older version of SyPi is still running. Close its windows, or wait for its run to end, then start SyPi again. Nothing was sent.",
    );
  await waitForRuntimeExit(stateDirectory);
  return open();
}

const endpointOf = (stateDirectory: string) => ({
  socketPath: resolve(stateDirectory, "runtime.sock"),
  userCredentialPath: resolve(stateDirectory, "runtime-user.token"),
});

/** Asks a runtime that refused this client's sign-in to leave, in its own way; why it stays, if so. */
async function retireOlder(stateDirectory: string, then: string): Promise<string | undefined> {
  try {
    return await retireIdle(endpointOf(stateDirectory), true);
  } catch (error) {
    if (!(error instanceof SignInRefused)) throw error;
    throw new Error(
      `${error.message}. An older version of SyPi may still be running: close its windows, then ${then}.`,
      { cause: error },
    );
  }
}

/** Asks the idle runtime of a state directory to leave, past 0.1.0-alpha.1 too; why it stays, if so. */
export async function retirePastOlder(
  stateDirectory: string,
  /** The runtime this client would start. */
  entry: () => string,
): Promise<string | undefined> {
  try {
    return await retireIdle(endpointOf(stateDirectory));
  } catch (error) {
    if (!(error instanceof SignInRefused) || !ofAnotherBuild(stateDirectory, entry())) throw error;
  }
  const busy = await retireOlder(stateDirectory, "run again");
  return busy === undefined ? undefined : `an older version of SyPi: ${busy}`;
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
