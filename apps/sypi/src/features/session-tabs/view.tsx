import type { ReactElement } from "react";
import { useRenderContext, type DirectPointerEvent } from "sytui";
import type { ClientStore } from "../../state/client-store.ts";
import { shallowEqualArray } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTicker } from "../ticker.ts";
import type { Tabs } from "./controller.ts";
import { graphemes } from "../../text/graphemes.ts";
import { markOf, tabTitle, visibleRange, type Mark } from "./model.ts";

const MARK_TEXT: Readonly<Record<Mark, string>> = {
  approval: "text-warning",
  running: "text-accent",
  failed: "text-danger",
  done: "text-success",
};

const isMiddle = (event: DirectPointerEvent): boolean =>
  event.button === "middle" || event.button === "auxiliary";

/** Cells of the strip's own padding (both sides). */
const STRIP_PAD = 2;
/** A button's padding (both sides) and the space before a close glyph. */
const BUTTON_PAD = 2;
const MARK_CELLS = 2;

/**
 * The open sessions as a strip of tabs: title, a marker (spinner while the session runs, a dot for
 * an approval waiting or a run that ended in the background), a close button, and a new-tab button.
 * Too many tabs scroll behind two arrows; the shown tab is kept in sight.
 */
export function TabStrip({
  tabs,
  client,
}: {
  readonly tabs: Tabs;
  readonly client: ClientStore;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.sessionTabs;
  const { columns } = useRenderContext().viewport;
  const state = useStore(tabs.state, (value) => value);
  const shown = useStore(client, (value) => value.activeSessionId);
  const marks = useStore(
    client,
    (value) => state.tabs.map((tab) => markOf(value, tab, state.unread)),
    shallowEqualArray,
  );
  const spinning = marks.includes("running") && settings.spinner.length > 1;
  const frame = useTicker(spinning && !config.progress.reduceMotion, settings.spinnerMs);
  const hidden = settings.position === "off" || (settings.autoHide && state.tabs.length < 2);
  if (hidden || state.tabs.length === 0) return null;

  const titles = state.tabs.map((tab) =>
    tabTitle(tab, settings.titleFrom, settings.untitled, settings.maxTitle),
  );
  const widths = titles.map(
    (title) =>
      BUTTON_PAD +
      MARK_CELLS +
      graphemes(title).length +
      (settings.showClose ? 1 + graphemes(settings.closeLabel).length : 0),
  );
  const newCells = settings.showNew ? BUTTON_PAD + graphemes(settings.newLabel).length + 1 : 0;
  const at = state.tabs.findIndex((tab) => tab.id === shown);
  const range = visibleRange(
    widths,
    columns - STRIP_PAD - newCells,
    state.first,
    state.follow ? at : -1,
  );
  const glyph = (mark: Mark | undefined): string => {
    if (mark === undefined) return " ";
    if (mark !== "running") return settings.dot;
    const frames = settings.spinner;
    if (frames.length === 0) return " ";
    return frames[config.progress.reduceMotion ? 0 : frame % frames.length] ?? " ";
  };
  const { radius } = theme;
  const arrow = (text: string, enabled: boolean, to: number): ReactElement => (
    <button
      tabIndex={-1}
      className={`shrink-0 px-1 ${radius.control} ${enabled ? "text-ink hover:bg-raised" : "text-subtle"}`}
      onClick={() => enabled && tabs.scroll(to)}
    >
      {text}
    </button>
  );
  return (
    <div className="flex flex-row items-center px-1 gap-1 bg-canvas">
      {range.overflow && arrow(settings.scrollLeft, range.first > 0, range.first - 1)}
      {state.tabs.slice(range.first, range.last + 1).map((tab, offset) => {
        const index = range.first + offset;
        const mark = marks[index];
        const current = tab.id === shown;
        return (
          <div
            key={tab.id}
            className={`flex flex-row items-center min-w-0 px-1 ${radius.control} ${current ? `bg-surface ${theme.typography.strong} text-ink` : "text-subtle hover:bg-raised"}`}
          >
            <button
              tabIndex={-1}
              className="flex flex-row min-w-0"
              onClick={() => void tabs.switchTo(tab.id)}
              onPointerDown={(event) => {
                if (isMiddle(event)) void tabs.close(tab.id);
              }}
            >
              <span className={mark === undefined ? "" : MARK_TEXT[mark]}>{`${glyph(mark)} `}</span>
              <span className="truncate">{titles[index]}</span>
            </button>
            {settings.showClose && (
              <button
                tabIndex={-1}
                className="shrink-0 pl-1 text-subtle hover:text-ink"
                onClick={() => void tabs.close(tab.id)}
              >
                {settings.closeLabel}
              </button>
            )}
          </div>
        );
      })}
      {range.overflow &&
        arrow(settings.scrollRight, range.last < state.tabs.length - 1, range.first + 1)}
      {settings.showNew && (
        <button
          tabIndex={-1}
          className={`shrink-0 px-1 text-subtle hover:bg-raised hover:text-ink ${radius.control}`}
          onClick={() => void tabs.create()}
        >
          {settings.newLabel}
        </button>
      )}
    </div>
  );
}
