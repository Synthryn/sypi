import { useContext, type ReactElement, type ReactNode } from "react";
import { useGraphics } from "../../shell/graphics.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Card, Icon, ListRow, Refocus, gap, gapY, px } from "../../ui/index.ts";

/** The height of a closed row: name over its line (3.5 rows with pixels). */
const ROW_HEIGHT = "3rem";
const ROW_HEIGHT_PIXELS = "3.5rem";

/** One row of a list that opens: chevron, name over a quiet line, an optional badge, the body under a rule when open. */
export function Accordion({
  testId,
  open,
  title,
  sub,
  right,
  onToggle,
  children,
}: {
  readonly testId: string;
  readonly open: boolean;
  readonly title: string;
  readonly sub?: string | undefined;
  readonly right?: ReactNode;
  readonly onToggle: () => void;
  readonly children?: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const graphics = useGraphics();
  return (
    <div data-testid={testId} className="shrink-0">
      <Card flush className={px(1)}>
        <div aria-expanded={open} className="flex flex-col">
          <ListRow
            testId={`${testId}-toggle`}
            title={title}
            plain="inset"
            onPress={() => {
              onToggle();
              refocus();
            }}
          >
            <div
              className={`flex flex-row flex-1 min-w-0 items-center ${gap(1)}`}
              style={{ minHeight: graphics ? ROW_HEIGHT_PIXELS : ROW_HEIGHT }}
            >
              {/* The chevron stands on the name's line, a column before it. */}
              <div className={`flex flex-row flex-1 min-w-0 items-start ${gap(1)}`}>
                <Icon name={open ? "chevronDown" : "chevronRight"} className="text-subtle" />
                <div className="flex flex-col flex-1 min-w-0">
                  <span className={`truncate text-ink ${theme.typography.strong}`}>{title}</span>
                  {sub !== undefined && (
                    <span className={`truncate ${theme.typography.footnote}`}>{sub}</span>
                  )}
                </div>
              </div>
              {right}
            </div>
          </ListRow>
        </div>
        {open && (
          <div className={`flex flex-col items-start border-t border-hair ${px(1)} ${gapY(0)}`}>
            {children}
          </div>
        )}
      </Card>
    </div>
  );
}
