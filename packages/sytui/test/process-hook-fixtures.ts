import type {
  SytuiProcessFailureEvent,
  SytuiProcessHooks,
  SytuiProcessSignal,
} from "../src/index.ts";

/** Add the owned-only callbacks to a test boundary without changing its base contract. */
export function completeOwnedProcessHooks(hooks: SytuiProcessHooks): void {
  Object.assign(hooks, {
    onFailure: (_event: SytuiProcessFailureEvent, _listener: (cause: unknown) => void): void =>
      undefined,
    raise: (_signal: SytuiProcessSignal): void => undefined,
    removeFailureListener: (
      _event: SytuiProcessFailureEvent,
      _listener: (cause: unknown) => void,
    ): void => undefined,
    rethrow: (_cause: unknown): void => undefined,
  });
}
