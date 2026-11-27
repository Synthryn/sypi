import type { ReactElement } from "react";
import type { LeftoverSource } from "../../runtime/leftovers.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { buttonClass } from "../ui.tsx";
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
  const { gap, pad } = theme.spacing[config.density];
  // Sideways padding only, as every card: a blank row costs the transcript a row.
  const padX = pad.replace(/^p-/u, "px-");
  return (
    <div
      className={`flex flex-col mx-1 border border-warning bg-surface ${theme.radius.card} ${padX} ${theme.typography.body}`}
    >
      <div className={`flex flex-row ${gap}`}>
        <span className="text-warning">{theme.icons.warning}</span>
        <span className={`${theme.typography.strong} text-warning`}>{settings.title}</span>
      </div>
      {items.map((item) => (
        <div key={item.id} className={`flex flex-row items-center ${gap}`}>
          <span className="flex-1 min-w-0 break-words text-ink">{rowText(settings.row, item)}</span>
          <button
            className={buttonClass("primary", theme.radius.control)}
            onClick={() => void control.settle("apply", item.id)}
          >
            {settings.applyLabel}
          </button>
          <button
            className={buttonClass("danger", theme.radius.control)}
            onClick={() => void control.settle("discard", item.id)}
          >
            {settings.discardLabel}
          </button>
        </div>
      ))}
      {ui.failure !== undefined && (
        <span className="text-danger break-words">{`${settings.failed}: ${ui.failure}`}</span>
      )}
    </div>
  );
}
