import { useContext, type ReactElement, type ReactNode } from "react";
import { useUiMode } from "../slots/slot.tsx";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { useCardRows } from "./card-rows.ts";
import { ControlHeight } from "./control-size.ts";
import { Column } from "./column.tsx";
import { OnCardProvider } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { dockAir, dockRows, useMetrics } from "./metrics.ts";
import { HALF_PAD_Y, px, py } from "./space.ts";
import { frame, TONE, type Tone } from "./surfaces.tsx";

/** Rows beyond the compact breakpoint a window needs before a docked card pads itself. */
const ROOMY_EXTRA_ROWS = 8;

/** Whether the window has rows to spare: a docked card then gets air above and below its content. */
export function useRoomy(): boolean {
  const { config } = useEnvironment();
  return useCardRows() >= config.responsive.compactBelowRows + ROOMY_EXTRA_ROWS;
}

/**
 * The card docked above the composer (a permission, a question): one framed surface with the
 * page margin, square on a window without rows to spare (rounded corners there cut the last row's
 * words). `maxRows` bounds it; its content scrolls inside.
 */
export function DockCard({
  children,
  maxRows,
  flush = false,
  oneRow = false,
  crowded = false,
}: {
  readonly children: ReactNode;
  readonly maxRows: number;
  /** No padding inside the frame: the content draws its own rows edge to edge (the Full command card). */
  readonly flush?: boolean;
  /** Every button is one row tall whatever the window; otherwise only below `ask.compactBelowRows`. */
  readonly oneRow?: boolean;
  /** The content does not fit: its buttons are one row on every window and, where the window bounds the card, the row under it goes to the content. */
  readonly crowded?: boolean;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const roomy = useRoomy();
  const mode = useUiMode();
  const rows = useCardRows();
  const short = oneRow || rows < config.ask.compactBelowRows;
  const height = crowded ? "row" : short ? "compact" : undefined;
  const content = <ControlHeight value={height}>{children}</ControlHeight>;
  const { tight } = useMetrics();
  const most = dockRows(maxRows, rows);
  const close = tight || (crowded && most < maxRows + dockAir(rows));
  if (mode === "minimal") {
    // Minimal's card is a plain raised band at the left edge, like its transcript cards.
    return (
      <div className="flex flex-col min-h-0 shrink w-full" style={{ maxHeight: `${maxRows}rem` }}>
        <OnCardProvider value>
          <div className={`flex flex-col min-h-0 shrink bg-raised ${theme.typography.body}`}>
            {content}
          </div>
        </OnCardProvider>
      </div>
    );
  }
  return (
    <Column
      // A row between the card and what it is docked over, where the window has one.
      className={`min-h-0 shrink ${close ? "" : "pb-row-1"}`}
      style={{ maxHeight: `${most}rem` }}
    >
      {/* No entrance motion: a button that moves a row after it appears is missed by a press. */}
      <OnCardProvider value>
        <div
          className={`flex flex-col min-h-0 shrink bg-canvas ${frame("border-hair", !roomy)} ${flush ? "" : `${px(1)} pixel:px-col-2 ${py(0)} ${crowded && !roomy ? "" : HALF_PAD_Y}`} ${theme.typography.body}`}
        >
          {content}
        </div>
      </OnCardProvider>
    </Column>
  );
}

/** The title row of a docked card: a toned icon, the strong title, then `middle` (it takes the free width; blank when absent) and the trailing `children`. */
export function DockHeader({
  icon,
  tone,
  title,
  middle,
  children,
}: {
  readonly icon: IconId;
  readonly tone: Tone;
  readonly title: string;
  readonly middle?: ReactNode;
  readonly children?: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const minimal = useUiMode() === "minimal";
  if (minimal) {
    return (
      <div className={`flex flex-row items-center shrink-0 ${gap}`}>
        <span className={`shrink-0 font-bold ${tone === "info" ? "text-info" : "text-warning"}`}>
          ?
        </span>
        <span className="min-w-0 truncate shrink font-bold text-ink">{title}</span>
        {middle ?? <div className="flex-1" />}
        {children}
      </div>
    );
  }
  return (
    <div className={`flex flex-row items-center shrink-0 ${gap}`}>
      <div className={`flex flex-row shrink-0 rounded-control px-1 ${TONE[tone]}`}>
        <Icon name={icon} />
      </div>
      <span className={`min-w-0 truncate shrink ${theme.typography.strong} text-ink`}>{title}</span>
      {middle ?? <div className="flex-1" />}
      {children}
    </div>
  );
}

/** Keeps a row between two lines of buttons: a finger aimed at Deny must not land on an Allow under it. */
export const FINGER_GAP = "gap-x-col-1 gap-y-row-1";

/**
 * The answers of a docked card: one trailing row of buttons, a row of air above it where the window
 * has one to give. The card sets the buttons' height (leave `size` unset); order them as the
 * consent card does: the refusal first, the primary answer last. `flush` leaves the air out, where a
 * line of its own already stands between the content and the answers.
 */
export function DockActions({
  children,
  flush = false,
}: {
  readonly children: ReactNode;
  readonly flush?: boolean;
}): ReactElement {
  const { tight, fingers } = useMetrics();
  // Between two lines of buttons that gap is half a row, which a full card has not got.
  const crowded = useContext(ControlHeight) === "row";
  const apart = fingers ? FINGER_GAP : crowded ? "gap-x-col-1" : "gap-col-1";
  return (
    <div
      className={`flex flex-row flex-wrap items-center justify-end shrink-0 ${apart} ${tight || flush ? "" : "pt-row-1"}`}
    >
      {children}
    </div>
  );
}
