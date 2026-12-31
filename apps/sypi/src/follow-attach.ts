import { openLaunchSession } from "./features/session-commands/launch.ts";
import type { RuntimeSession } from "./runtime/connect.ts";
import { showRuntime, stateDirectoryFor } from "./runtime/open.ts";
import { keepUnsent, restoreUnsent } from "./runtime/unsent.ts";
import { carryToReplacement } from "./runtime/named-session.ts";
import type { PendingSession } from "./runtime/pending.ts";
import type { AppStore } from "./state/app-state.ts";

/** The stand-in session is replaced once the runtime attached; a failed attach or launch ends the run. */
export async function followAttach(
  pending: Promise<RuntimeSession>,
  deps: {
    readonly session: RuntimeSession;
    readonly store: AppStore;
    readonly early: PendingSession | undefined;
    /** Settles once the features that loaded after the first frame are in. */
    readonly arrived: Promise<void>;
    readonly failed: (error: unknown) => void;
    readonly launch: Omit<Parameters<typeof openLaunchSession>[0], "real">;
  },
): Promise<void> {
  let real: RuntimeSession;
  const { client, carry, args, where, config } = deps.launch;
  carryToReplacement(client, carry);
  keepUnsent(client, {
    home: where.home,
    state: stateDirectoryFor(args),
    workspace: () => deps.session.status.workspace,
    private: () => config.get().privacy.private,
  });
  try {
    real = await pending;
    await deps.arrived;
  } catch (error) {
    deps.failed(error);
    return;
  }
  await showRuntime(client, deps.session, deps.store, real);
  await deps.early?.settled(); // a prompt sent before the attach clears its own draft first
  try {
    await openLaunchSession({ real, ...deps.launch });
    await restoreUnsent(client, real.control.library?.recorded);
  } catch (error) {
    deps.failed(error);
  }
}
