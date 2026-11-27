import type { ReactElement } from "react";
import type { LeftoverSource } from "../../runtime/leftovers.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { rowText, type LeftoverControl } from "./model.ts";

/** Above the composer while isolated work from an interrupted run waits: each leftover with Apply and Discard. */
export function LeftoverCard({
  source,
  control,
}: {
  readonly source: LeftoverSource;
  readonly control: LeftoverControl;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const items = useStore(source.items, (state) => state);
  const ui = useStore(control.ui, (state) => state);
  const settings = config.leftovers;
  if (!settings.enabled || items.length === 0) return null;
  const { gap, padCard } = theme.spacing[config.density];
  return (
    <div
      className={`flex flex-col border border-warning bg-surface ${theme.radius.card} ${padCard} ${theme.typography.chrome}`}
    >
      <span className="text-warning">{settings.title}</span>
      {items.map((item) => (
        <div key={item.id} className={`flex flex-row items-center ${gap}`}>
          <span className="text-ink">{rowText(settings.row, item)}</span>
          <button
            className={`px-2 bg-accent text-on-accent ${theme.radius.control}`}
            onClick={() => void control.settle("apply", item.id)}
          >
            {settings.applyLabel}
          </button>
          <button
            className={`px-2 bg-danger-soft text-ink ${theme.radius.control}`}
            onClick={() => void control.settle("discard", item.id)}
          >
            {settings.discardLabel}
          </button>
        </div>
      ))}
      {ui.failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${ui.failure}`}</span>
      )}
    </div>
  );
}
