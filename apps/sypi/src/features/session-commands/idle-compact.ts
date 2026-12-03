import type { SypiConfig } from "../../config/schema.ts";
import type { ContextView } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { selectApprovalQueue } from "../approvals/model.ts";

/**
 * The idle clock behind `context.idleCompactMinutes`. `arm` starts it over (every activity does);
 * `touch` is `arm` for typing: it also makes a `stage` already awaiting give up. When the clock runs
 * out `stage` is called, unless a run is active or an approval waits, in which case the person is
 * not idle and the clock starts over. `stage` is given a re-check for after its awaits.
 */
export function createIdleCompaction(deps: {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly running: () => boolean;
  readonly stage: (stillIdle: () => boolean) => Promise<void>;
}): { arm(): void; touch(): void; disarm(): void } {
  let activity = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = (): boolean =>
    !deps.running() && selectApprovalQueue(deps.client.get()).current === undefined;
  const disarm = (): void => clearTimeout(timer);
  function arm(): void {
    disarm();
    const minutes = deps.config.get().session.continuity.idleCompactMinutes;
    if (minutes <= 0) return;
    timer = setTimeout(() => {
      if (!idle()) return arm();
      const seen = activity;
      const stillIdle = (): boolean => (idle() && seen === activity) || (arm(), false);
      void deps.stage(stillIdle).catch(() => undefined);
    }, minutes * 60_000);
    timer.unref?.();
  }
  const touch = (): void => {
    activity += 1;
    arm();
  };
  return { arm, touch, disarm };
}

/** Whether the context use has reached the auto-compact threshold (tokens when set, else percent). */
export const reachedThreshold = (
  view: ContextView,
  percent: number,
  settings: SypiConfig["session"],
): boolean =>
  settings.compactThresholdTokens > 0
    ? (view.input?.value ?? 0) >= settings.compactThresholdTokens
    : percent >= settings.compactThreshold;
