import { useCallback, useState, type ReactElement, type ReactNode, type Ref } from "react";
import {
  useRenderContext,
  type DirectHandle,
  type DirectLayoutEvent,
  type DirectScrollEvent,
} from "@synthryn/sytui";
import { useGraphics } from "../shell/graphics.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "./button.tsx";
import { ControlHeight } from "./control-size.ts";
import { ScrollBox } from "./grant-text.tsx";
import { OnCardProvider } from "./ground.ts";
import { MoreBelow, useMoreBelow } from "./more-below.tsx";
import { useMetrics } from "./metrics.ts";
import { aboveSheets } from "./modals-open.ts";
import { useStore } from "../state/store.ts";
import { gap, px } from "./space.ts";

/** Rows of its content a sheet keeps in sight, whatever its footer wants. */
const KEPT_ROWS = 2;

/**
 * The frame of a modal: the title at the left, a close icon at the right, scrolling content below
 * and an optional footer of actions. Put it inside the dialog; the close label is a setting.
 * `fullscreen` (phone and narrow windows) fills its parent with square corners; otherwise it is a
 * raised dialog card that scrolls its content when the window is shorter. No shadow: on cells it
 * draws as a black strip under the card. The holder's border is a cell on cells and as
 * much padding on pixels. A card never shrinks while it is open: typing in its filter,
 * moving between options or a list that loads less keeps its size; only a window resize or a card
 * that waits below it lets it shrink again.
 */
export function SheetFrame({
  title,
  onClose,
  footer,
  fullscreen = false,
  quiet = false,
  pinned,
  scrollRef = null,
  closeTestId = "modal-close",
  onScroll,
  children,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly footer?: ReactNode;
  readonly fullscreen?: boolean;
  /** The command palette: its title keeps less air around it. */
  readonly quiet?: boolean;
  /** Held under the title while the content scrolls (a search field): the sheet owns its spacing. */
  readonly pinned?: ReactNode;
  /** The scrolling content box, for a view that pages it from a search field. */
  readonly scrollRef?: Ref<DirectHandle>;
  /** Two sheets can be open at once (a review over a manager): the upper one names its own close. */
  readonly closeTestId?: string;
  /** Told when the content box scrolls, whatever moved it (keys, the wheel, a reveal). */
  readonly onScroll?: (box: DirectHandle | null) => void;
  readonly children: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const metrics = useMetrics();
  const more = useMoreBelow();
  const scroller = more.scroller;
  // The content box is both the cue's wheel target and, when asked, the caller's scroll handle.
  const box = useCallback(
    (node: DirectHandle | null) => {
      scroller.current = node;
      if (typeof scrollRef === "function") scrollRef(node);
      else if (scrollRef) scrollRef.current = node;
    },
    [scroller, scrollRef],
  );
  // The tallest the content box has been at this window height; the card keeps it while it has the rows.
  const { rows } = useRenderContext().viewport;
  const [held, setHeld] = useState({ rows, height: 0 });
  // A waiting card at the foot of the window takes rows from an open sheet, as a resize does.
  const shared = useStore(aboveSheets, (value) => value);
  const hold = fullscreen || shared || held.rows !== rows ? 0 : held.height;
  // Two rows of the content stay in sight, or all of it: past that the footer scrolls.
  const [kept, setKept] = useState(0);
  const track = {
    ...more.track,
    onScroll: (event: DirectScrollEvent): void => {
      more.track.onScroll(event);
      onScroll?.(scroller.current);
    },
    onLayoutChange: (event: DirectLayoutEvent): void => {
      more.track.onLayoutChange(event);
      setKept(Math.min(KEPT_ROWS, event.scrollExtent.height));
      const height = event.contentRect.height;
      if (!fullscreen && (held.rows !== rows || height > held.height)) setHeld({ rows, height });
    },
  };
  // The one content column: title, field, rows and footer start on it, a card's `px` inside its frame.
  const side = px(metrics.page);
  const below = !fullscreen || quiet ? "" : "pb-row-1";
  // On pixels a pinned field's hairline sits mid-row and leaves a gap under itself; a cell border needs a blank row.
  const graphics = useGraphics();
  // A short window keeps its rows for the content, not for the air around the title and field.
  const short = rows < config.responsive.compactBelowRows;
  const pinGap = graphics || short ? "" : "pb-row-1";
  return (
    <OnCardProvider value>
      <div
        // A card's fill and frame are its holder's: a fill here would paint over the frame's inset ring.
        className={`flex flex-col min-h-0 ${fullscreen ? "flex-1 w-full bg-canvas" : "max-h-full"}`}
      >
        {pinned === undefined ? null : (
          <div
            className={`order-2 shrink-0 flex flex-col ${side} ${short ? "" : "pt-row-1"} ${pinGap}`}
          >
            {pinned}
          </div>
        )}
        <div
          className={`order-2 flex flex-row min-h-0 ${fullscreen ? "flex-1" : "shrink-[100]"}`}
          {...(kept > 0 ? { style: { minHeight: `${kept}rem` } } : {})}
        >
          {/* Holds the height without being a minimum: a footer that grows takes its rows from it. */}
          {hold > 0 && <div className="shrink-0 w-0" style={{ height: `${hold}rem` }} />}
          {/* The padding sits inside the scrolling box: on it, the last row would be clipped by it. */}
          <div
            {...track}
            ref={box}
            className="flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto"
          >
            <div className={`flex flex-col shrink-0 ${side} ${below}`}>
              <OnCardProvider value="sheet">
                <ScrollBox.Provider value={scroller}>{children}</ScrollBox.Provider>
              </OnCardProvider>
            </div>
          </div>
        </div>
        {/* Content cut off by the sheet's edge or footer says so. A full-screen box keeps its height, so
            it holds the line's row until it knows; a card shrinks to its content and takes it only
            when there is more. */}
        {(fullscreen ? more.below !== false : more.below === true) && (
          <div className="order-2 flex flex-col shrink-0">
            <MoreBelow below={more.below} scroller={more.scroller} />
          </div>
        )}
        {footer === undefined ? null : (
          <div
            // A row off the content above, which is cut at the scrolling box's edge.
            className={`order-3 flex flex-row flex-wrap items-center justify-end min-h-0 shrink overflow-y-auto ${metrics.tight ? "gap-x-col-1" : `${gap(1)} pt-row-1`} ${side} ${below}`}
          >
            <ControlHeight value={metrics.tight ? "row" : short ? "compact" : undefined}>
              {footer}
            </ControlHeight>
          </div>
        )}
        {/* After the content in focus order, so a modal opens with its own controls focused. */}
        <div
          className={`order-1 shrink-0 flex flex-row items-center ${gap(2)} ${side} ${quiet ? (short ? "" : "pb-row-1") : !fullscreen || short ? "" : "pt-1"}`}
        >
          <div className="flex flex-row flex-1 min-w-0 items-center self-stretch">
            <span
              className={`truncate ${theme.typography.body} ${theme.typography.strong} text-ink`}
            >
              {title}
            </span>
          </div>
          <IconButton
            icon="close"
            variant="close"
            label={config.responsive.closeLabel}
            testId={closeTestId}
            tabStop={false}
            {...(fullscreen && !short ? {} : { size: "compact" as const })}
            onPress={onClose}
          />
        </div>
      </div>
    </OnCardProvider>
  );
}
