import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import { useUiMode } from "../slots/slot.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { useTranscriptLayout } from "./transcript-layout.ts";
import type { IconId } from "../theme/tokens.ts";
import { OnCardProvider } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { useMetrics } from "./metrics.ts";
import { px, py } from "./space.ts";
import { Capped, Rounded } from "./rounded.tsx";
import { TONE, type Tone } from "./surfaces.tsx";
import { HalfRow } from "./zen-box.tsx";

/** Rows beyond the compact breakpoint a window needs before a docked card pads itself. */
const ROOMY_EXTRA_ROWS = 8;

/** Whether the window has rows to spare: a docked card then gets air above and below its content. */
export function useRoomy(): boolean {
  const { config } = useEnvironment();
  return useRenderContext().viewport.rows >= config.responsive.compactBelowRows + ROOMY_EXTRA_ROWS;
}

/**
 * The card docked above the composer (a permission, a question): one raised surface with the
 * dialog radius and the page margin. `maxRows` bounds it; its content scrolls inside.
 */
export function DockCard({
  children,
  maxRows,
  flush = false,
}: {
  readonly children: ReactNode;
  readonly maxRows: number;
  /** No padding inside the frame: the content draws its own rows edge to edge (the Full command card). */
  readonly flush?: boolean;
}): ReactElement {
  const layout = useTranscriptLayout();
  const { theme, config } = useEnvironment();
  const { page } = useMetrics();
  const roomy = useRoomy();
  const mode = useUiMode();
  if (mode === "minimal") {
    // Minimal's card is a plain raised band at the left edge, like its transcript cards.
    return (
      <div className="flex flex-col min-h-0 shrink w-full" style={{ maxHeight: `${maxRows}rem` }}>
        <OnCardProvider value>
          <Rounded
            fill="bg-raised"
            radius=""
            frame="min-h-0 shrink"
            pad=""
            cellPad=""
            className={`flex flex-col min-h-0 ${theme.typography.body}`}
          >
            {children}
          </Rounded>
        </OnCardProvider>
      </div>
    );
  }
  if (mode === "zen") {
    // Zen's card is a raised band under a warning bar, inside the transcript column.
    return (
      <div
        className={`flex flex-col min-h-0 shrink w-full self-center ${px(page)} ${roomy ? "pb-row-1" : ""}`}
        style={{ maxHeight: `${maxRows}rem`, maxWidth: `${layout.columnWidth}ch` }}
      >
        <OnCardProvider value>
          {/* Half a row of the fill above and below, as the mockup's soft box has; ASCII has no half blocks. */}
          {!config.appearance.ascii && <HalfRow glyph="▄" />}
          <div
            className={`flex flex-col min-h-0 shrink border-l-2 border-warning bg-raised pl-col-1 pr-col-1 ${theme.typography.body}`}
          >
            {children}
          </div>
          {!config.appearance.ascii && <HalfRow glyph="▀" />}
        </OnCardProvider>
      </div>
    );
  }
  return (
    <div
      className={`flex flex-col min-h-0 shrink w-full self-center ${px(page)} ${roomy ? "pb-row-1" : ""}`}
      style={{ maxHeight: `${maxRows}rem`, maxWidth: `${layout.columnWidth}ch` }}
    >
      {/* No entrance motion: a button that moves a row after it appears is missed by a press. */}
      <OnCardProvider value>
        <Rounded
          fill="bg-canvas"
          radius={roomy ? "rounded-card" : ""}
          outline="border-hair"
          frame="min-h-0 shrink"
          pad={flush ? "" : `${px(1)} ${py(0)}`}
          cellPad={flush ? "" : px(1)}
          className={`flex flex-col min-h-0 ${theme.typography.body}`}
        >
          {children}
        </Rounded>
      </OnCardProvider>
    </div>
  );
}

/** The title row of a docked card: a toned icon, the strong title, then `middle` (it takes the free width; blank when absent) and the trailing `children`. */
export function DockHeader({
  icon,
  tone,
  title,
  middle,
  plain = false,
  children,
}: {
  readonly icon: IconId;
  readonly tone: Tone;
  readonly title: string;
  readonly middle?: ReactNode;
  /** Only the title, in the tone's colour: no icon cap (the zen interface). */
  readonly plain?: boolean;
  readonly children?: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const minimal = useUiMode() === "minimal";
  if (plain) {
    return (
      <div className={`flex flex-row items-center shrink-0 ${gap}`}>
        <span className="min-w-0 truncate shrink font-bold text-warning">{title}</span>
        {middle ?? <div className="flex-1" />}
        {children}
      </div>
    );
  }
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
      <Capped
        fill={TONE[tone]}
        radius="rounded-control"
        pad="px-1"
        capPad="px-0"
        frame="shrink-0"
        className="flex flex-row"
      >
        <Icon name={icon} />
      </Capped>
      <span className={`min-w-0 truncate shrink ${theme.typography.strong} text-ink`}>{title}</span>
      {middle ?? <div className="flex-1" />}
      {children}
    </div>
  );
}

/** The answers of a docked card: one trailing row of buttons, a row of air above it where the window or the touch size has room. */
export function DockActions({
  children,
  start = false,
}: {
  readonly children: ReactNode;
  /** Buttons stand at the left edge (the zen command card). */
  readonly start?: boolean;
}): ReactElement {
  const { touch } = useMetrics();
  const roomy = useRoomy();
  return (
    <div
      className={`flex flex-row flex-wrap items-center ${start ? "justify-start" : "justify-end"} shrink-0 ${start ? "gap-2" : "gap-col-1"} ${touch || roomy ? "pt-row-1" : ""}`}
    >
      {children}
    </div>
  );
}
