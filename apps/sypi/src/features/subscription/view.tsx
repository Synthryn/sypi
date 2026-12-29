import type { ReactElement } from "react";
import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Column } from "../../ui/column.tsx";
import { useNow } from "./clock.ts";
import { bannerText, nextPause, type SubscriptionControl } from "./model.ts";
import { Card } from "../../ui/surfaces.tsx";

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
  const { gap } = theme.spacing[config.density];
  return (
    <Column>
      <Card fill="bg-surface" outline="border-warning" className={theme.typography.chrome}>
        <span className="text-warning">{bannerText(summary, settings)}</span>
        <div className={`flex flex-row items-center ${gap}`}>
          <Button
            label={settings.resumeLabel}
            variant="primary"
            iconOnly={false}
            onPress={() => void control.resume()}
          />
          <Button
            label={settings.cancelLabel}
            variant="cancel"
            iconOnly={false}
            onPress={() => void control.cancel()}
          />
        </div>
        {ui.failure !== undefined && (
          <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
        )}
      </Card>
    </Column>
  );
}
