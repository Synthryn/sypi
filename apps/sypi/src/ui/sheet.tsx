import { useCallback, useState, type ReactElement, type ReactNode, type Ref } from "react";
import {
  Button as Pressable,
  useRenderContext,
  type DirectHandle,
  type DirectLayoutEvent,
  type DirectScrollEvent,
} from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "./button.tsx";
import { OnCardProvider } from "./ground.ts";
import { MoreBelow, useMoreBelow } from "./more-below.tsx";
import { ListScroller } from "./reveal-on-select.ts";
import { useMetrics } from "./metrics.ts";
import { Rounded } from "./rounded.tsx";
import { gap, px, type Cols } from "./space.ts";

/**
 * The frame of a modal: the title at the left, a close icon at the right, scrolling content below
 * and an optional footer of actions. Put it inside the dialog; the close label is a setting.
 * `fullscreen` (phone and narrow windows) fills its parent with square corners; otherwise it is a
 * raised dialog card that scrolls its content when the window is shorter. No shadow: on cells it
 * draws as a black strip under the card. On cells the card's corners are a border in its fill, in
 * place of a cell of its padding. A card never shrinks while it is open: typing in its filter,
 * moving between options or a list that loads less keeps its size; only a window resize lets it
 * shrink again.
 */
export function SheetFrame({
  title,
  onClose,
  footer,
  fill = "bg-raised",
  fullscreen = false,
  quiet = false,
  zenHint,
  scrollRef = null,
  closeTestId = "modal-close",
  onScroll,
  children,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly footer?: ReactNode;
  readonly fill?: string;
  readonly fullscreen?: boolean;
  /** A small muted caption in place of the title, and no close icon (Esc and the scrim close it). */
  readonly quiet?: boolean;
  /** Zen's sheet: an accent title and "esc close" over a rule, the key hints under another. The text is the hints. */
  readonly zenHint?: string;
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
  // The tallest the content box has been at this window height; it is held as the box's minimum.
  const { rows } = useRenderContext().viewport;
  const [held, setHeld] = useState({ rows, height: 0 });
  const minimum = fullscreen || held.rows !== rows ? 0 : held.height;
  const track = {
    ...more.track,
    onScroll: (event: DirectScrollEvent): void => {
      more.track.onScroll(event);
      onScroll?.(scroller.current);
    },
    onLayoutChange: (event: DirectLayoutEvent): void => {
      more.track.onLayoutChange(event);
      const height = event.contentRect.height;
      if (!fullscreen && (held.rows !== rows || height > held.height)) setHeld({ rows, height });
    },
  };
  const zen = zenHint !== undefined;
  // A card's border is a cell on both routes (the mock's 16px padding includes it); only a full-screen sheet has none.
  const side = px(zen ? 1 : fullscreen ? metrics.page : (Math.max(0, metrics.page - 1) as Cols));
  const below = !fullscreen || quiet || zen ? "" : "pb-row-1";
  return (
    <OnCardProvider value>
      <ListScroller.Provider value={more.scroller}>
        <Rounded
          fill={fill}
          radius={fullscreen ? "" : "rounded-dialog"}
          frame={fullscreen ? "flex-1 w-full" : "max-h-full"}
          pad=""
          cellPad=""
          className="flex flex-col min-h-0"
        >
          {/* The padding sits inside the scrolling box: on it, the last row would be clipped by it. */}
          <div
            {...track}
            ref={box}
            className={`order-2 flex flex-col min-h-0 overflow-y-auto ${fullscreen ? "flex-1" : "shrink"}`}
            {...(minimum > 0 ? { style: { minHeight: `${minimum}rem` } } : {})}
          >
            <div className={`flex flex-col shrink-0 ${side} ${below}`}>{children}</div>
          </div>
          {/* A full-screen sheet's content cut off by the footer says so, instead of looking overlapped by it.
            Only there: its box keeps its height, so the line cannot change what fits; a card shrinks to its content and would. */}
          {fullscreen && !zen && more.below !== false && (
            <div className="order-2 flex flex-col shrink-0">
              <MoreBelow below={more.below} scroller={more.scroller} />
            </div>
          )}
          {zen ? (
            <div
              className={`order-4 shrink-0 border-t border-hair ${px(1)} ${theme.typography.footnote}`}
            >
              {zenHint}
            </div>
          ) : null}
          {footer === undefined ? null : (
            <div
              className={`order-3 flex flex-row flex-wrap items-center justify-end ${gap(1)} ${side} ${below}`}
            >
              {footer}
            </div>
          )}
          {/* After the content in focus order, so a modal opens with its own controls focused. */}
          <div
            className={`order-1 shrink-0 flex flex-row items-center ${gap(2)} ${side} ${!fullscreen || quiet ? "" : zen ? "border-b border-hair" : "pt-1"}`}
          >
            <div className="flex flex-row flex-1 min-w-0 items-center self-stretch">
              <span
                className={`truncate ${quiet ? theme.typography.footnote : `${theme.typography.body} ${theme.typography.strong} ${zen ? "text-accent" : "text-ink"}`}`}
              >
                {title}
              </span>
            </div>
            {quiet ? null : zen ? (
              <Pressable
                data-testid={closeTestId}
                excludeFromTabOrder
                onPress={onClose}
                className={`${theme.typography.footnote} pr-col-4`}
              >
                esc close
              </Pressable>
            ) : (
              <IconButton
                icon="close"
                variant="close"
                label={config.responsive.closeLabel}
                testId={closeTestId}
                tabStop={false}
                {...(fullscreen ? {} : { size: "compact" as const })}
                onPress={onClose}
              />
            )}
          </div>
        </Rounded>
      </ListScroller.Provider>
    </OnCardProvider>
  );
}
