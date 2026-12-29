import type { ReactElement } from "react";
import type { LeftoverSource } from "../../runtime/leftovers.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Column } from "../../ui/column.tsx";
import { rowText, type LeftoverControl } from "./model.ts";
import { Card } from "../../ui/surfaces.tsx";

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
  const { gap } = theme.spacing[config.density];
  return (
    <Column>
      <Card compact fill="bg-surface" outline="border-warning" className={theme.typography.body}>
        <div className={`flex flex-row ${gap}`}>
          <span className="text-warning">{theme.icons.warning}</span>
          <span className={`${theme.typography.strong} text-warning`}>{settings.title}</span>
        </div>
        {items.map((item) => (
          <div key={item.id} className={`flex flex-row items-center ${gap}`}>
            <span className="flex-1 min-w-0 break-words text-ink">
              {rowText(settings.row, item)}
            </span>
            <Button
              label={settings.applyLabel}
              variant="primary"
              iconOnly={false}
              onPress={() => void control.settle("apply", item.id)}
            />
            <Button
              label={settings.discardLabel}
              variant="destructive"
              iconOnly={false}
              onPress={() => void control.settle("discard", item.id)}
            />
          </div>
        ))}
        {ui.failure !== undefined && (
          <span className="text-danger break-words">{`${settings.failed}: ${ui.failure}`}</span>
        )}
      </Card>
    </Column>
  );
}
