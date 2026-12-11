import type { ReactElement } from "react";
import { IconButton } from "../../ui/button.tsx";
import { Chip, PRESSED } from "../../ui/surfaces.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { sameTitle } from "./text.ts";
import { testIdKey } from "../../ui/test-id.ts";

/** Who drew a panel, its own title, and the button that folds it to this one row. */
export function PanelHeader({
  maker,
  title,
  collapsed,
  onToggle,
  onClose,
}: {
  readonly maker: string;
  readonly title: string;
  readonly collapsed: boolean;
  readonly onToggle: (() => void) | undefined;
  /** Removes the panel; absent where the panel is not the person's to dismiss (a sidebar module). */
  readonly onClose?: (() => void) | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const { frameStart, collapseLabel, expandLabel, closeLabel } = config.pluginViews;
  // Panels stack, so each one's controls are named by the package that drew it.
  const key = testIdKey(maker);
  const who = (
    <>
      <div className="shrink-0">
        <Chip text={maker} icon="tool" />
      </div>
      {title !== "" && !sameTitle(title, maker) && (
        <span className={`${theme.typography.strong} text-ink break-words min-w-0`}>{title}</span>
      )}
      {frameStart !== "" && <span className={theme.typography.footnote}>{frameStart}</span>}
    </>
  );
  // A `button` lays its children out as running text, so the row sits in a div inside it. A long
  // title wraps at its words under the maker rather than being cut mid-word.
  const side = `flex flex-row flex-wrap items-center min-w-0 ${gap}`;
  return (
    <div className={`flex flex-row items-center ${gap}`}>
      {onToggle === undefined ? (
        <div className={`${side} flex-1`}>{who}</div>
      ) : (
        // The whole left side folds as well as the chevron: a thumb need not find the small glyph.
        <button
          data-testid={`plugin-panel-toggle-${key}`}
          tabIndex={-1}
          className={`flex flex-col flex-1 min-w-0 rounded-row ${PRESSED}`}
          onClick={onToggle}
        >
          <div className={`${side} w-full`}>{who}</div>
        </button>
      )}
      {onToggle !== undefined && (
        // Keyboard users scroll the panel and Tab through its controls; folding is for a tap.
        <IconButton
          label={collapsed ? expandLabel : collapseLabel}
          icon={collapsed ? "chevronRight" : "chevronDown"}
          variant="quiet"
          size="compact"
          testId={`plugin-panel-collapse-${key}`}
          tabStop={false}
          onPress={onToggle}
        />
      )}
      {onClose !== undefined && (
        <IconButton
          label={closeLabel}
          icon="close"
          variant="quiet"
          size="compact"
          testId={`plugin-panel-close-${key}`}
          tabStop={false}
          onPress={onClose}
        />
      )}
    </div>
  );
}
