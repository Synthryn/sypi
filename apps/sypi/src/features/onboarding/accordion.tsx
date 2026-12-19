import { useContext, type ReactElement, type ReactNode } from "react";
import { useGraphics } from "../../shell/graphics.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon, OnCardProvider, Refocus, gap, gapY, px } from "../../ui/index.ts";

/** The height of a closed row: name over its line (3.5 rows with pixels, as the mock's card). */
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
      <div className={`flex flex-col bg-raised rounded-card ring-1 ring-hair ${px(1)}`}>
        <OnCardProvider value>
          <div
            aria-expanded={open}
            className={`flex flex-row items-center ${gap(1)}`}
            style={{ minHeight: graphics ? ROW_HEIGHT_PIXELS : ROW_HEIGHT }}
            // A pointer handler, not `onClick`: a clickable row takes focus, and the arrows already choose rows.
            onPointerDown={() => {
              onToggle();
              refocus();
            }}
          >
            <Icon
              name={open ? "chevronDown" : "chevronRight"}
              className={`text-subtle ${graphics ? "self-start mt-[0.75rem]" : ""}`}
            />
            <div className="flex flex-col flex-1 min-w-0">
              <span className={`truncate text-ink ${theme.typography.strong}`}>{title}</span>
              {sub !== undefined && (
                <span className={`truncate ${theme.typography.footnote}`}>{sub}</span>
              )}
            </div>
            {right}
          </div>
          {open && (
            <div className={`flex flex-col items-start border-t border-hair ${px(1)} ${gapY(0)}`}>
              {children}
            </div>
          )}
        </OnCardProvider>
      </div>
    </div>
  );
}
