import type { ReactElement } from "react";
import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useNow } from "./clock.ts";
import { bannerText, nextPause, type SubscriptionControl } from "./model.ts";

const NONE: readonly SubscriptionPauseView[] = [];

/** Above the composer while an account is held back: what is waiting, for how long, and the two ways out. */
export function PauseBanner({
  app,
  control,
}: {
  readonly app: AppStore;
  readonly control: SubscriptionControl;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const pauses = useStore(app, (state) => state.subscription ?? NONE);
  const ui = useStore(control.ui, (state) => state);
  const settings = config.subscription;
  const now = useNow(pauses.length > 0, settings.tickMs);
  const summary = nextPause(pauses, now);
  if (!settings.enabled || !settings.banner || summary === undefined) return null;
  const { gap, padCard } = theme.spacing[config.density];
  return (
    <div
      className={`flex flex-col border border-warning bg-surface ${theme.radius.card} ${padCard} ${theme.typography.chrome}`}
    >
      <span className="text-warning">{bannerText(summary, settings)}</span>
      <div className={`flex flex-row items-center ${gap}`}>
        <button
          className={`px-2 bg-accent text-on-accent ${theme.radius.control}`}
          onClick={() => void control.resume()}
        >
          {settings.resumeLabel}
        </button>
        <button
          className={`px-2 bg-danger-soft text-danger ${theme.radius.control}`}
          onClick={() => void control.cancel()}
        >
          {settings.cancelLabel}
        </button>
      </div>
      {ui.failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
      )}
    </div>
  );
}
