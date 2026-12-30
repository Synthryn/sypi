import { useState, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { usePrinted } from "../../shell/graphics.tsx";
import { Button } from "../../ui/button.tsx";
import { PrintedMore, STEP_ROWS } from "./rows.tsx";

/** The first `resultRows` items, with a button that shows more in steps and one that shortens again. */
export function Limited<T>({
  items,
  render,
}: {
  readonly items: readonly T[];
  readonly render: (shown: readonly T[]) => ReactNode;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.pluginViews;
  const printed = usePrinted() !== undefined;
  const [opened, setOpened] = useState(0);
  const count = Math.max(labels.resultRows, opened);
  const hidden = Math.max(0, items.length - count);
  const step = Math.min(STEP_ROWS, hidden);
  const button = (label: string, rows: number): ReactElement => (
    <Button
      label={label}
      variant="quiet"
      size="compact"
      iconOnly={false}
      onPress={() => setOpened(rows)}
    />
  );
  return (
    <div className="flex flex-col">
      {render(hidden === 0 ? items : items.slice(0, count))}
      {printed && <PrintedMore hidden={hidden} />}
      {!printed && items.length > labels.resultRows && (
        <div className="flex flex-row flex-wrap gap-2">
          {hidden > 0 && button(labels.moreLabel.replace("{n}", String(step)), count + step)}
          {opened > labels.resultRows && button(labels.lessLabel, 0)}
        </div>
      )}
    </div>
  );
}
