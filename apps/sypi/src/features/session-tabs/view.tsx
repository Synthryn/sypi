import type { ReactElement } from "react";
import { useRenderContext, type DirectPointerEvent } from "sytui";
import type { ClientStore } from "../../state/client-store.ts";
import { shallowEqualArray } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { useTicker } from "../ticker.ts";
import { CompactTabs } from "./compact.tsx";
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
 * an approval waiting or a run that ended in the background), a close button, and a new-tab icon button.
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
  const metrics = useMetrics();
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
  // A close or new button is a tap target: at least the minimum width, and a column of padding either side.
  const small = (label: string): number =>
    Math.max(metrics.minColumns, graphemes(label).length + BUTTON_PAD);
  const glyph = (mark: Mark | undefined): string => {
    if (mark === undefined) return " ";
    if (mark !== "running") return settings.dot;
    const frames = settings.spinner;
    if (frames.length === 0) return " ";
    return frames[config.progress.reduceMotion ? 0 : frame % frames.length] ?? " ";
  };
  if (columns < settings.collapseBelow) {
    const lines = state.tabs.map((tab, index) => {
      const mark = marks[index];
      return {
        tab,
        title: titles[index] ?? "",
        glyph: glyph(mark),
        tone: mark === undefined ? "" : MARK_TEXT[mark],
      };
    });
    return <CompactTabs tabs={tabs} lines={lines} shown={shown} />;
  }
  const widths = titles.map(
    (title) =>
      BUTTON_PAD +
      MARK_CELLS +
      graphemes(title).length +
      (settings.showClose ? small(settings.closeLabel) : 0),
  );
  const newCells = settings.showNew ? small(settings.newLabel) + 1 : 0;
  // Dense on a desktop window, a full tap target on touch.
  const { radius } = theme;
  const tall = `min-h-[${metrics.touch ? metrics.buttonRows : 1}rem] items-center justify-center`;
  const target = (label: string): string =>
    `flex flex-row shrink-0 ${tall} min-w-[${small(label)}ch] ${radius.control}`;
  const at = state.tabs.findIndex((tab) => tab.id === shown);
  const range = visibleRange(
    widths,
    columns - STRIP_PAD - newCells,
    state.first,
    state.follow ? at : -1,
  );
  const arrow = (text: string, enabled: boolean, to: number): ReactElement => (
    <button
      tabIndex={-1}
      className={`${target(text)} ${enabled ? "text-ink hover:bg-raised" : "text-subtle"}`}
      onClick={() => enabled && tabs.scroll(to)}
    >
      {text}
    </button>
  );
  return (
    <div className="flex flex-row items-center px-2 gap-1 bg-canvas">
      {range.overflow && arrow(settings.scrollLeft, range.first > 0, range.first - 1)}
      {state.tabs.slice(range.first, range.last + 1).map((tab, offset) => {
        const index = range.first + offset;
        const mark = marks[index];
        const current = tab.id === shown;
        return (
          <div
            key={tab.id}
            className={`flex flex-row items-center min-w-0 px-2 ${radius.control} ${current ? `bg-raised ${theme.typography.strong} text-ink` : "text-subtle hover:bg-surface"}`}
          >
            <button
              tabIndex={-1}
              className="flex flex-1 min-w-0"
              onClick={() => void tabs.switchTo(tab.id)}
              onPointerDown={(event) => {
                if (isMiddle(event)) void tabs.close(tab.id);
              }}
            >
              <div className={`flex flex-row flex-1 min-w-0 ${tall}`}>
                <span
                  className={mark === undefined ? "" : MARK_TEXT[mark]}
                >{`${glyph(mark)} `}</span>
                <span className="truncate">{titles[index]}</span>
              </div>
            </button>
            {settings.showClose && (
              <button
                tabIndex={-1}
                className={`${target(settings.closeLabel)} text-subtle hover:text-ink`}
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
          aria-label={settings.newLabel}
          className={`${target(settings.newLabel)} text-subtle hover:bg-raised hover:text-ink`}
          onClick={() => void tabs.create()}
        >
          <Icon name="plus" />
        </button>
      )}
    </div>
  );
}
