import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { selectApprovalQueue } from "../approvals/model.ts";

/**
 * The idle clock behind `context.idleCompactMinutes`. `arm` starts it over (every activity does);
 * when it runs out `stage` is called, unless a run is active or an approval waits, in which case the
 * person is not idle and the clock starts over. `stage` is given a re-check for after its awaits.
 */
export function createIdleCompaction(deps: {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly running: () => boolean;
  readonly stage: (stillIdle: () => boolean) => Promise<void>;
}): { arm(): void; disarm(): void } {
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
      const stillIdle = (): boolean => idle() || (arm(), false);
      void deps.stage(stillIdle).catch(() => undefined);
    }, minutes * 60_000);
    timer.unref?.();
  }
  return { arm, disarm };
}
