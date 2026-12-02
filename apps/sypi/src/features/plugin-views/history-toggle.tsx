import type { ReactElement } from "react";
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
  const { config, theme } = useEnvironment();
  return (
    <button
      data-testid={`plugin-history-${packageId}`}
      className={`px-2 text-subtle ${theme.typography.chrome}`}
      onClick={onToggle}
    >
      {fill(open ? config.pluginViews.historyHide : config.pluginViews.historyShow, {
        package: packageId,
      })}
    </button>
  );
}
