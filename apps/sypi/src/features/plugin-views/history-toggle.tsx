import type { ReactElement } from "react";
import { Button } from "../../ui/button.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";

/** The line that folds what a package published before this run in or out of the panel. */
export function HistoryToggle({
  packageId,
  open,
  onToggle,
}: {
  readonly packageId: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  return (
    <Button
      testId={`plugin-history-${packageId}`}
      variant="quiet"
      size="compact"
      iconOnly={false}
      className="self-start"
      label={fill(open ? config.pluginViews.historyHide : config.pluginViews.historyShow, {
        package: packageId,
      })}
      onPress={onToggle}
    />
  );
}
