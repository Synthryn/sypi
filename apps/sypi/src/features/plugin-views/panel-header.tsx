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
  const who = (
    <>
      <Chip text={maker} icon="tool" tone="info" />
      {title !== "" && !sameTitle(title, maker) && (
        <span className={`${theme.typography.strong} text-ink truncate`}>{title}</span>
      )}
      {frameStart !== "" && <span className={theme.typography.footnote}>{frameStart}</span>}
    </>
  );
  const side = `flex flex-row flex-nowrap items-center flex-1 min-w-0 ${gap}`;
  return (
    <div className={`flex flex-row items-center ${gap}`}>
      {onToggle === undefined ? (
        <div className={side}>{who}</div>
      ) : (
        // The whole left side folds as well as the chevron: a thumb need not find the small glyph.
        <button tabIndex={-1} className={side} onClick={onToggle}>
          {who}
        </button>
      )}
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
