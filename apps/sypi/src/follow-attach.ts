import { openLaunchSession } from "./features/session-commands/launch.ts";
import type { RuntimeSession } from "./runtime/connect.ts";
import { showRuntime } from "./runtime/open.ts";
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
  carryToReplacement(deps.launch.client, deps.launch.carry);
  try {
    real = await pending;
    await deps.arrived;
  } catch (error) {
    deps.failed(error);
    return;
  }
  await showRuntime(deps.launch.client, deps.session, deps.store, real);
  await deps.early?.settled(); // a prompt sent before the attach clears its own draft first
  await openLaunchSession({ real, ...deps.launch }).catch(deps.failed);
}
