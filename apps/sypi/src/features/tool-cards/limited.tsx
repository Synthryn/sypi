import { useState, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";

/** The first `resultRows` items, with a button that shows the rest and one that shortens again. */
export function Limited<T>({
  items,
  render,
}: {
  readonly items: readonly T[];
  readonly render: (shown: readonly T[]) => ReactNode;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.pluginViews;
  const [all, setAll] = useState(false);
  const hidden = Math.max(0, items.length - labels.resultRows);
  return (
    <div className="flex flex-col">
      {render(all || hidden === 0 ? items : items.slice(0, labels.resultRows))}
      {hidden > 0 && (
        <Button
          label={all ? labels.lessLabel : labels.moreLabel.replace("{n}", String(hidden))}
          variant="quiet"
          size="compact"
          iconOnly={false}
          onPress={() => setAll(!all)}
        />
      )}
    </div>
  );
}
