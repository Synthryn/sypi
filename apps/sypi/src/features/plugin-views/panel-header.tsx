import type { ReactElement } from "react";
import { IconButton } from "../../ui/button.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { sameTitle } from "./text.ts";

/** Who drew a panel, its own title, and the button that folds it to this one row. */
export function PanelHeader({
  maker,
  title,
  collapsed,
  onToggle,
}: {
  readonly maker: string;
  readonly title: string;
  readonly collapsed: boolean;
  readonly onToggle: (() => void) | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const { frameStart, collapseLabel, expandLabel } = config.pluginViews;
  return (
    <div className={`flex flex-row items-center ${gap}`}>
      <Chip text={maker} icon="tool" tone="info" />
      {title !== "" && !sameTitle(title, maker) && (
        <span className={`${theme.typography.strong} text-ink truncate`}>{title}</span>
      )}
      {frameStart !== "" && <span className={theme.typography.footnote}>{frameStart}</span>}
      <div className="flex-1" />
      {onToggle !== undefined && (
        // Keyboard users scroll the panel and Tab through its controls; folding is for a tap.
        <IconButton
          label={collapsed ? expandLabel : collapseLabel}
          icon={collapsed ? "chevronRight" : "chevronDown"}
          variant="quiet"
          size="compact"
          tabStop={false}
          onPress={onToggle}
        />
      )}
    </div>
  );
}
